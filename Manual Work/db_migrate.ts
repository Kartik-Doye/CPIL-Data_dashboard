import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import ExcelJS from 'exceljs';
import pg from 'pg';
import productConfig from '../product-config.json';
import { hashPassword, validatePasswordStrength } from '../Analytical Dashboard/src/engine/authService.js';
import { normalizeStateCode, VALID_INDIAN_STATES } from '../Analytical Dashboard/src/engine/analyticsViews.js';
import { updateJsonFile } from '../Analytical Dashboard/src/engine/asyncFileStore.js';
import { encryptSecret, isEncryptedSecret } from '../Analytical Dashboard/src/engine/secretVault.js';
import { parseStationContactMappings } from '../Analytical Dashboard/src/engine/stationContactMapping.js';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

function loadEnvFile(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  const merged: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const parsed = dotenv.parse(line);
    for (const [key, value] of Object.entries(parsed)) {
      if (value.trim() || !(key in merged)) {
        merged[key] = value;
      }
    }
  }
  for (const [key, value] of Object.entries(merged)) {
    if (!process.env[key]?.trim() && value.trim()) {
      process.env[key] = value;
    }
  }
}

loadEnvFile(path.join(PROJECT_ROOT, '.env'));

async function promptHidden(promptLabel: string): Promise<string> {
  if (!process.stdin.isTTY) return '';
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });
    const mutableOut: any = (rl as any).output;
    const origWrite = mutableOut.write.bind(mutableOut);
    let muted = false;
    mutableOut.write = (chunk: any, encoding?: any, cb?: any) => {
      if (muted && typeof chunk === 'string' && !chunk.includes('\n') && !chunk.includes('\r')) {
        return origWrite('*', encoding, cb);
      }
      return origWrite(chunk, encoding, cb);
    };
    rl.question(promptLabel, (answer) => {
      muted = false;
      mutableOut.write = origWrite;
      rl.close();
      process.stdout.write('\n');
      resolve(answer.trim());
    });
    muted = true;
  });
}

async function promptLine(promptLabel: string, defaultValue = ''): Promise<string> {
  if (!process.stdin.isTTY) return defaultValue;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(promptLabel, (ans) => {
      rl.close();
      resolve(ans.trim() || defaultValue);
    });
  });
}

export interface MigrationStepDef {
  version: string;
  name: string;
  files: string[];
}

export const MIGRATION_STEPS: MigrationStepDef[] = [
  {
    version: '01_baseline',
    name: 'Baseline sales tracker and forecast validation tables',
    files: [
      'Manual Work/01_create_table.sql',
      'Manual Work/02_forecast_feedback.sql',
    ],
  },
  {
    version: '02_state_map_and_views',
    name: 'Canonical state alias map and analytical SQL views',
    files: [
      'Analytical Dashboard/SQL/03_state_map.sql',
      'Analytical Dashboard/SQL/02_views.sql',
    ],
  },
  {
    version: '03_station_contact_mapping',
    name: 'Extended station/TM/Coordinator/SS phone mapping',
    files: ['Manual Work/03_station_contact_mapping.sql'],
  },
  {
    version: '04_action_ledger_and_bot',
    name: 'Action ledger, WhatsApp field notes, inbound log, TM rank snapshots',
    files: ['Manual Work/04_action_ledger_and_bot.sql'],
  },
  {
    version: '05_multiuser_production_hardening',
    name: 'Multi-user RBAC auth, sessions, row-level station actions, audit logs, AI cache, missing index & grants',
    files: ['Manual Work/05_multiuser_production_hardening.sql'],
  },
];

export interface SqlExecutorClient {
  query<T = Record<string, any>>(sql: string, params?: any[]): Promise<{ rows: T[]; rowCount: number | null }>;
}

