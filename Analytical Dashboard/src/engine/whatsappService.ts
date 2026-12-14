import crypto from 'node:crypto';
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'node:child_process';
import whatsappWeb from 'whatsapp-web.js';
import type { ExecutiveTelemetry, StationRecord, WhatsAppInboundResult } from '../types.js';
import { atomicWriteFile } from './asyncFileStore.js';
import { isLoaderConfigured, query, queryLoader } from './db.js';
import {
  WHATSAPP_API_TOKEN,
  WHATSAPP_API_URL,
  WHATSAPP_AUTH_DIRECTORY,
  WHATSAPP_CHROME_EXECUTABLE_PATH,
  WHATSAPP_CLOUD_ACCESS_TOKEN,
  WHATSAPP_CLOUD_API_VERSION,
  WHATSAPP_CLOUD_APP_SECRET,
  WHATSAPP_CLOUD_PHONE_NUMBER_ID,
  WHATSAPP_ENABLED,
  WHATSAPP_RECIPIENT_NUMBERS,
} from './config.js';
import { handleInboundWhatsAppMessage } from './whatsappInbound.js';
import { resolveProjectRoot } from './projectRoot.js';

const { Client, LocalAuth } = whatsappWeb;
const PROJECT_ROOT = resolveProjectRoot(import.meta.url);

export interface WhatsAppLogEntry {
  id: string;
  timestamp: string;
  type: 'briefing' | 'dispatch' | 'test';
  recipientCount: number;
  recipients: string[];
  status: 'sent' | 'failed';
  summary: string;
  error?: string;
}

export interface WhatsAppServiceStatus {
  enabled: boolean;
  connected: boolean;
  status: 'ready' | 'pairing_required' | 'disabled';
  provider: 'meta_cloud_api' | 'direct_gateway' | 'whatsapp_web';
  recipientCount: number;
  recipientsMasked: string[];
  qrCodeDataUrl?: string;
  lastSentAt?: string;
  socketState?: string;
  socketHealthy?: boolean;
  lastSocketHealthyAt?: string;
}

export function isMetaCloudApiConfigured(): boolean {
  return Boolean(
    (process.env.WHATSAPP_CLOUD_PHONE_NUMBER_ID || WHATSAPP_CLOUD_PHONE_NUMBER_ID)?.trim() &&
      (process.env.WHATSAPP_CLOUD_ACCESS_TOKEN || WHATSAPP_CLOUD_ACCESS_TOKEN)?.trim(),
  );
}

export interface WhatsAppSessionState {
  connectionStatus: 'Disconnected' | 'Connecting (Scan QR)' | 'Connecting (Restoring session)' | 'Linking (Finish on phone)' | 'Ready' | 'Connection error';
  qrCodeData: string;
  connectionError?: string;
}

const dispatchLogs: WhatsAppLogEntry[] = [];
let lastSentTimestamp = 0;
let whatsappClient: InstanceType<typeof Client> | null = null;
let whatsappClientReady = false;
let initializingClient = false;
let initializationTask: Promise<void> | null = null;
let clientRefreshTask: Promise<void> | null = null;
let sessionState: WhatsAppSessionState = {
  connectionStatus: 'Disconnected',
  qrCodeData: '',
};
let sessionStateListener: ((state: WhatsAppSessionState) => void) | null = null;
let activeRecipientNumbers = WHATSAPP_RECIPIENT_NUMBERS;
let autoReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let keepAliveInterval: ReturnType<typeof setInterval> | null = null;
let readyPollInterval: ReturnType<typeof setInterval> | null = null;
let shutdownHooksRegistered = false;
const protectedPages = new WeakSet<object>();

export type WhatsAppInboundHandler = (input: {
  fromPhone: string;
  body: string;
  now?: Date;
}) => Promise<WhatsAppInboundResult>;

let activeInboundHandler: WhatsAppInboundHandler = (input) =>
  handleInboundWhatsAppMessage(input);

export function setWhatsAppInboundHandler(handler?: WhatsAppInboundHandler | null): void {
  activeInboundHandler = handler ?? ((input) => handleInboundWhatsAppMessage(input));
}

export function extractInboundSenderPhone(
  fromRaw: string,
  resolvedPn?: string | null,
  contactNumber?: string | null,
): string {
  const trimmed = String(fromRaw || '').trim();
  if (!trimmed) return '';
  if (/@g\.us$/i.test(trimmed) || /^status@broadcast$/i.test(trimmed) || /@broadcast$/i.test(trimmed)) {
    return '';
  }
  if (/@lid$/i.test(trimmed)) {
    const pn = String(resolvedPn || '').trim();
    if (pn && !/@(?:lid|g\.us|broadcast)$/i.test(pn)) {
      return pn;
    }
    const number = String(contactNumber || '').trim();
    if (number && !/@(?:lid|g\.us|broadcast)$/i.test(number)) {
      return number;
    }
    return '';
  }
  return trimmed;
}

export interface WhatsAppInboundMessageLike {
  from?: string;
  body?: string;
  fromMe?: boolean;
  isStatus?: boolean;
  broadcast?: boolean;
  getContact?: () => Promise<{ number?: string; id?: { _serialized?: string } } | null | undefined>;
}

export interface WhatsAppInboundClientLike {
  getContactLidAndPhone?: (userIds: string[]) => Promise<Array<{ lid?: string; pn?: string }>>;
  sendMessage: (chatId: string, content: string, options?: Record<string, unknown>) => Promise<unknown>;
}

