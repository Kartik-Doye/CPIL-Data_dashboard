import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { closeDbPools, query } from './src/engine/db.js';
import { flushPendingSettingsWrites } from './src/engine/runtimeSettingsStore.js';
import {
  buildExecutiveWhatsAppMessage,
  getWhatsAppAuditLog,
  getWhatsAppSessionState,
  getWhatsAppStatus,
  initializeWhatsAppClient,
  isWhatsAppPairingInProgress,
  loadWhatsAppDispatchLogsFromDb,
  parseRecipientNumbers,
  refreshWhatsAppClient,
  sendWhatsAppMessage,
  setWhatsAppInboundHandler,
  setWhatsAppRecipients,
  shutdownWhatsAppClient,
  hasSavedSessionOnDisk,
} from './src/engine/whatsappService.js';
import { handleInboundWhatsAppMessage } from './src/engine/whatsappInbound.js';
import { getWorkerBaseUrl, verifyWorkerSignature } from './src/engine/whatsappWorkerBridge.js';
import { WHATSAPP_DAILY_MESSAGE, WHATSAPP_SCHEDULE_LABEL } from './src/engine/config.js';
import { logError, logInfo } from './src/engine/logger.js';
import { resolveProjectRoot } from './src/engine/projectRoot.js';

const PROJECT_ROOT = resolveProjectRoot(import.meta.url);

async function startWhatsAppWorker() {
  const workerUrl = new URL(getWorkerBaseUrl());
  const workerPort = Number(workerUrl.port || 5051);
  const app = express();
  const server = http.createServer(app);

  app.disable('x-powered-by');
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as any).rawWorkerBody = buf.toString('utf-8');
      },
    }),
  );

  app.get('/health', (_req, res) => {
    const status = getWhatsAppStatus();
    res.json({
      status: 'ok',
      mode: 'whatsapp-worker',
      pid: process.pid,
      whatsappConnected: status.connected,
      provider: status.provider,
    });
  });

  app.use('/internal', (req, res, next) => {
    const raw = (req as any).rawWorkerBody || '';
    const ts = req.get('x-worker-timestamp');
    const sig = req.get('x-worker-signature');
    if (!verifyWorkerSignature(raw, ts, sig)) {
      res.status(403).json({ error: 'Invalid worker HMAC signature.' });
      return;
    }
    next();
  });

  setWhatsAppInboundHandler((input) => handleInboundWhatsAppMessage(input));

  let targetPhoneNumber = parseRecipientNumbers().join(',');
  let dailyMessageText = WHATSAPP_DAILY_MESSAGE;

  try {
    const rows = await query<{ value: { targetPhoneNumber?: string; dailyMessageText?: string } }>(
      "SELECT value FROM public.settings WHERE key = 'whatsapp_config' LIMIT 1",
    );
    const saved = rows[0]?.value;
    if (saved?.targetPhoneNumber) {
      const parsed = parseRecipientNumbers(saved.targetPhoneNumber);
      if (parsed.length > 0) {
        targetPhoneNumber = parsed.join(',');
        setWhatsAppRecipients(parsed);
      }
    }
    if (saved?.dailyMessageText) {
      dailyMessageText = String(saved.dailyMessageText).trim();
    }
  } catch {
    // Fallback to env defaults
  }

  app.get('/internal/status', (_req, res) => {
    res.json(getWhatsAppStatus());
  });

  app.get('/internal/logs', async (_req, res) => {
    const logs = await loadWhatsAppDispatchLogsFromDb(25);
    res.json({ logs: logs.length ? logs : getWhatsAppAuditLog() });
  });

  app.get('/internal/config', (_req, res) => {
    const st = getWhatsAppSessionState();
    const waHealth = getWhatsAppStatus();
    res.json({
      targetPhoneNumber,
      dailyMessageText,
      connectionStatus: st.connectionStatus,
      qrCodeData: st.qrCodeData,
      connectionError: st.connectionError,
      scheduledTime: WHATSAPP_SCHEDULE_LABEL,
      socketState: waHealth.socketState,
      socketHealthy: waHealth.socketHealthy,
      lastSocketHealthyAt: waHealth.lastSocketHealthyAt,
      lastSentAt: waHealth.lastSentAt,
      hasSavedSession: hasSavedSessionOnDisk(),
    });
  });

  app.post('/internal/config', (req, res) => {
    const { number, message } = req.body || {};
    const recipients = parseRecipientNumbers(typeof number === 'string' ? number : '');
    if (recipients.length === 0) {
      res.status(400).json({ success: false, error: 'Add at least one valid WhatsApp recipient number.' });
      return;
    }
    targetPhoneNumber = recipients.join(',');
    setWhatsAppRecipients(recipients);
    if (message) dailyMessageText = String(message).trim();
    res.json({
      success: true,
      targetPhoneNumber,
      dailyMessageText,
      connectionStatus: getWhatsAppSessionState().connectionStatus,
    });
  });

  app.post('/internal/send', async (req, res) => {
    try {
      const { type, message, recipients } = req.body || {};
      const result = await sendWhatsAppMessage(
        type || 'briefing',
        String(message || ''),
        Array.isArray(recipients) && recipients.length > 0 ? recipients : undefined,
      );
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || String(err) });
    }
  });

  app.post('/internal/pair', async (_req, res) => {
    try {
      const current = getWhatsAppSessionState();
      if (current.connectionStatus === 'Connection error' || current.connectionStatus === 'Disconnected') {
        await refreshWhatsAppClient(false);
      } else {
        initializeWhatsAppClient();
      }
      const state = getWhatsAppSessionState();
      res.json({ success: true, qr: state.qrCodeData, ...state });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || String(err) });
    }
  });

  app.post('/internal/refresh-qr', async (_req, res) => {
    try {
      if (!isWhatsAppPairingInProgress()) {
        await refreshWhatsAppClient(false);
      }
      const state = getWhatsAppSessionState();
      res.json({ success: true, qr: state.qrCodeData, ...state });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || String(err) });
    }
  });

  app.post('/internal/new-qr', async (_req, res) => {
    try {
      await refreshWhatsAppClient(true);
      const state = getWhatsAppSessionState();
      res.json({ success: true, qr: state.qrCodeData, ...state });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || String(err) });
    }
  });

  app.post('/internal/disconnect', async (_req, res) => {
    try {
      await refreshWhatsAppClient(true);
      const state = getWhatsAppSessionState();
      res.json({ success: true, status: state.connectionStatus, qr: state.qrCodeData, ...state });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || String(err) });
    }
  });

  server.listen(workerPort, '127.0.0.1', () => {
    logInfo('whatsapp_worker_started', {
      port: workerPort,
      pid: process.pid,
      distIndexExists: fs.existsSync(path.join(PROJECT_ROOT, 'dist')),
    });
    initializeWhatsAppClient();
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logInfo('whatsapp_worker_shutdown', { signal });
    await shutdownWhatsAppClient().catch(() => undefined);
    await flushPendingSettingsWrites().catch(() => undefined);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeDbPools().catch(() => undefined);
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('uncaughtException', (err) => {
    logError('whatsapp_worker_uncaught_exception', { error: err?.stack || err?.message });
  });
  process.on('unhandledRejection', (reason: any) => {
    logError('whatsapp_worker_unhandled_rejection', { error: reason?.stack || String(reason) });
  });
}

void startWhatsAppWorker();