function splitSqlStatementsForMigration(sql: string): string[] {
  const cleaned = sql
    .replace(/--[^\n\r]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .trim();
  const stmts: string[] = [];
  let current = '';
  let inSingleQuote = false;
  let dollarTag: string | null = null;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (!inSingleQuote && ch === '$') {
      const m = cleaned.slice(i).match(/^(\$[a-zA-Z0-9_]*\$)/);
      if (m) {
        const tag = m[1];
        if (dollarTag === null) dollarTag = tag;
        else if (dollarTag === tag) dollarTag = null;
        current += tag;
        i += tag.length - 1;
        continue;
      }
    }
    if (!dollarTag && ch === "'" && cleaned[i - 1] !== '\\') {
      if (inSingleQuote && cleaned[i + 1] === "'") {
        current += "''";
        i++;
        continue;
      }
      inSingleQuote = !inSingleQuote;
      current += ch;
      continue;
    }
    if (!inSingleQuote && !dollarTag && ch === ';') {
      if (current.trim()) stmts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) stmts.push(current.trim());
  return stmts;
}

/**
 * Applies tracked SQL migrations sequentially and records SHA-256 checksums in `public.schema_migrations`.
 */
export async function applyTrackedMigrations(
  client: SqlExecutorClient,
  repoRoot = PROJECT_ROOT,
): Promise<{ applied: string[]; skipped: string[] }> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      version    TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      checksum   TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const existingRes = await client.query<{ version: string; checksum: string }>(
    'SELECT version, checksum FROM public.schema_migrations',
  );
  const existingMap = new Map(existingRes.rows.map((r) => [r.version, r.checksum]));

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const step of MIGRATION_STEPS) {
    const combinedSql = step.files
      .map((rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf-8'))
      .join('\n;\n');
    const checksum = crypto.createHash('sha256').update(combinedSql).digest('hex');

    if (existingMap.get(step.version) === checksum) {
      skipped.push(step.version);
      continue;
    }

    const statements = splitSqlStatementsForMigration(combinedSql);
    for (const stmt of statements) {
      await client.query(stmt);
    }
    await client.query(
      `INSERT INTO public.schema_migrations (version, name, checksum, applied_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (version) DO UPDATE SET
         name = EXCLUDED.name,
         checksum = EXCLUDED.checksum,
         applied_at = NOW()`,
      [step.version, step.name, checksum],
    );
    applied.push(step.version);
  }

  return { applied, skipped };
}

/**
 * Deterministically repairs legacy corrupted `sale_tracker.state` rows (e.g., TM names stored in state).
 */
export async function repairCorruptedSaleTrackerStates(client: SqlExecutorClient): Promise<{
  updatedRows: number;
  remainingCorruptedRows: number;
}> {
  let updatedRows = 0;

  // 1. Sync state from station_contact_mapping when ERP matches
  const cmRows = await client.query<{ erp_code: string; state: string }>(
    'SELECT erp_code, state FROM public.station_contact_mapping',
  ).catch(() => ({ rows: [] as Array<{ erp_code: string; state: string }> }));

  for (const cm of cmRows.rows) {
    const normalized = normalizeStateCode(cm.state);
    if (normalized === 'OTHER') continue;
    const res = await client.query(
      `UPDATE public.sale_tracker
       SET state = $1
       WHERE UPPER(TRIM(erp_code)) = UPPER(TRIM($2))
         AND (state IS NULL OR UPPER(TRIM(state)) != $1)`,
      [normalized, cm.erp_code],
    );
    updatedRows += Number(res.rowCount || 0);
  }

  // 2. Apply state_map aliases directly and verify remaining rows
  const allRows = await client.query<{ id: number; erp_code: string; state: string | null }>(
    'SELECT id, erp_code, state FROM public.sale_tracker',
  );
  let remainingCorruptedRows = 0;

  for (const row of allRows.rows) {
    const rawUpper = String(row.state || '').trim().toUpperCase();
    if (VALID_INDIAN_STATES.has(rawUpper)) continue;
    const fixed = normalizeStateCode(String(row.state || ''));
    if (fixed !== 'OTHER' && VALID_INDIAN_STATES.has(fixed)) {
      await client.query('UPDATE public.sale_tracker SET state = $1 WHERE id = $2', [fixed, row.id]);
      updatedRows += 1;
    } else {
      remainingCorruptedRows += 1;
    }
  }

  return { updatedRows, remainingCorruptedRows };
}

async function importContactMappingsIfPresent(client: SqlExecutorClient, repoRoot = PROJECT_ROOT): Promise<number> {
  const contactPath = path.join(repoRoot, 'Contact.xlsx');
  if (!fs.existsSync(contactPath)) {
    console.log('[DB MIGRATE] Contact.xlsx not found; skipping station contact phone sync.');
    return 0;
  }
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(contactPath);
  const { mappings } = parseStationContactMappings(wb);
  let upserted = 0;

  for (const m of mappings) {
    const normState = normalizeStateCode(m.state);
    const cleanState = normState !== 'OTHER' ? normState : m.state;
    const res = await client.query(
      `INSERT INTO public.station_contact_mapping
         (erp_code, alds_name, state, region, tm, tm_phone, coordinator, coordinator_phone, ss_name, ss_phone, source_file, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'Contact.xlsx', NOW())
       ON CONFLICT (erp_code) DO UPDATE SET
         alds_name = EXCLUDED.alds_name,
         state = EXCLUDED.state,
         region = EXCLUDED.region,
         tm = EXCLUDED.tm,
         tm_phone = EXCLUDED.tm_phone,
         coordinator = EXCLUDED.coordinator,
         coordinator_phone = EXCLUDED.coordinator_phone,
         ss_name = EXCLUDED.ss_name,
         ss_phone = EXCLUDED.ss_phone,
         source_file = EXCLUDED.source_file,
         updated_at = NOW()`,
      [
        m.erpCode,
        m.stationName,
        cleanState,
        m.region,
        m.tm,
        m.tmPhone ?? null,
        m.coordinator ?? null,
        m.coordinatorPhone ?? null,
        m.ssName ?? null,
        m.ssPhone ?? m.ssPhones?.[0] ?? null,
      ],
    );
    upserted += Number(res.rowCount || 0);
  }
  return upserted;
}

async function backfillRuntimeSettingsAndSecrets(client: SqlExecutorClient, repoRoot = PROJECT_ROOT): Promise<void> {
  const runtimePath = path.join(repoRoot, '.runtime_settings.json');
  if (!fs.existsSync(runtimePath)) return;

  let disk: Record<string, any> = {};
  try {
    disk = JSON.parse(fs.readFileSync(runtimePath, 'utf-8')) || {};
  } catch {
    return;
  }

  // 1. Backfill station_action_tracker blob into row-level station_actions table
  const tracker = disk.station_action_tracker;
  let migratedActions = 0;
  if (tracker && typeof tracker === 'object') {
    for (const [saleDate, byErp] of Object.entries(tracker)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(saleDate) || !byErp || typeof byErp !== 'object') continue;
      for (const [erpCode, rec] of Object.entries(byErp as Record<string, any>)) {
        if (!rec || typeof rec !== 'object') continue;
        const allowed = new Set(['Open', 'Tanker Dispatched', 'Dispenser Maintenance', 'Stock Confirmed', 'Resolved']);
        const status = allowed.has(rec.status) ? rec.status : 'Open';
        const note = String(rec.note || '').slice(0, 200);
        await client.query(
          `INSERT INTO public.station_actions (sale_date, erp_code, status, note, version, updated_by, updated_at)
           VALUES ($1::date, $2, $3, $4, 1, 'legacy-migration', COALESCE($5::timestamptz, NOW()))
           ON CONFLICT (sale_date, erp_code) DO NOTHING`,
          [saleDate, erpCode.trim().toUpperCase(), status, note, rec.updatedAt || null],
        );
        migratedActions++;
      }
    }
  }

  // 2. Migrate settings into public.settings (encrypting sensitive credentials!) & scrub disk plaintext
  let scrubbed = false;
  for (const [key, val] of Object.entries(disk)) {
    if (val === undefined || val === null) continue;
    let dbVal = val;
    if (key === 'email_config' && typeof val === 'object' && val.appPassword) {
      dbVal = {
        ...val,
        appPassword: isEncryptedSecret(val.appPassword) ? val.appPassword : encryptSecret(String(val.appPassword)),
      };
      scrubbed = true;
    } else if (key === 'ai_advisor_config' && typeof val === 'object' && val.geminiApiKey) {
      dbVal = {
        ...val,
        geminiApiKey: isEncryptedSecret(val.geminiApiKey) ? val.geminiApiKey : encryptSecret(String(val.geminiApiKey)),
      };
      scrubbed = true;
    }
    await client.query(
      `INSERT INTO public.settings (key, value, version, updated_by, updated_at)
       VALUES ($1, $2::jsonb, 1, 'legacy-migration', NOW())
       ON CONFLICT (key) DO NOTHING`,
      [key, JSON.stringify(dbVal)],
    );
  }

  if (scrubbed) {
    await updateJsonFile<Record<string, any>>(
      runtimePath,
      (curr) => {
        const next = { ...curr };
        if (next.email_config && typeof next.email_config === 'object') {
          const cloned = { ...next.email_config };
          delete cloned.appPassword;
          next.email_config = cloned;
        }
        if (next.ai_advisor_config && typeof next.ai_advisor_config === 'object') {
          const cloned = { ...next.ai_advisor_config };
          delete cloned.geminiApiKey;
          next.ai_advisor_config = cloned;
        }
        return next;
      },
      {},
    );
  }

  console.log(`[DB MIGRATE] Backfilled ${migratedActions} station action(s) and migrated settings (plaintext secrets scrubbed=${scrubbed}).`);
}

