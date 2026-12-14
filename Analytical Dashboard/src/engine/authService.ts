import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { NextFunction, Request, Response } from 'express';
import {
  ADMIN_BOOTSTRAP_PASSWORD,
  ADMIN_BOOTSTRAP_USERNAME,
  APP_TRUSTED_HOST_SUFFIXES,
  AUTH_SESSION_TTL_HOURS,
} from './config.js';
import { isLoaderConfigured, query, queryLoader } from './db.js';
import { logWarn } from './logger.js';

export type UserRole = 'ADMIN' | 'EXECUTIVE' | 'STATE_HEAD' | 'TM' | 'LOGISTICS';

export const ALL_USER_ROLES: ReadonlySet<UserRole> = new Set([
  'ADMIN',
  'EXECUTIVE',
  'STATE_HEAD',
  'TM',
  'LOGISTICS',
]);

export interface AuthenticatedUser {
  id: number;
  username: string;
  displayName: string;
  email: string | null;
  role: UserRole;
  assignedStates: string[];
  assignedTm: string | null;
  mustChangePassword: boolean;
}

export interface AuditLogEntry {
  userId?: number | null;
  username?: string | null;
  userRole?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  ipAddress?: string | null;
  details?: Record<string, unknown>;
}

const SESSION_COOKIE_NAME = 'gogas_session';
const MAX_FAILED_LOGIN_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;
const SESSION_CACHE_TTL_MS = 5000;

interface CachedSessionEntry {
  user: AuthenticatedUser;
  csrfToken: string;
  expiresAtMs: number;
  cachedAtMs: number;
}

interface FallbackUserRecord {
  id: number;
  username: string;
  display_name: string;
  email: string | null;
  password_hash: string;
  role: UserRole;
  assigned_states: string[];
  assigned_tm: string | null;
  is_active: boolean;
  must_change_password: boolean;
  failed_login_attempts: number;
  locked_until: string | null;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

const sessionCache = new Map<string, CachedSessionEntry>();
const fallbackSessions = new Map<string, { userId: number; csrfToken: string; expiresAtMs: number }>();
const fallbackUsers = new Map<number, FallbackUserRecord>();
const fallbackAuditLogs: Array<Record<string, any>> = [];
let fallbackNextUserId = 1;
let fallbackAuditSeq = 1;
let dbAuthMigratedState = true;
let generatedBootstrapPassword: string | null = null;

function isMissingAuthSchemaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = String((err as { code?: unknown }).code || '');
  const msg = String((err as { message?: unknown }).message || '');
  return (
    code === '42P01' ||
    code === '42703' ||
    /relation\s+"?(?:public\.)?(?:app_users|app_sessions|audit_logs)"?\s+does not exist/i.test(msg)
  );
}

function isAuthFallbackEligibleError(err: unknown): boolean {
  if (isMissingAuthSchemaError(err)) return true;
  if (!err || typeof err !== 'object') return false;
  const code = String((err as { code?: unknown }).code || '');
  const msg = String((err as { message?: unknown }).message || '');
  return (
    ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', '57P01', '28P01', '28000', '3D000'].includes(code) ||
    /SASL|password must be a string|connect ECONNREFUSED|timeout expired|does not exist/i.test(msg)
  );
}

/**
 * Hashes a plaintext password using `crypto.scryptSync` with a random 16-byte salt.
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

/**
 * Verifies a plaintext password against a stored `scrypt$...` hash in constant time.
 */
