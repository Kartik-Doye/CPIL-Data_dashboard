import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { Duplex } from 'node:stream';
import test from 'node:test';
import {
  compressionMiddleware,
  createRateLimiter,
  securityHeadersMiddleware,
} from './httpSecurity.js';

function createMockReqRes(method = 'GET', url = '/api/test', headers: Record<string, string> = {}) {
  const socket = new Duplex({ read() {}, write(_c, _e, cb) { cb(); } }) as any;
  socket.remoteAddress = '127.0.0.1';
  const req = new http.IncomingMessage(socket) as any;
  req.method = method;
  req.url = url;
  req.baseUrl = '';
  req.path = url;
  req.ip = '127.0.0.1';
  req.headers = headers;
  req.get = (name: string) => headers[name.toLowerCase()];

  const res = new http.ServerResponse(req) as any;
  res.assignSocket(socket);
  const chunks: Buffer[] = [];
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  res.write = (chunk: any, enc?: any, cb?: any) => {
    if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof enc === 'string' ? (enc as BufferEncoding) : 'utf8'));
    return origWrite(chunk, enc, cb);
  };
  res.end = (chunk?: any, enc?: any, cb?: any) => {
    if (chunk && typeof chunk !== 'function') {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof enc === 'string' ? (enc as BufferEncoding) : 'utf8'));
    }
    return origEnd(chunk, enc, cb);
  };
  res.status = (code: number) => {
    res.statusCode = code;
    return res;
  };
  res.json = (obj: any) => {
    if (!res.getHeader('content-type')) res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(obj));
    return res;
  };
  return { req, res, getBuffer: () => Buffer.concat(chunks) };
}

test('httpSecurity securityHeadersMiddleware applies hardened security headers and HSTS behind TLS', () => {
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const { req, res } = createMockReqRes('GET', '/api/health', { 'x-forwarded-proto': 'https' });
    let nextCalled = false;
    securityHeadersMiddleware(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    assert.equal(res.getHeader('x-content-type-options'), 'nosniff');
    assert.equal(res.getHeader('x-frame-options'), 'DENY');
    assert.match(String(res.getHeader('content-security-policy')), /frame-ancestors 'none'/);
    assert.match(String(res.getHeader('content-security-policy')), /script-src 'self'/);
    assert.doesNotMatch(String(res.getHeader('content-security-policy')), /unsafe-eval/);
    assert.match(String(res.getHeader('strict-transport-security')), /max-age=31536000/);
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
});

test('httpSecurity compressionMiddleware compresses large JSON with Brotli/Gzip and skips tiny bodies', () => {
  const { req, res, getBuffer } = createMockReqRes('GET', '/api/telemetry', { 'accept-encoding': 'gzip, br' });
  compressionMiddleware(req, res, () => {
    res.setHeader('content-type', 'application/json');
    const largePayload = JSON.stringify({ data: 'x'.repeat(4000) });
    res.end(largePayload);
  });
  assert.equal(res.getHeader('content-encoding'), 'br');
  const rawBuf = getBuffer();
  assert.ok(rawBuf.length < 500, `Expected compact Brotli payload, got ${rawBuf.length} bytes`);
  assert.equal(zlib.brotliDecompressSync(rawBuf).toString('utf8'), JSON.stringify({ data: 'x'.repeat(4000) }));

  // Tiny body skips compression
  const tiny = createMockReqRes('GET', '/api/health', { 'accept-encoding': 'gzip' });
  compressionMiddleware(tiny.req, tiny.res, () => {
    tiny.res.setHeader('content-type', 'application/json');
    tiny.res.end('{"ok":true}');
  });
  assert.equal(tiny.res.getHeader('content-encoding'), undefined);
});

test('httpSecurity createRateLimiter enforces max window and emits Retry-After on 429', () => {
  const limiter = createRateLimiter({ windowMs: 60_000, max: 2 });
  for (let i = 0; i < 2; i++) {
    const { req, res } = createMockReqRes('POST', '/api/auth/login');
    let nextCount = 0;
    limiter(req, res, () => { nextCount += 1; });
    assert.equal(nextCount, 1);
    assert.equal(res.getHeader('x-ratelimit-remaining'), String(1 - i));
  }

  const blocked = createMockReqRes('POST', '/api/auth/login');
  let blockedNext = false;
  limiter(blocked.req, blocked.res, () => { blockedNext = true; });
  assert.equal(blockedNext, false);
  assert.equal(blocked.res.statusCode, 429);
  assert.ok(Number(blocked.res.getHeader('retry-after')) >= 1);
});