async function ensureAdminAccountOnMigrate(client: SqlExecutorClient): Promise<void> {
  const res = await client.query<{ cnt: number }>(
    "SELECT COUNT(*)::int AS cnt FROM public.app_users WHERE role = 'ADMIN' AND is_active = TRUE",
  );
  if (Number(res.rows[0]?.cnt || 0) > 0) {
    console.log('[DB MIGRATE] Active ADMIN user already exists in public.app_users.');
    return;
  }

  let username = process.env.ADMIN_BOOTSTRAP_USERNAME?.trim() || 'admin';
  let password = process.env.ADMIN_BOOTSTRAP_PASSWORD?.trim() || '';

  if (!password && process.stdin.isTTY) {
    username = await promptLine(`Enter initial ADMIN username [admin]: `, 'admin');
    while (true) {
      const candidate = await promptHidden(`Enter password for initial ADMIN "${username}" (min 8 chars): `);
      const err = validatePasswordStrength(candidate);
      if (!err) {
        password = candidate;
        break;
      }
      console.warn(`[DB MIGRATE] ${err}`);
    }
  } else if (!password) {
    password = `GoGas#${crypto.randomBytes(9).toString('base64url')}9`;
    console.log(`[DB MIGRATE] Generated initial ADMIN password for "${username}": ${password}`);
  }

  await client.query(
    `INSERT INTO public.app_users
       (username, display_name, password_hash, role, assigned_states, is_active, must_change_password)
     VALUES ($1, 'System Administrator', $2, 'ADMIN', '[]'::jsonb, TRUE, FALSE)
     ON CONFLICT (username) DO NOTHING`,
    [username, hashPassword(password)],
  );
  console.log(`[DB MIGRATE] Initial ADMIN user "${username}" ensured in public.app_users.`);
}