export async function processWhatsAppInboundEvent(
  msg: WhatsAppInboundMessageLike | null | undefined,
  client: WhatsAppInboundClientLike,
  handler: WhatsAppInboundHandler = activeInboundHandler,
): Promise<WhatsAppInboundResult | null> {
  if (!msg || msg.fromMe || msg.isStatus || msg.broadcast) {
    return null;
  }

  const fromRaw = String(msg.from || '').trim();
  const body = String(msg.body || '').trim();
  if (
    !fromRaw ||
    !body ||
    /@g\.us$/i.test(fromRaw) ||
    /^status@broadcast$/i.test(fromRaw) ||
    /@broadcast$/i.test(fromRaw)
  ) {
    return null;
  }

  let resolvedPn: string | null = null;
  let contactNumber: string | null = null;
  if (/@lid$/i.test(fromRaw)) {
    if (typeof client.getContactLidAndPhone === 'function') {
      try {
        const mappings = await client.getContactLidAndPhone([fromRaw]);
        const match = Array.isArray(mappings)
          ? mappings.find((m) => !m?.lid || m.lid === fromRaw) ?? mappings[0]
          : undefined;
        if (match?.pn) {
          resolvedPn = String(match.pn);
        }
      } catch {
        // Fall through to msg.getContact()
      }
    }
    if (!resolvedPn && typeof msg.getContact === 'function') {
      try {
        const contact = await msg.getContact();
        if (contact?.number) {
          contactNumber = String(contact.number);
        } else if (contact?.id?._serialized && !/@lid$/i.test(contact.id._serialized)) {
          contactNumber = String(contact.id._serialized);
        }
      } catch {
        // Ignore contact lookup failure
      }
    }
  }

  const senderPhone = extractInboundSenderPhone(fromRaw, resolvedPn, contactNumber);
  if (!senderPhone) {
    return null;
  }

  let result: WhatsAppInboundResult;
  try {
    result = await handler({ fromPhone: senderPhone, body, now: new Date() });
  } catch (error) {
    console.warn(
      `[WHATSAPP INBOUND] Failed to process inbound message from ${maskPhoneNumber(senderPhone)}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }

  if (result?.replySent) {
    try {
      await withTimeout(
        client.sendMessage(fromRaw, result.replySent, {
          sendSeen: false,
          waitUntilMsgSent: true,
        }),
        35_000,
        'WhatsApp inbound reply',
      );
    } catch (error) {
      console.warn(
        `[WHATSAPP INBOUND] Failed to send reply to ${maskPhoneNumber(senderPhone)}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return result;
}

function clearKeepAliveTimers() {
  if (autoReconnectTimer) {
    clearTimeout(autoReconnectTimer);
    autoReconnectTimer = null;
  }
  if (sessionRecoveryTimer) {
    clearTimeout(sessionRecoveryTimer);
    sessionRecoveryTimer = null;
  }
  if (keepAliveInterval) {
    clearInterval(keepAliveInterval);
    keepAliveInterval = null;
  }
  if (readyPollInterval) {
    clearInterval(readyPollInterval);
    readyPollInterval = null;
  }
}

let sessionRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
let lastSessionRecoveryAt = 0;

// After the QR is scanned, WhatsApp performs an end-to-end handshake and initial history
// sync with the phone. Restarting or re-injecting the browser during this window makes the
// phone show "Logging in..." forever and the device never appears under Linked Devices.
const PAIRING_GRACE_MS = 3 * 60_000;
let pairingStartedAt = 0;

function markPairingStarted() {
  if (autoReconnectTimer) {
    clearTimeout(autoReconnectTimer);
    autoReconnectTimer = null;
  }
  if (sessionRecoveryTimer) {
    clearTimeout(sessionRecoveryTimer);
    sessionRecoveryTimer = null;
  }
  if (!pairingStartedAt) {
    pairingStartedAt = Date.now();
    console.info('[WHATSAPP] QR scanned; waiting for the phone to finish linking (do not close the browser or refresh QR)...');
  }
  if (!whatsappClientReady) {
    updateSessionState({ connectionStatus: 'Linking (Finish on phone)', qrCodeData: '' });
  }
}

export function clearPairing() {
  pairingStartedAt = 0;
}

export function isWhatsAppPairingInProgress(): boolean {
  return pairingStartedAt > 0 && Date.now() - pairingStartedAt < PAIRING_GRACE_MS;
}

/**
 * Restart the browser client after a logout or a stuck page.
 * When resetProfile is true (e.g. phone unlinked the device), clears the revoked session
 * so a fresh QR code is generated immediately.
 */
function scheduleSessionRecovery(reason: string, delayMs = 4000, resetProfile = false) {
  if (!WHATSAPP_ENABLED || sessionRecoveryTimer) return;
  if (isWhatsAppPairingInProgress() && !resetProfile) {
    console.info(`[WHATSAPP] Ignoring recovery trigger (${reason}) while the phone is still linking.`);
    return;
  }
  const sinceLast = Date.now() - lastSessionRecoveryAt;
  const effectiveDelay = resetProfile ? delayMs : (sinceLast < 60_000 ? Math.max(delayMs, 60_000 - sinceLast) : delayMs);
  console.warn(`[WHATSAPP] Scheduling browser session recovery (${reason}, resetProfile=${resetProfile}) in ${Math.round(effectiveDelay / 1000)}s...`);
  sessionRecoveryTimer = setTimeout(() => {
    sessionRecoveryTimer = null;
    lastSessionRecoveryAt = Date.now();
    void refreshWhatsAppClient(resetProfile).catch((error: unknown) => {
      console.error(`[WHATSAPP] Session recovery failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }, effectiveDelay);
}

function startReadyStateDetection(client: InstanceType<typeof Client>) {
  if (readyPollInterval) clearInterval(readyPollInterval);
  let readyConfirmedTicks = 0;
  readyPollInterval = setInterval(async () => {
    if (whatsappClient !== client) {
      if (readyPollInterval) clearInterval(readyPollInterval);
      readyPollInterval = null;
      return;
    }
    if (whatsappClientReady) {
      if (readyPollInterval) clearInterval(readyPollInterval);
      readyPollInterval = null;
      return;
    }
    const page = Reflect.get(client, 'pupPage') as { evaluate?: (fn: () => unknown) => Promise<unknown> } | null;
    if (!page || typeof page.evaluate !== 'function') return;
    try {
      const check = (await page.evaluate(() => {
        const w = window as unknown as Record<string, any>;
        if (typeof w.require !== 'function') return { linked: false, synced: false, wwebReady: false };
        let socketState = '';
        let hasSynced = false;
        let hasWid = false;
        try {
          const sock = w.require('WAWebSocketModel')?.Socket;
          socketState = String(sock?.state || '');
          hasSynced = Boolean(sock?.hasSynced);
        } catch {}
        if (!socketState) {
          try {
            const bus = w.require('WAWebBackendEventBus')?.BackendEventBus;
            socketState = String(bus?.socketState || '');
            hasSynced = hasSynced || Boolean(bus?.isMainStreamReadyMd);
          } catch {}
        }
        try {
          const prefs = w.require('WAWebUserPrefsMeUser');
          hasWid = Boolean(prefs?.getMaybeMePnUser?.() || prefs?.getMaybeMeLidUser?.());
        } catch {}
        const wwebReady = typeof w.WWebJS !== 'undefined';
        const linked = hasWid && (socketState === 'CONNECTED' || hasSynced);
        if (linked && typeof w.onAppStateHasSyncedEvent === 'function' && !wwebReady && !w.__goGasSyncTriggered) {
          w.__goGasSyncTriggered = true;
          void w.onAppStateHasSyncedEvent();
        }
        return { linked, synced: hasSynced, wwebReady, socketState };
      })) as { linked?: boolean; synced?: boolean; wwebReady?: boolean; socketState?: string } | null;

      if (check?.linked && !check?.wwebReady && !whatsappClientReady) {
        // If page is already authenticated & synced on disk restore, ensure Client.inject() runs
        readyConfirmedTicks++;
        if (readyConfirmedTicks === 3) {
          const injectFn = Reflect.get(client, 'inject');
          if (typeof injectFn === 'function') {
            void Promise.resolve(Reflect.apply(injectFn, client, [])).catch(() => {});
          }
        }
      } else if (check?.linked && check?.wwebReady && !whatsappClientReady) {
        readyConfirmedTicks++;
        // Allow Client.js one cycle (~2s) to emit Events.READY naturally after LoadUtils finishes
        if (readyConfirmedTicks >= 2 && !whatsappClientReady) {
          clearPairing();
          whatsappClientReady = true;
          initializingClient = false;
          updateSessionState({ connectionStatus: 'Ready', qrCodeData: '' });
          startSessionKeepAlive(client);
          console.log('[WHATSAPP] Detected active linked WhatsApp Web session via live page probe; status promoted to Ready.');
          if (readyPollInterval) clearInterval(readyPollInterval);
          readyPollInterval = null;
        }
      } else {
        readyConfirmedTicks = 0;
      }
    } catch {
      // Ignore evaluation errors while page is navigating
    }
  }, 2000);
}

function scheduleAutoReconnect(reason: string, delayMs = 8000) {
  if (!WHATSAPP_ENABLED || autoReconnectTimer || initializingClient || whatsappClientReady || isWhatsAppPairingInProgress()) return;
  console.info(`[WHATSAPP] Scheduling automatic session reconnection (${reason}) in ${Math.round(delayMs / 1000)}s using saved LocalAuth profile...`);
  autoReconnectTimer = setTimeout(() => {
    autoReconnectTimer = null;
    if (isWhatsAppPairingInProgress()) {
      console.info('[WHATSAPP] Pairing is still in progress; skipping auto-reconnect.');
      return;
    }
    if (!whatsappClient && !initializingClient) {
      initializeWhatsAppClient();
    }
  }, delayMs);
}

async function sendActivePresenceHeartbeat(client: InstanceType<typeof Client>): Promise<string> {
  const page = Reflect.get(client, 'pupPage') as {
    isClosed?: () => boolean;
    evaluate?: (fn: () => unknown) => Promise<unknown>;
  } | null;
  if (!page || page.isClosed?.() || typeof page.evaluate !== 'function') {
    return 'CLOSED_PAGE';
  }
  return String(
    (await page.evaluate(() => {
      const w = window as unknown as Record<string, any>;
      try {
        Object.defineProperty(document, 'hidden', { get: () => false, configurable: true });
        Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
        document.hasFocus = () => true;
      } catch {}

      let socketState = '';
      try {
        const sock = w.require?.('WAWebSocketModel')?.Socket;
        socketState = String(sock?.state || '');
        if (socketState === 'TIMEOUT' || socketState === 'CLOSED') {
          if (typeof sock?.poke === 'function') sock.poke();
          else if (typeof sock?.launch === 'function') sock.launch();
        }
      } catch {}

      if (!socketState) {
        try {
          const s = w.require?.('WAWebBackendEventBus')?.BackendEventBus?.socketState;
          if (s) socketState = String(s);
        } catch {}
      }

      if (!socketState || socketState === 'CONNECTED') {
        try {
          w.require?.('WAWebStreamModel')?.Stream?.markAvailable?.();
        } catch {}
        try {
          w.require?.('WAWebPresenceChatAction')?.sendPresenceAvailable?.();
        } catch {}
      }
      return socketState;
    })) || ''
  );
}

const UNLINKED_SOCKET_STATES = ['UNPAIRED', 'UNPAIRED_IDLE', 'CONFLICT', 'DEPRECATED_VERSION', 'TOS_BLOCK', 'SMB_TOS_BLOCK'];
// States where the page is alive but the WhatsApp socket is not actually talking to the server.
const STALLED_SOCKET_STATES = ['TIMEOUT', 'CLOSED', 'OPENING', 'PAIRING', 'DISCONNECTED', 'RESUMING'];

export function classifySocketState(state: string): 'healthy' | 'stalled' | 'unlinked' {
  const s = String(state || '').toUpperCase();
  if (UNLINKED_SOCKET_STATES.includes(s)) return 'unlinked';
  if (STALLED_SOCKET_STATES.includes(s)) return 'stalled';
  return 'healthy';
}

let lastSocketState = '';
let lastSocketHealthyAt = 0;

/** Wait (poking the socket) until WhatsApp reports CONNECTED, or give up after timeoutMs. */
async function waitForConnectedSocket(client: InstanceType<typeof Client>, timeoutMs = 20_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let state = '';
  while (Date.now() < deadline) {
    state = await sendActivePresenceHeartbeat(client).catch(() => '');
    lastSocketState = state;
    if (classifySocketState(state) === 'healthy' && state !== 'CLOSED') {
      lastSocketHealthyAt = Date.now();
      return state || 'CONNECTED';
    }
    if (state === 'CLOSED_PAGE') break;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return state;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

function startSessionKeepAlive(client: InstanceType<typeof Client>) {
  if (keepAliveInterval) clearInterval(keepAliveInterval);
  let consecutiveBadStates = 0;
  let consecutiveStalledStates = 0;
  lastSocketHealthyAt = Date.now();
  // Send an immediate presence heartbeat as soon as session becomes Ready
  void sendActivePresenceHeartbeat(client).catch(() => {});

  keepAliveInterval = setInterval(async () => {
    if (whatsappClient !== client || !whatsappClientReady || isWhatsAppPairingInProgress()) return;
    try {
      const page = Reflect.get(client, 'pupPage') as { isClosed?: () => boolean } | null;
      if (page?.isClosed?.()) {
        console.warn('[WHATSAPP] Keep-alive detected closed browser page; reconnecting with saved session...');
        await refreshWhatsAppClient(false);
        return;
      }
      const state = await sendActivePresenceHeartbeat(client);
      lastSocketState = state;
      const health = classifySocketState(state);
      consecutiveBadStates = health === 'unlinked' ? consecutiveBadStates + 1 : 0;
      consecutiveStalledStates = health === 'stalled' ? consecutiveStalledStates + 1 : 0;
      if (health === 'healthy') lastSocketHealthyAt = Date.now();

      if (consecutiveBadStates >= 3) {
        consecutiveBadStates = 0;
        console.warn(`[WHATSAPP] Keep-alive detected persistent unlinked socket state "${state}"; restarting session...`);
        await refreshWhatsAppClient(false);
        return;
      }
      // Socket stuck in TIMEOUT/CLOSED/OPENING for ~2+ minutes: the phone shows an old "last active"
      // time and messages queue forever. Restart the browser with the saved session (no QR needed).
      if (consecutiveStalledStates >= 3) {
        consecutiveStalledStates = 0;
        console.warn(`[WHATSAPP] Keep-alive: socket stuck in "${state}" for over 2 minutes; restarting browser with saved session...`);
        await refreshWhatsAppClient(false);
      }
    } catch {
      // Ignore transient page evaluation hiccups during navigation
    }
  }, 45_000);
}

function registerGracefulShutdownHooks() {
  if (shutdownHooksRegistered) return;
  shutdownHooksRegistered = true;
  const gracefulClose = () => {
    void shutdownWhatsAppClient();
  };
  process.once('SIGINT', gracefulClose);
  process.once('SIGTERM', gracefulClose);
  process.once('beforeExit', gracefulClose);
}

export async function shutdownWhatsAppClient(): Promise<void> {
  clearKeepAliveTimers();
  clearPairing();
  const active = whatsappClient;
  whatsappClient = null;
  whatsappClientReady = false;
  initializingClient = false;
  if (active) {
    await destroyClientAndReleaseLocks(active);
  }
  const baseDataPath = resolveProjectPath(WHATSAPP_AUTH_DIRECTORY);
  releaseAuthOwnerLock(baseDataPath);
}

export function isRetryableWhatsAppInitializationError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /execution context was destroyed|detached frame|target closed|ProtocolError|timed out|timeout/i.test(message);
}

export function isRetryableWhatsAppDispatchError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /execution context was destroyed|detached frame|target closed|Session closed|Protocol error|ProtocolError|timed out/i.test(message);
}

function isPageNavigationRace(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /execution context was destroyed|detached frame|target closed|ProtocolError|timed out/i.test(message);
}

export function isWhatsAppSessionProfileLockError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /EBUSY|resource busy or locked|The browser is already running for|ProcessSingleton/i.test(message);
}

function handlePageEventError(client: InstanceType<typeof Client>, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  if (/Could not load response body for this request.*preflight request/i.test(message)) {
    console.warn(`[WHATSAPP] Puppeteer could not read a navigation response body; continuing with the live session: ${message}`);
    return;
  }
  if (isPageNavigationRace(error)) {
    console.warn(`[WHATSAPP] Ignoring transient browser navigation/context event: ${message}`);
    return;
  }
  if (whatsappClient === client && whatsappClientReady) {
    console.warn(`[WHATSAPP] Ignoring non-fatal browser page event on active Ready session: ${message}`);
    return;
  }
  if (isWhatsAppSessionProfileLockError(error)) {
    console.warn(`[WHATSAPP] Session-profile lock encountered during page event; scheduling non-destructive recovery: ${message}`);
    if (whatsappClient === client) {
      scheduleSessionRecovery('profile_lock', 2500, false);
    }
    return;
  }

  console.error(`[WHATSAPP] WhatsApp browser page handler failed: ${message}`);
  if (whatsappClient === client) {
    if (/auth timeout|ready timeout/i.test(message)) {
      if (isWhatsAppPairingInProgress()) {
        console.info('[WHATSAPP] Page is still syncing with the phone; not restarting during linking.');
        return;
      }
      whatsappClientReady = false;
      updateSessionState({
        connectionStatus: 'Connecting (Scan QR)',
        qrCodeData: '',
      });
      scheduleSessionRecovery(message, 2500, false);
      return;
    }
    // If a QR code is already displayed, do not wipe it on a background page warning
    if (sessionState.qrCodeData) {
      return;
    }
    updateSessionState({
      connectionStatus: 'Connection error',
      qrCodeData: '',
      connectionError: message,
    });
  }
}

function protectAsyncPageEventHandlers(client: InstanceType<typeof Client>): void {
  const authStrategy = Reflect.get(client, 'authStrategy');
  const afterBrowserInitialized = Reflect.get(authStrategy, 'afterBrowserInitialized');
  if (typeof afterBrowserInitialized !== 'function') {
    throw new Error('The WhatsApp authentication strategy does not expose its browser initialization hook.');
  }

  const guardedAfterBrowserInitialized = async (...args: unknown[]) => {
    const page = Reflect.get(client, 'pupPage');
    if (page && typeof page === 'object' && !protectedPages.has(page)) {
      const pageOn = Reflect.get(page, 'on');
      if (typeof pageOn !== 'function') {
        throw new Error('The WhatsApp browser page does not support event handling.');
      }

      const guardedPageOn = (eventName: unknown, listener: unknown) => {
        if (typeof listener !== 'function') {
          return Reflect.apply(pageOn, page, [eventName, listener]);
        }

        const guardedListener = (...eventArgs: unknown[]) => {
          // Ignore child iframe navigations so they never trigger main-page re-injection
          if (eventName === 'framenavigated') {
            const frame = eventArgs[0] as { parentFrame?: () => unknown } | undefined;
            if (frame && typeof frame.parentFrame === 'function' && frame.parentFrame() !== null) {
              return undefined;
            }
          }
          try {
            const result = Reflect.apply(listener, page, eventArgs);
            if (result && typeof Reflect.get(result, 'then') === 'function') {
              return Promise.resolve(result).catch((error: unknown) => {
                handlePageEventError(client, error);
              });
            }
            return result;
          } catch (error) {
            handlePageEventError(client, error);
            return undefined;
          }
        };
        return Reflect.apply(pageOn, page, [eventName, guardedListener]);
      };

      if (!Reflect.set(page, 'on', guardedPageOn)) {
        throw new Error('Could not protect WhatsApp page-navigation handlers from unhandled errors.');
      }
      protectedPages.add(page);
    }

    // Advertise the *real* installed Chrome version. A stale hard-coded UA (e.g. Chrome 131)
    // on a newer engine can make WhatsApp treat the companion as outdated and refuse to link.
    try {
      const pageObj = page as { browser?: () => { version?: () => Promise<string> }; setUserAgent?: (ua: string) => Promise<void> };
      const versionString = await pageObj.browser?.()?.version?.();
      const match = versionString?.match(/(\d+\.\d+\.\d+\.\d+)/);
      if (match && typeof pageObj.setUserAgent === 'function') {
        const ua = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${match[1]} Safari/537.36`;
        await pageObj.setUserAgent(ua);
      }
    } catch {
      // Keep the configured user agent if the browser version cannot be read
    }

    const initResult = await Promise.resolve(Reflect.apply(afterBrowserInitialized, authStrategy, args));
    // Immediately begin polling page readiness on saved-session boot so we never hang waiting for legacy events
    startReadyStateDetection(client);
    return initResult;
  };

  if (!Reflect.set(authStrategy, 'afterBrowserInitialized', guardedAfterBrowserInitialized)) {
    throw new Error('Could not protect the WhatsApp browser initialization hook.');
  }
}

function protectPageInjection(client: InstanceType<typeof Client>): void {
  const inject = Reflect.get(client, 'inject');
  if (typeof inject !== 'function') {
    throw new Error('The installed WhatsApp Web client does not expose its page injection method.');
  }

  let injectionTask: Promise<unknown> | null = null;
  const guardedInject = async (...args: unknown[]) => {
    if (injectionTask) return injectionTask;
    // If the session is already Ready and window.WWebJS is intact on the main page, skip redundant re-injection
    if (whatsappClient === client && whatsappClientReady) {
      const page = Reflect.get(client, 'pupPage') as { evaluate?: (fn: () => unknown) => Promise<unknown> } | null;
      if (page && typeof page.evaluate === 'function') {
        const alreadyInjected = await page
          .evaluate(() => typeof (window as unknown as Record<string, unknown>).WWebJS !== 'undefined')
          .catch(() => false);
        if (alreadyInjected) {
          return undefined;
        }
      }
    }
    const task = (async () => {
      for (let attempt = 1; attempt <= 5; attempt++) {
        try {
          const res = await Reflect.apply(inject, client, args);
          startReadyStateDetection(client);
          return res;
        } catch (error) {
          if (!isPageNavigationRace(error)) throw error;
          if (attempt < 5) {
            console.warn(`[WHATSAPP] WhatsApp Web navigated during injection; retrying (${attempt}/5).`);
            await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
            continue;
          }
          if (!initializingClient) {
            console.warn('[WHATSAPP] WhatsApp Web navigation prevented reinjection; starting live Ready-state detector.');
            startReadyStateDetection(client);
            return;
          }
          throw error;
        }
      }
    })();
    injectionTask = task;
    try {
      return await task;
    } finally {
      if (injectionTask === task) injectionTask = null;
    }
  };
  if (!Reflect.set(client, 'inject', guardedInject)) {
    throw new Error('Could not protect WhatsApp Web page injection from navigation races.');
  }
}

function resolveProjectPath(configuredPath: string): string {
  return path.resolve(PROJECT_ROOT, configuredPath);
}

export function isUnsupportedWhatsAppLoginPage(state: {
  pathname: string;
  hasDebugVersion: boolean;
  hasLegacySocket: boolean;
  hasBackendEventBus?: boolean;
}): boolean {
  return (state.pathname === '/login' || state.pathname.startsWith('/login/'))
    && state.hasDebugVersion
    && !state.hasLegacySocket
    && !state.hasBackendEventBus;
}

export function isUnsupportedWhatsAppLoginPageError(message?: string): boolean {
  return Boolean(message && /unsupported login page/i.test(message));
}

function getActiveClientIdFilePath(baseDataPath: string): string {
  return path.join(baseDataPath, '.active_client_id');
}

function getActiveClientId(baseDataPath: string): string {
  try {
    const file = getActiveClientIdFilePath(baseDataPath);
    if (fs.existsSync(file)) {
      const saved = fs.readFileSync(file, 'utf-8').trim();
      if (/^[-_\w]+$/i.test(saved)) return saved;
    }
  } catch {
    // ignore
  }
  const dedicatedProfileDir = path.join(baseDataPath, 'session-go-gas-primary');
  const legacyProfileDir = path.join(baseDataPath, 'session');
  if (fs.existsSync(legacyProfileDir) && !fs.existsSync(dedicatedProfileDir)) {
    return '';
  }
  return 'go-gas-primary';
}

function getProfileDirForClientId(baseDataPath: string, clientId: string): string {
  return path.join(baseDataPath, clientId ? `session-${clientId}` : 'session');
}

function killPidTree(pid: number): void {
  if (!pid || Number.isNaN(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore', timeout: 4000 });
      return;
    } catch {
      // fall through to process.kill
    }
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // process already exited
  }
}

async function destroyClientAndReleaseLocks(client: InstanceType<typeof Client> | null): Promise<void> {
  if (client) {
    let pid: number | undefined;
    try {
      const browser = Reflect.get(client, 'pupBrowser') as { process?: () => { pid?: number } | null } | undefined;
      pid = browser?.process?.()?.pid;
    } catch {
      // ignore
    }
    try {
      await Promise.race([
        client.destroy(),
        new Promise((resolve) => setTimeout(resolve, 4000)),
      ]);
    } catch {
      // ignore destroy errors
    }
    if (pid) {
      killPidTree(pid);
    }
  }
}

export function cleanStaleSessionLocks(baseDataPath: string): void {
  try {
    if (!fs.existsSync(baseDataPath)) return;
    const entries = fs.readdirSync(baseDataPath, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith('session')) continue;
      const profileDir = path.join(baseDataPath, entry.name);
      const lockFiles = ['lockfile', 'SingletonLock', 'SingletonCookie', 'SingletonSocket', 'DevToolsActivePort'];
      for (const file of lockFiles) {
        const fullPath = path.join(profileDir, file);
        try {
          if (fs.existsSync(fullPath)) {
            fs.unlinkSync(fullPath);
            console.info(`[WHATSAPP] Cleaned stale session lock: ${entry.name}/${file}`);
          }
        } catch {
          // Held by an active process
        }
      }
    }
  } catch {
    // ignore
  }
}

function getOwnerLockPath(baseDataPath: string): string {
  return path.join(baseDataPath, '.owner.lock');
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    return err?.code === 'EPERM';
  }
}

function readExternalLiveOwnerPid(baseDataPath: string): number | null {
  try {
    const lockFile = getOwnerLockPath(baseDataPath);
    if (!fs.existsSync(lockFile)) return null;
    const parsed = JSON.parse(fs.readFileSync(lockFile, 'utf-8')) as { pid?: number };
    const pid = Number(parsed?.pid || 0);
    if (pid > 0 && pid !== process.pid && isProcessAlive(pid)) {
      return pid;
    }
  } catch {
    // Ignore stale/corrupt owner lock
  }
  return null;
}

function acquireAuthOwnerLock(baseDataPath: string): void {
  try {
    const target = getOwnerLockPath(baseDataPath);
    if (fs.existsSync(target)) {
      try {
        const existing = JSON.parse(fs.readFileSync(target, 'utf-8')) as { pid?: number };
        if (Number(existing?.pid) === process.pid) {
          return;
        }
      } catch {
        // Rewrite corrupted lock
      }
    }
    if (!fs.existsSync(baseDataPath)) {
      fs.mkdirSync(baseDataPath, { recursive: true });
    }
    const payload = JSON.stringify({
      pid: process.pid,
      mode: process.env.WHATSAPP_MODE || 'combined',
      startedAt: new Date().toISOString(),
    });
    void atomicWriteFile(target, payload).catch(() => undefined);
  } catch {
    // Best-effort owner lock
  }
}

function releaseAuthOwnerLock(baseDataPath: string): void {
  try {
    const lockFile = getOwnerLockPath(baseDataPath);
    if (!fs.existsSync(lockFile)) return;
    const parsed = JSON.parse(fs.readFileSync(lockFile, 'utf-8')) as { pid?: number };
    if (Number(parsed?.pid) === process.pid) {
      fs.unlinkSync(lockFile);
    }
  } catch {
    // Ignore lock cleanup error
  }
}

/**
 * Terminates any orphaned headless Chrome processes still holding a lock on `.wwebjs_auth/session-*`
 * (for example after Ctrl+C or an abrupt terminal restart on Windows), without touching the user's
 * personal Chrome browser or deleting saved WhatsApp credentials.
 */
function releaseOrphanedProfileBrowser(baseDataPath: string, clientId?: string): void {
  if (readExternalLiveOwnerPid(baseDataPath) !== null) {
    return;
  }
  const targetDir = clientId !== undefined
    ? getProfileDirForClientId(baseDataPath, clientId)
    : baseDataPath;
  if (!targetDir || !fs.existsSync(targetDir)) return;

  if (process.platform === 'win32') {
    try {
      const normalizedTarget = path.resolve(targetDir);
      const psScript = [
        '$target = $env:GO_GAS_WA_PROFILE_DIR;',
        '$targetFwd = $target -replace "\\\\", "/";',
        'if ($target) {',
        '  Get-CimInstance Win32_Process -Filter "Name = \'chrome.exe\'" |',
        '    Where-Object { $_.CommandLine -and ($_.CommandLine.IndexOf($target, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 -or $_.CommandLine.IndexOf($targetFwd, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) } |',
        '    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }',
        '}',
      ].join(' ');
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
        env: { ...process.env, GO_GAS_WA_PROFILE_DIR: normalizedTarget },
        stdio: 'ignore',
        timeout: 6000,
      });
    } catch {
      // Best-effort process cleanup
    }
  } else {
    try {
      execFileSync('pkill', ['-f', targetDir], { stdio: 'ignore', timeout: 3000 });
    } catch {
      // No matching process
    }
  }

  cleanStaleSessionLocks(baseDataPath);
}

