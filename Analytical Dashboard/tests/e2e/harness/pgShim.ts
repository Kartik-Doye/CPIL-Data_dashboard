import { randomUUID } from 'node:crypto';

export type PgRole = 'bot_reader' | 'bot_loader' | 'admin';

export interface PgQueryResult<T = Record<string, any>> {
  rows: T[];
  rowCount: number;
}

export class PgShimError extends Error {
  code: string;
  constraint?: string;
  column?: string;

  constructor(message: string, code: string, constraint?: string, column?: string) {
    super(message);
    this.name = 'PgShimError';
    this.code = code;
    this.constraint = constraint;
    this.column = column;
  }
}

interface TableStore {
  rows: Record<string, any>[];
  seq: number;
}

const DEFAULT_STATE_MAP: Array<{ from_state: string; to_state: string }> = [
  { from_state: 'MS', to_state: 'MH' },
  { from_state: 'AP', to_state: 'TG' },
  { from_state: 'KAR', to_state: 'KA' },
  { from_state: 'KKA', to_state: 'KA' },
  { from_state: 'RAJ', to_state: 'RJ' },
  { from_state: 'ELANGO R', to_state: 'TN' },
  { from_state: 'ELANGO', to_state: 'TN' },
  { from_state: 'TAMIL NADU', to_state: 'TN' },
  { from_state: 'TAMILNADU', to_state: 'TN' },
  { from_state: 'MAHARASHTRA', to_state: 'MH' },
  { from_state: 'TELANGANA', to_state: 'TG' },
  { from_state: 'ANDHRA PRADESH', to_state: 'TG' },
  { from_state: 'KARNATAKA', to_state: 'KA' },
  { from_state: 'RAJASTHAN', to_state: 'RJ' },
  { from_state: 'MADHYA PRADESH', to_state: 'MP' },
  { from_state: 'WEST BENGAL', to_state: 'WB' },
  { from_state: 'GUJARAT', to_state: 'GJ' },
  { from_state: 'UTTAR PRADESH', to_state: 'UP' },
  { from_state: 'HARYANA', to_state: 'HR' },
];

const DEFAULT_SETTINGS: Array<{ key: string; value: any; version?: number; updated_by?: string | null; updated_at?: string }> = [
  { key: 'status_bands', value: { achievedPct: 100, nearPct: 90, belowPct: 75 }, version: 1, updated_by: 'system' },
  { key: 'station_target_bands', value: { achieved: 100, on_track: 85, at_risk: 65 }, version: 1, updated_by: 'system' },
  { key: 'week_rules', value: { week_start: 'Monday' }, version: 1, updated_by: 'system' },
  { key: 'financial_year', value: { start_month: 4 }, version: 1, updated_by: 'system' },
  { key: 'weekend', value: { days: ['Saturday', 'Sunday'] }, version: 1, updated_by: 'system' },
];

const KNOWN_TABLES = new Set([
  'sale_tracker',
  'state_map',
  'settings',
  'station_contact_mapping',
  'action_ledger',
  'station_field_notes',
  'whatsapp_inbound_log',
  'tm_rank_snapshots',
  'forecast_feedback',
  'schema_migrations',
  'app_users',
  'app_sessions',
  'station_actions',
  'audit_logs',
  'whatsapp_dispatch_logs',
  'ai_recommendation_cache',
]);

