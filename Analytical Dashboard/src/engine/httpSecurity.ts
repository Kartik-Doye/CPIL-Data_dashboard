import zlib from 'node:zlib';
import type { NextFunction, Request, Response } from 'express';
import { logError } from './logger.js';

const COMPRESSIBLE_CONTENT_TYPE_RE =
  /^(?:application\/json|text\/|application\/javascript|text\/javascript|application\/xml|image\/svg\+xml)/i;

/**
 * Sets standard production HTTP security headers (`X-Frame-Options`, `X-Content-Type-Options`,
 * `Content-Security-Policy`, `Referrer-Policy`, `Permissions-Policy`, and `HSTS` over HTTPS).
 */
export function securityHeadersMiddleware(req: Request, res: Response, next: NextFunction): void {
  const isProd = process.env.NODE_ENV === 'production';

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');

  const csp = [
    "default-src 'self'",
    isProd ? "script-src 'self'" : "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self' ws: wss:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
  res.setHeader('Content-Security-Policy', csp);

  const forwardedProto = req.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  if (req.secure || forwardedProto === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  next();
}

/**
 * Negotiates Brotli (`br`) or Gzip compression on JSON/text/JS responses exceeding 1024 bytes.
 */
export function compressionMiddleware(req: Request, res: Response, next: NextFunction): void {
  const acceptEncoding = String(req.get('accept-encoding') || '');
  const supportsBr = /\bbr\b/i.test(acceptEncoding);
  const supportsGzip = /\bgzip\b/i.test(acceptEncoding);
  if ((!supportsBr && !supportsGzip) || req.method === 'HEAD') {
    next();
    return;
  }

  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  const origSetHeader = res.setHeader.bind(res);
  const chunks: Buffer[] = [];
  let decided = false;
  let shouldCompress = false;

  const decide = () => {
    if (decided) return;
    decided = true;
    if (res.getHeader('content-encoding')) {
      shouldCompress = false;
      return;
    }
    const contentType = String(res.getHeader('content-type') || '');
    shouldCompress = COMPRESSIBLE_CONTENT_TYPE_RE.test(contentType);
  };

  (res as any).setHeader = (name: string, value: any) => {
    return origSetHeader(name, value);
  };

  (res as any).write = (chunk: any, encodingOrCb?: any, cb?: any): boolean => {
    decide();
    if (!shouldCompress) {
      return origWrite(chunk, encodingOrCb, cb);
    }
    if (chunk !== undefined && chunk !== null) {
      const enc = typeof encodingOrCb === 'string' ? (encodingOrCb as BufferEncoding) : 'utf8';
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), enc));
    }
    if (typeof encodingOrCb === 'function') encodingOrCb();
    else if (typeof cb === 'function') cb();
    return true;
  };

  (res as any).end = (chunk?: any, encodingOrCb?: any, cb?: any): Response => {
    decide();
    if (!shouldCompress) {
      return origEnd(chunk, encodingOrCb, cb);
    }
    if (chunk !== undefined && chunk !== null && typeof chunk !== 'function') {
      const enc = typeof encodingOrCb === 'string' ? (encodingOrCb as BufferEncoding) : 'utf8';
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), enc));
    }
    const raw = Buffer.concat(chunks);
    const callback = typeof chunk === 'function' ? chunk : typeof encodingOrCb === 'function' ? encodingOrCb : cb;

    if (raw.length < 1024) {
      res.setHeader('Content-Length', raw.length);
      return origEnd(raw, callback);
    }

    try {
      const compressed = supportsBr
        ? zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } })
        : zlib.gzipSync(raw, { level: 6 });
      res.removeHeader('Content-Length');
      res.setHeader('Content-Encoding', supportsBr ? 'br' : 'gzip');
      const existingVary = String(res.getHeader('Vary') || '');
      if (!/accept-encoding/i.test(existingVary)) {
        res.setHeader('Vary', existingVary ? `${existingVary}, Accept-Encoding` : 'Accept-Encoding');
      }
      return origEnd(compressed, callback);
    } catch {
      return origEnd(raw, callback);
    }
  };

  next();
}

export interface RateLimiterOptions {
  windowMs: number;
  max: number;
  keyGenerator?: (req: Request) => string;
  skip?: (req: Request) => boolean;
}

/**
 * Sliding-window in-memory rate limiter returning `429` with `Retry-After` and `X-RateLimit-*` headers.
 */
export function createRateLimiter(options: RateLimiterOptions) {
  const hits = new Map<string, number[]>();
  const cleanupTimer = setInterval(() => {
    const cutoff = Date.now() - options.windowMs;
    for (const [key, timestamps] of hits.entries()) {
      const filtered = timestamps.filter((t) => t > cutoff);
      if (filtered.length === 0) hits.delete(key);
      else hits.set(key, filtered);
    }
  }, Math.max(30_000, options.windowMs));
  cleanupTimer.unref?.();

  return (req: Request, res: Response, next: NextFunction): void => {
    if (options.skip?.(req)) {
      next();
      return;
    }

    const now = Date.now();
    const cutoff = now - options.windowMs;
    const key = options.keyGenerator
      ? options.keyGenerator(req)
      : `${req.ip || req.socket.remoteAddress || 'unknown'}:${req.baseUrl}${req.path}`;
    const recent = (hits.get(key) || []).filter((t) => t > cutoff);

    res.setHeader('X-RateLimit-Limit', String(options.max));
    if (recent.length >= options.max) {
      const retryAfterSec = Math.max(1, Math.ceil((recent[0] + options.windowMs - now) / 1000));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: `Too many requests. Please wait ${retryAfterSec}s before trying again.`,
      });
      return;
    }

    recent.push(now);
    hits.set(key, recent);
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, options.max - recent.length)));
    next();
  };
}

/**
 * Global Express error-handling middleware preventing stack traces from leaking to clients.
 */
export function errorHandlerMiddleware(err: any, req: Request, res: Response, _next: NextFunction): void {
  const requestId = (req as any).requestId || null;
  const statusCode = Number(err?.status || err?.statusCode || 500);
  logError('unhandled_express_error', {
    requestId,
    method: req.method,
    path: req.path,
    status: statusCode,
    error: err instanceof Error ? err.message : String(err),
  });
  if (res.headersSent) return;
  res.status(statusCode >= 400 && statusCode < 600 ? statusCode : 500).json({
    error: statusCode >= 500 ? 'Internal server error.' : (err?.message || 'Request failed.'),
    ...(requestId ? { requestId } : {}),
  });
}
