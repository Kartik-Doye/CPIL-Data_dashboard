import crypto from 'node:crypto';
import { APP_SECRET_KEY, DB_LOADER_PASSWORD, DB_PASSWORD } from './config.js';

const ENCRYPTED_PREFIX = 'enc:v1:';
const FIXED_SALT = 'go-gas-executive-suite-vault-v1';

let cachedKey: { seed: string; key: Buffer } | null = null;
let warnedEphemeralKey = false;

/**
 * Derives the 32-byte AES-256-GCM encryption key from APP_SECRET_KEY (or fallback server secrets).
 */
export function getServerVaultKey(): Buffer {
  const explicit = APP_SECRET_KEY || process.env.APP_SECRET_KEY?.trim() || '';
  const seed =
    explicit ||
    DB_LOADER_PASSWORD ||
    DB_PASSWORD ||
    process.env.BOT_LOADER_PASSWORD ||
    process.env.BOT_READER_PASSWORD ||
    'gogas-local-dev-key';

  if (!explicit && process.env.NODE_ENV === 'production' && process.env.E2E_IPC_BRIDGE !== '1' && !warnedEphemeralKey) {
    warnedEphemeralKey = true;
    console.warn('[SECURITY] APP_SECRET_KEY is not explicitly set in .env; deriving vault key from DB secret.');
  }

  if (cachedKey && cachedKey.seed === seed) {
    return cachedKey.key;
  }
  const key = crypto.scryptSync(seed, FIXED_SALT, 32);
  cachedKey = { seed, key };
  return key;
}

/**
 * Returns true if the supplied string is formatted as an encrypted vault payload (`enc:v1:...`).
 */
export function isEncryptedSecret(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith(ENCRYPTED_PREFIX);
}

/**
 * Encrypts a sensitive string using AES-256-GCM. Returns an empty string for empty input.
 */
export function encryptSecret(plaintext: string): string {
  const raw = String(plaintext || '');
  if (!raw) return '';
  if (isEncryptedSecret(raw)) return raw;

  const key = getServerVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(raw, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${ENCRYPTED_PREFIX}${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypts an AES-256-GCM vault string (`enc:v1:...`), or returns legacy plaintext untouched.
 */
export function decryptSecret(stored: unknown): string {
  if (typeof stored !== 'string' || !stored) return '';
  if (!isEncryptedSecret(stored)) return stored;

  const payload = stored.slice(ENCRYPTED_PREFIX.length);
  const parts = payload.split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted secret envelope.');
  }
  const [ivHex, tagHex, cipherHex] = parts;
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(tagHex, 'hex');
  const ciphertext = Buffer.from(cipherHex, 'hex');
  const key = getServerVaultKey();

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}