function rotateActiveClientId(baseDataPath: string): string {
  const nextClientId = `go-gas-${Date.now()}`;
  void atomicWriteFile(getActiveClientIdFilePath(baseDataPath), nextClientId).catch(() => undefined);
  return nextClientId;
}

async function wipeSessionDirectoryResilient(baseDataPath: string): Promise<void> {
  // Always rotate .active_client_id first so the next browser launches in a 100% clean, unlocked folder
  const nextId = rotateActiveClientId(baseDataPath);
  const nextDirName = `session-${nextId}`;
  if (!fs.existsSync(baseDataPath)) return;
  const entries = fs.readdirSync(baseDataPath, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('session') || entry.name === nextDirName) continue;
    const targetDir = path.join(baseDataPath, entry.name);
    try {
      await fs.promises.rm(targetDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
    } catch {
      // Best-effort cleanup: Windows may briefly hold a lock on retired Chrome cache files;
      // since .active_client_id already points to nextDirName, this never blocks fresh QR generation.
    }
  }
}

function createWhatsAppClient(allowLogoutCleanup = false): InstanceType<typeof Client> {
  const executablePath = WHATSAPP_CHROME_EXECUTABLE_PATH.trim();
  const baseDataPath = resolveProjectPath(WHATSAPP_AUTH_DIRECTORY);
  const clientId = getActiveClientId(baseDataPath);

  const authStrategy = new LocalAuth({
    ...(clientId ? { clientId } : {}),
    dataPath: baseDataPath,
  });
  if (!allowLogoutCleanup) {
    // Preserve the stored LocalAuth profile across transient navigations so one-time QR linking persists permanently
    Reflect.set(authStrategy, 'logout', async () => {
      console.info('[WHATSAPP] Preserving saved LocalAuth directory on disk to prevent accidental session wipe.');
    });
  }

  return new Client({
    authStrategy,
    takeoverOnConflict: false,
    takeoverTimeoutMs: 3000,
    qrMaxRetries: 0,
    // First-time linking downloads keys + history; 30s (the library default for 0) is too short
    authTimeoutMs: 180_000,
    evalOnNewDoc: () => {
      try {
        Object.defineProperty(document, 'hidden', { get: () => false, configurable: true });
        Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
        document.hasFocus = () => true;
      } catch {}
    },
    userAgent: false,
    webVersionCache: {
      type: 'none',
    },
    puppeteer: {
      headless: true,
      protocolTimeout: 180_000,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
      ],
      ...(executablePath ? { executablePath } : {}),
    },
  });
}