export function verifyPassword(password: string, storedHash: string): boolean {
  if (!password || !storedHash) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexKey] = parts;
  if (!salt || !hexKey) return false;
  try {
    const expected = Buffer.from(hexKey, 'hex');
    const actual = crypto.scryptSync(password, salt, expected.length, { N: 16384, r: 8, p: 1 });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function validatePasswordStrength(password: string): string | null {
  if (typeof password !== 'string' || password.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  if (password.length > 128) {
    return 'Password must be at most 128 characters long.';
  }
  return null;
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function getEffectiveBootstrapCredentials(): { username: string; password: string; wasGenerated: boolean } {
  const username = (process.env.ADMIN_BOOTSTRAP_USERNAME || ADMIN_BOOTSTRAP_USERNAME || 'admin').trim() || 'admin';
  const configured = (process.env.ADMIN_BOOTSTRAP_PASSWORD || ADMIN_BOOTSTRAP_PASSWORD || '').trim();
  if (configured) {
    return { username, password: configured, wasGenerated: false };
  }
  if (!generatedBootstrapPassword) {
    generatedBootstrapPassword = `GoGas#${crypto.randomBytes(9).toString('base64url')}9`;
  }
  return { username, password: generatedBootstrapPassword, wasGenerated: true };
}

function ensureFallbackBootstrapUser(): void {
  if (fallbackUsers.size > 0) return;
  const { username, password } = getEffectiveBootstrapCredentials();
  const now = new Date().toISOString();
  fallbackUsers.set(fallbackNextUserId, {
    id: fallbackNextUserId++,
    username,
    display_name: 'System Administrator',
    email: null,
    password_hash: hashPassword(password),
    role: 'ADMIN',
    assigned_states: [],
    assigned_tm: null,
    is_active: true,
    must_change_password: false,
    failed_login_attempts: 0,
    locked_until: null,
    last_login_at: null,
    created_at: now,
    updated_at: now,
  });
}

function toAuthenticatedUser(row: {
  id: number;
  username: string;
  display_name: string;
  email?: string | null;
  role: UserRole;
  assigned_states?: unknown;
  assigned_tm?: string | null;
  must_change_password?: boolean;
}): AuthenticatedUser {
  const states = Array.isArray(row.assigned_states)
    ? row.assigned_states.map((s) => String(s).trim().toUpperCase()).filter(Boolean)
    : [];
  return {
    id: Number(row.id),
    username: String(row.username),
    displayName: String(row.display_name || row.username),
    email: row.email ? String(row.email) : null,
    role: row.role,
    assignedStates: states,
    assignedTm: row.assigned_tm ? String(row.assigned_tm) : null,
    mustChangePassword: Boolean(row.must_change_password),
  };
}

/**
 * Ensures an active `ADMIN` user exists on startup (bootstrapping in PostgreSQL or memory fallback).
 */
export async function ensureBootstrapAdminUser(): Promise<{
  seeded: boolean;
  dbAuthMigrated: boolean;
  username: string;
}> {
  const { username, password, wasGenerated } = getEffectiveBootstrapCredentials();
  try {
    const admins = await query<{ cnt: number }>(
      "SELECT COUNT(*)::int AS cnt FROM public.app_users WHERE role = 'ADMIN' AND is_active = TRUE",
    );
    dbAuthMigratedState = true;
    const count = Number(admins[0]?.cnt || 0);
    if (count > 0) {
      return { seeded: false, dbAuthMigrated: true, username };
    }
    if (!isLoaderConfigured()) {
      ensureFallbackBootstrapUser();
      return { seeded: false, dbAuthMigrated: true, username };
    }
    await queryLoader(
      `INSERT INTO public.app_users
         (username, display_name, password_hash, role, assigned_states, is_active, must_change_password)
       VALUES ($1, $2, $3, 'ADMIN', '[]'::jsonb, TRUE, FALSE)
       ON CONFLICT (username) DO NOTHING`,
      [username, 'System Administrator', hashPassword(password)],
    );
    if (wasGenerated && process.env.E2E_IPC_BRIDGE !== '1') {
      console.log(`[AUTH BOOTSTRAP] Initial ADMIN account seeded -> username: "${username}" | one-time password: "${password}" (change immediately after login)`);
    }
    return { seeded: true, dbAuthMigrated: true, username };
  } catch (err) {
    if (isAuthFallbackEligibleError(err) || !isLoaderConfigured()) {
      dbAuthMigratedState = false;
      ensureFallbackBootstrapUser();
      if (wasGenerated && process.env.E2E_IPC_BRIDGE !== '1') {
        console.log(`[AUTH BOOTSTRAP] Temporary in-memory ADMIN active (run npm run db:migrate) -> username: "${username}" | password: "${password}"`);
      }
      return { seeded: true, dbAuthMigrated: false, username };
    }
    ensureFallbackBootstrapUser();
    return { seeded: false, dbAuthMigrated: false, username };
  }
}

export function isDbAuthMigrated(): boolean {
  return dbAuthMigratedState;
}

/**
 * Parses cookies from an HTTP `Cookie` header.
 */
export function parseCookies(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

function buildSessionCookieHeader(rawToken: string, maxAgeSec: number, isSecure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.round(maxAgeSec))}`,
  ];
  if (isSecure) parts.push('Secure');
  return parts.join('; ');
}

function isRequestHttps(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.get('x-forwarded-proto');
  return Boolean(proto && proto.split(',')[0].trim().toLowerCase() === 'https');
}

export function isTrustedOriginHeader(origin: string | undefined, hostHeader: string | undefined): boolean {
  if (!origin) return true;
  try {
    const parsedOrigin = new URL(origin);
    const host = (hostHeader || '').trim();
    const hostname = parsedOrigin.hostname.replace(/^\[|\]$/g, '');
    if (host && parsedOrigin.host === host) return true;
    return (
      APP_TRUSTED_HOST_SUFFIXES.length > 0 &&
      APP_TRUSTED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
    );
  } catch {
    return false;
  }
}

/**
 * Records a security or operational audit event asynchronously into `public.audit_logs` (or memory fallback).
 */
export function recordAuditLog(entry: AuditLogEntry): void {
  const payload = {
    occurred_at: new Date().toISOString(),
    user_id: entry.userId ?? null,
    username: entry.username ?? null,
    user_role: entry.userRole ?? null,
    action: entry.action,
    target_type: entry.targetType ?? null,
    target_id: entry.targetId ?? null,
    ip_address: entry.ipAddress ?? null,
    details: entry.details ?? {},
  };

  fallbackAuditLogs.unshift({ id: fallbackAuditSeq++, ...payload });
  if (fallbackAuditLogs.length > 500) fallbackAuditLogs.length = 500;

  if (!isLoaderConfigured()) return;
  void queryLoader(
    `INSERT INTO public.audit_logs
       (user_id, username, user_role, action, target_type, target_id, ip_address, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
    [
      payload.user_id,
      payload.username,
      payload.user_role,
      payload.action,
      payload.target_type,
      payload.target_id,
      payload.ip_address,
      JSON.stringify(payload.details),
    ],
  ).catch(() => undefined);
}

export async function listAuditLogs(limit = 200): Promise<Array<Record<string, any>>> {
  const clamped = Math.min(500, Math.max(1, limit));
  try {
    const rows = await query(
      `SELECT id, occurred_at, user_id, username, user_role, action, target_type, target_id, ip_address, details
       FROM public.audit_logs
       ORDER BY occurred_at DESC
       LIMIT $1`,
      [clamped],
    );
    return rows;
  } catch (err) {
    if (isMissingAuthSchemaError(err)) {
      return fallbackAuditLogs.slice(0, clamped);
    }
    return fallbackAuditLogs.slice(0, clamped);
  }
}

async function lookupSessionByRawToken(
  rawToken: string,
): Promise<{ user: AuthenticatedUser; csrfToken: string; sessionId: string } | null> {
  if (!rawToken) return null;
  const sessionId = hashSessionToken(rawToken);
  const nowMs = Date.now();

  const cached = sessionCache.get(sessionId);
  if (cached && nowMs - cached.cachedAtMs <= SESSION_CACHE_TTL_MS && cached.expiresAtMs > nowMs) {
    return { user: cached.user, csrfToken: cached.csrfToken, sessionId };
  }

  try {
    const sessRows = await query<{
      session_id: string;
      user_id: number;
      csrf_token: string;
      expires_at: string;
      revoked_at: string | null;
    }>(
      `SELECT session_id, user_id, csrf_token, expires_at, revoked_at
       FROM public.app_sessions
       WHERE session_id = $1
       LIMIT 1`,
      [sessionId],
    );
    dbAuthMigratedState = true;
    const sess = sessRows[0];
    if (!sess || sess.revoked_at) {
      sessionCache.delete(sessionId);
      return null;
    }
    const expiresAtMs = new Date(sess.expires_at).getTime();
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
      sessionCache.delete(sessionId);
      return null;
    }

    const userRows = await query<FallbackUserRecord>(
      `SELECT id, username, display_name, email, role, assigned_states, assigned_tm, is_active, must_change_password
       FROM public.app_users
       WHERE id = $1
       LIMIT 1`,
      [sess.user_id],
    );
    const u = userRows[0];
    if (!u || !u.is_active) {
      sessionCache.delete(sessionId);
      return null;
    }

    const authUser = toAuthenticatedUser(u);
    sessionCache.set(sessionId, {
      user: authUser,
      csrfToken: sess.csrf_token,
      expiresAtMs,
      cachedAtMs: nowMs,
    });
    return { user: authUser, csrfToken: sess.csrf_token, sessionId };
  } catch (err) {
    if (isAuthFallbackEligibleError(err)) {
      dbAuthMigratedState = false;
      const fb = fallbackSessions.get(sessionId);
      if (!fb || fb.expiresAtMs <= nowMs) return null;
      const fbUser = fallbackUsers.get(fb.userId);
      if (!fbUser || !fbUser.is_active) return null;
      return { user: toAuthenticatedUser(fbUser), csrfToken: fb.csrfToken, sessionId };
    }
    return null;
  }
}

export async function loginWithPassword(input: {
  username: string;
  password: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<
  | { ok: true; rawToken: string; csrfToken: string; maxAgeSec: number; user: AuthenticatedUser }
  | { ok: false; status: number; error: string }
> {
  const cleanUsername = String(input.username || '').trim();
  const password = String(input.password || '');
  if (!cleanUsername || !password) {
    return { ok: false, status: 400, error: 'Username and password are required.' };
  }

  const ipAddress = input.ipAddress ?? null;
  const now = new Date();
  const ttlHours = Math.max(1, AUTH_SESSION_TTL_HOURS);
  const maxAgeSec = ttlHours * 3600;
  const expiresAtIso = new Date(now.getTime() + maxAgeSec * 1000).toISOString();
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const sessionId = hashSessionToken(rawToken);
  const csrfToken = crypto.randomBytes(24).toString('hex');

  try {
    let users = await query<FallbackUserRecord>(
      `SELECT id, username, display_name, email, password_hash, role, assigned_states, assigned_tm,
              is_active, must_change_password, failed_login_attempts, locked_until
       FROM public.app_users
       WHERE username = $1
       LIMIT 1`,
      [cleanUsername],
    );
    if (users.length === 0) {
      const cntRows = await query<{ cnt: number }>('SELECT COUNT(*)::int AS cnt FROM public.app_users');
      if (Number(cntRows[0]?.cnt || 0) === 0) {
        await ensureBootstrapAdminUser();
        users = await query<FallbackUserRecord>(
          `SELECT id, username, display_name, email, password_hash, role, assigned_states, assigned_tm,
                  is_active, must_change_password, failed_login_attempts, locked_until
           FROM public.app_users
           WHERE username = $1
           LIMIT 1`,
          [cleanUsername],
        );
      }
    }
    dbAuthMigratedState = true;
    const userRow = users[0];
    if (!userRow) {
      recordAuditLog({
        username: cleanUsername,
        action: 'AUTH_LOGIN_FAILED',
        ipAddress,
        details: { reason: 'unknown_username' },
      });
      return { ok: false, status: 401, error: 'Invalid username or password.' };
    }

    if (!userRow.is_active) {
      recordAuditLog({
        userId: userRow.id,
        username: userRow.username,
        userRole: userRow.role,
        action: 'AUTH_LOGIN_FAILED',
        ipAddress,
        details: { reason: 'account_disabled' },
      });
      return { ok: false, status: 403, error: 'Account is disabled. Contact an administrator.' };
    }

    if (userRow.locked_until) {
      const lockMs = new Date(userRow.locked_until).getTime();
      if (Number.isFinite(lockMs) && lockMs > now.getTime()) {
        const minsLeft = Math.max(1, Math.ceil((lockMs - now.getTime()) / 60_000));
        return {
          ok: false,
          status: 429,
          error: `Account temporarily locked due to too many failed attempts. Try again in ${minsLeft} minute(s).`,
        };
      }
    }

    if (!verifyPassword(password, userRow.password_hash)) {
      const nextFails = Number(userRow.failed_login_attempts || 0) + 1;
      const lockedUntil =
        nextFails >= MAX_FAILED_LOGIN_ATTEMPTS
          ? new Date(now.getTime() + LOCKOUT_MINUTES * 60_000).toISOString()
          : null;
      if (isLoaderConfigured()) {
        await queryLoader(
          `UPDATE public.app_users
           SET failed_login_attempts = $2, locked_until = $3, updated_at = NOW()
           WHERE id = $1`,
          [userRow.id, nextFails, lockedUntil],
        ).catch(() => undefined);
      }
      recordAuditLog({
        userId: userRow.id,
        username: userRow.username,
        userRole: userRow.role,
        action: 'AUTH_LOGIN_FAILED',
        ipAddress,
        details: { failedAttempts: nextFails, locked: Boolean(lockedUntil) },
      });
      if (lockedUntil) {
        return {
          ok: false,
          status: 429,
          error: `Too many failed login attempts. Account locked for ${LOCKOUT_MINUTES} minutes.`,
        };
      }
      return { ok: false, status: 401, error: 'Invalid username or password.' };
    }

    if (!isLoaderConfigured()) {
      return { ok: false, status: 503, error: 'Database write pool (bot_loader) is not configured.' };
    }

    await queryLoader(
      `UPDATE public.app_users
       SET failed_login_attempts = 0, locked_until = NULL, last_login_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [userRow.id],
    );
    await queryLoader(
      `INSERT INTO public.app_sessions
         (session_id, user_id, csrf_token, ip_address, user_agent, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        sessionId,
        userRow.id,
        csrfToken,
        ipAddress,
        input.userAgent ? input.userAgent.slice(0, 240) : null,
        expiresAtIso,
      ],
    );

    const authUser = toAuthenticatedUser(userRow);
    sessionCache.set(sessionId, {
      user: authUser,
      csrfToken,
      expiresAtMs: now.getTime() + maxAgeSec * 1000,
      cachedAtMs: now.getTime(),
    });
    recordAuditLog({
      userId: authUser.id,
      username: authUser.username,
      userRole: authUser.role,
      action: 'AUTH_LOGIN_SUCCESS',
      ipAddress,
    });
    return { ok: true, rawToken, csrfToken, maxAgeSec, user: authUser };
  } catch (err) {
    if (!isAuthFallbackEligibleError(err)) {
      logWarn('auth_login_error', { error: err instanceof Error ? err.message : String(err) });
      return { ok: false, status: 500, error: 'Authentication service unavailable.' };
    }
    // Fallback in-memory auth when auth tables are not yet created
    dbAuthMigratedState = false;
    ensureFallbackBootstrapUser();
    const found = Array.from(fallbackUsers.values()).find((u) => u.username === cleanUsername);
    if (!found || !found.is_active) {
      return { ok: false, status: 401, error: 'Invalid username or password.' };
    }
    if (found.locked_until && new Date(found.locked_until).getTime() > now.getTime()) {
      return {
        ok: false,
        status: 429,
        error: `Too many failed login attempts. Account locked for ${LOCKOUT_MINUTES} minutes.`,
      };
    }
    if (!verifyPassword(password, found.password_hash)) {
      found.failed_login_attempts += 1;
      if (found.failed_login_attempts >= MAX_FAILED_LOGIN_ATTEMPTS) {
        found.locked_until = new Date(now.getTime() + LOCKOUT_MINUTES * 60_000).toISOString();
        return {
          ok: false,
          status: 429,
          error: `Too many failed login attempts. Account locked for ${LOCKOUT_MINUTES} minutes.`,
        };
      }
      return { ok: false, status: 401, error: 'Invalid username or password.' };
    }
    found.failed_login_attempts = 0;
    found.locked_until = null;
    found.last_login_at = now.toISOString();
    fallbackSessions.set(sessionId, {
      userId: found.id,
      csrfToken,
      expiresAtMs: now.getTime() + maxAgeSec * 1000,
    });
    const authUser = toAuthenticatedUser(found);
    recordAuditLog({
      userId: authUser.id,
      username: authUser.username,
      userRole: authUser.role,
      action: 'AUTH_LOGIN_SUCCESS',
      ipAddress,
      details: { mode: 'memory_fallback' },
    });
    return { ok: true, rawToken, csrfToken, maxAgeSec, user: authUser };
  }
}

export async function revokeSession(rawToken: string | undefined): Promise<void> {
  if (!rawToken) return;
  const sessionId = hashSessionToken(rawToken);
  sessionCache.delete(sessionId);
  fallbackSessions.delete(sessionId);
  if (!isLoaderConfigured()) return;
  await queryLoader(
    'UPDATE public.app_sessions SET revoked_at = NOW() WHERE session_id = $1',
    [sessionId],
  ).catch(() => undefined);
}

export function invalidateUserSessionCache(userId: number): void {
  for (const [sid, entry] of sessionCache.entries()) {
    if (entry.user.id === userId) {
      sessionCache.delete(sid);
    }
  }
  for (const [sid, entry] of fallbackSessions.entries()) {
    if (entry.userId === userId) {
      fallbackSessions.delete(sid);
    }
  }
}

export async function changeOwnPassword(input: {
  userId: number;
  currentPassword: string;
  newPassword: string;
  currentRawToken?: string;
}): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const strengthErr = validatePasswordStrength(input.newPassword);
  if (strengthErr) {
    return { ok: false, status: 400, error: strengthErr };
  }
  try {
    const rows = await query<{ id: number; password_hash: string }>(
      'SELECT id, password_hash FROM public.app_users WHERE id = $1 LIMIT 1',
      [input.userId],
    );
    const userRow = rows[0];
    if (!userRow) return { ok: false, status: 404, error: 'User not found.' };
    if (!verifyPassword(input.currentPassword, userRow.password_hash)) {
      return { ok: false, status: 401, error: 'Current password is incorrect.' };
    }
    const nextHash = hashPassword(input.newPassword);
    await queryLoader(
      `UPDATE public.app_users
       SET password_hash = $2, must_change_password = FALSE, updated_at = NOW()
       WHERE id = $1`,
      [input.userId, nextHash],
    );
    const currentSid = input.currentRawToken ? hashSessionToken(input.currentRawToken) : null;
    if (currentSid) {
      await queryLoader(
        'UPDATE public.app_sessions SET revoked_at = NOW() WHERE user_id = $1 AND session_id != $2 AND revoked_at IS NULL',
        [input.userId, currentSid],
      ).catch(() => undefined);
    }
    for (const [sid, entry] of sessionCache.entries()) {
      if (entry.user.id === input.userId) {
        if (currentSid && sid === currentSid) {
          entry.user.mustChangePassword = false;
        } else {
          sessionCache.delete(sid);
        }
      }
    }
    return { ok: true };
  } catch (err) {
    if (!isMissingAuthSchemaError(err)) {
      return { ok: false, status: 500, error: 'Failed to update password.' };
    }
    const fb = fallbackUsers.get(input.userId);
    if (!fb) return { ok: false, status: 404, error: 'User not found.' };
    if (!verifyPassword(input.currentPassword, fb.password_hash)) {
      return { ok: false, status: 401, error: 'Current password is incorrect.' };
    }
    fb.password_hash = hashPassword(input.newPassword);
    fb.must_change_password = false;
    return { ok: true };
  }
}

export async function listUsersForAdmin(): Promise<Array<AuthenticatedUser & {
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string | null;
}>> {
  try {
    const rows = await query<FallbackUserRecord>(
      `SELECT id, username, display_name, email, role, assigned_states, assigned_tm,
              is_active, must_change_password, last_login_at, created_at
       FROM public.app_users
       ORDER BY id ASC`,
    );
    return rows.map((r) => ({
      ...toAuthenticatedUser(r),
      isActive: Boolean(r.is_active),
      lastLoginAt: r.last_login_at || null,
      createdAt: r.created_at || null,
    }));
  } catch (err) {
    if (!isMissingAuthSchemaError(err)) throw err;
    ensureFallbackBootstrapUser();
    return Array.from(fallbackUsers.values()).map((r) => ({
      ...toAuthenticatedUser(r),
      isActive: r.is_active,
      lastLoginAt: r.last_login_at,
      createdAt: r.created_at,
    }));
  }
}

export async function createUserByAdmin(input: {
  username: string;
  displayName: string;
  email?: string | null;
  password: string;
  role: UserRole;
  assignedStates?: string[];
  assignedTm?: string | null;
  mustChangePassword?: boolean;
}): Promise<AuthenticatedUser> {
  const username = String(input.username || '').trim();
  const displayName = String(input.displayName || '').trim() || username;
  if (!username || username.length < 3 || !/^[a-zA-Z0-9._-]+$/.test(username)) {
    throw new Error('Username must be at least 3 characters using letters, numbers, dot, underscore, or hyphen.');
  }
  const passErr = validatePasswordStrength(input.password);
  if (passErr) throw new Error(passErr);
  if (!ALL_USER_ROLES.has(input.role)) {
    throw new Error(`Invalid role "${input.role}".`);
  }
  const states = Array.isArray(input.assignedStates)
    ? input.assignedStates.map((s) => String(s).trim().toUpperCase()).filter(Boolean)
    : [];
  if (input.role === 'STATE_HEAD' && states.length === 0) {
    throw new Error('STATE_HEAD users must be assigned at least one state.');
  }
  const assignedTm = input.assignedTm ? String(input.assignedTm).trim() : null;
  if (input.role === 'TM' && !assignedTm) {
    throw new Error('TM users must have an assigned Territory Manager name.');
  }

  const hash = hashPassword(input.password);
  const email = input.email ? String(input.email).trim() : null;
  const mustChange = input.mustChangePassword !== undefined ? Boolean(input.mustChangePassword) : true;

  try {
    const rows = await queryLoader<FallbackUserRecord>(
      `INSERT INTO public.app_users
         (username, display_name, email, password_hash, role, assigned_states, assigned_tm, is_active, must_change_password)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, TRUE, $8)
       RETURNING id, username, display_name, email, role, assigned_states, assigned_tm, must_change_password`,
      [username, displayName, email, hash, input.role, JSON.stringify(states), assignedTm, mustChange],
    );
    return toAuthenticatedUser(rows[0]);
  } catch (err: any) {
    if (err?.code === '23505') {
      throw new Error(`Username "${username}" already exists.`);
    }
    if (!isMissingAuthSchemaError(err)) throw err;
    ensureFallbackBootstrapUser();
    if (Array.from(fallbackUsers.values()).some((u) => u.username.toLowerCase() === username.toLowerCase())) {
      throw new Error(`Username "${username}" already exists.`);
    }
    const now = new Date().toISOString();
    const rec: FallbackUserRecord = {
      id: fallbackNextUserId++,
      username,
      display_name: displayName,
      email,
      password_hash: hash,
      role: input.role,
      assigned_states: states,
      assigned_tm: assignedTm,
      is_active: true,
      must_change_password: mustChange,
      failed_login_attempts: 0,
      locked_until: null,
      last_login_at: null,
      created_at: now,
      updated_at: now,
    };
    fallbackUsers.set(rec.id, rec);
    return toAuthenticatedUser(rec);
  }
}

export async function updateUserByAdmin(
  userId: number,
  updates: {
    displayName?: string;
    email?: string | null;
    role?: UserRole;
    assignedStates?: string[];
    assignedTm?: string | null;
    isActive?: boolean;
    password?: string;
    mustChangePassword?: boolean;
  },
): Promise<AuthenticatedUser & { isActive: boolean }> {
  if (updates.role !== undefined && !ALL_USER_ROLES.has(updates.role)) {
    throw new Error(`Invalid role "${updates.role}".`);
  }
  if (updates.password !== undefined && updates.password !== '') {
    const passErr = validatePasswordStrength(updates.password);
    if (passErr) throw new Error(passErr);
  }

  try {
    const existingRows = await query<FallbackUserRecord>(
      `SELECT id, username, display_name, email, password_hash, role, assigned_states, assigned_tm,
              is_active, must_change_password
       FROM public.app_users
       WHERE id = $1
       LIMIT 1`,
      [userId],
    );
    const curr = existingRows[0];
    if (!curr) throw new Error('User not found.');

    const nextRole = updates.role ?? curr.role;
    const nextStates =
      updates.assignedStates !== undefined
        ? updates.assignedStates.map((s) => String(s).trim().toUpperCase()).filter(Boolean)
        : Array.isArray(curr.assigned_states)
          ? curr.assigned_states
          : [];
    const nextTm = updates.assignedTm !== undefined ? (updates.assignedTm ? updates.assignedTm.trim() : null) : curr.assigned_tm;
    const nextDisplay = updates.displayName !== undefined ? updates.displayName.trim() || curr.username : curr.display_name;
    const nextEmail = updates.email !== undefined ? (updates.email ? updates.email.trim() : null) : curr.email;
    const nextActive = updates.isActive !== undefined ? Boolean(updates.isActive) : Boolean(curr.is_active);
    const nextHash = updates.password ? hashPassword(updates.password) : curr.password_hash;
    const nextMustChange =
      updates.mustChangePassword !== undefined
        ? Boolean(updates.mustChangePassword)
        : updates.password
          ? true
          : Boolean(curr.must_change_password);

    const updated = await queryLoader<FallbackUserRecord>(
      `UPDATE public.app_users
       SET display_name = $2,
           email = $3,
           password_hash = $4,
           role = $5,
           assigned_states = $6::jsonb,
           assigned_tm = $7,
           is_active = $8,
           must_change_password = $9,
           failed_login_attempts = 0,
           locked_until = NULL,
           updated_at = NOW()
       WHERE id = $1
       RETURNING id, username, display_name, email, role, assigned_states, assigned_tm, is_active, must_change_password`,
      [
        userId,
        nextDisplay,
        nextEmail,
        nextHash,
        nextRole,
        JSON.stringify(nextStates),
        nextTm,
        nextActive,
        nextMustChange,
      ],
    );

    if (!nextActive || updates.password || updates.role !== undefined) {
      await queryLoader(
        'UPDATE public.app_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL',
        [userId],
      ).catch(() => undefined);
      invalidateUserSessionCache(userId);
    }

    return { ...toAuthenticatedUser(updated[0]), isActive: Boolean(updated[0].is_active) };
  } catch (err) {
    if (!isMissingAuthSchemaError(err)) throw err;
    const fb = fallbackUsers.get(userId);
    if (!fb) throw new Error('User not found.');
    if (updates.displayName !== undefined) fb.display_name = updates.displayName.trim() || fb.username;
    if (updates.email !== undefined) fb.email = updates.email ? updates.email.trim() : null;
    if (updates.role !== undefined) fb.role = updates.role;
    if (updates.assignedStates !== undefined) {
      fb.assigned_states = updates.assignedStates.map((s) => s.trim().toUpperCase()).filter(Boolean);
    }
    if (updates.assignedTm !== undefined) fb.assigned_tm = updates.assignedTm ? updates.assignedTm.trim() : null;
    if (updates.isActive !== undefined) fb.is_active = Boolean(updates.isActive);
    if (updates.password) fb.password_hash = hashPassword(updates.password);
    if (updates.mustChangePassword !== undefined) fb.must_change_password = Boolean(updates.mustChangePassword);
    if (!fb.is_active || updates.password || updates.role !== undefined) {
      invalidateUserSessionCache(userId);
    }
    return { ...toAuthenticatedUser(fb), isActive: fb.is_active };
  }
}

/**
 * Express middleware that reads the `gogas_session` cookie and attaches `req.authUser`, `req.csrfToken`, and `req.sessionRawToken`.
 */
export async function attachSessionMiddleware(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const cookies = parseCookies(req.get('cookie'));
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (rawToken) {
    const resolved = await lookupSessionByRawToken(rawToken);
    if (resolved) {
      (req as any).authUser = resolved.user;
      (req as any).csrfToken = resolved.csrfToken;
      (req as any).sessionRawToken = rawToken;
    }
  }
  next();
}

/**
 * Authenticates an incoming HTTP upgrade / Socket.IO handshake request via session cookie + Origin header.
 */
export async function authenticateSocketRequest(req: IncomingMessage): Promise<AuthenticatedUser | null> {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  const host = typeof req.headers.host === 'string' ? req.headers.host : undefined;
  if (!isTrustedOriginHeader(origin, host)) {
    return null;
  }
  const cookies = parseCookies(typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) return null;
  const resolved = await lookupSessionByRawToken(rawToken);
  return resolved?.user ?? null;
}

/**
 * Requires an authenticated user session (`401` on `GET`/`HEAD`, `403` on state-changing methods).
 */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const user: AuthenticatedUser | undefined = (req as any).authUser;
  if (!user) {
    if (req.method === 'GET' || req.method === 'HEAD') {
      res.status(401).json({ error: 'Authentication required.' });
    } else {
      res.status(403).json({ error: 'Authentication and valid CSRF token required.' });
    }
    return;
  }
  next();
}

/**
 * Requires a valid same-origin `Origin` header (when present) and matching `X-CSRF-Token` header on mutations.
 */
export function requireCsrf(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }
  if (!isTrustedOriginHeader(req.get('origin'), req.get('host'))) {
    res.status(403).json({ error: 'Cross-origin request rejected.' });
    return;
  }
  const sessionCsrf: string | undefined = (req as any).csrfToken;
  const headerCsrf = req.get('x-csrf-token') || '';
  if (!sessionCsrf || !headerCsrf || sessionCsrf.length !== headerCsrf.length) {
    res.status(403).json({ error: 'Missing or invalid CSRF token.' });
    return;
  }
  try {
    const valid = crypto.timingSafeEqual(Buffer.from(sessionCsrf), Buffer.from(headerCsrf));
    if (!valid) {
      res.status(403).json({ error: 'Invalid CSRF token.' });
      return;
    }
  } catch {
    res.status(403).json({ error: 'Invalid CSRF token.' });
    return;
  }
  next();
}

/**
 * Enforces role-based access control on a route.
 */
export function requireRole(allowedRoles: UserRole[]) {
  const allowed = new Set<UserRole>(allowedRoles);
  return (req: Request, res: Response, next: NextFunction): void => {
    const user: AuthenticatedUser | undefined = (req as any).authUser;
    if (!user) {
      if (req.method === 'GET' || req.method === 'HEAD') {
        res.status(401).json({ error: 'Authentication required.' });
      } else {
        res.status(403).json({ error: 'Authentication required.' });
      }
      return;
    }
    if (!allowed.has(user.role)) {
      res.status(403).json({ error: `Access denied for role ${user.role}.` });
      return;
    }
    next();
  };
}

export function setAuthCookie(req: Request, res: Response, rawToken: string, maxAgeSec: number): void {
  res.setHeader('Set-Cookie', buildSessionCookieHeader(rawToken, maxAgeSec, isRequestHttps(req)));
}

export function clearAuthCookie(req: Request, res: Response): void {
  res.setHeader('Set-Cookie', buildSessionCookieHeader('', 0, isRequestHttps(req)));
}
