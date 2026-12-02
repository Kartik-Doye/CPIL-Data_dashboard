import pg from 'pg';
import {
  DB_HOST,
  DB_PORT,
  DB_NAME,
  DB_USER,
  DB_PASSWORD,
  DB_LOADER_USER,
  DB_LOADER_PASSWORD,
} from '../../../src/engine/config.js';
import { PgShimDatabase, type PgQueryResult, type PgRole } from './pgShim.js';

export type DbMode = 'live' | 'shim';

export interface DbAdapter {
  mode: DbMode;
  shim: PgShimDatabase | null;
  queryReader: <T = Record<string, any>>(sql: string, params?: any[]) => Promise<T[]>;
  queryLoader: <T = Record<string, any>>(sql: string, params?: any[]) => Promise<T[]>;
  withLoaderTransaction: <T>(
    work: (client: { query: <R = Record<string, any>>(sql: string, params?: any[]) => Promise<PgQueryResult<R>> }) => Promise<T>,
  ) => Promise<T>;
  executeScript: (sqlScript: string, role?: PgRole) => Promise<void>;
  reset: () => Promise<void>;
  close: () => Promise<void>;
}

function isLiveRequested(): boolean {
  return process.argv.includes('--live') || process.env.E2E_LIVE_DB === '1';
}

function isSandboxOrOfflineError(err: unknown): boolean {
  const code = String((err as any)?.code || '');
  const msg = String((err as any)?.message || err || '');
  return (
    code === 'EACCES'
    || code === 'ECONNREFUSED'
    || code === 'ETIMEDOUT'
    || /EACCES|ECONNREFUSED|ETIMEDOUT|timeout/i.test(msg)
  );
}

export async function probeLivePostgres(timeoutMs = 1500): Promise<{ ok: boolean; error?: Error }> {
  const client = new pg.Client({
    host: DB_HOST,
    port: DB_PORT,
    database: DB_NAME,
    user: DB_USER,
    password: DB_PASSWORD,
    connectionTimeoutMillis: timeoutMs,
  });
  try {
    await client.connect();
    await client.query('SELECT 1');
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err instanceof Error ? err : new Error(String(err)) };
  } finally {
    await client.end().catch(() => {});
  }
}

export async function createDbAdapter(options?: {
  forceLive?: boolean;
  forceShim?: boolean;
}): Promise<DbAdapter> {
  const wantLive = options?.forceLive ?? isLiveRequested();
  const forceShim = options?.forceShim ?? false;

  if (!forceShim) {
    const probe = await probeLivePostgres();
    if (probe.ok) {
      const readerPool = new pg.Pool({
        host: DB_HOST,
        port: DB_PORT,
        database: DB_NAME,
        user: DB_USER,
        password: DB_PASSWORD,
        connectionTimeoutMillis: 3000,
      });
      const loaderPool = new pg.Pool({
        host: DB_HOST,
        port: DB_PORT,
        database: DB_NAME,
        user: DB_LOADER_USER,
        password: DB_LOADER_PASSWORD,
        connectionTimeoutMillis: 3000,
      });

      return {
        mode: 'live',
        shim: null,
        queryReader: async <T = Record<string, any>>(sql: string, params: any[] = []) => {
          const res = await readerPool.query(sql, params);
          return res.rows as T[];
        },
        queryLoader: async <T = Record<string, any>>(sql: string, params: any[] = []) => {
          const res = await loaderPool.query(sql, params);
          return res.rows as T[];
        },
        withLoaderTransaction: async <T>(work: (client: any) => Promise<T>) => {
          const client = await loaderPool.connect();
          try {
            await client.query('BEGIN');
            const out = await work(client);
            await client.query('COMMIT');
            return out;
          } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
          } finally {
            client.release();
          }
        },
        executeScript: async (sqlScript: string) => {
          await loaderPool.query(sqlScript);
        },
        reset: async () => {
          // Live PG is never wiped wholesale by adapter.reset()
        },
        close: async () => {
          await readerPool.end();
          await loaderPool.end();
        },
      };
    }

    if (wantLive) {
      throw new Error(
        `Live PostgreSQL mode requested (--live / E2E_LIVE_DB=1), but connection to ${DB_HOST}:${DB_PORT}/${DB_NAME} failed: ${probe.error?.message}`,
      );
    }

    if (probe.error && !isSandboxOrOfflineError(probe.error)) {
      throw probe.error;
    }
  }

  const shim = new PgShimDatabase();
  return {
    mode: 'shim',
    shim,
    queryReader: async <T = Record<string, any>>(sql: string, params: any[] = []) => {
      return shim.query<T>(sql, params, 'bot_reader').rows;
    },
    queryLoader: async <T = Record<string, any>>(sql: string, params: any[] = []) => {
      return shim.query<T>(sql, params, 'bot_loader').rows;
    },
    withLoaderTransaction: async <T>(work: (client: any) => Promise<T>) => {
      return shim.withTransaction('bot_loader', async () =>
        work({
          query: async <R = Record<string, any>>(sql: string, params: any[] = []) =>
            shim.query<R>(sql, params, 'bot_loader', 'tx-loader'),
        }),
      );
    },
    executeScript: async (sqlScript: string, role: PgRole = 'admin') => {
      shim.executeScript(sqlScript, role);
    },
    reset: async () => {
      shim.reset();
    },
    close: async () => {
      // No sockets to close in shim mode
    },
  };
}