function updateSessionState(state: WhatsAppSessionState) {
  sessionState = state;
  sessionStateListener?.({ ...state });
}

export function getWhatsAppSessionState(): WhatsAppSessionState {
  return { ...sessionState };
}

let currentInitGeneration = 0;

function initializeWhatsAppClientAttempt(attempt: number, generation: number): Promise<void> {
  if (generation !== currentInitGeneration) return Promise.resolve();
  const activeClient = createWhatsAppClient();
  whatsappClient = activeClient;
  protectAsyncPageEventHandlers(activeClient);
  protectPageInjection(activeClient);

  activeClient.on('qr', (qrCode: string) => {
    if (generation !== currentInitGeneration || whatsappClient !== activeClient) return;
    clearPairing();
    updateSessionState({ connectionStatus: 'Connecting (Scan QR)', qrCodeData: qrCode });
  });

  activeClient.on('loading_screen', () => {
    if (generation !== currentInitGeneration || whatsappClient !== activeClient || whatsappClientReady) return;
    if (sessionState.qrCodeData || pairingStartedAt) markPairingStarted();
  });

  activeClient.on('authenticated', () => {
    if (generation !== currentInitGeneration || whatsappClient !== activeClient) return;
    if (!whatsappClientReady) {
      markPairingStarted();
    }
    startReadyStateDetection(activeClient);
  });

  activeClient.on('ready', () => {
    if (generation !== currentInitGeneration || whatsappClient !== activeClient) return;
    if (readyPollInterval) {
      clearInterval(readyPollInterval);
      readyPollInterval = null;
    }
    const wasReady = whatsappClientReady;
    clearPairing();
    whatsappClientReady = true;
    initializingClient = false;
    updateSessionState({ connectionStatus: 'Ready', qrCodeData: '' });
    startSessionKeepAlive(activeClient);
    if (!wasReady) console.log('[WHATSAPP] WhatsApp Web session is ready and persistent.');
  });

  activeClient.on('auth_failure', (message: string) => {
    if (generation !== currentInitGeneration || whatsappClient !== activeClient) return;
    clearKeepAliveTimers();
    whatsappClient = null;
    initializingClient = false;
    whatsappClientReady = false;
    updateSessionState({
      connectionStatus: 'Connection error',
      qrCodeData: '',
      connectionError: message,
    });
    console.error(`[WHATSAPP] Authentication failed: ${message}`);
    void destroyClientAndReleaseLocks(activeClient);
    scheduleAutoReconnect('auth_failure', 8_000);
  });

  activeClient.on('disconnected', (reason: string) => {
    if (generation !== currentInitGeneration || whatsappClient !== activeClient) return;
    clearKeepAliveTimers();
    clearPairing();
    initializingClient = false;
    whatsappClientReady = false;
    if (reason === 'LOGOUT') {
      whatsappClient = null;
      updateSessionState({
        connectionStatus: 'Connecting (Scan QR)',
        qrCodeData: '',
        connectionError: undefined,
      });
      console.warn('[WHATSAPP] WhatsApp Web reported LOGOUT; rotating to a clean profile and generating a fresh QR code automatically...');
      void destroyClientAndReleaseLocks(activeClient).finally(() => {
        scheduleSessionRecovery('phone_logout', 1200, true);
      });
      return;
    }
    whatsappClient = null;
    updateSessionState({ connectionStatus: 'Disconnected', qrCodeData: '' });
    console.warn(`[WHATSAPP] WhatsApp Web disconnected (${reason}); will automatically reconnect using saved session...`);
    void destroyClientAndReleaseLocks(activeClient);
    scheduleAutoReconnect(reason, 6_000);
  });

  activeClient.on('message', (msg: WhatsAppInboundMessageLike) => {
    if (generation !== currentInitGeneration || whatsappClient !== activeClient || !whatsappClientReady) return;
    void processWhatsAppInboundEvent(msg, activeClient as unknown as WhatsAppInboundClientLike, activeInboundHandler);
  });

  let attemptTask: Promise<void>;
  attemptTask = activeClient.initialize().then(
    () => {
      if (generation === currentInitGeneration && whatsappClient === activeClient) {
        initializingClient = false;
      }
    },
    async (error: unknown) => {
      if (generation !== currentInitGeneration || whatsappClient !== activeClient) {
        void destroyClientAndReleaseLocks(activeClient);
        return;
      }

      // If startReadyStateDetection already promoted this live session to Ready with a healthy socket,
      // do not tear down the working browser over a late post-navigation initialize() warning.
      if (whatsappClientReady) {
        const liveSocket = await sendActivePresenceHeartbeat(activeClient).catch(() => 'CLOSED_PAGE');
        if (liveSocket !== 'CLOSED_PAGE' && classifySocketState(liveSocket) === 'healthy') {
          initializingClient = false;
          return;
        }
      }

      const message = error instanceof Error ? error.message : String(error);
      whatsappClient = null;
      whatsappClientReady = false;
      await destroyClientAndReleaseLocks(activeClient);
      if (generation !== currentInitGeneration) return;

      if (attempt < 3 && (isRetryableWhatsAppInitializationError(error) || isWhatsAppSessionProfileLockError(error)) && initializingClient) {
        console.warn(`[WHATSAPP] WhatsApp Web initialization interrupted (${message}); cleaning orphaned browser lock and retrying (${attempt}/3)...`);
        if (isWhatsAppSessionProfileLockError(error)) {
          const baseDataPath = resolveProjectPath(WHATSAPP_AUTH_DIRECTORY);
          const clientId = getActiveClientId(baseDataPath);
          releaseOrphanedProfileBrowser(baseDataPath, clientId);
        }
        const hasSaved = hasSavedSessionOnDisk();
        updateSessionState({
          connectionStatus: hasSaved ? 'Connecting (Restoring session)' : 'Connecting (Scan QR)',
          qrCodeData: '',
        });
        await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
        if (generation === currentInitGeneration && initializingClient && !whatsappClient) {
          await initializeWhatsAppClientAttempt(attempt + 1, generation);
        }
        return;
      }

      initializingClient = false;
      updateSessionState({
        connectionStatus: 'Connection error',
        qrCodeData: '',
        connectionError: message,
      });
      console.error(
        `[WHATSAPP] Failed to initialize WhatsApp Web: ${error instanceof Error ? error.stack || message : message}`
      );
      scheduleAutoReconnect('init_error', 10_000);
    }
  ).finally(() => {
    if (initializationTask === attemptTask) initializationTask = null;
  });
  initializationTask = attemptTask;
  return attemptTask;
}

