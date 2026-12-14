import fs from 'node:fs';
import path from 'node:path';
import { isLoaderConfigured, query, queryLoader } from './db.js';
import { updateJsonFile } from './asyncFileStore.js';
import { decryptSecret, encryptSecret, isEncryptedSecret } from './secretVault.js';
import { resolveProjectRoot } from './projectRoot.js';

const PROJECT_ROOT = resolveProjectRoot(import.meta.url);
export const RUNTIME_SETTINGS_PATH = path.join(PROJECT_ROOT, '.runtime_settings.json');

const memorySettings = new Map<string, any>();
const pendingPersistOps = new Set<Promise<unknown>>();

const SENSITIVE_SETTING_FIELDS: Record<string, string[]> = {
  email_config: ['appPassword'],
  ai_advisor_config: ['geminiApiKey'],
};

function scrubForDisk(key: string, value: any): any {
  const secretFields = SENSITIVE_SETTING_FIELDS[key];
  if (!secretFields || !value || typeof value !== 'object') {
    return value;
  }
  const cloned = { ...value };
  for (const field of secretFields) {
    if (field in cloned) {
      delete cloned[field];
    }
  }
  return cloned;
}

function encryptSecretsForDb(key: string, value: any): any {
  const secretFields = SENSITIVE_SETTING_FIELDS[key];
  if (!secretFields || !value || typeof value !== 'object') {
    return value;
  }
  const cloned: Record<string, any> = { ...value };
  for (const field of secretFields) {
    const raw = cloned[field];
    if (typeof raw === 'string' && raw.trim() && !isEncryptedSecret(raw)) {
      cloned[field] = encryptSecret(raw.trim());
    }
  }
  return cloned;
}

function decryptSecretsFromDb(key: string, value: any): any {
  const secretFields = SENSITIVE_SETTING_FIELDS[key];
  if (!secretFields || !value || typeof value !== 'object') {
    return value;
  }
  const cloned: Record<string, any> = { ...value };
  for (const field of secretFields) {
    const raw = cloned[field];
    if (typeof raw === 'string' && raw.trim()) {
      try {
        cloned[field] = decryptSecret(raw.trim());
      } catch {
        // Leave empty if key cannot decrypt
        cloned[field] = '';
      }
    }
  }
  return cloned;
}

/**
 * Synchronously reads non-secret runtime settings from `.runtime_settings.json` for boot/read fallbacks.
 */
