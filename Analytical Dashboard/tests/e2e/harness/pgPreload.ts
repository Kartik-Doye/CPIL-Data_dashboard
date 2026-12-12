import http from 'node:http';
import { Duplex } from 'node:stream';
import pg from 'pg';
import nodemailer from 'nodemailer';
import whatsappWeb from 'whatsapp-web.js';
import { sharedPgShim, type PgRole } from './pgShim.js';

const USE_SHIM = process.env.E2E_USE_PG_SHIM === '1';
const IPC_BRIDGE = process.env.E2E_IPC_BRIDGE === '1';
const MOCK_TRANSPORTS = process.env.E2E_MOCK_TRANSPORTS === '1';

if (MOCK_TRANSPORTS && process.env.WHATSAPP_API_URL && process.env.WHATSAPP_API_TOKEN) {
  const WaClientProto = (whatsappWeb as any)?.Client?.prototype;
  if (WaClientProto) {
    WaClientProto.initialize = async function patchedWaInitialize() {
      return;
    };
    WaClientProto.destroy = async function patchedWaDestroy() {
      return;
    };
  }
}

function resolveRole(user: unknown): PgRole {
  const u = String(user || '').trim().toLowerCase();
  if (u === 'bot_reader') return 'bot_reader';
  if (u === 'admin' || u === 'postgres') return 'admin';
  return 'bot_loader';
}

function createShimClient(role: PgRole) {
  const clientId = `${role}-${Math.random().toString(36).slice(2, 8)}`;
  return {
    role,
    query: async (sqlOrCfg: string | { text: string; values?: any[] }, params?: any[]) => {
      const sql = typeof sqlOrCfg === 'string' ? sqlOrCfg : sqlOrCfg.text;
      const values = typeof sqlOrCfg === 'string' ? (params ?? []) : (sqlOrCfg.values ?? []);
      return sharedPgShim.query(sql, values, role, clientId);
    },
    release: () => {},
    end: async () => {},
    on: () => {},
  };
}

if (USE_SHIM) {
  const PoolProto = pg.Pool.prototype as any;
  const ClientProto = pg.Client.prototype as any;

  PoolProto.connect = async function patchedPoolConnect() {
    const role = resolveRole(this?.options?.user);
    return createShimClient(role);
  };

  PoolProto.query = async function patchedPoolQuery(
    sqlOrCfg: string | { text: string; values?: any[] },
    params?: any[],
  ) {
    const role = resolveRole(this?.options?.user);
    const sql = typeof sqlOrCfg === 'string' ? sqlOrCfg : sqlOrCfg.text;
    const values = typeof sqlOrCfg === 'string' ? (params ?? []) : (sqlOrCfg.values ?? []);
    return sharedPgShim.query(sql, values, role, 'pool');
  };

  PoolProto.end = async function patchedPoolEnd() {
    return;
  };

  ClientProto.connect = async function patchedClientConnect() {
    return;
  };

  ClientProto.query = async function patchedClientQuery(
    sqlOrCfg: string | { text: string; values?: any[] },
    params?: any[],
  ) {
    const role = resolveRole(this?.user);
    const sql = typeof sqlOrCfg === 'string' ? sqlOrCfg : sqlOrCfg.text;
    const values = typeof sqlOrCfg === 'string' ? (params ?? []) : (sqlOrCfg.values ?? []);
    return sharedPgShim.query(sql, values, role, 'client');
  };

  ClientProto.end = async function patchedClientEnd() {
    return;
  };
}

export interface CapturedWhatsAppGatewayCall {
  url: string;
  to: string;
  message: string;
  authorization: string;
  timestamp: string;
}

export interface CapturedEmailCall {
  from: string;
  to: string | string[];
  cc?: string | string[];
  subject: string;
  text: string;
  html: string;
  attachmentNames: string[];
  timestamp: string;
}

export interface CapturedGeminiCall {
  url: string;
  endpointType: 'vertex_express' | 'ai_studio';
  apiKeyPrefix: string;
  promptSnippet: string;
  timestamp: string;
}