export function hasSavedSessionOnDisk(): boolean {
  try {
    const baseDataPath = resolveProjectPath(WHATSAPP_AUTH_DIRECTORY);
    const clientId = getActiveClientId(baseDataPath);
    const dir = getProfileDirForClientId(baseDataPath, clientId);
    if (fs.existsSync(dir)) {
      const subfiles = fs.readdirSync(dir);
      if (subfiles.some((f) => f === 'Default' || f.startsWith('session-') || f === 'IndexedDB')) {
        return true;
      }
    }
  } catch {
    // ignore
  }
  return false;
}

export function initializeWhatsAppClient(
  onStateChange?: (state: WhatsAppSessionState) => void
) {
  registerGracefulShutdownHooks();
  if (onStateChange) sessionStateListener = onStateChange;
  if (!WHATSAPP_ENABLED) return;
  if (isMetaCloudApiConfigured() || (WHATSAPP_API_URL && WHATSAPP_API_TOKEN)) {
    updateSessionState({ connectionStatus: 'Ready', qrCodeData: '' });
    return;
  }
  if (whatsappClient || whatsappClientReady || initializingClient || initializationTask || clientRefreshTask) return;

  const baseDataPath = resolveProjectPath(WHATSAPP_AUTH_DIRECTORY);
  const externalOwnerPid = readExternalLiveOwnerPid(baseDataPath);
  if (externalOwnerPid !== null) {
    updateSessionState({
      connectionStatus: 'Disconnected',
      qrCodeData: '',
      connectionError: `WhatsApp Web browser session is managed by active worker PID ${externalOwnerPid}.`,
    });
    return;
  }

  if (autoReconnectTimer) {
    clearTimeout(autoReconnectTimer);
    autoReconnectTimer = null;
  }
  if (sessionRecoveryTimer) {
    clearTimeout(sessionRecoveryTimer);
    sessionRecoveryTimer = null;
  }
  const generation = ++currentInitGeneration;
  initializingClient = true;
  whatsappClientReady = false;
  acquireAuthOwnerLock(baseDataPath);
  const activeClientId = getActiveClientId(baseDataPath);
  // Release any orphaned headless Chrome left behind by a previous process before launching
  releaseOrphanedProfileBrowser(baseDataPath, activeClientId);
  const hasSaved = hasSavedSessionOnDisk();
  updateSessionState({
    connectionStatus: hasSaved ? 'Connecting (Restoring session)' : 'Connecting (Scan QR)',
    qrCodeData: '',
  });
  void initializeWhatsAppClientAttempt(1, generation);
}