export function readDiskSettingsSync(): Record<string, any> {
  try {
    if (!fs.existsSync(RUNTIME_SETTINGS_PATH)) return {};
    const parsed = JSON.parse(fs.readFileSync(RUNTIME_SETTINGS_PATH, 'utf-8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, any>;
    }
  } catch {
    // Ignore malformed disk cache
  }
  return {};
}

/**
 * Reads a setting synchronously from memory cache first, then disk fallback (never exposing DB async wait).
 */
export function getSettingSync<T = any>(key: string, defaultValue: T): T {
  if (memorySettings.has(key)) {
    return memorySettings.get(key) as T;
  }
  const disk = readDiskSettingsSync();
  if (disk[key] !== undefined && disk[key] !== null) {
    const decrypted = decryptSecretsFromDb(key, disk[key]);
    memorySettings.set(key, decrypted);
    return decrypted as T;
  }
  return defaultValue;
}

/**
 * Queues a non-blocking write to disk (scrubbing plaintext secrets) and PostgreSQL `public.settings`.
 */
export function setSettingFireAndForget(key: string, value: any, updatedBy = 'system'): void {
  memorySettings.set(key, value);
  const diskValue = scrubForDisk(key, value);
  const dbValue = encryptSecretsForDb(key, value);

  const p = Promise.all([
    updateJsonFile<Record<string, any>>(
      RUNTIME_SETTINGS_PATH,
      (curr) => ({ ...curr, [key]: diskValue }),
      {},
    ).catch(() => undefined),
    isLoaderConfigured()
      ? queryLoader(
          `INSERT INTO settings (key, value, version, updated_by, updated_at)
           VALUES ($1, $2::jsonb, 1, $3, NOW())
           ON CONFLICT (key) DO UPDATE SET
             value = EXCLUDED.value,
             version = settings.version + 1,
             updated_by = EXCLUDED.updated_by,
             updated_at = NOW()`,
          [key, JSON.stringify(dbValue), updatedBy],
        ).catch(() => undefined)
      : Promise.resolve(),
  ]);
  pendingPersistOps.add(p);
  void p.finally(() => pendingPersistOps.delete(p));
}

/**
 * Waits for any queued background settings writes to finish (useful during graceful shutdown or tests).
 */
export async function flushPendingSettingsWrites(): Promise<void> {
  if (pendingPersistOps.size === 0) return;
  await Promise.allSettled(Array.from(pendingPersistOps));
}

export class SettingsVersionConflictError extends Error {
  currentVersion: number;
  constructor(key: string, currentVersion: number) {
    super(`Setting "${key}" was modified by another user (current version: ${currentVersion}). Refresh and try again.`);
    this.name = 'SettingsVersionConflictError';
    this.currentVersion = currentVersion;
  }
}

/**
 * Loads a setting with its optimistic version from PostgreSQL `public.settings` (or disk fallback).
 */
export async function loadAppSettingWithMeta<T = any>(
  key: string,
  defaultValue: T,
  bypassMemoryCache = false,
): Promise<{ value: T; version: number; updatedBy: string | null; updatedAt: string | null }> {
  if (!bypassMemoryCache && memorySettings.has(key)) {
    const cached = memorySettings.get(key) as T;
    try {
      const metaRows = await query<{ version: number; updated_by: string | null; updated_at: string | null }>(
        'SELECT version, updated_by, updated_at FROM settings WHERE key = $1',
        [key],
      );
      if (metaRows.length > 0) {
        return {
          value: cached,
          version: Number(metaRows[0].version || 1),
          updatedBy: metaRows[0].updated_by || null,
          updatedAt: metaRows[0].updated_at || null,
        };
      }
    } catch {
      // Ignore DB lookup fallback
    }
    return { value: cached, version: 1, updatedBy: null, updatedAt: null };
  }

  try {
    const rows = await query<{
      value: T;
      version?: number;
      updated_by?: string | null;
      updated_at?: string | null;
    }>('SELECT value, version, updated_by, updated_at FROM settings WHERE key = $1', [key]);
    if (rows.length > 0 && rows[0].value !== undefined && rows[0].value !== null) {
      const decoded = decryptSecretsFromDb(key, rows[0].value);
      memorySettings.set(key, decoded);
      return {
        value: decoded as T,
        version: Number(rows[0].version || 1),
        updatedBy: rows[0].updated_by || null,
        updatedAt: rows[0].updated_at || null,
      };
    }
  } catch {
    // Older schema without version columns or missing table
    try {
      const rows = await query<{ value: T }>('SELECT value FROM settings WHERE key = $1', [key]);
      if (rows.length > 0 && rows[0].value !== undefined && rows[0].value !== null) {
        const decoded = decryptSecretsFromDb(key, rows[0].value);
        memorySettings.set(key, decoded);
        return { value: decoded as T, version: 1, updatedBy: null, updatedAt: null };
      }
    } catch {
      // Fallback to disk
    }
  }

  const disk = readDiskSettingsSync();
  if (disk[key] !== undefined && disk[key] !== null) {
    const decoded = decryptSecretsFromDb(key, disk[key]);
    memorySettings.set(key, decoded);
    return { value: decoded as T, version: 1, updatedBy: null, updatedAt: null };
  }
  return { value: defaultValue, version: 1, updatedBy: null, updatedAt: null };
}

/**
 * Saves a setting to PostgreSQL (with optional optimistic concurrency `expectedVersion`) and scrubbed async disk cache.
 */
export async function saveAppSettingWithMeta<T = any>(
  key: string,
  value: T,
  options?: { expectedVersion?: number; updatedBy?: string },
): Promise<{ version: number; updatedBy: string | null }> {
  const updatedBy = options?.updatedBy || 'system';
  const dbValue = encryptSecretsForDb(key, value);
  const diskValue = scrubForDisk(key, value);
  let nextVersion = 1;

  if (isLoaderConfigured()) {
    try {
      if (options?.expectedVersion !== undefined) {
        const existing = await query<{ version: number }>(
          'SELECT version FROM settings WHERE key = $1',
          [key],
        ).catch(() => []);
        if (existing.length > 0) {
          const currentVer = Number(existing[0].version || 1);
          if (currentVer !== options.expectedVersion) {
            throw new SettingsVersionConflictError(key, currentVer);
          }
          const updated = await queryLoader<{ version: number }>(
            `UPDATE settings
             SET value = $2::jsonb, version = $3, updated_by = $4, updated_at = NOW()
             WHERE key = $1 AND version = $5
             RETURNING version`,
            [key, JSON.stringify(dbValue), currentVer + 1, updatedBy, currentVer],
          );
          if (updated.length === 0) {
            throw new SettingsVersionConflictError(key, currentVer + 1);
          }
          nextVersion = Number(updated[0].version || currentVer + 1);
        } else {
          await queryLoader(
            `INSERT INTO settings (key, value, version, updated_by, updated_at)
             VALUES ($1, $2::jsonb, 1, $3, NOW())
             ON CONFLICT (key) DO UPDATE SET
               value = EXCLUDED.value,
               version = 1,
               updated_by = EXCLUDED.updated_by,
               updated_at = NOW()`,
            [key, JSON.stringify(dbValue), updatedBy],
          );
          nextVersion = 1;
        }
      } else {
        const rows = await queryLoader<{ version?: number }>(
          `INSERT INTO settings (key, value, version, updated_by, updated_at)
           VALUES ($1, $2::jsonb, 1, $3, NOW())
           ON CONFLICT (key) DO UPDATE SET
             value = EXCLUDED.value,
             version = settings.version + 1,
             updated_by = EXCLUDED.updated_by,
             updated_at = NOW()
           RETURNING version`,
          [key, JSON.stringify(dbValue), updatedBy],
        );
        nextVersion = Number(rows[0]?.version || 1);
      }
    } catch (err) {
      if (err instanceof SettingsVersionConflictError) {
        throw err;
      }
      // Best-effort fallback when settings table lacks write grant or new columns
    }
  }

  memorySettings.set(key, value);
  await updateJsonFile<Record<string, any>>(
    RUNTIME_SETTINGS_PATH,
    (curr) => ({ ...curr, [key]: diskValue }),
    {},
  ).catch(() => undefined);

  return { version: nextVersion, updatedBy };
}

/**
 * Migrates any legacy plaintext credentials out of `.runtime_settings.json` into memory & PostgreSQL vault.
 */
export async function scrubLegacyPlaintextDiskSecrets(): Promise<void> {
  const disk = readDiskSettingsSync();
  let needsScrub = false;

  for (const [settingKey, fields] of Object.entries(SENSITIVE_SETTING_FIELDS)) {
    const obj = disk[settingKey];
    if (!obj || typeof obj !== 'object') continue;
    for (const field of fields) {
      if (typeof obj[field] === 'string' && obj[field].trim()) {
        needsScrub = true;
      }
    }
    if (needsScrub) {
      const hydrated = decryptSecretsFromDb(settingKey, obj);
      memorySettings.set(settingKey, hydrated);
      if (isLoaderConfigured()) {
        const encrypted = encryptSecretsForDb(settingKey, hydrated);
        await queryLoader(
          `INSERT INTO settings (key, value, version, updated_by, updated_at)
           VALUES ($1, $2::jsonb, 1, 'vault-migration', NOW())
           ON CONFLICT (key) DO UPDATE SET
             value = EXCLUDED.value,
             updated_by = 'vault-migration',
             updated_at = NOW()`,
          [settingKey, JSON.stringify(encrypted)],
        ).catch(() => undefined);
      }
    }
  }

  if (needsScrub && process.env.E2E_IPC_BRIDGE !== '1') {
    await updateJsonFile<Record<string, any>>(
      RUNTIME_SETTINGS_PATH,
      (curr) => {
        const next = { ...curr };
        for (const key of Object.keys(SENSITIVE_SETTING_FIELDS)) {
          if (next[key]) {
            next[key] = scrubForDisk(key, next[key]);
          }
        }
        return next;
      },
      {},
    ).catch(() => undefined);
  }
}

/**
 * Clears in-memory cached settings (primarily for test isolation).
 */
export function clearRuntimeSettingsCache(): void {
  memorySettings.clear();
}
