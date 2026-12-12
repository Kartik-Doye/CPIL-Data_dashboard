import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import {
  getRepoRoot,
  restoreRuntimeArtifacts,
  snapshotWorkspaceIntegrity,
  verifyWorkspaceIntegrity,
  type WorkspaceIntegritySnapshot,
} from './envGuard.js';
import type { PgQueryResult, PgRole } from './pgShim.js';
import type {
  CapturedEmailCall,
  CapturedGeminiCall,
  CapturedWhatsAppGatewayCall,
} from './pgPreload.js';

export interface ServerRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  remoteAddress?: string;
}

export interface ServerResponsePayload {
  status: number;
  headers: Record<string, string>;
  text: string;
  json: <T = any>() => T;
}

export interface ServerLoginResult {
  status: number;
  cookie: string;
  csrfToken: string;
  user: any;
  headers: Record<string, string>;
}

export interface ServerHarnessHandle {
  port: number;
  baseUrl: string;
  pid: number | undefined;
  request: (urlPath: string, opts?: ServerRequestOptions) => Promise<ServerResponsePayload>;
  login: (username?: string, password?: string, remoteAddress?: string) => Promise<ServerLoginResult>;
  adminHeaders: (extra?: Record<string, string>) => Promise<Record<string, string>>;
  dbQuery: <T = Record<string, any>>(sql: string, params?: any[], role?: PgRole) => Promise<PgQueryResult<T>>;
  dbReset: () => Promise<void>;
  getCapturedTransports: () => Promise<{
    whatsapp: CapturedWhatsAppGatewayCall[];
    emails: CapturedEmailCall[];
    gemini: CapturedGeminiCall[];
  }>;
  clearCapturedTransports: () => Promise<void>;
  setTransportBehavior: (config: {
    failEmailWith?: string;
    failWhatsAppWith?: string;
    geminiStatus?: number;
    geminiBody?: any;
  }) => Promise<void>;
  getLogs: () => { stdout: string; stderr: string };
  stop: () => Promise<void>;
}

async function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

export interface StartServerHarnessOptions {
  usePgShim?: boolean;
  nodeEnv?: 'development' | 'production';
  whatsappApiUrl?: string;
  whatsappApiToken?: string;
  geminiApiKey?: string;
  mockTransports?: boolean;
  extraEnv?: Record<string, string>;
  startupTimeoutMs?: number;
}