async function main() {
  const host = process.env.DB_HOST || productConfig.database.host;
  const port = parseInt(process.env.DB_PORT || String(productConfig.database.port), 10);
  const database = process.env.DB_NAME || productConfig.database.name;
  const adminUser = process.env.DB_ADMIN_USER?.trim() || 'postgres';

  let adminPassword = process.env.DB_ADMIN_PASSWORD?.trim() || process.env.PGPASSWORD?.trim() || '';
  if (!adminPassword) {
    if (!process.stdin.isTTY) {
      console.error(
        `[DB MIGRATE] PostgreSQL admin password not provided.\n` +
          `Run "npm run db:migrate" in an interactive terminal to enter the "${adminUser}" password,\n` +
          `or set DB_ADMIN_PASSWORD temporarily in your shell environment.`,
      );
      process.exitCode = 1;
      return;
    }
    adminPassword = await promptHidden(
      `Enter PostgreSQL superuser (${adminUser}) password for ${host}:${port}/${database}: `,
    );
    if (!adminPassword) {
      console.error('[DB MIGRATE] Password cannot be empty.');
      process.exitCode = 1;
      return;
    }
  }

  const pool = new Pool({
    host,
    port,
    database,
    user: adminUser,
    password: adminPassword,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 120_000,
  });

  const client = await pool.connect();
  try {
    console.log(`[DB MIGRATE] Connected as "${adminUser}" to ${host}:${port}/${database}.`);
    await client.query('BEGIN');
    const mig = await applyTrackedMigrations(client, PROJECT_ROOT);
    const contactCount = await importContactMappingsIfPresent(client, PROJECT_ROOT);
    const repair = await repairCorruptedSaleTrackerStates(client);
    await backfillRuntimeSettingsAndSecrets(client, PROJECT_ROOT);
    await ensureAdminAccountOnMigrate(client);
    await client.query('COMMIT');

    const tablesRes = await client.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name",
    );
    console.log('\n[DB MIGRATE] === VERIFICATION REPORT ===');
    console.log(`Applied migrations : ${mig.applied.length ? mig.applied.join(', ') : '(all up to date)'}`);
    console.log(`Skipped (cached)   : ${mig.skipped.length ? mig.skipped.join(', ') : '(none)'}`);
    console.log(`Contact mappings   : ${contactCount} stations synced from Contact.xlsx`);
    console.log(`State repair       : ${repair.updatedRows} rows repaired, ${repair.remainingCorruptedRows} non-standard remaining`);
    console.log(`Live public tables : ${tablesRes.rows.map((r) => r.table_name).join(', ')}`);
  } catch (err: any) {
    await client.query('ROLLBACK').catch(() => undefined);
    console.error(`[DB MIGRATE] FAILED: ${err?.message || err}`);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

if (
  process.argv[1] &&
  (process.argv[1].endsWith('db_migrate.ts') || process.argv[1].endsWith('db_migrate.js'))
) {
  void main();
}