export async function refreshWhatsAppClient(resetProfile = false) {
  if (clientRefreshTask) {
    await clientRefreshTask.catch(() => {});
    if (!resetProfile) return;
  }

  const task = refreshWhatsAppClientInternal(resetProfile);
  clientRefreshTask = task;
  try {
    await task;
  } finally {
    if (clientRefreshTask === task) clientRefreshTask = null;
  }
}

async function refreshWhatsAppClientInternal(resetProfile: boolean) {
  ++currentInitGeneration;
  clearKeepAliveTimers();
  clearPairing();
  if (autoReconnectTimer) {
    clearTimeout(autoReconnectTimer);
    autoReconnectTimer = null;
  }
  if (sessionRecoveryTimer) {
    clearTimeout(sessionRecoveryTimer);
    sessionRecoveryTimer = null;
  }
  const taskToStop = initializationTask;
  const activeClient = whatsappClient;
  whatsappClient = null;
  whatsappClientReady = false;
  initializingClient = false;

  await destroyClientAndReleaseLocks(activeClient);
  if (taskToStop) {
    await Promise.race([
      taskToStop.catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 2500)),
    ]);
  }
  const baseDataPath = resolveProjectPath(WHATSAPP_AUTH_DIRECTORY);
  releaseOrphanedProfileBrowser(baseDataPath, getActiveClientId(baseDataPath));

  if (resetProfile) {
    updateSessionState({ connectionStatus: 'Connecting (Scan QR)', qrCodeData: '' });
    await wipeSessionDirectoryResilient(baseDataPath);
    console.info('[WHATSAPP] Cleared LocalAuth session directory for fresh QR pairing.');
  }
  // Start fresh inside refresh while clientRefreshTask is active -> clear clientRefreshTask guard only for internal start
  const generation = ++currentInitGeneration;
  initializingClient = true;
  whatsappClientReady = false;
  const hasSaved = hasSavedSessionOnDisk();
  updateSessionState({
    connectionStatus: hasSaved ? 'Connecting (Restoring session)' : 'Connecting (Scan QR)',
    qrCodeData: '',
  });
  void initializeWhatsAppClientAttempt(1, generation);
}

export async function disconnectWhatsAppClient() {
  ++currentInitGeneration;
  clearKeepAliveTimers();
  clearPairing();
  const taskToStop = initializationTask;
  const activeClient = whatsappClient;
  whatsappClient = null;
  whatsappClientReady = false;
  initializingClient = false;

  await destroyClientAndReleaseLocks(activeClient);
  if (taskToStop) {
    await Promise.race([
      taskToStop.catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ]);
  }
  const baseDataPath = resolveProjectPath(WHATSAPP_AUTH_DIRECTORY);
  await wipeSessionDirectoryResilient(baseDataPath);
  updateSessionState({ connectionStatus: 'Disconnected', qrCodeData: '' });
}

