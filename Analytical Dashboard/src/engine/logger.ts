import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const SECRET_KEY_RE = /(password|pass|secret|apikey|api_key|token|cookie|authorization|appPassword|geminiApiKey)/i;

/**
 * Redacts sensitive keys recursively before structured log emission.
 */
export function redactLogMeta(input: unknown, depth = 0): unknown {
  if (depth > 4 || input === null || input === undefined) return input;
  if (typeof input === 'string' || typeof input === 'number' || typeof input === 'boolean') {
    return input;
  }
  if (Array.isArray(input)) {
    return input.slice(0, 20).map((item) => redactLogMeta(item, depth + 1));
  }
  if (typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      out[k] = SECRET_KEY_RE.test(k) ? '[REDACTED]' : redactLogMeta(v, depth + 1);
    }
    return out;
  }
  return String(input);
}

function emitLog(level: 'info' | 'warn' | 'error', msg: string, meta?: Record<string, unknown>): void {
  if (process.env.NODE_ENV === 'test' && level === 'info') return;
  const record: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level,
    msg,
    ...(meta ? (redactLogMeta(meta) as Record<string, unknown>) : {}),
  };
  const line = JSON.stringify(record);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export function logInfo(msg: string, meta?: Record<string, unknown>): void {
  emitLog('info', msg, meta);
}

export function logWarn(msg: string, meta?: Record<string, unknown>): void {
  emitLog('warn', msg, meta);
}

export function logError(msg: string, meta?: Record<string, unknown>): void {
  emitLog('error', msg, meta);
}

/**
 * Attaches a `requestId` to each request/response and logs API request completion in JSON.
 */
export function requestLoggerMiddleware(req: Request, res: Response, next: NextFunction): void {
  const reqId = (req.get('x-request-id') || crypto.randomUUID()).slice(0, 64);
  (req as any).requestId = reqId;
  res.setHeader('X-Request-Id', reqId);

  if (!req.path.startsWith('/api/')) {
    next();
    return;
  }

  const startedAt = Date.now();
  res.on('finish', () => {
    if (req.path === '/api/health') return;
    const durationMs = Date.now() - startedAt;
    const authUser = (req as any).authUser;
    const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
    emitLog(level, 'api_request', {
      requestId: reqId,
      method: req.method,
      path: req.path,
      status: res.statusCode,
      durationMs,
      user: authUser?.username ?? null,
      role: authUser?.role ?? null,
      ip: req.ip || req.socket.remoteAddress || null,
    });
  });
  next();
}
