import http from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import cron, { ScheduledTask } from 'node-cron';
import type { Express, Request, Response } from 'express';
import {
  APP_TIMEZONE,
  CRON_ENABLED,
  WHATSAPP_CRON_EXPRESSION,
  WHATSAPP_DAILY_MESSAGE,
  WHATSAPP_SCHEDULE_LABEL,
} from './config.js';
import {
  getWhatsAppSessionState,
  getWhatsAppStatus,
  hasSavedSessionOnDisk,
  initializeWhatsAppClient,
  isWhatsAppPairingInProgress,
  maskPhoneNumber,
  parseRecipientNumbers,
  refreshWhatsAppClient,
  setWhatsAppRecipients,
  sendWhatsAppMessage,
  shutdownWhatsAppClient,
} from './whatsappService.js';
import { query } from './db.js';
import {
  authenticateSocketRequest,
  isTrustedOriginHeader,
  recordAuditLog,
  requireAuth,
  requireCsrf,
  requireRole,
} from './authService.js';
import {
  getSettingSync,
  loadAppSettingWithMeta,
  setSettingFireAndForget,
} from './runtimeSettingsStore.js';
import { callWhatsAppWorker, isWorkerClientMode } from './whatsappWorkerBridge.js';

export interface WhatsAppConfig {
  targetPhoneNumber: string;
  dailyMessageText: string;
  scheduledCron: string;
  autoSendEnabled: boolean;
}

let connectionStatus: string = 'Disconnected';
let currentQrCode = '';
let connectionError: string | undefined;
let targetPhoneNumber = parseRecipientNumbers().join(',');
let dailyMessageText = WHATSAPP_DAILY_MESSAGE;
let ioInstance: SocketIOServer | null = null;
let scheduledTasks: ScheduledTask[] = [];
let catchUpTimer: ReturnType<typeof setInterval> | null = null;

function readDiskWhatsAppConfig(): { targetPhoneNumber?: string; dailyMessageText?: string } | null {
  return getSettingSync<{ targetPhoneNumber?: string; dailyMessageText?: string } | null>('whatsapp_config', null);
}

function writeDiskWhatsAppConfig(cfg: { targetPhoneNumber: string; dailyMessageText: string }, updatedBy = 'admin') {
  setSettingFireAndForget('whatsapp_config', cfg, updatedBy);
}

function updateConnectionState(state: ReturnType<typeof getWhatsAppSessionState>) {
  connectionStatus = state.connectionStatus;
  currentQrCode = state.qrCodeData;
  connectionError = state.connectionError;
  ioInstance?.to('role:ADMIN').emit('connection-error', connectionError || '');
  ioInstance?.emit('status-update', connectionStatus);
  ioInstance?.to('role:ADMIN').emit('qr-code', currentQrCode);
}

function readDispatchedSlots(): string[] {
  const saved = getSettingSync<string[]>('whatsapp_dispatched_slots', []);
  return Array.isArray(saved) ? saved.map(String) : [];
}

function recordDispatchedSlot(slotId: string) {
  const existing = readDispatchedSlots();
  if (!existing.includes(slotId)) existing.push(slotId);
  setSettingFireAndForget('whatsapp_dispatched_slots', existing.slice(-30), 'whatsapp-cron');
}

export function getCurrentIstDateAndMinutes(now = new Date()): { dateStr: string; minutesOfDay: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: APP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  const hour = parseInt(get('hour'), 10) % 24;
  const minute = parseInt(get('minute'), 10);
  return {
    dateStr: `${get('year')}-${get('month')}-${get('day')}`,
    minutesOfDay: hour * 60 + minute,
  };
}