const numberFormat = (value: number) => value.toLocaleString('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export { buildExecutiveWhatsAppMessage } from './whatsappBriefing.js';

export function parseRecipientNumbers(raw?: string): string[] {
  const source = raw ?? activeRecipientNumbers;
  const recipients = source
    .split(/[,\n;]/)
    .map((number) => {
      const cleaned = number.trim().replace(/[\s()-]/g, '');
      return /^[6-9]\d{9}$/.test(cleaned) ? `91${cleaned}` : cleaned;
    })
    .filter((number) => number.startsWith('+')
      ? /^\+[1-9]\d{9,14}$/.test(number)
      : /^[1-9]\d{10,14}$/.test(number));
  return [...new Set(recipients)];
}

export function setWhatsAppRecipients(recipients: string[]) {
  activeRecipientNumbers = recipients.join(',');
}

export function maskPhoneNumber(phone: string): string {
  if (phone.length <= 4) return '****';
  const prefix = phone.slice(0, 3);
  const suffix = phone.slice(-3);
  return `${prefix}****${suffix}`;
}

export function buildTankerDispatchWhatsAppMessage(
  telemetry: Pick<ExecutiveTelemetry, 'date'>,
  candidates: Array<{
    station: StationRecord;
    urgency: 'Critical' | 'Warning' | 'Standby';
    currentStock: number;
    dailyBurn: number;
    recommendedTanker: string;
    recommendedVolumeLtr: number;
  }>
): string {
  const critical = candidates.filter((c) => c.urgency === 'Critical');
  const warning = candidates.filter((c) => c.urgency === 'Warning');
  const totalRefillLitres = candidates.reduce((sum, c) => sum + (c.recommendedVolumeLtr || 0), 0);

  const priorityList = critical
    .slice(0, 2)
    .map(
      (c) =>
        `*${c.station.alds_name}* (${c.station.days_left.toFixed(1)}d, ${c.recommendedTanker})`,
    )
    .join(', ');

  return [
    `🙏 *TANKER REPLENISHMENT DISPATCH MANIFEST | ${telemetry.date}*`,
    `Dear Logistics Team, sharing today's replenishment priority:`,
    `🚨 *Critical (<1.5 Days):* ${critical.length} Stations | ⚠️ *Warning:* ${warning.length} Stations`,
    `📦 *Total Refill Required:* ${candidates.length} trips (~${numberFormat(totalRefillLitres)} L)`,
    `🚛 *Priority 1:* ${priorityList || 'No stations currently in critical status.'}${critical.length > 2 ? ` +${critical.length - 2} more` : ''}`,
    `Kindly verify tank dip & ullage before dispatch. Warm regards, *GO Gas Logistics Desk*`,
  ].join('\n');
}

export function getWhatsAppStatus(): WhatsAppServiceStatus {
  const recipients = parseRecipientNumbers();
  const hasCloudApi = isMetaCloudApiConfigured();
  const hasGateway = Boolean(WHATSAPP_API_URL && WHATSAPP_API_TOKEN);
  const enabled = WHATSAPP_ENABLED;
  const connected = enabled && (hasCloudApi || whatsappClientReady || hasGateway);

  return {
    enabled,
    connected,
    socketState: lastSocketState || (hasCloudApi ? 'CLOUD_API' : undefined),
    socketHealthy: hasCloudApi || hasGateway || (whatsappClientReady && classifySocketState(lastSocketState) === 'healthy'),
    lastSocketHealthyAt: lastSocketHealthyAt ? new Date(lastSocketHealthyAt).toISOString() : undefined,
    status: !enabled ? 'disabled' : connected ? 'ready' : 'pairing_required',
    provider: hasCloudApi ? 'meta_cloud_api' : hasGateway ? 'direct_gateway' : 'whatsapp_web',
    recipientCount: recipients.length,
    recipientsMasked: recipients.map(maskPhoneNumber),
    lastSentAt: lastSentTimestamp ? new Date(lastSentTimestamp).toISOString() : undefined,
  };
}

export function getWhatsAppAuditLog(): WhatsAppLogEntry[] {
  return [...dispatchLogs].slice(-25).reverse();
}

export async function loadWhatsAppDispatchLogsFromDb(limit = 25): Promise<WhatsAppLogEntry[]> {
  try {
    const rows = await query<{
      id: string;
      occurred_at: string;
      dispatch_type: 'briefing' | 'dispatch' | 'test';
      recipient_count: number;
      recipients: string[];
      status: 'sent' | 'failed';
      summary: string;
      error_message?: string | null;
    }>(
      `SELECT id, occurred_at, dispatch_type, recipient_count, recipients, status, summary, error_message
       FROM public.whatsapp_dispatch_logs
       ORDER BY occurred_at DESC
       LIMIT $1`,
      [Math.min(100, Math.max(1, limit))],
    );
    if (rows.length > 0) {
      return rows.map((r) => ({
        id: r.id,
        timestamp: r.occurred_at,
        type: r.dispatch_type,
        recipientCount: Number(r.recipient_count || 0),
        recipients: Array.isArray(r.recipients) ? r.recipients : [],
        status: r.status,
        summary: r.summary,
        ...(r.error_message ? { error: r.error_message } : {}),
      }));
    }
  } catch {
    // Table optional / not migrated yet
  }
  return getWhatsAppAuditLog();
}

export function verifyMetaWebhookSignature(rawBody: Buffer | string, signatureHeader?: string): boolean {
  const secret = (process.env.WHATSAPP_CLOUD_APP_SECRET || WHATSAPP_CLOUD_APP_SECRET || '').trim();
  if (!secret) return true;
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false;
  const providedHex = signatureHeader.slice('sha256='.length).trim();
  const expectedHex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  try {
    const a = Buffer.from(providedHex, 'hex');
    const b = Buffer.from(expectedHex, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export async function processCloudWebhookPayload(payload: any): Promise<number> {
  const entries = Array.isArray(payload?.entry) ? payload.entry : [];
  let processed = 0;
  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      const messages = Array.isArray(change?.value?.messages) ? change.value.messages : [];
      for (const m of messages) {
        const from = String(m?.from || '').trim();
        const body = String(m?.text?.body || '').trim();
        if (!from || !body) continue;
        processed++;
        const result = await activeInboundHandler({ fromPhone: from, body, now: new Date() });
        if (result?.replySent) {
          await sendWhatsAppMessage('dispatch', result.replySent, [from]).catch(() => undefined);
        }
      }
    }
  }
  return processed;
}

async function ensureWhatsAppPageReady(client: InstanceType<typeof Client>): Promise<void> {
  const pupBrowser = Reflect.get(client, 'pupBrowser') as { pages?: () => Promise<unknown[]> } | undefined;
  let pupPage = Reflect.get(client, 'pupPage') as {
    isClosed?: () => boolean;
    evaluate?: (fn: () => unknown) => Promise<unknown>;
  } | undefined;

  // Re-acquire active page handle if previous handle closed or navigated away
  if (pupPage?.isClosed?.() && pupBrowser && typeof pupBrowser.pages === 'function') {
    const pages = await pupBrowser.pages().catch(() => []);
    if (pages.length > 0) {
      pupPage = pages[0] as typeof pupPage;
      Reflect.set(client, 'pupPage', pupPage);
    }
  }

  // Ensure socket is awake and page scripts (WWebJS) are intact before sending
  await sendActivePresenceHeartbeat(client).catch(() => {});
  if (pupPage && typeof pupPage.evaluate === 'function') {
    const hasWWebJS = await pupPage.evaluate(() => typeof (window as any).WWebJS !== 'undefined').catch(() => false);
    if (!hasWWebJS) {
      const inject = Reflect.get(client, 'inject');
      if (typeof inject === 'function') {
        await Promise.resolve(Reflect.apply(inject, client, [])).catch(() => {});
      }
    }
  }
}

async function waitForServerAck(
  client: InstanceType<typeof Client>,
  message: unknown,
  timeoutMs: number,
): Promise<boolean> {
  const msg = message as {
    ack?: number;
    id?: { _serialized?: string };
  } | null | undefined;
  if (!msg) return false;
  if (typeof msg.ack === 'number') {
    if (msg.ack >= 1) return true;
    if (msg.ack < 0) return false;
  }

  const serializedId = msg.id?._serialized;
  if (!serializedId) {
    return typeof msg.ack === 'number' && msg.ack >= 0;
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pupPage = Reflect.get(client, 'pupPage') as {
      isClosed?: () => boolean;
      evaluate?: <T>(fn: (id: string) => T, id: string) => Promise<T>;
    } | null;
    if (!pupPage || pupPage.isClosed?.() || typeof pupPage.evaluate !== 'function') {
      return false;
    }

    try {
      const liveState = await pupPage.evaluate((id: string) => {
        const w = window as unknown as Record<string, any>;
        const liveMsg = w.require?.('WAWebCollections')?.Msg?.get?.(id);
        const sockState = String(
          w.require?.('WAWebSocketModel')?.Socket?.state ||
          w.require?.('WAWebBackendEventBus')?.BackendEventBus?.socketState ||
          '',
        );
        return {
          found: Boolean(liveMsg),
          ack: typeof liveMsg?.ack === 'number' ? liveMsg.ack : null,
          sockState,
        };
      }, serializedId);

      if (typeof liveState?.ack === 'number') {
        if (liveState.ack >= 1) return true;
        if (liveState.ack < 0) return false;
      }
      if (liveState?.sockState && classifySocketState(liveState.sockState) !== 'healthy') {
        return false;
      }
    } catch {
      // Transient evaluation hiccup; keep polling until deadline
    }

    await new Promise((resolve) => setTimeout(resolve, 1500));
  }

  // If waitUntilMsgSent already resolved and the live socket is still CONNECTED without ACK_ERROR (-1),
  // treat the handoff as accepted rather than tearing down a healthy session.
  const finalSocketState = await sendActivePresenceHeartbeat(client).catch(() => '');
  return classifySocketState(finalSocketState) === 'healthy' && finalSocketState !== 'CLOSED_PAGE';
}

async function dispatchWhatsAppWebMessageWithRetry(
  client: InstanceType<typeof Client>,
  phone: string,
  content: string,
  maxRetries = 3
): Promise<void> {
  const digits = phone.replace(/\D/g, '');
  const phoneNumber = digits.length === 10 ? `91${digits}` : digits;
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      if (!whatsappClientReady) {
        throw new Error('WhatsApp Web session disconnected during dispatch.');
      }

      await ensureWhatsAppPageReady(client);
      const socketState = await waitForConnectedSocket(client, 20_000);
      const socketHealth = classifySocketState(socketState);
      if (socketHealth !== 'healthy' || socketState === 'CLOSED_PAGE') {
        throw new Error(`WhatsApp socket is not connected (state: ${socketState || 'unknown'}). Session restart required.`);
      }

      let targetChatId: string | null = null;
      try {
        const contact = await withTimeout(
          client.getNumberId(phoneNumber),
          15_000,
          'WhatsApp getNumberId',
        );
        if (contact?._serialized) {
          targetChatId = contact._serialized;
        } else if (contact === null) {
          throw new Error('This number is not registered on WhatsApp.');
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes('not registered on WhatsApp')) {
          throw err;
        }
        if (isRetryableWhatsAppDispatchError(err)) {
          throw err;
        }
        // Direct E.164 JID fallback if getNumberId had non-registration hiccup but phone length is valid
        if (phoneNumber.length >= 10 && phoneNumber.length <= 15) {
          targetChatId = `${phoneNumber}@c.us`;
        } else {
          throw err;
        }
      }

      if (!targetChatId) {
        targetChatId = `${phoneNumber}@c.us`;
      }

      // Pass sendSeen: false so WWebJS never calls WAWebUpdateUnreadChatAction.sendSeen (which crashes on
      // unopened/@lid chats and calls Stream.markUnavailable()), and waitUntilMsgSent: true so WhatsApp Web
      // awaits addAndSendMsgToChat's server-send promise before returning.
      const sent = await withTimeout(
        client.sendMessage(targetChatId, content, {
          sendSeen: false,
          waitUntilMsgSent: true,
        }),
        35_000,
        'WhatsApp sendMessage',
      );
      // ack: -1 error, 0 pending (clock icon), 1 server received, 2 delivered, 3 read
      const ackOk = await waitForServerAck(client, sent, 12_000);
      if (!ackOk) {
        throw new Error('Message rejected or socket disconnected before server acknowledgement. The session will be refreshed.');
      }
      // Re-assert AVAILABLE stream state after send so the linked device stays active on the phone
      await sendActivePresenceHeartbeat(client).catch(() => {});
      return;
    } catch (err) {
      lastError = err;
      if (err instanceof Error && err.message.includes('not registered on WhatsApp')) {
        throw err;
      }
      if (isRetryableWhatsAppDispatchError(err) && attempt < maxRetries) {
        console.warn(
          `[WHATSAPP] Transient frame detachment or navigation during dispatch to ${maskPhoneNumber(phone)} (attempt ${attempt}/${maxRetries}); waiting ${attempt * 1200}ms before retry...`
        );
        await new Promise((resolve) => setTimeout(resolve, attempt * 1200));
        continue;
      }
      throw err;
    }
  }

  throw lastError;
}