const capturedWhatsAppCalls: CapturedWhatsAppGatewayCall[] = [];
const capturedEmails: CapturedEmailCall[] = [];
const capturedGeminiCalls: CapturedGeminiCall[] = [];
let mockConfig = {
  failEmailWith: '' as string,
  failWhatsAppWith: '' as string,
  geminiStatus: 200,
  geminiBody: null as any,
};

if (MOCK_TRANSPORTS) {
  const originalFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const waUrl = process.env.WHATSAPP_API_URL || '';

    if (waUrl && url === waUrl) {
      if (mockConfig.failWhatsAppWith) {
        return new Response(mockConfig.failWhatsAppWith, { status: 500 });
      }
      const headers = new Headers(init?.headers || {});
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : {};
      capturedWhatsAppCalls.push({
        url,
        to: String(parsedBody.to || parsedBody.recipient || ''),
        message: String(parsedBody.message || parsedBody.body || ''),
        authorization: headers.get('authorization') || '',
        timestamp: new Date().toISOString(),
      });
      return new Response(JSON.stringify({ ok: true, id: `mock-wa-${capturedWhatsAppCalls.length}` }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    if (
      url.startsWith('https://aiplatform.googleapis.com/')
      || url.startsWith('https://generativelanguage.googleapis.com/')
    ) {
      const headers = new Headers(init?.headers || {});
      const key = headers.get('x-goog-api-key') || '';
      const bodyObj = init?.body ? JSON.parse(String(init.body)) : {};
      const promptText = String(bodyObj?.contents?.[0]?.parts?.[0]?.text || '');
      capturedGeminiCalls.push({
        url,
        endpointType: url.includes('aiplatform.googleapis.com') ? 'vertex_express' : 'ai_studio',
        apiKeyPrefix: key.slice(0, 4),
        promptSnippet: promptText.slice(0, 200),
        timestamp: new Date().toISOString(),
      });

      if (mockConfig.geminiStatus !== 200) {
        return new Response(JSON.stringify({ error: { message: `Mock HTTP ${mockConfig.geminiStatus}` } }), {
          status: mockConfig.geminiStatus,
          headers: { 'content-type': 'application/json' },
        });
      }

      const payload = mockConfig.geminiBody ?? {
        executive_board_memo: 'Deterministic verified board memo.',
        executive_board_memo_hi: 'सत्यापित बोर्ड मेमो।',
        recommendations: [],
      };
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    return originalFetch(input, init);
  };

  (nodemailer as any).createTransport = () => ({
    sendMail: async (mailOptions: any) => {
      if (mockConfig.failEmailWith) {
        throw new Error(mockConfig.failEmailWith);
      }
      capturedEmails.push({
        from: String(mailOptions?.from || ''),
        to: mailOptions?.to,
        cc: mailOptions?.cc,
        subject: String(mailOptions?.subject || ''),
        text: String(mailOptions?.text || ''),
        html: String(mailOptions?.html || ''),
        attachmentNames: Array.isArray(mailOptions?.attachments)
          ? mailOptions.attachments.map((a: any) => String(a?.filename || ''))
          : [],
        timestamp: new Date().toISOString(),
      });
      return { messageId: `<mock-${capturedEmails.length}@gogas.local>`, accepted: mailOptions?.to || [] };
    },
  });
}

let capturedServer: http.Server | null = null;

if (IPC_BRIDGE && typeof process.send === 'function') {
  const originalListen = http.Server.prototype.listen;
  http.Server.prototype.listen = function patchedListen(this: http.Server, ...args: any[]) {
    capturedServer = this;
    const result = originalListen.apply(this, args as any);
    this.once('listening', () => {
      const addr = this.address();
      const port = typeof addr === 'object' && addr ? addr.port : Number(process.env.PORT || 0);
      process.send?.({ type: 'server-listening', port });
    });
    return result;
  };

  const dispatchHttpViaIpc = async (reqMsg: {
    id: string;
    method: string;
    url: string;
    headers?: Record<string, string>;
    body?: string;
    remoteAddress?: string;
  }) => {
    if (!capturedServer) {
      process.send?.({
        type: 'http-response',
        id: reqMsg.id,
        statusCode: 503,
        headers: {},
        body: JSON.stringify({ error: 'Server not initialized yet' }),
      });
      return;
    }

    const bodyBuffer = reqMsg.body ? Buffer.from(reqMsg.body, 'utf-8') : Buffer.alloc(0);
    const socket = new Duplex({
      read() {},
      write(_chunk, _enc, cb) {
        cb();
      },
    }) as any;
    socket.remoteAddress = reqMsg.remoteAddress ?? '127.0.0.1';
    socket.remotePort = 54321;
    socket.destroy = () => {};

    const incoming = new http.IncomingMessage(socket);
    incoming.method = reqMsg.method.toUpperCase();
    incoming.url = reqMsg.url;
    incoming.headers = {
      host: `127.0.0.1:${process.env.PORT || 5050}`,
      ...(reqMsg.headers || {}),
    };
    if (bodyBuffer.length > 0 && !incoming.headers['content-length']) {
      incoming.headers['content-length'] = String(bodyBuffer.length);
    }

    const res = new http.ServerResponse(incoming);
    res.assignSocket(socket);
    const chunks: Buffer[] = [];
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    res.write = ((chunk: any, encoding?: any, cb?: any) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof encoding === 'string' ? encoding as BufferEncoding : 'utf-8'));
      }
      return origWrite(chunk, encoding, cb);
    }) as any;

    res.end = ((chunk?: any, encoding?: any, cb?: any) => {
      if (chunk && typeof chunk !== 'function') {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof encoding === 'string' ? encoding as BufferEncoding : 'utf-8'));
      }
      return origEnd(chunk, encoding, cb);
    }) as any;

    res.on('finish', () => {
      try {
        res.detachSocket(socket);
      } catch {
        // ignore
      }
      const outHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(res.getHeaders())) {
        if (v !== undefined) outHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
      }
      const rawBuf = Buffer.concat(chunks);
      process.send?.({
        type: 'http-response',
        id: reqMsg.id,
        statusCode: res.statusCode,
        headers: outHeaders,
        body: rawBuf.toString('utf-8'),
        bodyBase64: rawBuf.toString('base64'),
      });
    });

    capturedServer.emit('request', incoming, res);
    if (bodyBuffer.length > 0) {
      incoming.push(bodyBuffer);
    }
    incoming.push(null);
  };

  process.on('message', async (msg: any) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'http-dispatch') {
      await dispatchHttpViaIpc(msg);
    } else if (msg.type === 'db-query') {
      try {
        const result = sharedPgShim.query(msg.sql, msg.params || [], msg.role || 'bot_loader');
        process.send?.({ type: 'db-response', id: msg.id, ok: true, result });
      } catch (err: any) {
        process.send?.({
          type: 'db-response',
          id: msg.id,
          ok: false,
          error: err?.message || String(err),
          code: err?.code,
          constraint: err?.constraint,
        });
      }
    } else if (msg.type === 'db-reset') {
      sharedPgShim.reset();
      process.send?.({ type: 'db-response', id: msg.id, ok: true, result: { rows: [], rowCount: 0 } });
    } else if (msg.type === 'get-captured-transports') {
      process.send?.({
        type: 'transports-response',
        id: msg.id,
        whatsapp: capturedWhatsAppCalls,
        emails: capturedEmails,
        gemini: capturedGeminiCalls,
      });
    } else if (msg.type === 'clear-captured-transports') {
      capturedWhatsAppCalls.length = 0;
      capturedEmails.length = 0;
      capturedGeminiCalls.length = 0;
      process.send?.({ type: 'transports-response', id: msg.id, ok: true });
    } else if (msg.type === 'set-transport-behavior') {
      mockConfig = { ...mockConfig, ...(msg.config || {}) };
      process.send?.({ type: 'transports-response', id: msg.id, ok: true });
    } else if (msg.type === 'shutdown') {
      try {
        capturedServer?.close();
      } catch {
        // ignore close error
      }
      process.exit(0);
    }
  });
}