export function parseCronDailySlots(expressions: string[]): Array<{ key: string; minutesOfDay: number }> {
  const slots: Array<{ key: string; minutesOfDay: number }> = [];
  for (const expr of expressions) {
    const parts = expr.trim().split(/\s+/);
    if (parts.length < 2) continue;
    const min = Number(parts[0]);
    const hour = Number(parts[1]);
    if (Number.isInteger(min) && Number.isInteger(hour) && hour >= 0 && hour < 24 && min >= 0 && min < 60) {
      const key = `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
      slots.push({ key, minutesOfDay: hour * 60 + min });
    }
  }
  return slots;
}

async function tryAcquireCronLock(lockKey: number): Promise<boolean> {
  try {
    const rows = await query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1) AS locked', [lockKey]);
    return rows.length === 0 || Boolean(rows[0]?.locked);
  } catch {
    return true;
  }
}

async function releaseCronLock(lockKey: number): Promise<void> {
  await query('SELECT pg_advisory_unlock($1)', [lockKey]).catch(() => undefined);
}

/**
 * Stops scheduled cron tasks, catch-up intervals, Socket.IO, and WhatsApp browser locks cleanly.
 */
export async function stopWhatsAppAutomation(): Promise<void> {
  for (const task of scheduledTasks) task.stop();
  scheduledTasks = [];
  if (catchUpTimer) {
    clearInterval(catchUpTimer);
    catchUpTimer = null;
  }
  await shutdownWhatsAppClient().catch(() => undefined);
  if (ioInstance) {
    const activeIo = ioInstance;
    ioInstance = null;
    await new Promise<void>((resolve) => activeIo.close(() => resolve()));
  }
}

export function initWhatsAppAutomation(
  app: Express,
  server: http.Server,
  buildExecutiveMessage?: () => Promise<string>,
  onAfterScheduledBroadcast?: () => Promise<void>
) {
  const workerClientMode = isWorkerClientMode();
  const io = new SocketIOServer(server, {
    cors: {
      origin: (origin, callback) => callback(null, isTrustedOriginHeader(origin, undefined)),
      methods: ['GET', 'POST'],
      credentials: true,
    },
    allowRequest: (req, callback) => {
      void authenticateSocketRequest(req)
        .then((user) => {
          if (!user) {
            callback('Authentication required', false);
            return;
          }
          (req as any)._authUser = user;
          callback(null, true);
        })
        .catch(() => callback('Unauthorized', false));
    },
    path: '/socket.io',
  });
  ioInstance = io;

  if (!workerClientMode) {
    server.once('listening', () => {
      initializeWhatsAppClient(updateConnectionState);
      updateConnectionState(getWhatsAppSessionState());
    });
  }

  const diskSaved = readDiskWhatsAppConfig();
  if (diskSaved?.targetPhoneNumber) {
    const parsed = parseRecipientNumbers(diskSaved.targetPhoneNumber);
    if (parsed.length > 0) {
      targetPhoneNumber = parsed.join(',');
      setWhatsAppRecipients(parsed);
    }
  }
  if (diskSaved?.dailyMessageText) {
    dailyMessageText = String(diskSaved.dailyMessageText).trim();
  }

  void (async () => {
    try {
      const meta = await loadAppSettingWithMeta<{ targetPhoneNumber?: string; dailyMessageText?: string }>(
        'whatsapp_config',
        {},
        true,
      );
      const saved = meta.value;
      if (saved) {
        if (saved.targetPhoneNumber) {
          const parsed = parseRecipientNumbers(saved.targetPhoneNumber);
          if (parsed.length > 0) {
            targetPhoneNumber = parsed.join(',');
            setWhatsAppRecipients(parsed);
          }
        }
        if (saved.dailyMessageText) {
          dailyMessageText = String(saved.dailyMessageText).trim();
        }
      }
    } catch {
      // Fallback to env/disk
    }
  })();

  io.on('connection', (socket) => {
    const authUser = (socket.request as any)._authUser;
    const isAdmin = authUser?.role === 'ADMIN';
    if (isAdmin) {
      void socket.join('role:ADMIN');
      socket.emit('connection-error', connectionError || '');
      socket.emit('qr-code', currentQrCode);
    }
    socket.emit('status-update', connectionStatus);
  });

  async function sendBroadcast(triggerType = 'scheduled', slotIdToMark?: string) {
    const useCloudOrGateway = getWhatsAppStatus().provider !== 'whatsapp_web';
    if (!workerClientMode && !useCloudOrGateway && connectionStatus !== 'Ready') {
      console.log(`[WHATSAPP AUTOMATION] ${triggerType} broadcast skipped: WhatsApp client is not logged in (Status: ${connectionStatus}).`);
      return { success: false, message: `WhatsApp client is not logged in (${connectionStatus})` };
    }

    try {
      const recipients = parseRecipientNumbers(targetPhoneNumber);
      const message = buildExecutiveMessage
        ? await buildExecutiveMessage()
        : dailyMessageText;
      const result = workerClientMode
        ? (await callWhatsAppWorker('POST', '/internal/send', { type: 'briefing', message, recipients })).data
        : await sendWhatsAppMessage('briefing', message, recipients);
      if (slotIdToMark) {
        recordDispatchedSlot(slotIdToMark);
      }
      io.emit('broadcast-success', {
        timestamp: new Date().toISOString(),
        recipient: recipients.length ? recipients.map(maskPhoneNumber).join(', ') : 'configured recipients',
        type: triggerType,
      });
      if (onAfterScheduledBroadcast && (triggerType.startsWith('scheduled') || triggerType.startsWith('catchup'))) {
        void onAfterScheduledBroadcast().catch((err) => {
          console.warn('[WHATSAPP AUTOMATION] Per-TM auto-dispatch warning:', err instanceof Error ? err.message : err);
        });
      }
      return result;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[WHATSAPP AUTOMATION] Failed to send broadcast:', message);
      return { success: false, message };
    }
  }

  for (const task of scheduledTasks) task.stop();
  scheduledTasks = [];
  if (catchUpTimer) clearInterval(catchUpTimer);

  let catchUpInFlight = false;
  const cronExpressions = WHATSAPP_CRON_EXPRESSION
    .split(';')
    .map((expression) => expression.trim())
    .filter(Boolean);
  const parsedDailySlots = parseCronDailySlots(cronExpressions);

  async function checkMissedScheduledBroadcasts() {
    if (catchUpInFlight || parsedDailySlots.length === 0) return;
    if (getWhatsAppStatus().provider === 'whatsapp_web' && connectionStatus !== 'Ready') return;
    catchUpInFlight = true;
    const lockOk = await tryAcquireCronLock(78451202);
    if (!lockOk) {
      catchUpInFlight = false;
      return;
    }
    try {
      const { dateStr, minutesOfDay } = getCurrentIstDateAndMinutes();
      const dispatched = new Set(readDispatchedSlots());
      for (const slot of parsedDailySlots) {
        const slotId = `${dateStr}@${slot.key}`;
        const elapsedMinutes = minutesOfDay - slot.minutesOfDay;
        if (elapsedMinutes >= 2 && elapsedMinutes <= 180 && !dispatched.has(slotId)) {
          console.log(`[WHATSAPP CATCH-UP] Missed scheduled slot ${slotId} detected (online now); dispatching catch-up broadcast...`);
          await sendBroadcast(`catchup-${slot.key}`, slotId);
        }
      }
    } finally {
      await releaseCronLock(78451202);
      catchUpInFlight = false;
    }
  }

  if (CRON_ENABLED && !workerClientMode && cronExpressions.length > 0 && !cronExpressions.some((e) => !cron.validate(e))) {
    scheduledTasks = cronExpressions.map((expression) => cron.schedule(expression, async () => {
      const { dateStr, minutesOfDay } = getCurrentIstDateAndMinutes();
      const matchedSlot = parsedDailySlots.find((s) => Math.abs(s.minutesOfDay - minutesOfDay) <= 2);
      const slotId = matchedSlot ? `${dateStr}@${matchedSlot.key}` : undefined;
      if (slotId && readDispatchedSlots().includes(slotId)) {
        return;
      }
      const lockOk = await tryAcquireCronLock(78451202);
      if (!lockOk) return;
      try {
        const timeLabel = new Date().toLocaleTimeString('en-IN', {
          hour: 'numeric',
          minute: '2-digit',
          timeZone: APP_TIMEZONE,
        });
        console.log(`[WHATSAPP CRON] Running automated daily broadcast at ${timeLabel}...`);
        await sendBroadcast(`scheduled-${timeLabel}`, slotId);
      } finally {
        await releaseCronLock(78451202);
      }
    }, { timezone: APP_TIMEZONE }));

    catchUpTimer = setInterval(() => {
      void checkMissedScheduledBroadcasts();
    }, 90_000);
    catchUpTimer.unref?.();
    const bootCatchUp = setTimeout(() => {
      void checkMissedScheduledBroadcasts();
    }, 25_000);
    bootCatchUp.unref?.();
  }

  app.get('/api/whatsapp/config', requireAuth, requireRole(['ADMIN']), async (_req: Request, res: Response) => {
    if (workerClientMode) {
      try {
        const workerRes = await callWhatsAppWorker('GET', '/internal/config');
        res.status(workerRes.status).json(workerRes.data);
        return;
      } catch (err: any) {
        res.status(503).json({ error: `WhatsApp worker unavailable: ${err?.message || err}` });
        return;
      }
    }
    let previewMessage = dailyMessageText;
    if (buildExecutiveMessage) {
      try {
        previewMessage = await buildExecutiveMessage();
      } catch {
        // Fallback to template
      }
    }
    const waHealth = getWhatsAppStatus();
    res.json({
      targetPhoneNumber,
      dailyMessageText: previewMessage,
      connectionStatus,
      qrCodeData: currentQrCode,
      connectionError,
      scheduledTime: WHATSAPP_SCHEDULE_LABEL,
      socketState: waHealth.socketState,
      socketHealthy: waHealth.socketHealthy,
      lastSocketHealthyAt: waHealth.lastSocketHealthyAt,
      lastSentAt: waHealth.lastSentAt,
      hasSavedSession: hasSavedSessionOnDisk(),
    });
  });

  app.post('/api/whatsapp/config', requireAuth, requireRole(['ADMIN']), requireCsrf, async (req: Request, res: Response) => {
    const authUser = (req as any).authUser;
    const { number, message } = req.body || {};
    const recipients = parseRecipientNumbers(typeof number === 'string' ? number : '');
    if (recipients.length === 0) {
      res.status(400).json({ success: false, error: 'Add at least one valid WhatsApp recipient number.' });
      return;
    }
    targetPhoneNumber = recipients.join(',');
    setWhatsAppRecipients(recipients);
    if (message) dailyMessageText = String(message).trim();
    writeDiskWhatsAppConfig({ targetPhoneNumber, dailyMessageText }, authUser?.username || 'admin');
    recordAuditLog({
      userId: authUser?.id,
      username: authUser?.username,
      userRole: authUser?.role,
      action: 'WHATSAPP_CONFIG_UPDATED',
      targetType: 'settings',
      targetId: 'whatsapp_config',
      ipAddress: req.ip || req.socket.remoteAddress || null,
      details: { recipientCount: recipients.length },
    });

    if (workerClientMode) {
      await callWhatsAppWorker('POST', '/internal/config', { number: targetPhoneNumber, message: dailyMessageText }).catch(() => undefined);
    }

    res.json({
      success: true,
      message: 'Configuration saved and synced.',
      config: { targetPhoneNumber, dailyMessageText, connectionStatus },
    });
  });

  app.post('/api/whatsapp/broadcast-now', requireAuth, requireRole(['ADMIN', 'EXECUTIVE']), requireCsrf, async (req: Request, res: Response) => {
    const authUser = (req as any).authUser;
    const outcome = await sendBroadcast('manual-trigger');
    recordAuditLog({
      userId: authUser?.id,
      username: authUser?.username,
      userRole: authUser?.role,
      action: 'WHATSAPP_BROADCAST_SENT',
      targetType: 'whatsapp',
      ipAddress: req.ip || req.socket.remoteAddress || null,
      details: { success: outcome.success },
    });
    res.status(outcome.success ? 200 : 400).json(outcome);
  });

  app.post('/api/whatsapp/send-message', requireAuth, requireRole(['ADMIN', 'EXECUTIVE']), requireCsrf, async (req: Request, res: Response) => {
    const authUser = (req as any).authUser;
    const { to, message } = req.body || {};
    const textToSend = String(message || dailyMessageText).trim();
    if (!textToSend) {
      res.status(400).json({ success: false, error: 'Message text cannot be empty.' });
      return;
    }
    const recipients = to
      ? parseRecipientNumbers(String(to))
      : parseRecipientNumbers(targetPhoneNumber);
    if (to && recipients.length === 0) {
      res.status(400).json({ success: false, error: 'Enter at least one valid WhatsApp recipient number.' });
      return;
    }
    try {
      const result = workerClientMode
        ? (await callWhatsAppWorker('POST', '/internal/send', { type: 'briefing', message: textToSend, recipients })).data
        : await sendWhatsAppMessage('briefing', textToSend, recipients);
      io.emit('broadcast-success', {
        timestamp: new Date().toISOString(),
        recipient: recipients.map(maskPhoneNumber).join(', ') || 'configured recipients',
        type: 'manual-dispatch',
      });
      recordAuditLog({
        userId: authUser?.id,
        username: authUser?.username,
        userRole: authUser?.role,
        action: 'WHATSAPP_MESSAGE_SENT',
        targetType: 'whatsapp',
        ipAddress: req.ip || req.socket.remoteAddress || null,
        details: { recipientCount: result.recipientCount },
      });
      res.json({ success: true, message: result.message, recipientCount: result.recipientCount });
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ success: false, error: errMsg });
    }
  });

  app.post('/api/whatsapp/pair', requireAuth, requireRole(['ADMIN']), requireCsrf, async (_req: Request, res: Response) => {
    if (workerClientMode) {
      const workerRes = await callWhatsAppWorker('POST', '/internal/pair');
      res.status(workerRes.status).json(workerRes.data);
      return;
    }
    try {
      const current = getWhatsAppSessionState();
      if (current.connectionStatus === 'Connection error' || current.connectionStatus === 'Disconnected') {
        await refreshWhatsAppClient(false);
      } else {
        initializeWhatsAppClient(updateConnectionState);
      }
      const state = getWhatsAppSessionState();
      res.json({ success: true, qr: state.qrCodeData, ...state });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ success: false, error: message });
    }
  });

  app.post('/api/whatsapp/refresh-qr', requireAuth, requireRole(['ADMIN']), requireCsrf, async (_req: Request, res: Response) => {
    if (workerClientMode) {
      const workerRes = await callWhatsAppWorker('POST', '/internal/refresh-qr');
      res.status(workerRes.status).json(workerRes.data);
      return;
    }
    try {
      if (!isWhatsAppPairingInProgress()) {
        await refreshWhatsAppClient(false);
      }
      const state = getWhatsAppSessionState();
      res.json({ success: true, qr: state.qrCodeData, ...state });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[WHATSAPP AUTOMATION] Failed to restart WhatsApp Web:', message);
      res.status(500).json({ success: false, error: message });
    }
  });

  app.post('/api/whatsapp/new-qr', requireAuth, requireRole(['ADMIN']), requireCsrf, async (_req: Request, res: Response) => {
    if (workerClientMode) {
      const workerRes = await callWhatsAppWorker('POST', '/internal/new-qr');
      res.status(workerRes.status).json(workerRes.data);
      return;
    }
    try {
      await refreshWhatsAppClient(true);
      const state = getWhatsAppSessionState();
      res.json({ success: true, qr: state.qrCodeData, ...state });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[WHATSAPP AUTOMATION] Failed to generate a fresh WhatsApp QR:', message);
      res.status(500).json({ success: false, error: message });
    }
  });

  app.post('/api/whatsapp/disconnect', requireAuth, requireRole(['ADMIN']), requireCsrf, async (req: Request, res: Response) => {
    const authUser = (req as any).authUser;
    recordAuditLog({
      userId: authUser?.id,
      username: authUser?.username,
      userRole: authUser?.role,
      action: 'WHATSAPP_DISCONNECTED',
      targetType: 'whatsapp',
      ipAddress: req.ip || req.socket.remoteAddress || null,
    });
    if (workerClientMode) {
      const workerRes = await callWhatsAppWorker('POST', '/internal/disconnect');
      res.status(workerRes.status).json(workerRes.data);
      return;
    }
    try {
      await refreshWhatsAppClient(true);
      const state = getWhatsAppSessionState();
      res.json({ success: true, status: state.connectionStatus, qr: state.qrCodeData, ...state });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[WHATSAPP AUTOMATION] Failed to unlink WhatsApp Web:', message);
      res.status(500).json({ success: false, error: message });
    }
  });

  console.log(`[WHATSAPP AUTOMATION] Initialized (mode=${workerClientMode ? 'worker-client' : 'combined'}, schedule=${scheduledTasks.length ? WHATSAPP_SCHEDULE_LABEL : 'disabled'}).`);
}

export function updateAutomationMessage(newText: string) {
  dailyMessageText = newText;
}

export function getAutomationStatus() {
  return {
    connectionStatus,
    targetPhoneNumber,
    currentQrCode,
  };
}