export async function startServerHarness(
  options: StartServerHarnessOptions = {},
): Promise<ServerHarnessHandle> {
  const repoRoot = getRepoRoot();
  const snapshot: WorkspaceIntegritySnapshot = snapshotWorkspaceIntegrity(repoRoot);
  const port = await allocateFreePort();
  const usePgShim = options.usePgShim ?? process.env.E2E_LIVE_DB !== '1';
  const mockTransports = options.mockTransports ?? true;

  const tsxLoaderUrl = pathToFileURL(
    path.join(repoRoot, 'node_modules/tsx/dist/loader.mjs'),
  ).href;
  const pgPreloadUrl = pathToFileURL(
    path.join(repoRoot, 'Analytical Dashboard/tests/e2e/harness/pgPreload.ts'),
  ).href;
  const serverEntry = path.join(repoRoot, 'Analytical Dashboard/server.ts');

  const whatsappApiUrl = options.whatsappApiUrl ?? `http://127.0.0.1:${port}/__mock_wa`;
  const whatsappApiToken = options.whatsappApiToken ?? 'e2e-mock-wa-token';
  const enableMockWa = Boolean(mockTransports && whatsappApiUrl && whatsappApiToken);

  const adminUsername = options.extraEnv?.ADMIN_BOOTSTRAP_USERNAME || 'admin';
  const adminPassword = options.extraEnv?.ADMIN_BOOTSTRAP_PASSWORD || 'E2eAdmin#2026!Secure';

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(port),
    APP_BASE_URL: `http://127.0.0.1:${port}`,
    WHATSAPP_ENABLED: enableMockWa ? 'true' : 'false',
    WHATSAPP_API_URL: whatsappApiUrl,
    WHATSAPP_API_TOKEN: whatsappApiToken,
    WHATSAPP_RECIPIENT_NUMBERS: process.env.WHATSAPP_RECIPIENT_NUMBERS || '919876543210',
    WHATSAPP_AUTH_DIRECTORY: path.join(os.tmpdir(), `gogas-e2e-noop-wa-auth-${port}`),
    WHATSAPP_CHROME_EXECUTABLE_PATH: '',
    DISABLE_HMR: 'true',
    NODE_ENV: options.nodeEnv ?? 'production',
    E2E_USE_PG_SHIM: usePgShim ? '1' : '0',
    E2E_IPC_BRIDGE: '1',
    E2E_MOCK_TRANSPORTS: mockTransports ? '1' : '0',
    ADMIN_BOOTSTRAP_USERNAME: adminUsername,
    ADMIN_BOOTSTRAP_PASSWORD: adminPassword,
    APP_SECRET_KEY: process.env.APP_SECRET_KEY || 'e2e-deterministic-vault-secret-key-32b',
    CRON_ENABLED: 'false',
    BOT_LOADER_PASSWORD:
      usePgShim && (!process.env.BOT_LOADER_PASSWORD || process.env.BOT_LOADER_PASSWORD === 'CHANGE_ME_LOADER')
        ? 'e2e-loader-secret'
        : (process.env.BOT_LOADER_PASSWORD || 'e2e-loader-secret'),
    REPORT_SENDER_EMAIL: process.env.REPORT_SENDER_EMAIL || 'e2e-sender@gogas.local',
    REPORT_RECIPIENT_EMAILS: process.env.REPORT_RECIPIENT_EMAILS || 'cmd@gogas.local',
    REPORT_SENDER_APP_PASSWORD: process.env.REPORT_SENDER_APP_PASSWORD || 'e2eapppassword16',
    ...(options.geminiApiKey !== undefined ? { GEMINI_API_KEY: options.geminiApiKey } : {}),
    ...(options.extraEnv || {}),
  };

  let stdout = '';
  let stderr = '';
  let useIpcHttpOnly = false;
  let ipcSeq = 0;

  const pendingIpc = new Map<string, { resolve: (val: any) => void; reject: (err: Error) => void }>();

  const child: ChildProcess = spawn(
    process.execPath,
    ['--import', tsxLoaderUrl, '--import', pgPreloadUrl, serverEntry],
    {
      cwd: repoRoot,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    },
  );

  child.stdout?.on('data', (chunk) => {
    stdout += chunk.toString('utf-8');
  });
  child.stderr?.on('data', (chunk) => {
    stderr += chunk.toString('utf-8');
  });

  let listeningResolve: (() => void) | null = null;
  let listeningReject: ((err: Error) => void) | null = null;
  const listeningPromise = new Promise<void>((resolve, reject) => {
    listeningResolve = resolve;
    listeningReject = reject;
  });

  child.on('message', (msg: any) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'server-listening') {
      listeningResolve?.();
      listeningResolve = null;
      return;
    }
    if (msg.id && pendingIpc.has(msg.id)) {
      const waiter = pendingIpc.get(msg.id)!;
      pendingIpc.delete(msg.id);
      waiter.resolve(msg);
    }
  });

  child.once('exit', (code, signal) => {
    const err = new Error(
      `server.ts child exited early (code=${code}, signal=${signal}). stderr=${stderr.slice(-400)}`,
    );
    if (listeningReject) {
      listeningReject(err);
      listeningReject = null;
    }
    for (const waiter of pendingIpc.values()) {
      waiter.reject(err);
    }
    pendingIpc.clear();
  });

  const timeoutMs = options.startupTimeoutMs ?? 90000;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      listeningPromise,
      new Promise<never>((_, reject) => {
        startupTimer = setTimeout(
          () => reject(new Error(`Timed out waiting for server.ts startup after ${timeoutMs}ms.\nstdout=${stdout.slice(-600)}\nstderr=${stderr.slice(-600)}`)),
          timeoutMs,
        );
        startupTimer.unref?.();
      }),
    ]);
  } catch (err) {
    try {
      child.kill('SIGKILL');
    } catch {
      // ignore
    }
    restoreRuntimeArtifacts(snapshot);
    throw err;
  } finally {
    if (startupTimer) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
  }

  const sendIpc = <T = any>(payload: Record<string, any>): Promise<T> => {
    if (!child.connected) {
      return Promise.reject(new Error('Child server IPC channel is closed'));
    }
    const id = `ipc-${++ipcSeq}`;
    return new Promise<T>((resolve, reject) => {
      pendingIpc.set(id, { resolve, reject });
      child.send({ ...payload, id }, (err) => {
        if (err) {
          pendingIpc.delete(id);
          reject(err);
        }
      });
    });
  };

  const requestViaIpc = async (urlPath: string, opts: ServerRequestOptions = {}): Promise<ServerResponsePayload> => {
    const method = (opts.method || 'GET').toUpperCase();
    const headers: Record<string, string> = { ...(opts.headers || {}) };
    let bodyStr: string | undefined;
    if (opts.body !== undefined) {
      if (typeof opts.body === 'string') {
        bodyStr = opts.body;
      } else {
        bodyStr = JSON.stringify(opts.body);
        if (!headers['content-type'] && !headers['Content-Type']) {
          headers['content-type'] = 'application/json';
        }
      }
    }
    const resp = await sendIpc<{
      statusCode: number;
      headers: Record<string, string>;
      body: string;
      bodyBase64?: string;
    }>({
      type: 'http-dispatch',
      method,
      url: urlPath.startsWith('/') ? urlPath : `/${urlPath}`,
      headers,
      body: bodyStr,
      remoteAddress: opts.remoteAddress ?? '127.0.0.1',
    });

    const respHeaders = resp.headers || {};
    let decodedText = resp.body || '';
    if (resp.bodyBase64) {
      let rawBuf = Buffer.from(resp.bodyBase64, 'base64');
      const enc = String(respHeaders['content-encoding'] || '').toLowerCase();
      if (enc === 'br') {
        rawBuf = zlib.brotliDecompressSync(rawBuf);
      } else if (enc === 'gzip') {
        rawBuf = zlib.gunzipSync(rawBuf);
      } else if (enc === 'deflate') {
        rawBuf = zlib.inflateSync(rawBuf);
      }
      decodedText = rawBuf.toString('utf-8');
    }

    return {
      status: resp.statusCode,
      headers: respHeaders,
      text: decodedText,
      json: <T = any>() => JSON.parse(decodedText || 'null') as T,
    };
  };

  const request = async (urlPath: string, opts: ServerRequestOptions = {}): Promise<ServerResponsePayload> => {
    if (opts.remoteAddress || useIpcHttpOnly) {
      return requestViaIpc(urlPath, opts);
    }

    const normalizedPath = urlPath.startsWith('/') ? urlPath : `/${urlPath}`;
    const headers: Record<string, string> = { ...(opts.headers || {}) };
    let bodyStr: string | undefined;
    if (opts.body !== undefined) {
      if (typeof opts.body === 'string') {
        bodyStr = opts.body;
      } else {
        bodyStr = JSON.stringify(opts.body);
        if (!headers['content-type'] && !headers['Content-Type']) {
          headers['content-type'] = 'application/json';
        }
      }
    }

    try {
      const res = await fetch(`http://127.0.0.1:${port}${normalizedPath}`, {
        method: opts.method || 'GET',
        headers,
        body: bodyStr,
        signal: AbortSignal.timeout(15000),
      });
      const text = await res.text();
      const outHeaders: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        outHeaders[k.toLowerCase()] = v;
      });
      return {
        status: res.status,
        headers: outHeaders,
        text,
        json: <T = any>() => JSON.parse(text || 'null') as T,
      };
    } catch (err: any) {
      const code = err?.cause?.code || err?.code;
      if (code === 'EACCES' || code === 'ECONNREFUSED') {
        useIpcHttpOnly = true;
        return requestViaIpc(normalizedPath, opts);
      }
      throw err;
    }
  };

  const stop = async () => {
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      if (child.connected) {
        child.send({ type: 'shutdown' });
      }
      await Promise.race([
        new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.killed) resolve();
          else child.once('exit', () => resolve());
        }),
        new Promise<void>((resolve) => {
          killTimer = setTimeout(() => {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore kill error
            }
            resolve();
          }, 3000);
          killTimer.unref?.();
        }),
      ]);
    } finally {
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
      restoreRuntimeArtifacts(snapshot);
      verifyWorkspaceIntegrity(snapshot);
    }
  };

  let cachedAdminAuth: { cookie: string; csrfToken: string } | null = null;

  const login = async (
    username = adminUsername,
    password = adminPassword,
    remoteAddress?: string,
  ): Promise<ServerLoginResult> => {
    const res = await request('/api/auth/login', {
      method: 'POST',
      ...(remoteAddress ? { remoteAddress } : {}),
      body: { username, password },
    });
    const setCookieHeader = res.headers['set-cookie'] || '';
    const match = setCookieHeader.match(/gogas_session=[^;,\s]+/);
    const cookie = match ? match[0] : '';
    let parsed: any = null;
    try {
      parsed = res.json();
    } catch {
      parsed = null;
    }
    return {
      status: res.status,
      cookie,
      csrfToken: parsed?.csrfToken || '',
      user: parsed?.user || null,
      headers: res.headers,
    };
  };

  const adminHeaders = async (extra: Record<string, string> = {}): Promise<Record<string, string>> => {
    if (!cachedAdminAuth || !cachedAdminAuth.cookie) {
      const auth = await login(adminUsername, adminPassword);
      if (auth.status !== 200 || !auth.cookie || !auth.csrfToken) {
        throw new Error(`E2E admin login failed (status=${auth.status})`);
      }
      cachedAdminAuth = { cookie: auth.cookie, csrfToken: auth.csrfToken };
    }
    return {
      cookie: cachedAdminAuth.cookie,
      'x-csrf-token': cachedAdminAuth.csrfToken,
      ...extra,
    };
  };

  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    pid: child.pid,
    request,
    login,
    adminHeaders,
    dbQuery: async <T = Record<string, any>>(sql: string, params: any[] = [], role: PgRole = 'bot_loader') => {
      const resp = await sendIpc<{ ok: boolean; result?: PgQueryResult<T>; error?: string; code?: string }>({
        type: 'db-query',
        sql,
        params,
        role,
      });
      if (!resp.ok) {
        const err: any = new Error(resp.error || 'DB query failed in child');
        err.code = resp.code;
        throw err;
      }
      return resp.result!;
    },
    dbReset: async () => {
      cachedAdminAuth = null;
      await sendIpc({ type: 'db-reset' });
    },
    getCapturedTransports: async () => {
      const resp = await sendIpc<{
        whatsapp: CapturedWhatsAppGatewayCall[];
        emails: CapturedEmailCall[];
        gemini: CapturedGeminiCall[];
      }>({ type: 'get-captured-transports' });
      return {
        whatsapp: resp.whatsapp || [],
        emails: resp.emails || [],
        gemini: resp.gemini || [],
      };
    },
    clearCapturedTransports: async () => {
      await sendIpc({ type: 'clear-captured-transports' });
    },
    setTransportBehavior: async (config) => {
      await sendIpc({ type: 'set-transport-behavior', config });
    },
    getLogs: () => ({ stdout, stderr }),
    stop,
  };
}