export async function sendWhatsAppMessage(
  type: 'briefing' | 'dispatch' | 'test',
  content: string,
  customRecipients?: string[]
): Promise<{ success: boolean; recipientCount: number; message: string }> {
  if (!WHATSAPP_ENABLED) {
    throw new Error('WhatsApp sending is disabled. Set WHATSAPP_ENABLED=true to enable it.');
  }

  const recipients = customRecipients && customRecipients.length > 0
    ? customRecipients
    : parseRecipientNumbers();

  if (recipients.length === 0) {
    throw new Error('Add recipient numbers in WhatsApp Automation Settings or set WHATSAPP_RECIPIENT_NUMBERS in your environment.');
  }

  const useCloudApi = isMetaCloudApiConfigured();
  const gatewayUrl = WHATSAPP_API_URL;
  const gatewayToken = WHATSAPP_API_TOKEN;
  if (!useCloudApi && Boolean(gatewayUrl) !== Boolean(gatewayToken)) {
    throw new Error('Both WHATSAPP_API_URL and WHATSAPP_API_TOKEN must be configured to use the WhatsApp gateway.');
  }

  // If a saved WhatsApp Web session is actively restoring on server boot or refresh, wait up to 45s for Ready
  if (
    !useCloudApi &&
    !gatewayUrl &&
    !whatsappClientReady &&
    (initializingClient || clientRefreshTask || sessionState.connectionStatus.includes('Restoring')) &&
    !sessionState.qrCodeData
  ) {
    const restoreDeadline = Date.now() + 45_000;
    while (Date.now() < restoreDeadline && !whatsappClientReady && !sessionState.qrCodeData) {
      if (sessionState.connectionStatus === 'Connection error' || sessionState.connectionStatus === 'Disconnected') {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  if (!useCloudApi && !gatewayUrl && (!whatsappClient || !whatsappClientReady)) {
    if (sessionState.connectionStatus.includes('Restoring') || initializingClient) {
      throw new Error('WhatsApp Web is still restoring your saved session in the background. Please retry in 15–20 seconds (no QR scan needed).');
    }
    throw new Error('WhatsApp Web is not connected. Open the WhatsApp button in the top bar to check connection status or scan QR.');
  }

  let deliveryCount = 0;
  const errors: string[] = [];

  for (const phone of recipients) {
    try {
      if (useCloudApi) {
        const phoneId = (process.env.WHATSAPP_CLOUD_PHONE_NUMBER_ID || WHATSAPP_CLOUD_PHONE_NUMBER_ID).trim();
        const cloudToken = (process.env.WHATSAPP_CLOUD_ACCESS_TOKEN || WHATSAPP_CLOUD_ACCESS_TOKEN).trim();
        const apiVersion = (process.env.WHATSAPP_CLOUD_API_VERSION || WHATSAPP_CLOUD_API_VERSION || 'v21.0').trim();
        const digitsOnly = phone.replace(/\D/g, '');
        const e164Phone = digitsOnly.length === 10 ? `91${digitsOnly}` : digitsOnly;
        const graphUrl = `https://graph.facebook.com/${apiVersion}/${phoneId}/messages`;
        const res = await fetch(graphUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cloudToken}`,
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to: e164Phone,
            type: 'text',
            text: { preview_url: false, body: content },
          }),
          signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          throw new Error(`Meta Cloud API HTTP ${res.status}: ${errText.slice(0, 120)}`);
        }
      } else if (gatewayUrl && gatewayToken) {
        const res = await fetch(gatewayUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${gatewayToken}`,
          },
          body: JSON.stringify({
            to: phone,
            recipient: phone,
            message: content,
            body: content,
          }),
          signal: AbortSignal.timeout(15000),
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          throw new Error(`Gateway returned HTTP ${res.status}: ${errText.slice(0, 100)}`);
        }
      } else {
        const client = whatsappClient;
        if (!client || !whatsappClientReady) {
          throw new Error('WhatsApp Web session disconnected during dispatch.');
        }
        await dispatchWhatsAppWebMessageWithRetry(client, phone, content);
      }
      deliveryCount++;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(`${maskPhoneNumber(phone)}: ${message}`);
    }
  }

  const logEntry: WhatsAppLogEntry = {
    id: `wa-log-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    timestamp: new Date().toISOString(),
    type,
    recipientCount: deliveryCount,
    recipients: recipients.map(maskPhoneNumber),
    status: deliveryCount > 0 ? 'sent' : 'failed',
    summary: content.slice(0, 120).replace(/\n/g, ' ') + '...',
    error: errors.length > 0 ? errors.join('; ') : undefined,
  };
  dispatchLogs.push(logEntry);
  if (dispatchLogs.length > 100) {
    dispatchLogs.splice(0, dispatchLogs.length - 100);
  }
  if (isLoaderConfigured()) {
    void queryLoader(
      `INSERT INTO public.whatsapp_dispatch_logs
         (id, occurred_at, dispatch_type, recipient_count, recipients, status, summary, error_message)
       VALUES ($1, $2::timestamptz, $3, $4, $5::jsonb, $6, $7, $8)`,
      [
        logEntry.id,
        logEntry.timestamp,
        logEntry.type,
        logEntry.recipientCount,
        JSON.stringify(logEntry.recipients),
        logEntry.status,
        logEntry.summary,
        logEntry.error ?? null,
      ],
    ).catch(() => undefined);
  }
  if (deliveryCount > 0) lastSentTimestamp = Date.now();

  if (deliveryCount === 0 && errors.length > 0) {
    // Dead socket / rejected messages: restart the browser with the saved session so the next send works.
    if (!useCloudApi && !gatewayUrl && errors.some((e) => /socket is not connected|socket disconnected|stayed pending|timed out/i.test(e))) {
      scheduleSessionRecovery('dispatch failed on stalled socket', 3000, false);
    }
    throw new Error(`Failed to dispatch WhatsApp messages: ${errors[0]}`);
  }

  return {
    success: true,
    recipientCount: deliveryCount,
    message: `WhatsApp ${type} dispatched successfully to ${deliveryCount} recipient(s).`,
  };
}