function stripSqlComments(sql: string): string {
  return sql
    .replace(/--[^\n\r]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .trim();
}

function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let inSingleQuote = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "'" && input[i - 1] !== '\\') {
      if (inSingleQuote && input[i + 1] === "'") {
        current += "''";
        i++;
        continue;
      }
      inSingleQuote = !inSingleQuote;
      current += ch;
      continue;
    }
    if (!inSingleQuote) {
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (ch === ',' && depth === 0) {
        parts.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function splitSqlStatements(sql: string): string[] {
  const clean = stripSqlComments(sql);
  const stmts: string[] = [];
  let current = '';
  let inSingleQuote = false;
  let dollarTag: string | null = null;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (!inSingleQuote && ch === '$') {
      const tagMatch = clean.slice(i).match(/^(\$[a-zA-Z0-9_]*\$)/);
      if (tagMatch) {
        const tag = tagMatch[1];
        if (dollarTag === null) {
          dollarTag = tag;
        } else if (dollarTag === tag) {
          dollarTag = null;
        }
        current += tag;
        i += tag.length - 1;
        continue;
      }
    }
    if (!dollarTag && ch === "'" && clean[i - 1] !== '\\') {
      if (inSingleQuote && clean[i + 1] === "'") {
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

function normalizeDateStr(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return v.toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  if (!s) return null;
  return s.slice(0, 10);
}

const PG_TYPE_CAST_RE = /::(?:double\s+precision|character\s+varying|[a-zA-Z0-9_]+)(?:\s*\[\s*\])?/gi;

const BOT_LOADER_NO_DELETE_TABLES = new Set([
  'action_ledger',
  'station_field_notes',
  'whatsapp_inbound_log',
  'tm_rank_snapshots',
  'station_contact_mapping',
  'audit_logs',
  'app_users',
  'app_sessions',
]);

function unwrapBalancedParens(input: string): string {
  let s = input.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let inQuote = false;
    let wrapsWhole = true;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === "'" && s[i - 1] !== '\\') {
        if (inQuote && s[i + 1] === "'") {
          i++;
          continue;
        }
        inQuote = !inQuote;
      } else if (!inQuote) {
        if (ch === '(') depth++;
        else if (ch === ')') {
          depth--;
          if (depth === 0 && i < s.length - 1) {
            wrapsWhole = false;
            break;
          }
        }
      }
    }
    if (!wrapsWhole || depth !== 0) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function splitTopLevelKeyword(input: string, keyword: 'AND' | 'OR'): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let inQuote = false;
  const kwLen = keyword.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "'" && input[i - 1] !== '\\') {
      if (inQuote && input[i + 1] === "'") {
        current += "''";
        i++;
        continue;
      }
      inQuote = !inQuote;
      current += ch;
      continue;
    }
    if (!inQuote) {
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (depth === 0) {
        const slice = input.slice(i, i + kwLen);
        const prevChar = i > 0 ? input[i - 1] : ' ';
        const nextChar = i + kwLen < input.length ? input[i + kwLen] : ' ';
        if (
          slice.toUpperCase() === keyword &&
          /\s|\)/.test(prevChar) &&
          /\s|\(/.test(nextChar)
        ) {
          if (current.trim()) parts.push(current.trim());
          current = '';
          i += kwLen - 1;
          continue;
        }
      }
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function sqlLikeToRegex(pattern: string, caseInsensitive: boolean): RegExp {
  let out = '^';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '%') out += '.*';
    else if (ch === '_') out += '.';
    else out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  out += '$';
  return new RegExp(out, caseInsensitive ? 'is' : 's');
}

function applyDateInterval(baseDateStr: string, sign: 1 | -1, mult: number, intervalSpec: string): string {
  const m = intervalSpec.trim().match(/^(-?\d+)\s*(day|days|week|weeks|month|months|year|years)$/i);
  if (!m) {
    throw new PgShimError(`Unsupported INTERVAL in pgShim: ${intervalSpec}`, '0A000');
  }
  const amount = Number(m[1]) * mult * sign;
  const unit = m[2].toLowerCase();
  const d = new Date(`${baseDateStr}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) {
    throw new PgShimError(`Invalid date in interval arithmetic: ${baseDateStr}`, '22007');
  }
  if (unit.startsWith('day')) {
    d.setUTCDate(d.getUTCDate() + amount);
  } else if (unit.startsWith('week')) {
    d.setUTCDate(d.getUTCDate() + amount * 7);
  } else if (unit.startsWith('month')) {
    d.setUTCMonth(d.getUTCMonth() + amount);
  } else if (unit.startsWith('year')) {
    d.setUTCFullYear(d.getUTCFullYear() + amount);
  }
  return d.toISOString().slice(0, 10);
}

function parseSqlLiteral(token: string, params: any[]): any {
  const t = unwrapBalancedParens(token).replace(PG_TYPE_CAST_RE, '').trim();
  const paramMatch = t.match(/^\$(\d+)$/);
  if (paramMatch) {
    return params[Number(paramMatch[1]) - 1];
  }
  if (/^NULL$/i.test(t)) return null;
  if (/^TRUE$/i.test(t)) return true;
  if (/^FALSE$/i.test(t)) return false;
  if (/^NOW\(\)$/i.test(t)) return new Date().toISOString();
  if (/^CURRENT_TIMESTAMP$/i.test(t)) return new Date().toISOString();
  if (/^CURRENT_DATE$/i.test(t)) return new Date().toISOString().slice(0, 10);
  if (/^'\[\]'$/i.test(t)) return [];
  if (/^'\{\}'$/i.test(t)) return {};
  if (t.startsWith("'") && t.endsWith("'")) {
    return t.slice(1, -1).replace(/''/g, "'");
  }
  if (/^-?\d+(?:\.\d+)?$/.test(t)) return Number(t);
  return t;
}

function evalSqlValueExpr(expr: string, params: any[]): any {
  const clean = unwrapBalancedParens(expr);
  // Check date +/- interval arithmetic: e.g. ($1::date - ($2::int * INTERVAL '1 day')) or $1::date - INTERVAL '7 days'
  const intervalMatch = clean.match(
    /^([\s\S]+?)\s*([-+])\s*(?:\(\s*([\s\S]+?)\s*\*\s*INTERVAL\s+'([^']+)'\s*\)|INTERVAL\s+'([^']+)')$/i,
  );
  if (intervalMatch) {
    const baseRaw = evalSqlValueExpr(intervalMatch[1], params);
    const baseDate = normalizeDateStr(baseRaw);
    if (!baseDate) {
      throw new PgShimError(`Invalid base date in interval expression: ${clean}`, '22007');
    }
    const sign: 1 | -1 = intervalMatch[2] === '-' ? -1 : 1;
    const mult = intervalMatch[3] ? Number(evalSqlValueExpr(intervalMatch[3], params)) : 1;
    if (!Number.isFinite(mult)) {
      throw new PgShimError(`Invalid interval multiplier in expression: ${clean}`, '22023');
    }
    const intervalSpec = intervalMatch[4] || intervalMatch[5];
    return applyDateInterval(baseDate, sign, mult, intervalSpec);
  }
  return parseSqlLiteral(clean, params);
}

function stripIdentifier(raw: string): string {
  return raw
    .trim()
    .replace(/^public\./i, '')
    .replace(/^"|"$/g, '')
    .toLowerCase();
}

export class PgShimDatabase {
  private tables: Map<string, TableStore> = new Map();
  private txSnapshot: Map<string, TableStore> | null = null;
  private txClientId: string | null = null;

  constructor() {
    this.reset();
  }

  reset(): void {
    this.tables.clear();
    for (const name of KNOWN_TABLES) {
      this.tables.set(name, { rows: [], seq: 0 });
    }
    this.tables.get('state_map')!.rows = DEFAULT_STATE_MAP.map((r) => ({ ...r }));
    this.tables.get('settings')!.rows = DEFAULT_SETTINGS.map((r) => ({
      key: r.key,
      value: structuredClone(r.value),
      version: r.version ?? 1,
      updated_by: r.updated_by ?? null,
      updated_at: new Date().toISOString(),
    }));
    this.txSnapshot = null;
    this.txClientId = null;
  }

  private getTable(name: string): TableStore {
    const clean = stripIdentifier(name);
    const store = this.tables.get(clean);
    if (!store) {
      throw new PgShimError(`relation "${clean}" does not exist`, '42P01');
    }
    return store;
  }

  getRows(tableName: string): Record<string, any>[] {
    return structuredClone(this.getTable(tableName).rows);
  }

  hasTable(tableName: string): boolean {
    return this.tables.has(stripIdentifier(tableName));
  }

  beginTransaction(clientId = 'default'): void {
    if (this.txSnapshot) return;
    const snap = new Map<string, TableStore>();
    for (const [k, v] of this.tables.entries()) {
      snap.set(k, { rows: structuredClone(v.rows), seq: v.seq });
    }
    this.txSnapshot = snap;
    this.txClientId = clientId;
  }

  commitTransaction(): void {
    this.txSnapshot = null;
    this.txClientId = null;
  }

  rollbackTransaction(): void {
    if (!this.txSnapshot) return;
    this.tables = this.txSnapshot;
    this.txSnapshot = null;
    this.txClientId = null;
  }

  async withTransaction<T>(role: PgRole, fn: () => Promise<T>): Promise<T> {
    if (role === 'bot_reader') {
      throw new PgShimError('permission denied: bot_reader cannot start write transaction', '42501');
    }
    const id = randomUUID();
    this.beginTransaction(id);
    try {
      const out = await fn();
      this.commitTransaction();
      return out;
    } catch (err) {
      this.rollbackTransaction();
      throw err;
    }
  }

  executeScript(sqlScript: string, role: PgRole = 'admin'): PgQueryResult[] {
    const stmts = splitSqlStatements(sqlScript);
    const results: PgQueryResult[] = [];
    for (const stmt of stmts) {
      results.push(this.query(stmt, [], role));
    }
    return results;
  }

  private resolveMappedState(rawState: unknown, cmState?: unknown): string {
    const base = String(cmState ?? '').trim() || String(rawState ?? '').trim();
    if (!base) return '';
    const upper = base.toUpperCase();
    if (upper === 'ELANGO R' || upper === 'ELANGO') return 'TN';
    const stateMap = this.getTable('state_map').rows;
    const found = stateMap.find((m) => String(m.from_state).trim().toUpperCase() === upper);
    return found ? String(found.to_state) : base;
  }

  private enforceConstraints(tableName: string, row: Record<string, any>, existingRows: Record<string, any>[], ignoreIndex = -1): void {
    if (tableName === 'sale_tracker') {
      if (!row.erp_code || !String(row.erp_code).trim()) {
        throw new PgShimError('null value in column "erp_code" violates not-null constraint', '23502', undefined, 'erp_code');
      }
      if (!row.sale_date) {
        throw new PgShimError('null value in column "sale_date" violates not-null constraint', '23502', undefined, 'sale_date');
      }
      const keyDate = normalizeDateStr(row.sale_date);
      const keyErp = String(row.erp_code);
      const dupIdx = existingRows.findIndex(
        (r, i) => i !== ignoreIndex && normalizeDateStr(r.sale_date) === keyDate && String(r.erp_code) === keyErp,
      );
      if (dupIdx !== -1) {
        throw new PgShimError(
          `duplicate key value violates unique constraint "uq_sale_tracker_date_erp"`,
          '23505',
          'uq_sale_tracker_date_erp',
        );
      }
    } else if (tableName === 'station_contact_mapping') {
      const erp = String(row.erp_code ?? '');
      const alds = String(row.alds_name ?? '');
      const tm = String(row.tm ?? '');
      if (erp.trim().length === 0 || alds.trim().length === 0 || tm.trim().length === 0) {
        throw new PgShimError(
          'new row for relation "station_contact_mapping" violates check constraint "station_contact_mapping_nonblank"',
          '23514',
          'station_contact_mapping_nonblank',
        );
      }
      const dupIdx = existingRows.findIndex(
        (r, i) => i !== ignoreIndex && String(r.erp_code) === erp,
      );
      if (dupIdx !== -1) {
        throw new PgShimError(
          `duplicate key value violates unique constraint "station_contact_mapping_pkey"`,
          '23505',
          'station_contact_mapping_pkey',
        );
      }
    } else if (tableName === 'action_ledger') {
      for (const reqCol of ['action_key', 'target_entity', 'owner', 'decision_title', 'first_flagged_date', 'last_seen_date', 'status']) {
        if (row[reqCol] === null || row[reqCol] === undefined || String(row[reqCol]) === '') {
          throw new PgShimError(`null value in column "${reqCol}" violates not-null constraint`, '23502', undefined, reqCol);
        }
      }
      if (row.status !== 'OPEN' && row.status !== 'CLOSED') {
        throw new PgShimError(
          'new row for relation "action_ledger" violates check constraint "action_ledger_status_check"',
          '23514',
          'action_ledger_status_check',
        );
      }
      const dupIdx = existingRows.findIndex(
        (r, i) => i !== ignoreIndex && String(r.action_key) === String(row.action_key),
      );
      if (dupIdx !== -1) {
        throw new PgShimError(
          'duplicate key value violates unique constraint "action_ledger_action_key_key"',
          '23505',
          'action_ledger_action_key_key',
        );
      }
    } else if (tableName === 'station_field_notes') {
      for (const reqCol of ['note_date', 'erp_code', 'sender_phone', 'sender_role', 'command_type']) {
        if (row[reqCol] === null || row[reqCol] === undefined || String(row[reqCol]) === '') {
          throw new PgShimError(`null value in column "${reqCol}" violates not-null constraint`, '23502', undefined, reqCol);
        }
      }
      if (!['1', '2', 'MY'].includes(String(row.command_type))) {
        throw new PgShimError(
          'new row for relation "station_field_notes" violates check constraint "station_field_notes_command_type_check"',
          '23514',
          'station_field_notes_command_type_check',
        );
      }
    } else if (tableName === 'whatsapp_inbound_log') {
      if (!row.sender_phone || typeof row.authorized !== 'boolean' || row.raw_body === null || row.raw_body === undefined) {
        throw new PgShimError('null value in whatsapp_inbound_log violates not-null constraint', '23502');
      }
    } else if (tableName === 'tm_rank_snapshots') {
      if (!row.snapshot_date || !row.tm) {
        throw new PgShimError('null value in tm_rank_snapshots violates not-null constraint', '23502');
      }
      const d = normalizeDateStr(row.snapshot_date);
      const dupIdx = existingRows.findIndex(
        (r, i) => i !== ignoreIndex && normalizeDateStr(r.snapshot_date) === d && String(r.tm) === String(row.tm),
      );
      if (dupIdx !== -1) {
        throw new PgShimError('duplicate key value violates unique constraint "tm_rank_snapshots_pkey"', '23505', 'tm_rank_snapshots_pkey');
      }
    } else if (tableName === 'settings') {
      const dupIdx = existingRows.findIndex((r, i) => i !== ignoreIndex && String(r.key) === String(row.key));
      if (dupIdx !== -1) {
        throw new PgShimError('duplicate key value violates unique constraint "settings_pkey"', '23505', 'settings_pkey');
      }
    } else if (tableName === 'state_map') {
      const dupIdx = existingRows.findIndex(
        (r, i) => i !== ignoreIndex && String(r.from_state) === String(row.from_state),
      );
      if (dupIdx !== -1) {
        throw new PgShimError('duplicate key value violates unique constraint "state_map_pkey"', '23505', 'state_map_pkey');
      }
    } else if (tableName === 'forecast_feedback') {
      const o = normalizeDateStr(row.forecast_origin_date);
      const t = normalizeDateStr(row.target_date);
      const dupIdx = existingRows.findIndex(
        (r, i) => i !== ignoreIndex && normalizeDateStr(r.forecast_origin_date) === o && normalizeDateStr(r.target_date) === t,
      );
      if (dupIdx !== -1) {
        throw new PgShimError('duplicate key value violates unique constraint "forecast_feedback_pkey"', '23505', 'forecast_feedback_pkey');
      }
    } else if (tableName === 'app_users') {
      if (!row.username || !row.display_name || !row.password_hash || !row.role) {
        throw new PgShimError('null value in app_users violates not-null constraint', '23502');
      }
      if (!['ADMIN', 'EXECUTIVE', 'STATE_HEAD', 'TM', 'LOGISTICS'].includes(String(row.role))) {
        throw new PgShimError('new row for relation "app_users" violates check constraint "app_users_role_check"', '23514', 'app_users_role_check');
      }
      const dupIdx = existingRows.findIndex(
        (r, i) => i !== ignoreIndex && String(r.username).toLowerCase() === String(row.username).toLowerCase(),
      );
      if (dupIdx !== -1) {
        throw new PgShimError('duplicate key value violates unique constraint "app_users_username_key"', '23505', 'app_users_username_key');
      }
    } else if (tableName === 'app_sessions') {
      if (!row.session_id || row.user_id === undefined || row.user_id === null || !row.csrf_token || !row.expires_at) {
        throw new PgShimError('null value in app_sessions violates not-null constraint', '23502');
      }
      const dupIdx = existingRows.findIndex((r, i) => i !== ignoreIndex && String(r.session_id) === String(row.session_id));
      if (dupIdx !== -1) {
        throw new PgShimError('duplicate key value violates unique constraint "app_sessions_pkey"', '23505', 'app_sessions_pkey');
      }
    } else if (tableName === 'station_actions') {
      if (!row.sale_date || !row.erp_code || !row.status) {
        throw new PgShimError('null value in station_actions violates not-null constraint', '23502');
      }
      if (!['Open', 'Tanker Dispatched', 'Dispenser Maintenance', 'Stock Confirmed', 'Resolved'].includes(String(row.status))) {
        throw new PgShimError('new row for relation "station_actions" violates check constraint "station_actions_status_check"', '23514', 'station_actions_status_check');
      }
      const d = normalizeDateStr(row.sale_date);
      const dupIdx = existingRows.findIndex(
        (r, i) => i !== ignoreIndex && normalizeDateStr(r.sale_date) === d && String(r.erp_code) === String(row.erp_code),
      );
      if (dupIdx !== -1) {
        throw new PgShimError('duplicate key value violates unique constraint "station_actions_pkey"', '23505', 'station_actions_pkey');
      }
    } else if (tableName === 'schema_migrations') {
      const dupIdx = existingRows.findIndex((r, i) => i !== ignoreIndex && String(r.version) === String(row.version));
      if (dupIdx !== -1) {
        throw new PgShimError('duplicate key value violates unique constraint "schema_migrations_pkey"', '23505', 'schema_migrations_pkey');
      }
    } else if (tableName === 'whatsapp_dispatch_logs') {
      const dupIdx = existingRows.findIndex((r, i) => i !== ignoreIndex && String(r.id) === String(row.id));
      if (dupIdx !== -1) {
        throw new PgShimError('duplicate key value violates unique constraint "whatsapp_dispatch_logs_pkey"', '23505', 'whatsapp_dispatch_logs_pkey');
      }
    } else if (tableName === 'ai_recommendation_cache') {
      const dupIdx = existingRows.findIndex((r, i) => i !== ignoreIndex && String(r.cache_key) === String(row.cache_key));
      if (dupIdx !== -1) {
        throw new PgShimError('duplicate key value violates unique constraint "ai_recommendation_cache_pkey"', '23505', 'ai_recommendation_cache_pkey');
      }
    }
  }

  private applyDefaults(tableName: string, row: Record<string, any>, store: TableStore): Record<string, any> {
    const out = { ...row };
    const nowIso = new Date().toISOString();
    if (tableName === 'sale_tracker') {
      if (out.id === undefined) out.id = ++store.seq;
      out.sale_date = normalizeDateStr(out.sale_date);
      for (const numCol of [
        'sale_qty', 'collection', 'new_rate', 'other', 'diff', 'erp_rate', 'ret_test_cal',
        'free_sale_litres', 'free_sale_rupees', 'scheme', 'paytm', 'net_cash_collection',
        'closing_dip_in_ltr', 'net_total_collection', 'effective_rsp', 'collection_check',
        'scheme_as_per_ho', 'free_sale_pct',
      ]) {
        if (out[numCol] === undefined || out[numCol] === null) out[numCol] = 0;
        else out[numCol] = Number(out[numCol]);
      }
      if (out.remark === undefined || out.remark === null) out.remark = '';
      if (out.type === undefined || out.type === null) out.type = 'LOCO';
    } else if (tableName === 'station_contact_mapping') {
      out.source_file = out.source_file ?? 'Contact.xlsx';
      out.updated_at = out.updated_at ?? nowIso;
    } else if (tableName === 'action_ledger') {
      if (out.id === undefined) out.id = ++store.seq;
      out.priority = out.priority ?? 'P1 - Immediate';
      out.status = out.status ?? 'OPEN';
      out.ignored_days = out.ignored_days ?? 1;
      for (const n of [
        'daily_impact_rs', 'daily_impact_litres', 'cumulative_loss_rs',
        'cumulative_loss_litres', 'recovered_rs', 'recovered_litres',
      ]) {
        out[n] = Number(out[n] ?? 0);
      }
      out.first_flagged_date = normalizeDateStr(out.first_flagged_date);
      out.last_seen_date = normalizeDateStr(out.last_seen_date);
      if (out.closed_date) out.closed_date = normalizeDateStr(out.closed_date);
      if (typeof out.evidence_ids === 'string') {
        try { out.evidence_ids = JSON.parse(out.evidence_ids); } catch { out.evidence_ids = []; }
      }
      out.evidence_ids = out.evidence_ids ?? [];
      if (typeof out.metadata === 'string') {
        try { out.metadata = JSON.parse(out.metadata); } catch { out.metadata = {}; }
      }
      out.metadata = out.metadata ?? {};
      out.created_at = out.created_at ?? nowIso;
      out.updated_at = out.updated_at ?? nowIso;
    } else if (tableName === 'station_field_notes') {
      if (out.id === undefined) out.id = ++store.seq;
      out.note_date = normalizeDateStr(out.note_date);
      out.created_at = out.created_at ?? nowIso;
    } else if (tableName === 'whatsapp_inbound_log') {
      if (out.id === undefined) out.id = ++store.seq;
      out.received_at = out.received_at ?? nowIso;
    } else if (tableName === 'tm_rank_snapshots') {
      out.snapshot_date = normalizeDateStr(out.snapshot_date);
      out.created_at = out.created_at ?? nowIso;
    } else if (tableName === 'settings') {
      if (typeof out.value === 'string') {
        try { out.value = JSON.parse(out.value); } catch { /* keep string */ }
      }
      out.version = out.version !== undefined ? Number(out.version) : 1;
      out.updated_by = out.updated_by ?? null;
      out.updated_at = out.updated_at ?? nowIso;
    } else if (tableName === 'app_users') {
      if (out.id === undefined) out.id = ++store.seq;
      if (typeof out.assigned_states === 'string') {
        try { out.assigned_states = JSON.parse(out.assigned_states); } catch { out.assigned_states = []; }
      }
      out.assigned_states = out.assigned_states ?? [];
      out.assigned_tm = out.assigned_tm ?? null;
      out.email = out.email ?? null;
      out.is_active = out.is_active !== undefined ? Boolean(out.is_active) : true;
      out.must_change_password = out.must_change_password !== undefined ? Boolean(out.must_change_password) : false;
      out.failed_login_attempts = Number(out.failed_login_attempts ?? 0);
      out.locked_until = out.locked_until ?? null;
      out.last_login_at = out.last_login_at ?? null;
      out.created_at = out.created_at ?? nowIso;
      out.updated_at = out.updated_at ?? nowIso;
    } else if (tableName === 'app_sessions') {
      out.ip_address = out.ip_address ?? null;
      out.user_agent = out.user_agent ?? null;
      out.revoked_at = out.revoked_at ?? null;
      out.created_at = out.created_at ?? nowIso;
    } else if (tableName === 'station_actions') {
      out.sale_date = normalizeDateStr(out.sale_date);
      out.note = out.note ?? '';
      out.version = out.version !== undefined ? Number(out.version) : 1;
      out.updated_by = out.updated_by ?? null;
      out.updated_at = out.updated_at ?? nowIso;
    } else if (tableName === 'audit_logs') {
      if (out.id === undefined) out.id = ++store.seq;
      if (typeof out.details === 'string') {
        try { out.details = JSON.parse(out.details); } catch { out.details = {}; }
      }
      out.details = out.details ?? {};
      out.occurred_at = out.occurred_at ?? nowIso;
    } else if (tableName === 'whatsapp_dispatch_logs') {
      if (typeof out.recipients === 'string') {
        try { out.recipients = JSON.parse(out.recipients); } catch { out.recipients = []; }
      }
      out.recipients = out.recipients ?? [];
      out.recipient_count = Number(out.recipient_count ?? 0);
      out.occurred_at = out.occurred_at ?? nowIso;
    } else if (tableName === 'ai_recommendation_cache') {
      if (typeof out.report === 'string') {
        try { out.report = JSON.parse(out.report); } catch { /* keep string */ }
      }
      if (out.sale_date) out.sale_date = normalizeDateStr(out.sale_date);
      out.created_at = out.created_at ?? nowIso;
    } else if (tableName === 'schema_migrations') {
      out.applied_at = out.applied_at ?? nowIso;
    }
    return out;
  }

  query<T = Record<string, any>>(
    sql: string,
    params: any[] = [],
    role: PgRole = 'bot_loader',
    clientId = 'default',
  ): PgQueryResult<T> {
    const clean = stripSqlComments(sql);
    if (!clean) return { rows: [], rowCount: 0 };

    const upper = clean.toUpperCase();

    // Transaction & session commands
    if (/^SET\s+/i.test(clean)) return { rows: [], rowCount: 0 };
    if (/^BEGIN\b/i.test(clean)) {
      this.beginTransaction(clientId);
      return { rows: [], rowCount: 0 };
    }
    if (/^COMMIT\b/i.test(clean)) {
      this.commitTransaction();
      return { rows: [], rowCount: 0 };
    }
    if (/^ROLLBACK\b/i.test(clean)) {
      this.rollbackTransaction();
      return { rows: [], rowCount: 0 };
    }

    // Role permission enforcement
    const isWriteOp = /^(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE|DO)\b/i.test(clean);
    if (role === 'bot_reader' && isWriteOp) {
      throw new PgShimError(`permission denied for role bot_reader on query: ${clean.slice(0, 60)}`, '42501');
    }
    if (role === 'bot_loader' && /^(DROP|TRUNCATE|GRANT|REVOKE)\b/i.test(clean)) {
      throw new PgShimError(`permission denied for role bot_loader on query: ${clean.slice(0, 60)}`, '42501');
    }

    // Validated idempotent DDL & DO $$ ... $$ support
    if (/^(CREATE|ALTER|GRANT|DO)\b/i.test(clean)) {
      return this.execDdl(clean) as PgQueryResult<T>;
    }

    // SELECT 1 / alive probes
    if (/^SELECT\s+1(?:\s+AS\s+([a-zA-Z0-9_]+))?$/i.test(clean)) {
      const m = clean.match(/^SELECT\s+1(?:\s+AS\s+([a-zA-Z0-9_]+))?$/i);
      const col = m?.[1] || '?column?';
      return { rows: [{ [col]: 1 } as unknown as T], rowCount: 1 };
    }

    // Advisory lock/unlock probes for single-leader cron coordination
    if (/^SELECT\s+pg_(?:try_)?advisory_(?:un)?lock\s*\(/i.test(clean)) {
      return { rows: [{ locked: true } as unknown as T], rowCount: 1 };
    }

    // to_regclass check
    if (/SELECT\s+to_regclass\s*\(/i.test(clean)) {
      const m = clean.match(/to_regclass\(\s*'([^']+)'\s*\)\s+IS\s+NOT\s+NULL(?:\s+AS\s+([a-zA-Z0-9_]+))?/i);
      const tbl = stripIdentifier(m?.[1] || 'station_contact_mapping');
      const alias = m?.[2] || 'mapping_available';
      return { rows: [{ [alias]: this.hasTable(tbl) } as unknown as T], rowCount: 1 };
    }

    // Server telemetry & ingestion verdict special queries
    if (upper.includes('FROM SALE_TRACKER') && upper.includes('SELECT MAX(SALE_DATE) FROM SALE_TRACKER WHERE SALE_DATE < $1')) {
      return this.execVerdictPriorRows(params) as PgQueryResult<T>;
    }
    if (upper.includes('FROM SALE_TRACKER') && upper.includes("DATE_TRUNC('MONTH', $1::DATE)") && upper.includes('GROUP BY ERP_CODE')) {
      return this.execVerdictMtdByErp(params) as PgQueryResult<T>;
    }
    if (upper.includes('FROM SALE_TRACKER') && upper.includes('GROUP BY SALE_DATE') && upper.includes('NOMINAL_RSP')) {
      return this.execTelemetryHistoryRows() as PgQueryResult<T>;
    }
    if (upper.includes('FROM SALE_TRACKER') && upper.includes('LIMIT 7') && upper.includes('GROUP BY ERP_CODE, SALE_DATE')) {
      return this.execRecent7dStationRows(params) as PgQueryResult<T>;
    }
    if (upper.includes('FROM SALE_TRACKER') && upper.includes("DATE_TRUNC('MONTH', SALE_DATE)")) {
      return this.execMonthlySalesRows(params) as PgQueryResult<T>;
    }
    if (upper.includes('FROM SALE_TRACKER S') && upper.includes('LEFT JOIN STATE_MAP M') && upper.includes('GROUP BY 1, S.SALE_DATE')) {
      return this.execStateHistoryRows(params) as PgQueryResult<T>;
    }
    if (upper.includes('WITH ZERO_TODAY AS') && upper.includes('LAST_POS AS')) {
      return this.execZeroStreakRows(params) as PgQueryResult<T>;
    }
    if (upper.includes('FROM SALE_TRACKER S') && upper.includes('S.CLOSING_DIP_IN_LTR') && upper.includes('WHERE S.SALE_DATE')) {
      return this.execLatestStations(params) as PgQueryResult<T>;
    }
    if (upper.includes('FROM SALE_TRACKER') && upper.includes('MIN(SALE_DATE)') && upper.includes('MAX(SALE_DATE)')) {
      return this.execAuditSummary() as PgQueryResult<T>;
    }
    if (upper.includes('FROM SALE_TRACKER') && upper.includes('WHERE SALE_DATE = (SELECT MAX(SALE_DATE) FROM SALE_TRACKER)') && upper.includes('GROUP BY SALE_DATE')) {
      return this.execAuditLatestDate() as PgQueryResult<T>;
    }
    if (upper.includes('FROM SALE_TRACKER') && upper.includes('WHERE SALE_DATE = (SELECT MAX(SALE_DATE) FROM SALE_TRACKER)') && upper.includes('LIMIT 5')) {
      return this.execAuditSampleRows() as PgQueryResult<T>;
    }
    if (upper.includes('FROM SALE_TRACKER') && upper.includes('WHERE UPPER(TRIM(ERP_CODE)) = UPPER(TRIM($1))')) {
      return this.execStationHistory(params) as PgQueryResult<T>;
    }

    if (/^INSERT\s+INTO\b/i.test(clean)) {
      return this.execInsert(clean, params) as PgQueryResult<T>;
    }
    if (/^UPDATE\s+/i.test(clean)) {
      return this.execUpdate(clean, params) as PgQueryResult<T>;
    }
    if (/^DELETE\s+FROM\b/i.test(clean)) {
      return this.execDelete(clean, params, role) as PgQueryResult<T>;
    }
    if (/^SELECT\b/i.test(clean)) {
      return this.execSelect(clean, params) as PgQueryResult<T>;
    }

    throw new PgShimError(`Unsupported SQL in pgShim: ${clean.slice(0, 120)}`, '0A000');
  }

  private execDdl(clean: string): PgQueryResult {
    // CREATE TABLE [IF NOT EXISTS] [public.]<name> ( <cols/constraints> )
    if (/^CREATE\s+TABLE\b/i.test(clean)) {
      const m = clean.match(
        /^CREATE\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_."]+)\s*\(([\s\S]+)\)$/i,
      );
      if (!m) {
        throw new PgShimError(`syntax error in CREATE TABLE: ${clean.slice(0, 100)}`, '42601');
      }
      const ifNotExists = Boolean(m[1]);
      const tableName = stripIdentifier(m[2]);
      if (!/^[a-z_][a-z0-9_]*$/i.test(tableName)) {
        throw new PgShimError(`invalid table identifier in CREATE TABLE: ${tableName}`, '42601');
      }
      const defs = splitTopLevelCommas(m[3]);
      if (defs.length === 0) {
        throw new PgShimError('CREATE TABLE must define at least one column or constraint', '42601');
      }
      for (const def of defs) {
        if (!def) {
          throw new PgShimError('empty column definition in CREATE TABLE', '42601');
        }
        // Reject unquoted syntax garbage like @@@
        const unquoted = def.replace(/'(?:''|[^'])*'/g, '');
        if (/[@#$\\;]/.test(unquoted)) {
          throw new PgShimError(`syntax error near "${def.slice(0, 40)}"`, '42601');
        }
        if (
          !/^(?:CONSTRAINT|PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY|[a-zA-Z_"][a-zA-Z0-9_"]*)\s+/i.test(def)
        ) {
          throw new PgShimError(`invalid column or constraint definition: ${def.slice(0, 40)}`, '42601');
        }
      }
      if (!this.tables.has(tableName)) {
        this.tables.set(tableName, { rows: [], seq: 0 });
      } else if (!ifNotExists) {
        throw new PgShimError(`relation "${tableName}" already exists`, '42P07');
      }
      return { rows: [], rowCount: 0 };
    }

    // CREATE [UNIQUE] INDEX [IF NOT EXISTS] <idx> ON <table> (<cols/expr>)
    if (/^CREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(clean)) {
      const m = clean.match(
        /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?[a-zA-Z0-9_."]+\s+ON\s+([a-zA-Z0-9_."]+)\s*\(([\s\S]+)\)$/i,
      );
      if (!m || /[@#$\\;]/.test(clean)) {
        throw new PgShimError(`syntax error in CREATE INDEX: ${clean.slice(0, 100)}`, '42601');
      }
      this.getTable(stripIdentifier(m[1]));
      return { rows: [], rowCount: 0 };
    }

    // ALTER TABLE [IF EXISTS] <table> <actions>
    if (/^ALTER\s+TABLE\b/i.test(clean)) {
      const m = clean.match(/^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?([a-zA-Z0-9_."]+)\s+([\s\S]+)$/i);
      if (!m) {
        throw new PgShimError(`syntax error in ALTER TABLE: ${clean.slice(0, 100)}`, '42601');
      }
      const unquoted = m[2].replace(/'(?:''|[^'])*'/g, '');
      if (/[@#$\\;]/.test(unquoted)) {
        throw new PgShimError(`syntax error in ALTER TABLE near "${m[2].slice(0, 40)}"`, '42601');
      }
      const actions = splitTopLevelCommas(m[2]);
      if (
        actions.length === 0 ||
        actions.some(
          (a) =>
            !/^(?:ADD\s+(?:COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?|CONSTRAINT\s+)|DROP\s+(?:COLUMN|CONSTRAINT)|ALTER\s+COLUMN|RENAME\s+)/i.test(
              a,
            ),
        )
      ) {
        throw new PgShimError(`syntax error in ALTER TABLE action: ${m[2].slice(0, 80)}`, '42601');
      }
      this.getTable(stripIdentifier(m[1]));
      return { rows: [], rowCount: 0 };
    }

    // ALTER ROLE <role> SET ...
    if (/^ALTER\s+ROLE\b/i.test(clean)) {
      if (!/^ALTER\s+ROLE\s+[a-zA-Z0-9_"]+\s+SET\s+[a-zA-Z0-9_.]+\s*=\s*[\s\S]+$/i.test(clean)) {
        throw new PgShimError(`syntax error in ALTER ROLE: ${clean.slice(0, 80)}`, '42601');
      }
      return { rows: [], rowCount: 0 };
    }

    // GRANT ... TO ...
    if (/^GRANT\b/i.test(clean)) {
      if (!/^GRANT\s+[\s\S]+\s+TO\s+[a-zA-Z0-9_,\s"]+$/i.test(clean)) {
        throw new PgShimError(`syntax error in GRANT: ${clean.slice(0, 80)}`, '42601');
      }
      return { rows: [], rowCount: 0 };
    }

    // DO $$ ... END $$
    if (/^DO\b/i.test(clean)) {
      if (!/^DO\s+(\$[a-zA-Z0-9_]*\$)[\s\S]+\bBEGIN\b[\s\S]+\bEND\b[\s\S]*\1$/i.test(clean)) {
        throw new PgShimError(`syntax error in DO block: ${clean.slice(0, 80)}`, '42601');
      }
      return { rows: [], rowCount: 0 };
    }

    throw new PgShimError(`syntax error or unsupported DDL: ${clean.slice(0, 100)}`, '42601');
  }

  private execInsert(sql: string, params: any[]): PgQueryResult {
    const returningMatch = sql.match(/\bRETURNING\s+(.+)$/i);
    const bodySql = returningMatch ? sql.slice(0, returningMatch.index).trim() : sql;

    const onConflictMatch = bodySql.match(/\bON\s+CONFLICT\s*\(([^)]+)\)\s*DO\s+(NOTHING|UPDATE\s+SET\s+([\s\S]+))$/i);
    const insertPart = onConflictMatch ? bodySql.slice(0, onConflictMatch.index).trim() : bodySql;

    const m = insertPart.match(/^INSERT\s+INTO\s+([a-zA-Z0-9_."]+)\s*\(([^)]+)\)\s*VALUES\s*([\s\S]+)$/i);
    if (!m) {
      throw new PgShimError(`Invalid INSERT syntax: ${sql.slice(0, 100)}`, '42601');
    }

    const tableName = stripIdentifier(m[1]);
    const store = this.getTable(tableName);
    const cols = splitTopLevelCommas(m[2]).map((c) => stripIdentifier(c));

    // Parse VALUES (...), (...)
    const valuesRaw = m[3].trim();
    const tupleStrings: string[] = [];
    let depth = 0;
    let inQuote = false;
    let start = -1;
    for (let i = 0; i < valuesRaw.length; i++) {
      const ch = valuesRaw[i];
      if (ch === "'" && valuesRaw[i - 1] !== '\\') {
        if (inQuote && valuesRaw[i + 1] === "'") { i++; continue; }
        inQuote = !inQuote;
      } else if (!inQuote) {
        if (ch === '(') {
          if (depth === 0) start = i + 1;
          depth++;
        } else if (ch === ')') {
          depth--;
          if (depth === 0 && start !== -1) {
            tupleStrings.push(valuesRaw.slice(start, i));
            start = -1;
          }
        }
      }
    }

    const affectedRows: Record<string, any>[] = [];

    for (const tuple of tupleStrings) {
      const vals = splitTopLevelCommas(tuple);
      if (vals.length !== cols.length) {
        throw new PgShimError(`INSERT column/value count mismatch (${cols.length} vs ${vals.length})`, '42601');
      }
      const rawRow: Record<string, any> = {};
      cols.forEach((c, idx) => {
        rawRow[c] = parseSqlLiteral(vals[idx], params);
      });
      const candidate = this.applyDefaults(tableName, rawRow, store);

      if (onConflictMatch) {
        const conflictCols = splitTopLevelCommas(onConflictMatch[1]).map((c) => stripIdentifier(c));
        const conflictIdx = store.rows.findIndex((existing) =>
          conflictCols.every((cc) => {
            const a = cc.includes('date') ? normalizeDateStr(existing[cc]) : existing[cc];
            const b = cc.includes('date') ? normalizeDateStr(candidate[cc]) : candidate[cc];
            return String(a ?? '') === String(b ?? '');
          }),
        );

        if (conflictIdx !== -1) {
          if (/^NOTHING$/i.test(onConflictMatch[2].trim())) {
            continue;
          }
          const rawSetClause = onConflictMatch[3].trim();
          const setClause = rawSetClause.replace(/\bWHERE\s+[\s\S]+$/i, '').trim();
          const updated = { ...store.rows[conflictIdx] };
          for (const assign of splitTopLevelCommas(setClause)) {
            const eqIdx = assign.indexOf('=');
            if (eqIdx === -1) continue;
            const targetCol = stripIdentifier(assign.slice(0, eqIdx));
            const rhs = assign.slice(eqIdx + 1).trim();
            const excludedMatch = rhs.match(/^EXCLUDED\.([a-zA-Z0-9_"]+)$/i);
            const addMatch = rhs.match(/^(?:[a-zA-Z0-9_"]+\.)?([a-zA-Z0-9_"]+)\s*\+\s*(.+)$/);
            if (excludedMatch) {
              updated[targetCol] = candidate[stripIdentifier(excludedMatch[1])];
            } else if (addMatch && stripIdentifier(addMatch[1]) === targetCol) {
              updated[targetCol] = Number(updated[targetCol] || 0) + Number(parseSqlLiteral(addMatch[2], params) || 0);
            } else {
              updated[targetCol] = parseSqlLiteral(rhs, params);
            }
          }
          if (updated.updated_at !== undefined) updated.updated_at = new Date().toISOString();
          this.enforceConstraints(tableName, updated, store.rows, conflictIdx);
          store.rows[conflictIdx] = updated;
          affectedRows.push(structuredClone(updated));
          continue;
        }
      }

      this.enforceConstraints(tableName, candidate, store.rows);
      store.rows.push(candidate);
      affectedRows.push(structuredClone(candidate));
    }

    if (returningMatch) {
      return { rows: affectedRows, rowCount: affectedRows.length };
    }
    return { rows: [], rowCount: affectedRows.length };
  }

  private matchesWhere(row: Record<string, any>, whereClause: string, params: any[]): boolean {
    const clean = unwrapBalancedParens(whereClause);
    if (!clean) return true;

    const orParts = splitTopLevelKeyword(clean, 'OR');
    if (orParts.length > 1) {
      return orParts.some((part) => this.matchesWhere(row, part, params));
    }

    const andParts = splitTopLevelKeyword(clean, 'AND');
    if (andParts.length > 1) {
      return andParts.every((part) => this.matchesWhere(row, part, params));
    }

    const cond = unwrapBalancedParens(clean);

    // UPPER(TRIM(col)) = UPPER(TRIM(val))
    let m = cond.match(/^UPPER\(TRIM\(([a-zA-Z0-9_.]+)\)\)\s*=\s*UPPER\(TRIM\(([^)]+)\)\)$/i);
    if (m) {
      const col = m[1].split('.').pop()!.toLowerCase();
      const val = evalSqlValueExpr(m[2], params);
      return String(row[col] ?? '').trim().toUpperCase() === String(val ?? '').trim().toUpperCase();
    }

    // col [NOT] LIKE / ILIKE pattern
    m = cond.match(/^([a-zA-Z0-9_.]+)(?:\s*::\s*(?:double\s+precision|character\s+varying|[a-zA-Z0-9_]+))?\s+(NOT\s+)?(I?LIKE)\s+([\s\S]+)$/i);
    if (m) {
      const col = m[1].split('.').pop()!.toLowerCase();
      const isNot = Boolean(m[2]);
      const isIlike = m[3].toUpperCase() === 'ILIKE';
      const pat = evalSqlValueExpr(m[4], params);
      if (row[col] === null || row[col] === undefined || pat === null || pat === undefined) {
        return false;
      }
      const matched = sqlLikeToRegex(String(pat), isIlike).test(String(row[col]));
      return isNot ? !matched : matched;
    }

    // col [NOT] IN (...)
    m = cond.match(/^([a-zA-Z0-9_.]+)(?:\s*::\s*(?:double\s+precision|character\s+varying|[a-zA-Z0-9_]+))?\s+(NOT\s+)?IN\s*\(([^)]+)\)$/i);
    if (m) {
      const col = m[1].split('.').pop()!.toLowerCase();
      const isNot = Boolean(m[2]);
      const items = splitTopLevelCommas(m[3]).map((x) => evalSqlValueExpr(x, params));
      const matched = items.includes(row[col]);
      return isNot ? !matched : matched;
    }

    // col IS [NOT] NULL
    m = cond.match(/^([a-zA-Z0-9_.]+)(?:\s*::\s*(?:double\s+precision|character\s+varying|[a-zA-Z0-9_]+))?\s+IS\s+(NOT\s+)?NULL$/i);
    if (m) {
      const col = m[1].split('.').pop()!.toLowerCase();
      const isNot = Boolean(m[2]);
      const isNull = row[col] === null || row[col] === undefined;
      return isNot ? !isNull : isNull;
    }

    // col op expr (supports date casts and date interval arithmetic)
    m = cond.match(/^([a-zA-Z0-9_.]+)(\s*::\s*(?:double\s+precision|character\s+varying|[a-zA-Z0-9_]+))?\s*(=|!=|<>|<=|>=|<|>)\s*([\s\S]+)$/i);
    if (m) {
      const col = m[1].split('.').pop()!.toLowerCase();
      const lhsCast = (m[2] || '').toLowerCase();
      const op = m[3];
      const rhsStr = m[4].trim();
      const rhsRaw = evalSqlValueExpr(rhsStr, params);
      let lhs = row[col];
      let rhs = rhsRaw;
      if (lhs === null || lhs === undefined || rhs === null || rhs === undefined) {
        return false;
      }
      if (col.includes('date') || lhsCast.includes('date') || /::date\b/i.test(rhsStr)) {
        lhs = normalizeDateStr(lhs);
        rhs = normalizeDateStr(rhs);
      } else if (typeof lhs === 'number' || typeof rhs === 'number') {
        const nl = Number(lhs);
        const nr = Number(rhs);
        if (Number.isFinite(nl) && Number.isFinite(nr)) {
          lhs = nl;
          rhs = nr;
        }
      }
      if (op === '=') return lhs == rhs;
      if (op === '!=' || op === '<>') return lhs != rhs;
      if (op === '<=') return lhs <= rhs;
      if (op === '>=') return lhs >= rhs;
      if (op === '<') return lhs < rhs;
      if (op === '>') return lhs > rhs;
    }

    throw new PgShimError(`Unsupported WHERE operator in pgShim: ${cond.slice(0, 100)}`, '0A000');
  }

  private execUpdate(sql: string, params: any[]): PgQueryResult {
    const returningMatch = sql.match(/\bRETURNING\s+(.+)$/i);
    const body = returningMatch ? sql.slice(0, returningMatch.index).trim() : sql;
    const whereMatch = body.match(/\bWHERE\s+([\s\S]+)$/i);
    const setPart = whereMatch ? body.slice(0, whereMatch.index).trim() : body;
    const whereClause = whereMatch ? whereMatch[1].trim() : '';

    const m = setPart.match(/^UPDATE\s+([a-zA-Z0-9_."]+)\s+SET\s+([\s\S]+)$/i);
    if (!m) throw new PgShimError(`Invalid UPDATE syntax: ${sql.slice(0, 100)}`, '42601');
    const tableName = stripIdentifier(m[1]);
    const store = this.getTable(tableName);
    const assigns = splitTopLevelCommas(m[2]);

    const updatedRows: Record<string, any>[] = [];
    for (let i = 0; i < store.rows.length; i++) {
      const row = store.rows[i];
      if (!this.matchesWhere(row, whereClause, params)) continue;
      const next = { ...row };
      for (const assign of assigns) {
        const eqIdx = assign.indexOf('=');
        if (eqIdx === -1) continue;
        const col = stripIdentifier(assign.slice(0, eqIdx));
        const expr = assign.slice(eqIdx + 1).trim();
        const addMatch = expr.match(/^([a-zA-Z0-9_]+)\s*\+\s*(.+)$/);
        if (addMatch && stripIdentifier(addMatch[1]) === col) {
          next[col] = Number(next[col] || 0) + Number(parseSqlLiteral(addMatch[2], params) || 0);
        } else {
          next[col] = parseSqlLiteral(expr, params);
        }
      }
      if ('updated_at' in next) next.updated_at = new Date().toISOString();
      this.enforceConstraints(tableName, next, store.rows, i);
      store.rows[i] = next;
      updatedRows.push(structuredClone(next));
    }

    return returningMatch
      ? { rows: updatedRows, rowCount: updatedRows.length }
      : { rows: [], rowCount: updatedRows.length };
  }

  private execDelete(sql: string, params: any[], role: PgRole = 'bot_loader'): PgQueryResult {
    const returningMatch = sql.match(/\bRETURNING\s+(.+)$/i);
    const body = returningMatch ? sql.slice(0, returningMatch.index).trim() : sql;
    const m = body.match(/^DELETE\s+FROM\s+([a-zA-Z0-9_."]+)(?:\s+WHERE\s+([\s\S]+))?$/i);
    if (!m) throw new PgShimError(`Invalid DELETE syntax: ${sql.slice(0, 100)}`, '42601');

    const tableName = stripIdentifier(m[1]);
    if (role === 'bot_loader' && BOT_LOADER_NO_DELETE_TABLES.has(tableName)) {
      throw new PgShimError(
        `permission denied for table ${tableName} (role bot_loader has SELECT, INSERT, UPDATE only)`,
        '42501',
      );
    }
    const store = this.getTable(tableName);
    const whereClause = m[2]?.trim() || '';
    if (store.rows.length === 0 && whereClause) {
      this.matchesWhere({}, whereClause, params);
    }

    const deleted: Record<string, any>[] = [];
    const kept: Record<string, any>[] = [];
    for (const row of store.rows) {
      if (this.matchesWhere(row, whereClause, params)) {
        deleted.push(structuredClone(row));
      } else {
        kept.push(row);
      }
    }
    store.rows = kept;
    return returningMatch
      ? { rows: deleted, rowCount: deleted.length }
      : { rows: [], rowCount: deleted.length };
  }

  private execSelect(sql: string, params: any[]): PgQueryResult {
    const m = sql.match(
      /^SELECT\s+([\s\S]+?)\s+FROM\s+([a-zA-Z0-9_."]+)(?:\s+(?:AS\s+)?([a-zA-Z0-9_]+))?(?:\s+WHERE\s+([\s\S]+?))?(?:\s+ORDER\s+BY\s+([\s\S]+?))?(?:\s+LIMIT\s+(\d+|\$\d+))?$/i,
    );
    if (!m) {
      throw new PgShimError(`Unsupported SELECT syntax in pgShim: ${sql.slice(0, 120)}`, '0A000');
    }

    const selectColsRaw = m[1].trim();
    const tableName = stripIdentifier(m[2]);
    const whereClause = m[4]?.trim() || '';
    const orderClause = m[5]?.trim() || '';
    const limitRaw = m[6]?.trim();

    const store = this.getTable(tableName);
    if (store.rows.length === 0 && whereClause) {
      this.matchesWhere({}, whereClause, params);
    }
    let rows = store.rows.filter((r) => this.matchesWhere(r, whereClause, params));

    // Aggregate check (COUNT(*) / SUM(sale_qty))
    if (/COUNT\s*\(/i.test(selectColsRaw) || /SUM\s*\(/i.test(selectColsRaw)) {
      const exprs = splitTopLevelCommas(selectColsRaw);
      const out: Record<string, any> = {};
      for (const expr of exprs) {
        const aliasMatch = expr.match(/^([\s\S]+?)\s+AS\s+([a-zA-Z0-9_"]+)$/i);
        const core = (aliasMatch ? aliasMatch[1] : expr).trim().replace(PG_TYPE_CAST_RE, '').trim();
        if (/^COUNT\s*\(\s*\*\s*\)/i.test(core)) {
          const alias = aliasMatch ? stripIdentifier(aliasMatch[2]) : 'count';
          out[alias] = rows.length;
        } else if (/COALESCE\s*\(\s*SUM\s*\(\s*([a-zA-Z0-9_]+)\s*\)/i.test(core)) {
          const sm = core.match(/SUM\s*\(\s*([a-zA-Z0-9_]+)\s*\)/i)!;
          const col = sm[1].toLowerCase();
          const alias = aliasMatch ? stripIdentifier(aliasMatch[2]) : 'coalesce';
          out[alias] = rows.reduce((s, r) => s + Number(r[col] || 0), 0);
        } else if (/SUM\s*\(\s*([a-zA-Z0-9_]+)\s*\)/i.test(core)) {
          const sm = core.match(/SUM\s*\(\s*([a-zA-Z0-9_]+)\s*\)/i)!;
          const col = sm[1].toLowerCase();
          const alias = aliasMatch ? stripIdentifier(aliasMatch[2]) : 'sum';
          out[alias] = rows.length > 0 ? rows.reduce((s, r) => s + Number(r[col] || 0), 0) : null;
        }
      }
      return { rows: [out], rowCount: 1 };
    }

    if (orderClause) {
      const orderTerms = splitTopLevelCommas(orderClause).map((term) => {
        const parts = term.trim().split(/\s+/);
        const col = parts[0].split('.').pop()!.toLowerCase();
        const dir = parts[1]?.toUpperCase() === 'DESC' ? -1 : 1;
        return { col, dir };
      });
      rows = [...rows].sort((a, b) => {
        for (const { col, dir } of orderTerms) {
          const va = a[col] ?? '';
          const vb = b[col] ?? '';
          if (va < vb) return -1 * dir;
          if (va > vb) return 1 * dir;
        }
        return 0;
      });
    }

    if (limitRaw) {
      const lim = Number(parseSqlLiteral(limitRaw, params));
      if (Number.isFinite(lim) && lim >= 0) rows = rows.slice(0, lim);
    }

    if (selectColsRaw === '*') {
      const cloned = rows.map((r) => structuredClone(r));
      return { rows: cloned, rowCount: cloned.length };
    }

    const colSpecs = splitTopLevelCommas(selectColsRaw).map((spec) => {
      const aliasMatch = spec.match(/^([\s\S]+?)\s+AS\s+([a-zA-Z0-9_"]+)$/i);
      const expr = (aliasMatch ? aliasMatch[1] : spec).trim().replace(PG_TYPE_CAST_RE, '').trim();

      const toCharMatch = expr.match(
        /^to_char\s*\(\s*(?:[a-zA-Z0-9_]+\.)?([a-zA-Z0-9_]+)\s*,\s*'([^']+)'\s*\)$/i,
      );
      if (toCharMatch) {
        const sourceCol = toCharMatch[1].toLowerCase();
        const fmt = toCharMatch[2];
        const outCol = stripIdentifier(aliasMatch ? aliasMatch[2] : 'to_char');
        return { kind: 'to_char' as const, sourceCol, outCol, fmt };
      }

      const coalesceMatch = expr.match(
        /^COALESCE\s*\(\s*(?:[a-zA-Z0-9_]+\.)?([a-zA-Z0-9_]+)\s*,\s*([\s\S]+)\)$/i,
      );
      if (coalesceMatch) {
        const sourceCol = coalesceMatch[1].toLowerCase();
        const fallback = parseSqlLiteral(coalesceMatch[2], params);
        const outCol = stripIdentifier(aliasMatch ? aliasMatch[2] : sourceCol);
        return { kind: 'coalesce' as const, sourceCol, outCol, fallback };
      }

      const colMatch = expr.match(/^(?:[a-zA-Z0-9_]+\.)?([a-zA-Z0-9_]+)/i);
      const sourceCol = (colMatch ? colMatch[1] : expr).toLowerCase();
      const outCol = stripIdentifier(aliasMatch ? aliasMatch[2] : sourceCol);
      return { kind: 'col' as const, sourceCol, outCol };
    });

    const projected = rows.map((r) => {
      const obj: Record<string, any> = {};
      for (const spec of colSpecs) {
        const raw = r[spec.sourceCol];
        if (spec.kind === 'to_char') {
          if (raw === undefined || raw === null || raw === '') {
            obj[spec.outCol] = null;
          } else if (spec.fmt.toUpperCase() === 'YYYY-MM-DD') {
            obj[spec.outCol] = normalizeDateStr(raw);
          } else {
            obj[spec.outCol] = String(raw);
          }
        } else if (spec.kind === 'coalesce') {
          obj[spec.outCol] = raw !== undefined && raw !== null ? structuredClone(raw) : spec.fallback;
        } else {
          obj[spec.outCol] = raw !== undefined ? structuredClone(raw) : null;
        }
      }
      return obj;
    });

    return { rows: projected, rowCount: projected.length };
  }

  private execVerdictPriorRows(params: any[]): PgQueryResult {
    const saleDate = normalizeDateStr(params[0]);
    if (!saleDate) return { rows: [], rowCount: 0 };
    const allRows = this.getTable('sale_tracker').rows;
    const priorDates = allRows
      .map((r) => normalizeDateStr(r.sale_date))
      .filter((d): d is string => Boolean(d && d < saleDate))
      .sort();
    const maxPriorDate = priorDates.at(-1);
    if (!maxPriorDate) return { rows: [], rowCount: 0 };
    const rows = allRows
      .filter((r) => normalizeDateStr(r.sale_date) === maxPriorDate)
      .map((r) => ({
        erp_code: r.erp_code,
        alds_name: r.alds_name ?? null,
        state: r.state ?? null,
        tm: r.tm ?? null,
        sale_qty: Number(r.sale_qty ?? 0),
        scheme: Number(r.scheme ?? 0),
      }));
    return { rows, rowCount: rows.length };
  }

  private execVerdictMtdByErp(params: any[]): PgQueryResult {
    const saleDate = normalizeDateStr(params[0]);
    if (!saleDate) return { rows: [], rowCount: 0 };
    const monthStart = `${saleDate.slice(0, 7)}-01`;
    const grouped = new Map<string, number>();
    for (const r of this.getTable('sale_tracker').rows) {
      const d = normalizeDateStr(r.sale_date);
      if (!d || d < monthStart || d > saleDate) continue;
      const erp = String(r.erp_code);
      grouped.set(erp, (grouped.get(erp) ?? 0) + Number(r.sale_qty ?? 0));
    }
    const rows = [...grouped.entries()].map(([erp_code, mtd_qty]) => ({ erp_code, mtd_qty }));
    return { rows, rowCount: rows.length };
  }

  private execTelemetryHistoryRows(): PgQueryResult {
    const byDate = new Map<string, Record<string, any>[]>();
    for (const r of this.getTable('sale_tracker').rows) {
      const d = normalizeDateStr(r.sale_date)!;
      const list = byDate.get(d) ?? [];
      list.push(r);
      byDate.set(d, list);
    }
    const rows = [...byDate.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, list]) => {
        const erps = new Set(list.map((r) => String(r.erp_code)));
        let weightedRspNum = 0;
        let weightedRspDen = 0;
        for (const r of list) {
          const rsp = Number(r.new_rate || r.erp_rate || 0);
          if (r.sale_qty > 0 && rsp > 0) {
            weightedRspNum += r.sale_qty * rsp;
            weightedRspDen += r.sale_qty;
          }
        }
        return {
          date,
          sale_qty: list.reduce((s, r) => s + Number(r.sale_qty || 0), 0),
          collection: list.reduce((s, r) => s + Number(r.net_total_collection || r.collection || 0), 0),
          paytm_collection: list.reduce((s, r) => s + Number(r.paytm || 0), 0),
          cash_collection: list.reduce((s, r) => s + Number(r.net_cash_collection || 0), 0),
          nominal_rsp: weightedRspDen > 0 ? weightedRspNum / weightedRspDen : null,
          active_stations: erps.size,
          zero_sale_count: list.filter((r) => Number(r.sale_qty || 0) === 0).length,
        };
      });
    return { rows, rowCount: rows.length };
  }

  private execRecent7dStationRows(params: any[]): PgQueryResult {
    const activeDate = normalizeDateStr(params[0])!;
    const allRows = this.getTable('sale_tracker').rows.filter((r) => normalizeDateStr(r.sale_date)! <= activeDate);
    const dates = [...new Set(allRows.map((r) => normalizeDateStr(r.sale_date)!))].sort().slice(-7);
    const dateSet = new Set(dates);
    const grouped = new Map<string, { erp_code: string; date: string; sale_qty: number; paytm: number; collection: number }>();
    for (const r of allRows) {
      const d = normalizeDateStr(r.sale_date)!;
      if (!dateSet.has(d)) continue;
      const key = `${r.erp_code}|${d}`;
      const prev = grouped.get(key) ?? { erp_code: r.erp_code, date: d, sale_qty: 0, paytm: 0, collection: 0 };
      prev.sale_qty += Number(r.sale_qty || 0);
      prev.paytm += Number(r.paytm || 0);
      prev.collection += Number(r.net_total_collection || r.collection || 0);
      grouped.set(key, prev);
    }
    const rows = [...grouped.values()].sort((a, b) => a.date.localeCompare(b.date) || a.erp_code.localeCompare(b.erp_code));
    return { rows, rowCount: rows.length };
  }

  private execMonthlySalesRows(params: any[]): PgQueryResult {
    const activeDate = normalizeDateStr(params[0])!;
    const grouped = new Map<string, { erp_code: string; month: string; sale_qty: number; dates: Set<string> }>();
    for (const r of this.getTable('sale_tracker').rows) {
      const d = normalizeDateStr(r.sale_date)!;
      if (d > activeDate) continue;
      const month = `${d.slice(0, 7)}-01`;
      const key = `${r.erp_code}|${month}`;
      const entry = grouped.get(key) ?? { erp_code: r.erp_code, month, sale_qty: 0, dates: new Set<string>() };
      entry.sale_qty += Number(r.sale_qty || 0);
      entry.dates.add(d);
      grouped.set(key, entry);
    }
    const rows = [...grouped.values()]
      .sort((a, b) => a.month.localeCompare(b.month) || a.erp_code.localeCompare(b.erp_code))
      .map((g) => ({ erp_code: g.erp_code, month: g.month, sale_qty: g.sale_qty, reporting_days: g.dates.size }));
    return { rows, rowCount: rows.length };
  }

  private execStateHistoryRows(params: any[]): PgQueryResult {
    const activeDate = normalizeDateStr(params[0])!;
    const cmMap = new Map(
      this.getTable('station_contact_mapping').rows.map((cm) => [String(cm.erp_code).trim().toUpperCase(), cm]),
    );
    const grouped = new Map<string, { state: string; date: string; sale_qty: number; num: number; den: number }>();
    for (const r of this.getTable('sale_tracker').rows) {
      const d = normalizeDateStr(r.sale_date)!;
      if (d > activeDate) continue;
      const cm = cmMap.get(String(r.erp_code).trim().toUpperCase());
      const st = this.resolveMappedState(r.state, cm?.state);
      if (!st) continue;
      const key = `${st}|${d}`;
      const g = grouped.get(key) ?? { state: st, date: d, sale_qty: 0, num: 0, den: 0 };
      const qty = Number(r.sale_qty || 0);
      const rsp = Number(r.new_rate || r.erp_rate || 0);
      g.sale_qty += qty;
      if (qty > 0 && rsp > 0) {
        g.num += qty * rsp;
        g.den += qty;
      }
      grouped.set(key, g);
    }
    const rows = [...grouped.values()]
      .sort((a, b) => a.state.localeCompare(b.state) || a.date.localeCompare(b.date))
      .map((g) => ({
        state: g.state,
        date: g.date,
        sale_qty: g.sale_qty,
        nominal_rsp: g.den > 0 ? g.num / g.den : null,
      }));
    return { rows, rowCount: rows.length };
  }

  private execZeroStreakRows(params: any[]): PgQueryResult {
    const activeDate = normalizeDateStr(params[0])!;
    const allRows = this.getTable('sale_tracker').rows;
    const zeroToday = new Set(
      allRows
        .filter((r) => normalizeDateStr(r.sale_date) === activeDate && Number(r.sale_qty || 0) === 0)
        .map((r) => String(r.erp_code)),
    );
    const rows = [...zeroToday].map((erp_code) => {
      const posDates = allRows
        .filter((r) => r.erp_code === erp_code && normalizeDateStr(r.sale_date)! < activeDate && Number(r.sale_qty || 0) > 0)
        .sort((a, b) => normalizeDateStr(b.sale_date)!.localeCompare(normalizeDateStr(a.sale_date)!));
      const lastActiveDate = posDates[0] ? normalizeDateStr(posDates[0].sale_date) : null;
      const streakDates = new Set(
        allRows
          .filter((r) => {
            const d = normalizeDateStr(r.sale_date)!;
            return r.erp_code === erp_code && d <= activeDate && (!lastActiveDate || d > lastActiveDate);
          })
          .map((r) => normalizeDateStr(r.sale_date)!),
      );
      const last7 = posDates.slice(0, 7);
      const priorActiveBurn = last7.length > 0
        ? last7.reduce((s, r) => s + Number(r.sale_qty || 0), 0) / last7.length
        : 0;
      return {
        erp_code,
        last_active_date: lastActiveDate,
        streak_days: Math.max(1, streakDates.size),
        prior_active_burn: priorActiveBurn,
      };
    });
    return { rows, rowCount: rows.length };
  }

  private execLatestStations(params: any[]): PgQueryResult {
    const activeDate = normalizeDateStr(params[0])!;
    const cmMap = new Map(
      this.getTable('station_contact_mapping').rows.map((cm) => [String(cm.erp_code).trim().toUpperCase(), cm]),
    );
    const rows = this.getTable('sale_tracker').rows
      .filter((r) => normalizeDateStr(r.sale_date) === activeDate)
      .map((r) => {
        const cm = cmMap.get(String(r.erp_code).trim().toUpperCase());
        return {
          ...structuredClone(r),
          alds_name: (cm?.alds_name && String(cm.alds_name).trim()) || r.alds_name,
          state: this.resolveMappedState(r.state, cm?.state),
          tm: (cm?.tm && String(cm.tm).trim()) || (r.tm && String(r.tm).trim()) || 'No TM',
          coordinator: (r.coordinator && String(r.coordinator).trim()) || 'Unassigned',
          type: (r.type && String(r.type).trim()) || 'LOCO',
        };
      });
    return { rows, rowCount: rows.length };
  }

  private execAuditSummary(): PgQueryResult {
    const rows = this.getTable('sale_tracker').rows;
    if (rows.length === 0) {
      return {
        rows: [{ total_rows: 0, min_date: null, max_date: null, distinct_days: 0, distinct_stations: 0, total_volume: 0 }],
        rowCount: 1,
      };
    }
    const dates = rows.map((r) => normalizeDateStr(r.sale_date)!).sort();
    const stations = new Set(rows.map((r) => String(r.erp_code)));
    return {
      rows: [{
        total_rows: rows.length,
        min_date: dates[0],
        max_date: dates[dates.length - 1],
        distinct_days: new Set(dates).size,
        distinct_stations: stations.size,
        total_volume: rows.reduce((s, r) => s + Number(r.sale_qty || 0), 0),
      }],
      rowCount: 1,
    };
  }

  private execAuditLatestDate(): PgQueryResult {
    const rows = this.getTable('sale_tracker').rows;
    if (rows.length === 0) return { rows: [], rowCount: 0 };
    const maxDate = rows.map((r) => normalizeDateStr(r.sale_date)!).sort().at(-1)!;
    const filtered = rows.filter((r) => normalizeDateStr(r.sale_date) === maxDate);
    return {
      rows: [{
        latest_date: maxDate,
        latest_date_stations: filtered.length,
        latest_date_sale_qty: filtered.reduce((s, r) => s + Number(r.sale_qty || 0), 0),
        latest_date_collection: filtered.reduce((s, r) => s + Number(r.collection || 0), 0),
      }],
      rowCount: 1,
    };
  }

  private execAuditSampleRows(): PgQueryResult {
    const rows = this.getTable('sale_tracker').rows;
    if (rows.length === 0) return { rows: [], rowCount: 0 };
    const maxDate = rows.map((r) => normalizeDateStr(r.sale_date)!).sort().at(-1)!;
    const filtered = rows
      .filter((r) => normalizeDateStr(r.sale_date) === maxDate)
      .sort((a, b) => Number(b.sale_qty || 0) - Number(a.sale_qty || 0))
      .slice(0, 5)
      .map((r) => ({
        erp_code: r.erp_code,
        alds_name: r.alds_name,
        state: r.state,
        sale_qty: Number(r.sale_qty || 0),
        collection: Number(r.collection || 0),
        closing_dip_in_ltr: Number(r.closing_dip_in_ltr || 0),
        sale_date: normalizeDateStr(r.sale_date),
      }));
    return { rows: filtered, rowCount: filtered.length };
  }

  private execStationHistory(params: any[]): PgQueryResult {
    const erp = String(params[0] ?? '').trim().toUpperCase();
    const rows = this.getTable('sale_tracker').rows
      .filter((r) => String(r.erp_code ?? '').trim().toUpperCase() === erp)
      .sort((a, b) => normalizeDateStr(a.sale_date)!.localeCompare(normalizeDateStr(b.sale_date)!))
      .map((r) => {
        const saleQty = Number(r.sale_qty || 0);
        const netColl = Number(r.net_total_collection || r.collection || 0);
        const nomRsp = Number(r.new_rate || r.erp_rate || 0);
        const effRsp = Number(r.effective_rsp) || (saleQty > 0 ? netColl / saleQty : nomRsp);
        return {
          sale_date: normalizeDateStr(r.sale_date),
          sale_qty: saleQty,
          collection: Number(r.collection || 0),
          net_total_collection: netColl,
          new_rate: Number(r.new_rate || 0),
          erp_rate: Number(r.erp_rate || 0),
          effective_rsp: effRsp,
          closing_dip_in_ltr: Number(r.closing_dip_in_ltr || 0),
          paytm: Number(r.paytm || 0),
          free_sale_litres: Number(r.free_sale_litres || 0),
          remark: String(r.remark || ''),
        };
      });
    return { rows, rowCount: rows.length };
  }
}

export const sharedPgShim = new PgShimDatabase();
