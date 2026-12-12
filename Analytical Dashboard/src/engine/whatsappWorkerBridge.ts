import crypto from 'node:crypto';
import { WHATSAPP_MODE, WHATSAPP_WORKER_SECRET, WHATSAPP_WORKER_URL } from './config.js';
import { getServerVaultKey } from './secretVault.js';

export function isWorkerClientMode(): boolean {
  return (process.env.WHATSAPP_MODE?.trim().toLowerCase() || WHATSAPP_MODE) === 'worker-client';
}

export function getWorkerBaseUrl(): string {
  return (process.env.WHATSAPP_WORKER_URL?.trim() || WHATSAPP_WORKER_URL || 'http://127.0.0.1:5051').replace(/\/+$/, '');
}

export function getEffectiveWorkerSecret(): string {
  const configured = process.env.WHATSAPP_WORKER_SECRET?.trim() || WHATSAPP_WORKER_SECRET;
  if (configured) return configured;
  return getServerVaultKey().toString('hex');
}

export function signWorkerPayload(rawBody: string, timestamp: string): string {
  return crypto
    .createHmac('sha256', getEffectiveWorkerSecret())
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');
}

export function verifyWorkerSignature(rawBody: string, timestamp: string | undefined, signature: string | undefined): boolean {
  if (!timestamp || !signature) return false;
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum) || Math.abs(Date.now() - tsNum) > 300_000) {
    return false;
  }
  const expected = signWorkerPayload(rawBody, timestamp);
  try {
    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(signature, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export async function callWhatsAppWorker<T = any>(
  method: 'GET' | 'POST',
  workerPath: string,
  body?: Record<string, unknown>,
  timeoutMs = 25_000,
): Promise<{ status: number; data: T }> {
  const url = `${getWorkerBaseUrl()}${workerPath.startsWith('/') ? workerPath : `/${workerPath}`}`;
  const rawBody = body ? JSON.stringify(body) : '';
  const ts = String(Date.now());
  const sig = signWorkerPayload(rawBody, ts);

  const res = await fetch(url, {
    method,
    headers: {
      ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
      'X-Worker-Timestamp': ts,
      'X-Worker-Signature': sig,
    },
    ...(method === 'POST' ? { body: rawBody || '{}' } : {}),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const text = await res.text();
  let parsed: any = {};
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { error: text || `Worker HTTP ${res.status}` };
  }
  return { status: res.status, data: parsed as T };
}
