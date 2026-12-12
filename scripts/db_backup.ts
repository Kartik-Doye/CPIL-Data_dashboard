import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import pg from 'pg';
import { resolveProjectRoot } from '../Analytical Dashboard/src/engine/projectRoot.js';
import {
  DB_HOST,
  DB_NAME,
  DB_PASSWORD,
  DB_PORT,
  DB_USER,
} from '../Analytical Dashboard/src/engine/config.js';
import { buildPgSslOptions } from '../Analytical Dashboard/src/engine/db.js';

const { Pool } = pg;

const PROJECT_ROOT = resolveProjectRoot(import.meta.url);
const BACKUP_DIR = path.join(PROJECT_ROOT, 'backups');
const RETENTION_DAYS = Math.max(1, parseInt(process.env.BACKUP_RETENTION_DAYS || '14', 10) || 14);

const EXPORT_TABLES = [
  'schema_migrations',
  'sale_tracker',
  'forecast_tracking',
  'state_map',
  'station_contact_mapping',
  'settings',
  'app_users',
  'app_sessions',
  'station_actions',
  'audit_logs',
  'whatsapp_dispatch_logs',
  'ai_recommendation_cache',
];

function timestampSlug(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function pruneOldBackups(): number {
  if (!fs.existsSync(BACKUP_DIR)) return 0;
  const cutoffMs = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const name of fs.readdirSync(BACKUP_DIR)) {
    const full = path.join(BACKUP_DIR, name);
    try {
      const stat = fs.statSync(full);
      if (stat.isFile() && stat.mtimeMs < cutoffMs && /\.(sql|jsonl)\.gz$/i.test(name)) {
        fs.unlinkSync(full);
        removed += 1;
      }
    } catch {
      // ignore prune error
    }
  }
  return removed;
}

async function runPgDumpBackup(outFileGz: string): Promise<boolean> {
  const adminPassword = process.env.DB_ADMIN_PASSWORD || process.env.PGPASSWORD || DB_PASSWORD;
  const adminUser = process.env.DB_ADMIN_USER || DB_USER;
  const check = spawnSync('pg_dump', ['--version'], { stdio: 'ignore' });
  if (check.status !== 0) {
    return false;
  }

  const res = spawnSync(
    'pg_dump',
    ['-h', DB_HOST, '-p', String(DB_PORT), '-U', adminUser, '-d', DB_NAME, '--no-owner', '--no-acl'],
    {
      env: { ...process.env, PGPASSWORD: adminPassword },
      maxBuffer: 256 * 1024 * 1024,
      encoding: 'utf-8',
    },
  );
  if (res.status !== 0 || !res.stdout) {
    return false;
  }
  const gz = zlib.gzipSync(Buffer.from(res.stdout, 'utf-8'), { level: 9 });
  fs.writeFileSync(outFileGz, gz);
  return true;
}

async function runPureNodeBackup(outFileGz: string): Promise<void> {
  const pool = new Pool({
    host: DB_HOST,
    port: DB_PORT,
    database: DB_NAME,
    user: process.env.DB_ADMIN_USER || DB_USER,
    password: process.env.DB_ADMIN_PASSWORD || process.env.PGPASSWORD || DB_PASSWORD,
    ssl: buildPgSslOptions(),
  });
  try {
    const gzip = zlib.createGzip({ level: 9 });
    const out = fs.createWriteStream(outFileGz);
    const done = new Promise<void>((resolve, reject) => {
      out.on('finish', resolve);
      out.on('error', reject);
      gzip.on('error', reject);
    });
    gzip.pipe(out);

    for (const table of EXPORT_TABLES) {
      try {
        const res = await pool.query(`SELECT * FROM ${table}`);
        gzip.write(`${JSON.stringify({ type: 'table', table, rowCount: res.rows.length })}\n`);
        for (const row of res.rows) {
          gzip.write(`${JSON.stringify({ type: 'row', table, data: row })}\n`);
        }
      } catch (err: any) {
        gzip.write(`${JSON.stringify({ type: 'skipped', table, reason: err?.message })}\n`);
      }
    }

    gzip.end();
    await done;
  } finally {
    await pool.end();
  }
}

async function main() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const slug = timestampSlug();
  const sqlGzPath = path.join(BACKUP_DIR, `sale_alds_${slug}.sql.gz`);
  const jsonlGzPath = path.join(BACKUP_DIR, `sale_alds_${slug}.jsonl.gz`);

  const usedPgDump = await runPgDumpBackup(sqlGzPath);
  const createdFile = usedPgDump ? sqlGzPath : jsonlGzPath;
  if (!usedPgDump) {
    await runPureNodeBackup(jsonlGzPath);
  }
  const pruned = pruneOldBackups();
  const sizeKb = Math.round(fs.statSync(createdFile).size / 1024);
  console.log(
    `[DB BACKUP] Created ${path.relative(PROJECT_ROOT, createdFile)} (${sizeKb} KB, method=${usedPgDump ? 'pg_dump' : 'node-jsonl'}, prunedOld=${pruned}).`,
  );
}

main().catch((err) => {
  console.error('[DB BACKUP] Failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
