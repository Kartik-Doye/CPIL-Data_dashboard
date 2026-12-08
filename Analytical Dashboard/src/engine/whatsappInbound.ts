import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import productConfig from '../../../product-config.json';
import type {
  StationFieldNote,
  StationRecord,
  TMSummary,
  WhatsAppInboundCommandType,
  WhatsAppInboundResult,
} from '../types.js';
import { getTMPeriodView, normalizeStateCode } from './analyticsViews.js';
import { isLoaderConfigured, query, queryLoader } from './db.js';
import {
  buildAuthorizedPhoneDirectory,
  lookupAuthorizedPhone,
  normalizeIndianPhone,
  parseStationContactMappings,
  type AuthorizedContactEntry,
  type AuthorizedContactRole,
  type StationContactMapping,
} from './stationContactMapping.js';
import { loadTmTargetDailyFromFile } from './tmTargetDaily.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../');
const RUNTIME_SETTINGS_PATH = path.join(PROJECT_ROOT, '.runtime_settings.json');
const CONTACT_XLSX_PATH = path.join(PROJECT_ROOT, 'Contact.xlsx');
const TM_TARGET_DAILY_PATH = path.join(PROJECT_ROOT, 'TM Target Daily.xlsx');

export type ParsedInboundCommand =
  | { type: '1'; erpCode?: string }
  | { type: '2'; erpCode?: string; reason: string }
  | { type: 'MY' }
  | { type: 'UNKNOWN'; raw: string };

export type StationActionStatus =
  | 'Open'
  | 'Tanker Dispatched'
  | 'Dispenser Maintenance'
  | 'Stock Confirmed'
  | 'Resolved';

export interface StationActionRecord {
  status: StationActionStatus;
  note: string;
  updatedAt: string;
}

export type StationActionStore = Record<string, Record<string, StationActionRecord>>;

export type AuthorizedSenderResolution =
  | {
      authorized: true;
      normalizedPhone: string;
      role: AuthorizedContactRole;
      name: string;
      tmNames: string[];
      coordinatorNames: string[];
      erpCodes: string[];
      stations: StationContactMapping[];
      entry: AuthorizedContactEntry;
    }
  | {
      authorized: false;
      normalizedPhone: string | null;
    };

export interface MyRankTmBreakdown {
  tm: string;
  rank: number;
  totalTms: number;
  efficiencyPct: number;
  mtdPct: number;
  monthlyAchievedPct: number;
  totalSaleQty: number;
  dailyTarget: number;
  stationsCount: number;
  isLeader: boolean;
  leaderTm: string;
  leaderEfficiencyPct: number;
  extraLitresTotalToFirst: number;
  extraLitresPerStationTomorrow: number;
  totalLitresPerStationTomorrow: number;
  leadMarginPct?: number;
}

export interface MyRankReplyResult {
  date: string;
  summaryText: string;
  tmBreakdowns: MyRankTmBreakdown[];
}

export interface InboundAuditLogInput {
  receivedAt: string;
  senderPhone: string;
  normalizedPhone: string | null;
  authorized: boolean;
  mappedName?: string;
  mappedRole?: AuthorizedContactRole;
  rawBody: string;
  commandParsed: WhatsAppInboundCommandType | null;
  erpCode?: string;
  replySent?: string;
  errorMessage?: string;
}

export interface StationFieldNoteInsertInput {
  note_date: string;
  erp_code: string;
  station_name?: string | null;
  tm?: string | null;
  sender_phone: string;
  sender_role: AuthorizedContactRole | string;
  command_type: '1' | '2' | 'MY';
  action_status?: string | null;
  reason_text?: string | null;
  created_at?: string;
}

export interface WhatsAppInboundDeps {
  directory?: Map<string, AuthorizedContactEntry>;
  loadDirectory?: () => Promise<Map<string, AuthorizedContactEntry>>;
  stations?: StationRecord[];
  tmSummaries?: TMSummary[];
  saleDate?: string;
  loadTelemetrySnapshot?: () => Promise<{
    saleDate: string;
    stations: StationRecord[];
    tmSummaries: TMSummary[];
  }>;
  loadActionStore?: () => Promise<StationActionStore>;
  saveActionStore?: (store: StationActionStore) => Promise<void>;
  insertFieldNote?: (note: StationFieldNoteInsertInput) => Promise<void>;
  insertInboundLog?: (entry: InboundAuditLogInput) => Promise<void>;
  sendReply?: (replyText: string) => Promise<void>;
}

export interface LoadDirectoryDeps {
  pgMappingsLoader?: () => Promise<StationContactMapping[]>;
  excelMappingsLoader?: () => Promise<StationContactMapping[]>;
  tmContactsLoader?: () => Promise<Record<string, string>>;
  coordinatorContactsLoader?: () => Promise<Record<string, string>>;
}

function isMissingSchemaError(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null ? String((error as { code?: unknown }).code ?? '') : '';
  return code === '42P01' || code === '42703';
}

function normalizeNameKey(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

function fmtLitres(value: number): string {
  return Math.round(value).toLocaleString('en-IN');
}

function formatIstTimestamp(date: Date): string {
  const formatted = date.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return `${formatted} IST`;
}

function readRuntimeSettingsDisk(): Record<string, unknown> {
  try {
    if (!fs.existsSync(RUNTIME_SETTINGS_PATH)) return {};
    const parsed = JSON.parse(fs.readFileSync(RUNTIME_SETTINGS_PATH, 'utf-8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function writeRuntimeSettingDisk(key: string, value: unknown): void {
  try {
    const current = readRuntimeSettingsDisk();
    current[key] = value;
    fs.writeFileSync(RUNTIME_SETTINGS_PATH, JSON.stringify(current, null, 2), 'utf-8');
  } catch {
    // Best-effort disk fallback
  }
}

async function loadSettingWithFallback<T>(key: string, defaultValue: T): Promise<T> {
  try {
    const rows = await query<{ value: T }>('SELECT value FROM settings WHERE key = $1', [key]);
    if (rows.length > 0 && rows[0].value !== undefined && rows[0].value !== null) {
      return rows[0].value;
    }
  } catch {
    // Table or DB may be unavailable; fall back to disk settings
  }
  const disk = readRuntimeSettingsDisk();
  if (disk[key] !== undefined && disk[key] !== null) {
    return disk[key] as T;
  }
  return defaultValue;
}

async function saveSettingWithFallback<T>(key: string, value: T): Promise<void> {
  writeRuntimeSettingDisk(key, value);
  if (!isLoaderConfigured()) return;
  try {
    await queryLoader(
      `INSERT INTO settings (key, value)
       VALUES ($1, $2::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [key, JSON.stringify(value)],
    );
  } catch {
    // Keep disk setting when PG settings write fails or schema is missing
  }
}

function extractContactsMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const source = obj.contacts && typeof obj.contacts === 'object' && !Array.isArray(obj.contacts)
    ? (obj.contacts as Record<string, unknown>)
    : obj;
  const result: Record<string, string> = {};
  for (const [name, phone] of Object.entries(source)) {
    if (name === 'autoSendDaily' || name === 'autoOnlyBelowTarget') continue;
    const cleanName = name.trim();
    const cleanPhone = typeof phone === 'string' || typeof phone === 'number' ? String(phone).trim() : '';
    if (cleanName && cleanPhone) {
      result[cleanName] = cleanPhone;
    }
  }
  return result;
}

async function loadPgStationContactMappings(): Promise<StationContactMapping[]> {
  try {
    const rows = await query<{
      erp_code: string;
      alds_name: string;
      state: string;
      region: string;
      tm: string;
      tm_phone?: string | null;
      coordinator?: string | null;
      coordinator_phone?: string | null;
      ss_name?: string | null;
      ss_phone?: string | null;
    }>(
      `SELECT erp_code, alds_name, state, region, tm,
              tm_phone, coordinator, coordinator_phone, ss_name, ss_phone
       FROM public.station_contact_mapping`,
    );
    return rows.map((r) => ({
      erpCode: r.erp_code,
      stationName: r.alds_name,
      state: r.state,
      region: r.region,
      tm: r.tm,
      ...(r.tm_phone ? { tmPhone: r.tm_phone } : {}),
      ...(r.coordinator ? { coordinator: r.coordinator } : {}),
      ...(r.coordinator_phone ? { coordinatorPhone: r.coordinator_phone } : {}),
      ...(r.ss_name ? { ssName: r.ss_name } : {}),
      ...(r.ss_phone ? { ssPhone: r.ss_phone } : {}),
    }));
  } catch (err) {
    if (isMissingSchemaError(err)) {
      const code = String((err as { code?: unknown }).code ?? '');
      if (code === '42703') {
        try {
          const legacyRows = await query<{
            erp_code: string;
            alds_name: string;
            state: string;
            region: string;
            tm: string;
          }>('SELECT erp_code, alds_name, state, region, tm FROM public.station_contact_mapping');
          return legacyRows.map((r) => ({
            erpCode: r.erp_code,
            stationName: r.alds_name,
            state: r.state,
            region: r.region,
            tm: r.tm,
          }));
        } catch {
          return [];
        }
      }
      return [];
    }
    return [];
  }
}

async function loadExcelStationContactMappings(): Promise<StationContactMapping[]> {
  try {
    if (!fs.existsSync(CONTACT_XLSX_PATH)) return [];
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(CONTACT_XLSX_PATH);
    return parseStationContactMappings(workbook).mappings;
  } catch {
    return [];
  }
}

function mergeMappingSources(
  pgMappings: StationContactMapping[],
  excelMappings: StationContactMapping[],
): StationContactMapping[] {
  const byErp = new Map<string, StationContactMapping>();
  for (const row of excelMappings) {
    byErp.set(row.erpCode.trim().toUpperCase(), { ...row });
  }
  for (const row of pgMappings) {
    const key = row.erpCode.trim().toUpperCase();
    const excel = byErp.get(key);
    if (!excel) {
      byErp.set(key, { ...row });
      continue;
    }
    byErp.set(key, {
      ...excel,
      ...row,
      tmPhone: row.tmPhone || excel.tmPhone,
      coordinator: row.coordinator || excel.coordinator,
      coordinatorPhone: row.coordinatorPhone || excel.coordinatorPhone,
      ssName: row.ssName || excel.ssName,
      ssPhone: row.ssPhone || excel.ssPhone,
      ssPhones: row.ssPhones || excel.ssPhones,
    });
  }
  return [...byErp.values()];
}

export async function loadAuthorizedPhoneDirectory(
  deps: LoadDirectoryDeps = {},
): Promise<Map<string, AuthorizedContactEntry>> {
  const [pgMappings, excelMappings, tmContacts, coordinatorContacts] = await Promise.all([
    deps.pgMappingsLoader ? deps.pgMappingsLoader() : loadPgStationContactMappings(),
    deps.excelMappingsLoader ? deps.excelMappingsLoader() : loadExcelStationContactMappings(),
    deps.tmContactsLoader
      ? deps.tmContactsLoader()
      : loadSettingWithFallback<unknown>('tm_whatsapp_contacts', {}).then(extractContactsMap),
    deps.coordinatorContactsLoader
      ? deps.coordinatorContactsLoader()
      : loadSettingWithFallback<unknown>('coordinator_whatsapp_contacts', {}).then(extractContactsMap),
  ]);

  const mergedMappings = mergeMappingSources(pgMappings, excelMappings);
  return buildAuthorizedPhoneDirectory(mergedMappings, tmContacts, coordinatorContacts);
}

export function resolveAuthorizedSender(
  rawPhone: unknown,
  directory: Map<string, AuthorizedContactEntry>,
): AuthorizedSenderResolution {
  const normalizedPhone = normalizeIndianPhone(rawPhone);
  if (!normalizedPhone) {
    return { authorized: false, normalizedPhone: null };
  }
  const entry = lookupAuthorizedPhone(normalizedPhone, directory);
  if (!entry) {
    return { authorized: false, normalizedPhone };
  }
  return {
    authorized: true,
    normalizedPhone: entry.normalizedPhone,
    role: entry.role,
    name: entry.primaryName,
    tmNames: entry.tmNames,
    coordinatorNames: entry.coordinatorNames,
    erpCodes: entry.erpCodes,
    stations: entry.stations,
    entry,
  };
}

function isLikelyStandaloneErpCodeToken(token: string): boolean {
  // Matches typical station ERP codes (e.g., AY144, JODO9, KA04, ST001, AK017, MH12A)
  // without consuming normal English words ("Tanker", "Power", "No") or numbers ("200L").
  return /^[A-Z]{2,6}\d{1,6}[A-Z0-9_-]*$/.test(token);
}

const CONTROL_CHARS_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

function stripAsciiControlChars(raw: string): string {
  return raw.replace(CONTROL_CHARS_RE, '');
}

export function parseInboundCommand(
  rawText: string,
  knownErpCodes?: string[],
): ParsedInboundCommand {
  const trimmed = stripAsciiControlChars(String(rawText ?? '')).trim();
  if (!trimmed) {
    return { type: 'UNKNOWN', raw: '' };
  }

  if (/^MY$/i.test(trimmed)) {
    return { type: 'MY' };
  }

  const cmd1Match = trimmed.match(/^1(?:\s+([A-Za-z0-9_-]{2,20}))?$/);
  if (cmd1Match) {
    const erpCode = cmd1Match[1]?.trim().toUpperCase();
    return erpCode ? { type: '1', erpCode } : { type: '1' };
  }

  const cmd2Match = trimmed.match(/^2(?:\s*[:\-]\s*|\s+)(.+)$/s);
  if (cmd2Match) {
    const remainder = cmd2Match[1].trim();
    if (!remainder) {
      return { type: 'UNKNOWN', raw: trimmed };
    }

    const spaceIdx = remainder.search(/\s/);
    if (spaceIdx > 0) {
      const firstToken = remainder.slice(0, spaceIdx).trim();
      const trailingReason = remainder.slice(spaceIdx + 1).trim();
      if (trailingReason.length > 0) {
        const hasKnownList = Array.isArray(knownErpCodes) && knownErpCodes.length > 0;
        const matchesKnown = hasKnownList
          ? knownErpCodes.some((code) => code.trim().toUpperCase() === firstToken.toUpperCase())
          : isLikelyStandaloneErpCodeToken(firstToken);
        if (matchesKnown) {
          return {
            type: '2',
            erpCode: firstToken.toUpperCase(),
            reason: trailingReason,
          };
        }
      }
    }

    return {
      type: '2',
      reason: remainder,
    };
  }

  return { type: 'UNKNOWN', raw: trimmed };
}

function getOwnedStationsForSender(
  sender: AuthorizedContactEntry,
  stations: StationRecord[],
): StationRecord[] {
  const erpSet = new Set(sender.erpCodes.map((c) => c.trim().toUpperCase()).filter(Boolean));
  const tmKeySet = new Set(sender.tmNames.map(normalizeNameKey).filter(Boolean));
  const coordKeySet = new Set(sender.coordinatorNames.map(normalizeNameKey).filter(Boolean));

  const seen = new Set<string>();
  const owned: StationRecord[] = [];
  for (const station of stations) {
    const erpKey = station.erp_code.trim().toUpperCase();
    if (!erpKey || seen.has(erpKey)) continue;

    const matchesErp = erpSet.has(erpKey);
    const matchesTm = tmKeySet.has(normalizeNameKey(station.tm || ''));
    const matchesCoord =
      sender.role === 'COORDINATOR' && coordKeySet.has(normalizeNameKey(station.coordinator || ''));

    if (matchesErp || matchesTm || matchesCoord) {
      seen.add(erpKey);
      owned.push(station);
    }
  }
  return owned;
}

export function resolveTargetStationForSender(
  sender: AuthorizedContactEntry,
  stations: StationRecord[],
  activeActions: Record<string, { status: string }> = {},
  explicitErpCode?: string,
): StationRecord | null {
  const ownedStations = getOwnedStationsForSender(sender, stations);

  if (explicitErpCode !== undefined && explicitErpCode.trim() !== '') {
    const targetUpper = explicitErpCode.trim().toUpperCase();
    if (
      sender.erpCodes.length > 0 &&
      !sender.erpCodes.some((code) => code.trim().toUpperCase() === targetUpper)
    ) {
      return null;
    }
    const found = ownedStations.find((s) => s.erp_code.trim().toUpperCase() === targetUpper);
    if (found) return found;

    // If sender.erpCodes owns this ERP code from Contact.xlsx even when sale_tracker lacks a row, synthesize minimal record
    const mappedMeta = sender.stations.find((s) => s.erpCode.trim().toUpperCase() === targetUpper);
    if (mappedMeta) {
      return {
        id: `mapped-${mappedMeta.erpCode}`,
        erp_code: mappedMeta.erpCode,
        alds_name: mappedMeta.stationName,
        type: 'LOCO',
        coordinator: mappedMeta.coordinator || 'Unassigned',
        state: normalizeStateCode(mappedMeta.state),
        tm: mappedMeta.tm,
        tank_cap: productConfig.analytics.defaultTankCapacity,
        sale_qty: 0,
        collection: 0,
        new_rate: 0,
        other: 0,
        diff: 0,
        erp_rate: 0,
        ret_test_cal: 0,
        free_sale_litres: 0,
        free_sale_rupees: 0,
        scheme: 0,
        paytm: 0,
        net_cash_collection: 0,
        closing_dip_in_ltr: 0,
        remark: '',
        net_total_collection: 0,
        effective_rsp: 0,
        collection_check: 0,
        scheme_as_per_ho: 0,
        free_sale_pct: 0,
        sale_date: stations[0]?.sale_date || new Date().toISOString().slice(0, 10),
        days_left: 0,
        trend_slope: 0,
        status_band: 'Behind',
      };
    }
    return null;
  }

  if (ownedStations.length === 0) {
    return null;
  }

  const getActionStatus = (erpCode: string): string => {
    const exact = activeActions[erpCode]?.status;
    if (exact) return exact;
    const targetUpper = erpCode.trim().toUpperCase();
    for (const [k, val] of Object.entries(activeActions)) {
      if (k.trim().toUpperCase() === targetUpper) return val.status;
    }
    return '';
  };

  const isResolvedOrDispatched = (status: string) =>
    status === 'Tanker Dispatched' || status === 'Resolved';

  const senderOrder = new Map<string, number>();
  sender.stations.forEach((st, idx) => {
    senderOrder.set(st.erpCode.trim().toUpperCase(), idx);
  });

  const getTier = (s: StationRecord): number => {
    const done = isResolvedOrDispatched(getActionStatus(s.erp_code));
    if (!done && s.days_left < 1.5) return 0; // Critical stockout
    if (!done && s.sale_qty <= 0) return 1; // Zero-sale
    if (!done && s.days_left <= 3.5) return 2; // Warning stockout
    return 3; // Target gap / fallback
  };

  const sorted = [...ownedStations].sort((a, b) => {
    const tierDiff = getTier(a) - getTier(b);
    if (tierDiff !== 0) return tierDiff;

    const tier = getTier(a);
    if (tier === 0 || tier === 2) {
      if (a.days_left !== b.days_left) return a.days_left - b.days_left;
      if (a.closing_dip_in_ltr !== b.closing_dip_in_ltr) {
        return a.closing_dip_in_ltr - b.closing_dip_in_ltr;
      }
    } else if (tier === 1) {
      const lostA = a.estimated_lost_litres ?? a.daily_target ?? 0;
      const lostB = b.estimated_lost_litres ?? b.daily_target ?? 0;
      if (lostA !== lostB) return lostB - lostA;
    } else {
      const gapA = (a.daily_target ?? 0) - a.sale_qty;
      const gapB = (b.daily_target ?? 0) - b.sale_qty;
      if (gapA !== gapB) return gapB - gapA;
    }

    const orderA = senderOrder.get(a.erp_code.trim().toUpperCase()) ?? Number.MAX_SAFE_INTEGER;
    const orderB = senderOrder.get(b.erp_code.trim().toUpperCase()) ?? Number.MAX_SAFE_INTEGER;
    if (orderA !== orderB) return orderA - orderB;

    return a.erp_code.localeCompare(b.erp_code);
  });

  return sorted[0] ?? null;
}

export function computeMyRankReply(
  sender: AuthorizedContactEntry,
  tmSummaries: TMSummary[],
  allStations: StationRecord[],
  dateStr: string,
): MyRankReplyResult {
  const nonEmptyTms = tmSummaries.filter((t) => t.tm && t.tm.trim() !== '' && t.tm.trim() !== 'No TM');
  const withTargets = nonEmptyTms.filter((t) => (t.daily_target ?? 0) > 0);
  const eligiblePool = withTargets.length > 0 ? withTargets : nonEmptyTms;

  const ranked = [...eligiblePool].sort(
    (a, b) =>
      (b.efficiency_pct ?? 0) - (a.efficiency_pct ?? 0) ||
      (b.mtd_achievement_pct ?? 0) - (a.mtd_achievement_pct ?? 0) ||
      b.total_sale_qty - a.total_sale_qty ||
      a.tm.localeCompare(b.tm),
  );

  if (ranked.length === 0) {
    return {
      date: dateStr,
      tmBreakdowns: [],
      summaryText: `📊 *GO Gas Live Rank (${dateStr})*\nNo active TM leaderboard data is available yet for ${dateStr}.`,
    };
  }

  const targetNameKeys = new Set<string>();
  for (const tmName of sender.tmNames) {
    const key = normalizeNameKey(tmName);
    if (key) targetNameKeys.add(key);
  }
  if (targetNameKeys.size === 0 && sender.role === 'COORDINATOR') {
    const coordKeys = new Set(
      [sender.primaryName, ...sender.coordinatorNames].map(normalizeNameKey).filter(Boolean),
    );
    for (const st of allStations) {
      if (st.tm && st.tm !== 'No TM' && coordKeys.has(normalizeNameKey(st.coordinator || ''))) {
        targetNameKeys.add(normalizeNameKey(st.tm));
      }
    }
  }
  if (targetNameKeys.size === 0 && sender.primaryName) {
    targetNameKeys.add(normalizeNameKey(sender.primaryName));
  }

  const matchedEntries = ranked
    .map((entry, index) => ({ entry, rank: index + 1 }))
    .filter(({ entry }) => targetNameKeys.has(normalizeNameKey(entry.tm)));

  if (matchedEntries.length === 0) {
    return {
      date: dateStr,
      tmBreakdowns: [],
      summaryText: `📊 *GO Gas Live Rank (${dateStr}) — ${sender.primaryName}*\nNo sales leaderboard rows matched your mapped TM portfolio for ${dateStr}.`,
    };
  }

  const leader = ranked[0];
  const leaderEffPct = leader.efficiency_pct ?? 0;
  const totalTms = ranked.length;

  const tmBreakdowns: MyRankTmBreakdown[] = matchedEntries.map(({ entry, rank }) => {
    const tmKey = normalizeNameKey(entry.tm);
    const tmStationsCount = Math.max(
      0,
      entry.stations ||
        allStations.filter((s) => normalizeNameKey(s.tm || '') === tmKey).length,
    );
    const dailyTarget = Math.max(0, entry.daily_target ?? 0);
    const efficiencyPct = Number((entry.efficiency_pct ?? 0).toFixed(1));
    const mtdPct = Number(
      (entry.mtd_achievement_pct ?? entry.monthly_target_achieved_pct ?? efficiencyPct).toFixed(1),
    );
    const monthlyAchievedPct = Number((entry.monthly_target_achieved_pct ?? mtdPct).toFixed(1));
    const isLeader = rank === 1;

    if (isLeader) {
      const runnerUp = ranked[1];
      const leadMarginPct = runnerUp
        ? Number((efficiencyPct - (runnerUp.efficiency_pct ?? 0)).toFixed(1))
        : 0;
      const totalPerStn = tmStationsCount > 0 ? Math.ceil(entry.total_sale_qty / tmStationsCount) : 0;
      return {
        tm: entry.tm,
        rank,
        totalTms,
        efficiencyPct,
        mtdPct,
        monthlyAchievedPct,
        totalSaleQty: Math.round(entry.total_sale_qty),
        dailyTarget: Math.round(dailyTarget),
        stationsCount: tmStationsCount,
        isLeader: true,
        leaderTm: leader.tm,
        leaderEfficiencyPct: leaderEffPct,
        extraLitresTotalToFirst: 0,
        extraLitresPerStationTomorrow: 0,
        totalLitresPerStationTomorrow: totalPerStn,
        leadMarginPct,
      };
    }

    let requiredTotalTomorrow: number;
    if (dailyTarget > 0) {
      requiredTotalTomorrow = Math.ceil((leaderEffPct / 100) * dailyTarget);
      // Handle tie at #1 efficiency (where #1 leads on MTD % or total volume)
      if (requiredTotalTomorrow <= entry.total_sale_qty) {
        requiredTotalTomorrow = Math.floor(entry.total_sale_qty) + 1;
      }
    } else {
      requiredTotalTomorrow = Math.max(
        Math.ceil(leader.total_sale_qty),
        Math.floor(entry.total_sale_qty) + 1,
      );
    }

    const extraLitresTotalToFirst = Math.max(1, Math.round(requiredTotalTomorrow - entry.total_sale_qty));
    const extraLitresPerStationTomorrow =
      tmStationsCount > 0 ? Math.ceil(extraLitresTotalToFirst / tmStationsCount) : 0;
    const totalLitresPerStationTomorrow =
      tmStationsCount > 0 ? Math.ceil(requiredTotalTomorrow / tmStationsCount) : 0;

    return {
      tm: entry.tm,
      rank,
      totalTms,
      efficiencyPct,
      mtdPct,
      monthlyAchievedPct,
      totalSaleQty: Math.round(entry.total_sale_qty),
      dailyTarget: Math.round(dailyTarget),
      stationsCount: tmStationsCount,
      isLeader: false,
      leaderTm: leader.tm,
      leaderEfficiencyPct: leaderEffPct,
      extraLitresTotalToFirst,
      extraLitresPerStationTomorrow,
      totalLitresPerStationTomorrow,
    };
  });

  if (tmBreakdowns.length === 1) {
    const b = tmBreakdowns[0];
    const lines = [
      `📊 *GO Gas Live Rank (${dateStr}) — ${b.tm}*`,
      `🏆 *Rank:* #${b.rank} / ${b.totalTms}`,
      `📈 *Daily Pace:* ${b.efficiencyPct.toFixed(1)}% (${fmtLitres(b.totalSaleQty)} / ${fmtLitres(b.dailyTarget)} L)`,
      `📅 *MTD Pace:* ${b.mtdPct.toFixed(1)}%`,
    ];
    if (b.isLeader) {
      const marginText =
        b.leadMarginPct && b.leadMarginPct > 0
          ? ` (+${b.leadMarginPct.toFixed(1)}% ahead of #2)`
          : '';
      lines.push(`🥇 *Status:* You are #1!${marginText} 0 extra L/station needed tomorrow to hold #1.`);
    } else if (b.stationsCount === 0) {
      lines.push(
        `🎯 *To reach #1 (${b.leaderTm}, ${b.leaderEfficiencyPct.toFixed(1)}%):* +${fmtLitres(b.extraLitresTotalToFirst)} L total tomorrow (0 active stations in snapshot).`,
      );
    } else {
      lines.push(
        `🎯 *To reach #1 (${b.leaderTm}, ${b.leaderEfficiencyPct.toFixed(1)}%):* +${fmtLitres(b.extraLitresPerStationTomorrow)} L/station tomorrow (${fmtLitres(b.totalLitresPerStationTomorrow)} L/stn across ${b.stationsCount} stns; +${fmtLitres(b.extraLitresTotalToFirst)} L total).`,
      );
    }
    return {
      date: dateStr,
      tmBreakdowns,
      summaryText: lines.join('\n'),
    };
  }

  const lines = [
    `📊 *GO Gas Portfolio Live Ranks (${dateStr}) — ${sender.primaryName}*`,
    ...tmBreakdowns.slice(0, 8).map((b) => {
      if (b.isLeader) {
        return `🥇 *${b.tm}:* #${b.rank}/${b.totalTms} | Daily ${b.efficiencyPct.toFixed(1)}% | MTD ${b.mtdPct.toFixed(1)}% — Leader (#1)`;
      }
      if (b.stationsCount === 0) {
        return `• *${b.tm}:* #${b.rank}/${b.totalTms} | Daily ${b.efficiencyPct.toFixed(1)}% | MTD ${b.mtdPct.toFixed(1)}% | To #1: +${fmtLitres(b.extraLitresTotalToFirst)} L total`;
      }
      return `• *${b.tm}:* #${b.rank}/${b.totalTms} | Daily ${b.efficiencyPct.toFixed(1)}% | MTD ${b.mtdPct.toFixed(1)}% | To #1: +${fmtLitres(b.extraLitresPerStationTomorrow)} L/stn (${fmtLitres(b.totalLitresPerStationTomorrow)} L/stn)`;
    }),
  ];

  return {
    date: dateStr,
    tmBreakdowns,
    summaryText: lines.join('\n'),
  };
}

async function loadLiveTelemetrySnapshotForBot(): Promise<{
  saleDate: string;
  stations: StationRecord[];
  tmSummaries: TMSummary[];
}> {
  const todayFallback = new Date().toISOString().slice(0, 10);
  try {
    const maxRows = await query<{ max_date: string | null }>(
      'SELECT MAX(sale_date)::text AS max_date FROM sale_tracker',
    );
    const activeDate = maxRows[0]?.max_date?.slice(0, 10);
    if (!activeDate) {
      return { saleDate: todayFallback, stations: [], tmSummaries: [] };
    }

    const mappingAvailableRows = await query<{ mapping_available: boolean }>(
      "SELECT to_regclass('public.station_contact_mapping') IS NOT NULL AS mapping_available",
    );
    const hasMapping = Boolean(mappingAvailableRows[0]?.mapping_available);

    const activeMonthPrefix = activeDate.slice(0, 7);
    const activeYearNum = Number(activeDate.slice(0, 4)) || 2026;
    const activeMonthNum = Number(activeDate.slice(5, 7)) || 11;
    const daysInActiveMonth = new Date(Date.UTC(activeYearNum, activeMonthNum, 0)).getUTCDate() || 30;
    const elapsedDaysInMonth = Math.max(1, Number(activeDate.slice(8, 10)) || 1);

    const [stationRows, monthlyRows, tmTargetDaily, savedBenchmarks] = await Promise.all([
      query<{
        erp_code: string;
        alds_name: string;
        state: string;
        tm: string;
        coordinator: string;
        type: string;
        tank_cap: string | null;
        sale_qty: number;
        collection: number;
        net_total_collection: number;
        paytm: number;
        net_cash_collection: number;
        closing_dip_in_ltr: number;
        remark: string | null;
        sale_date: string;
      }>(
        `SELECT
           s.erp_code,
           ${hasMapping ? "COALESCE(NULLIF(TRIM(cm.alds_name), ''), s.alds_name)" : 's.alds_name'} AS alds_name,
           ${hasMapping ? "COALESCE(m.to_state, NULLIF(TRIM(cm.state), ''), s.state)" : 'COALESCE(m.to_state, s.state)'} AS state,
           ${hasMapping ? "COALESCE(NULLIF(TRIM(cm.tm), ''), NULLIF(TRIM(s.tm), ''), 'No TM')" : "COALESCE(NULLIF(TRIM(s.tm), ''), 'No TM')"} AS tm,
           COALESCE(NULLIF(TRIM(s.coordinator), ''), 'Unassigned') AS coordinator,
           COALESCE(NULLIF(TRIM(s.type), ''), 'LOCO') AS type,
           s.tank_cap,
           COALESCE(s.sale_qty, 0)::float AS sale_qty,
           COALESCE(s.collection, 0)::float AS collection,
           COALESCE(s.net_total_collection, s.collection, 0)::float AS net_total_collection,
           COALESCE(s.paytm, 0)::float AS paytm,
           COALESCE(s.net_cash_collection, 0)::float AS net_cash_collection,
           COALESCE(s.closing_dip_in_ltr, 0)::float AS closing_dip_in_ltr,
           s.remark,
           s.sale_date::text AS sale_date
         FROM sale_tracker s
         ${
           hasMapping
             ? `LEFT JOIN public.station_contact_mapping cm ON UPPER(TRIM(cm.erp_code)) = UPPER(TRIM(s.erp_code))
                LEFT JOIN state_map m ON UPPER(TRIM(COALESCE(NULLIF(TRIM(cm.state), ''), s.state))) = UPPER(TRIM(m.from_state))`
             : 'LEFT JOIN state_map m ON UPPER(TRIM(s.state)) = UPPER(TRIM(m.from_state))'
         }
         WHERE s.sale_date = $1::date`,
        [activeDate],
      ),
      query<{ erp_code: string; sale_qty: number; reporting_days: number }>(
        `SELECT
           erp_code,
           SUM(sale_qty)::float AS sale_qty,
           COUNT(DISTINCT sale_date)::int AS reporting_days
         FROM sale_tracker
         WHERE sale_date <= $1::date
           AND TO_CHAR(sale_date, 'YYYY-MM') = $2
         GROUP BY erp_code`,
        [activeDate, activeMonthPrefix],
      ),
      loadTmTargetDailyFromFile(TM_TARGET_DAILY_PATH).catch(() => null),
      loadSettingWithFallback<{
        tmTargets?: Record<string, number>;
        stationTargets?: Record<string, number>;
        mtimeMs?: number;
      }>('sales_benchmarks', {}),
    ]);

    const mtdByErp = new Map<string, { sale_qty: number; reporting_days: number }>();
    for (const m of monthlyRows) {
      mtdByErp.set(String(m.erp_code || '').trim().toUpperCase(), {
        sale_qty: Number(m.sale_qty) || 0,
        reporting_days: Number(m.reporting_days) || 1,
      });
    }

    const activeSales = stationRows.filter((r) => r.sale_qty > 0);
    const networkAvg = activeSales.length > 0
      ? activeSales.reduce((sum, r) => sum + r.sale_qty, 0) / activeSales.length
      : productConfig.analytics.defaultStationBenchmarkLitres;
    const excelPrimary =
      !savedBenchmarks.mtimeMs || (tmTargetDaily && tmTargetDaily.mtimeMs >= savedBenchmarks.mtimeMs);

    const stations: StationRecord[] = stationRows.map((r, i) => {
      const erpKey = r.erp_code.trim().toUpperCase();
      const excelMeta = tmTargetDaily?.stationMetaByErp[erpKey];
      const fallbackState = excelMeta?.state || (r.tm && /elango/i.test(r.tm) ? 'TN' : undefined);
      const state = normalizeStateCode(r.state, fallbackState);
      const tm = r.tm && r.tm !== 'No TM' ? r.tm : excelMeta?.tm || (/elango/i.test(r.state) ? 'Elango R' : 'No TM');
      const dailyBurn = r.sale_qty > 0 ? r.sale_qty : networkAvg;
      const daysLeft = dailyBurn > 0 ? Number((Math.max(0, r.closing_dip_in_ltr) / dailyBurn).toFixed(1)) : 99;
      const excelTarget = excelMeta?.dailyTarget;
      const stationTarget = excelPrimary
        ? (excelTarget !== undefined && excelTarget > 0
            ? excelTarget
            : savedBenchmarks.stationTargets?.[r.erp_code] ??
              tmTargetDaily?.tmAvgStationTargets[tm] ??
              savedBenchmarks.tmTargets?.[tm] ??
              networkAvg)
        : (savedBenchmarks.stationTargets?.[r.erp_code] ??
            (excelTarget !== undefined && excelTarget > 0 ? excelTarget : undefined) ??
            savedBenchmarks.tmTargets?.[tm] ??
            tmTargetDaily?.tmAvgStationTargets[tm] ??
            networkAvg);
      const monthlyTarget =
        excelMeta?.monthlyTarget && excelMeta.monthlyTarget > 0
          ? excelMeta.monthlyTarget
          : Number((stationTarget * daysInActiveMonth).toFixed(2));
      const mtdEntry = mtdByErp.get(erpKey);
      const mtdSaleQty = mtdEntry ? mtdEntry.sale_qty : r.sale_qty;
      const mtdProRataTarget = Number((stationTarget * elapsedDaysInMonth).toFixed(2));
      const mtdAchievementPct = mtdProRataTarget > 0
        ? Number(((mtdSaleQty / mtdProRataTarget) * 100).toFixed(1))
        : 0;
      const monthlyTargetAchievedPct = monthlyTarget > 0
        ? Number(((mtdSaleQty / monthlyTarget) * 100).toFixed(1))
        : 0;
      const effectiveRsp = r.sale_qty > 0 ? Number((r.net_total_collection / r.sale_qty).toFixed(2)) : 0;
      const achPct = stationTarget > 0 ? Number(((r.sale_qty / stationTarget) * 100).toFixed(1)) : 0;

      return {
        id: `bot-station-${i + 1}-${r.erp_code}`,
        erp_code: r.erp_code,
        alds_name: r.alds_name,
        type: r.type,
        coordinator: r.coordinator,
        state,
        tm,
        tank_cap: r.tank_cap || productConfig.analytics.defaultTankCapacity,
        sale_qty: r.sale_qty,
        collection: r.collection,
        new_rate: effectiveRsp,
        other: 0,
        diff: 0,
        erp_rate: effectiveRsp,
        ret_test_cal: 0,
        free_sale_litres: 0,
        free_sale_rupees: 0,
        scheme: 0,
        paytm: r.paytm,
        net_cash_collection: r.net_cash_collection,
        closing_dip_in_ltr: r.closing_dip_in_ltr,
        remark: r.remark || '',
        net_total_collection: r.net_total_collection,
        effective_rsp: effectiveRsp,
        collection_check: 0,
        scheme_as_per_ho: 0,
        free_sale_pct: 0,
        sale_date: activeDate,
        days_left: daysLeft,
        trend_slope: 0,
        status_band: achPct >= 100 ? 'Achieved' : achPct >= 85 ? 'On track' : achPct >= 65 ? 'At risk' : 'Behind',
        daily_target: Number(stationTarget.toFixed(2)),
        monthly_target: monthlyTarget,
        target_achievement_pct: achPct,
        mtd_sale_qty: mtdSaleQty,
        mtd_reporting_days: mtdEntry?.reporting_days ?? 1,
        mtd_pro_rata_target: mtdProRataTarget,
        mtd_achievement_pct: mtdAchievementPct,
        monthly_target_achieved_pct: monthlyTargetAchievedPct,
      };
    });

    const tmSummaries = getTMPeriodView(
      stations,
      tmTargetDaily?.tmAvgStationTargets,
      tmTargetDaily?.tmTotalDailyTargets,
    );

    return { saleDate: activeDate, stations, tmSummaries };
  } catch {
    return { saleDate: todayFallback, stations: [], tmSummaries: [] };
  }
}

async function persistStationFieldNote(note: StationFieldNoteInsertInput): Promise<void> {
  if (!isLoaderConfigured()) return;
  try {
    await queryLoader(
      `INSERT INTO public.station_field_notes
         (note_date, erp_code, station_name, tm, sender_phone, sender_role, command_type, action_status, reason_text, created_at)
       VALUES ($1::date, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10::timestamptz, NOW()))`,
      [
        note.note_date,
        note.erp_code,
        note.station_name ?? null,
        note.tm ?? null,
        note.sender_phone,
        note.sender_role,
        note.command_type,
        note.action_status ?? null,
        note.reason_text ?? null,
        note.created_at ?? null,
      ],
    );
  } catch (err) {
    if (!isMissingSchemaError(err)) {
      console.warn('[WHATSAPP INBOUND] Failed to write station_field_notes:', err instanceof Error ? err.message : String(err));
    }
  }
}

async function persistInboundAuditLog(entry: InboundAuditLogInput): Promise<void> {
  if (!isLoaderConfigured()) return;
  try {
    await queryLoader(
      `INSERT INTO public.whatsapp_inbound_log
         (received_at, sender_phone, normalized_phone, authorized, mapped_name, mapped_role, raw_body, command_parsed, erp_code, reply_sent, error_message)
       VALUES ($1::timestamptz, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        entry.receivedAt,
        entry.senderPhone,
        entry.normalizedPhone,
        entry.authorized,
        entry.mappedName ?? null,
        entry.mappedRole ?? null,
        entry.rawBody,
        entry.commandParsed,
        entry.erpCode ?? null,
        entry.replySent ?? null,
        entry.errorMessage ?? null,
      ],
    );
  } catch (err) {
    if (!isMissingSchemaError(err)) {
      console.warn('[WHATSAPP INBOUND] Failed to write whatsapp_inbound_log:', err instanceof Error ? err.message : String(err));
    }
  }
}

function capActionStoreDates(store: StationActionStore): StationActionStore {
  const nextStore: StationActionStore = { ...store };
  const sortedDates = Object.keys(nextStore).sort();
  while (sortedDates.length > 45) {
    const oldest = sortedDates.shift();
    if (oldest) delete nextStore[oldest];
  }
  return nextStore;
}

export async function handleInboundWhatsAppMessage(input: {
  fromPhone: string;
  body: string;
  now?: Date;
  deps?: WhatsAppInboundDeps;
}): Promise<WhatsAppInboundResult> {
  const now = input.now ?? new Date();
  const receivedAt = now.toISOString();
  const fromPhone = String(input.fromPhone ?? '').trim();
  const rawBody = stripAsciiControlChars(String(input.body ?? '')).trim();
  const deps = input.deps ?? {};

  const logAudit = async (entry: InboundAuditLogInput) => {
    if (deps.insertInboundLog) {
      await deps.insertInboundLog(entry);
    } else {
      await persistInboundAuditLog(entry);
    }
  };

  const directory = deps.directory
    ? deps.directory
    : deps.loadDirectory
      ? await deps.loadDirectory()
      : await loadAuthorizedPhoneDirectory();

  const auth = resolveAuthorizedSender(fromPhone, directory);
  if (!auth.authorized) {
    await logAudit({
      receivedAt,
      senderPhone: fromPhone,
      normalizedPhone: auth.normalizedPhone,
      authorized: false,
      rawBody,
      commandParsed: null,
      errorMessage: 'Unauthorized or unmapped sender phone',
    });
    return {
      receivedAt,
      senderPhone: fromPhone,
      normalizedPhone: auth.normalizedPhone,
      authorized: false,
      commandType: 'UNKNOWN',
      mutatedDb: false,
    };
  }

  const command = parseInboundCommand(rawBody, auth.erpCodes);
  if (command.type === 'UNKNOWN') {
    await logAudit({
      receivedAt,
      senderPhone: fromPhone,
      normalizedPhone: auth.normalizedPhone,
      authorized: true,
      mappedName: auth.name,
      mappedRole: auth.role,
      rawBody,
      commandParsed: 'UNKNOWN',
    });
    return {
      receivedAt,
      senderPhone: fromPhone,
      normalizedPhone: auth.normalizedPhone,
      authorized: true,
      mappedName: auth.name,
      mappedRole: auth.role,
      commandType: 'UNKNOWN',
      mutatedDb: false,
    };
  }

  let saleDate = deps.saleDate;
  let stations = deps.stations;
  let tmSummaries = deps.tmSummaries;

  if (!stations || !tmSummaries || !saleDate) {
    const snapshot = deps.loadTelemetrySnapshot
      ? await deps.loadTelemetrySnapshot()
      : await loadLiveTelemetrySnapshotForBot();
    saleDate = saleDate || snapshot.saleDate;
    stations = stations || snapshot.stations;
    tmSummaries = tmSummaries || snapshot.tmSummaries;
  }

  if (command.type === 'MY') {
    const myRank = computeMyRankReply(auth.entry, tmSummaries, stations, saleDate);
    let sendError: string | undefined;
    if (deps.sendReply) {
      try {
        await deps.sendReply(myRank.summaryText);
      } catch (err) {
        sendError = err instanceof Error ? err.message : String(err);
      }
    }
    await logAudit({
      receivedAt,
      senderPhone: fromPhone,
      normalizedPhone: auth.normalizedPhone,
      authorized: true,
      mappedName: auth.name,
      mappedRole: auth.role,
      rawBody,
      commandParsed: 'MY',
      replySent: sendError ? undefined : myRank.summaryText,
      errorMessage: sendError,
    });
    return {
      receivedAt,
      senderPhone: fromPhone,
      normalizedPhone: auth.normalizedPhone,
      authorized: true,
      mappedName: auth.name,
      mappedRole: auth.role,
      commandType: 'MY',
      replySent: myRank.summaryText,
      mutatedDb: false,
      ...(sendError ? { errorMessage: sendError } : {}),
    };
  }

  const actionStore = deps.loadActionStore
    ? await deps.loadActionStore()
    : await loadSettingWithFallback<StationActionStore>('station_action_tracker', {});

  const targetStation = resolveTargetStationForSender(
    auth.entry,
    stations,
    actionStore[saleDate] || {},
    command.erpCode,
  );

  if (!targetStation) {
    const errMsg = command.erpCode
      ? `Explicit ERP code ${command.erpCode} is not mapped to ${auth.name}.`
      : `No stations found mapped to ${auth.name}.`;
    await logAudit({
      receivedAt,
      senderPhone: fromPhone,
      normalizedPhone: auth.normalizedPhone,
      authorized: true,
      mappedName: auth.name,
      mappedRole: auth.role,
      rawBody,
      commandParsed: command.type,
      erpCode: command.erpCode,
      errorMessage: errMsg,
    });
    return {
      receivedAt,
      senderPhone: fromPhone,
      normalizedPhone: auth.normalizedPhone,
      authorized: true,
      mappedName: auth.name,
      mappedRole: auth.role,
      commandType: command.type,
      erpCode: command.erpCode,
      mutatedDb: false,
      errorMessage: errMsg,
    };
  }

  const istLabel = formatIstTimestamp(now);
  const dateActions = { ...(actionStore[saleDate] || {}) };
  const existingAction = dateActions[targetStation.erp_code];

  let replyText: string;
  let fieldNoteInput: StationFieldNoteInsertInput;

  if (command.type === '1') {
    const actionNote = `Tanker Dispatched via WhatsApp by ${auth.name} (${auth.role}) at ${istLabel}`.slice(0, 200);
    dateActions[targetStation.erp_code] = {
      status: 'Tanker Dispatched',
      note: actionNote,
      updatedAt: receivedAt,
    };
    fieldNoteInput = {
      note_date: saleDate,
      erp_code: targetStation.erp_code,
      station_name: targetStation.alds_name,
      tm: targetStation.tm || auth.name,
      sender_phone: auth.normalizedPhone,
      sender_role: auth.role,
      command_type: '1',
      action_status: 'Tanker Dispatched',
      reason_text: actionNote,
      created_at: receivedAt,
    };
    replyText = [
      `✅ *Tanker Dispatched Confirmed*`,
      `Station: *${targetStation.alds_name}* (${targetStation.erp_code})`,
      `Updated by: *${auth.name}* (${auth.role})`,
      `Time: ${istLabel}`,
    ].join('\n');
  } else {
    const cleanReason = stripAsciiControlChars(command.reason).trim().slice(0, 500);
    const preservedStatus: StationActionStatus =
      existingAction?.status && existingAction.status !== 'Open' ? existingAction.status : 'Open';
    const actionNote = `[${auth.name}] ${cleanReason}`.slice(0, 200);
    dateActions[targetStation.erp_code] = {
      status: preservedStatus,
      note: actionNote,
      updatedAt: receivedAt,
    };
    fieldNoteInput = {
      note_date: saleDate,
      erp_code: targetStation.erp_code,
      station_name: targetStation.alds_name,
      tm: targetStation.tm || auth.name,
      sender_phone: auth.normalizedPhone,
      sender_role: auth.role,
      command_type: '2',
      action_status: preservedStatus,
      reason_text: cleanReason,
      created_at: receivedAt,
    };
    replyText = [
      `📝 *Field Reason Logged*`,
      `Station: *${targetStation.alds_name}* (${targetStation.erp_code})`,
      `Reason: ${cleanReason}`,
      `Logged by: *${auth.name}* (${auth.role}) at ${istLabel}`,
      `Visible in Station 360 & tomorrow's CMD brief.`,
    ].join('\n');
  }

  const nextStore = capActionStoreDates({
    ...actionStore,
    [saleDate]: dateActions,
  });

  if (deps.saveActionStore) {
    await deps.saveActionStore(nextStore);
  } else {
    await saveSettingWithFallback('station_action_tracker', nextStore);
  }

  if (deps.insertFieldNote) {
    await deps.insertFieldNote(fieldNoteInput);
  } else {
    await persistStationFieldNote(fieldNoteInput);
  }

  let sendError: string | undefined;
  if (deps.sendReply) {
    try {
      await deps.sendReply(replyText);
    } catch (err) {
      sendError = err instanceof Error ? err.message : String(err);
    }
  }

  await logAudit({
    receivedAt,
    senderPhone: fromPhone,
    normalizedPhone: auth.normalizedPhone,
    authorized: true,
    mappedName: auth.name,
    mappedRole: auth.role,
    rawBody,
    commandParsed: command.type,
    erpCode: targetStation.erp_code,
    replySent: sendError ? undefined : replyText,
    errorMessage: sendError,
  });

  return {
    receivedAt,
    senderPhone: fromPhone,
    normalizedPhone: auth.normalizedPhone,
    authorized: true,
    mappedName: auth.name,
    mappedRole: auth.role,
    commandType: command.type,
    erpCode: targetStation.erp_code,
    replySent: replyText,
    mutatedDb: true,
    ...(sendError ? { errorMessage: sendError } : {}),
  };
}

// =========================================================================
// M4 Email Helpers (Station Field Notes for Next-Day CMD Report)
// =========================================================================

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export async function loadStationFieldNotesForEmail(
  dates: string[],
  loader?: (dates: string[]) => Promise<StationFieldNote[]>,
): Promise<StationFieldNote[]> {
  const cleanDates = (dates ?? []).map((d) => String(d).trim().slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
  if (cleanDates.length === 0) return [];
  if (loader) {
    return loader(cleanDates);
  }
  try {
    const rows = await query<{
      id: number;
      note_date: string;
      erp_code: string;
      station_name: string | null;
      tm: string | null;
      sender_phone: string;
      sender_role: string;
      command_type: '1' | '2' | 'MY';
      action_status: string | null;
      reason_text: string | null;
      created_at: string;
    }>(
      `SELECT
         id,
         note_date::text AS note_date,
         erp_code,
         station_name,
         tm,
         sender_phone,
         sender_role,
         command_type,
         action_status,
         reason_text,
         created_at::text AS created_at
       FROM public.station_field_notes
       WHERE note_date = ANY($1::date[])
       ORDER BY note_date DESC, created_at DESC`,
      [cleanDates],
    );
    return rows.map((r) => ({
      id: r.id,
      note_date: r.note_date.slice(0, 10),
      erp_code: r.erp_code,
      station_name: r.station_name,
      tm: r.tm,
      sender_phone: r.sender_phone,
      sender_role: r.sender_role,
      command_type: r.command_type,
      action_status: r.action_status,
      reason_text: r.reason_text,
      created_at: r.created_at,
    }));
  } catch (err) {
    if (isMissingSchemaError(err)) return [];
    return [];
  }
}

export function formatStationFieldNotesSection(
  notes: StationFieldNote[],
  options?: { dateLabel?: string; maxRows?: number },
): { text: string; html: string; count: number } {
  if (!notes || notes.length === 0) {
    return { text: '', html: '', count: 0 };
  }

  const maxRows = Math.max(1, options?.maxRows ?? 25);
  const sliced = notes.slice(0, maxRows);
  const dateSuffix = options?.dateLabel ? ` — ${options.dateLabel}` : '';

  // Note: Plain-text lines intentionally use '▸' (never '•') so emailReport.test.ts's
  // core 9-bullet structural invariant remains intact when M4 wires this section.
  const textLines = [
    `*FIELD REASONS & WHATSAPP DISPATCH UPDATES (${sliced.length})${dateSuffix}*`,
    ...sliced.map((note) => {
      const stationLabel = note.station_name ? `${note.station_name} (${note.erp_code})` : note.erp_code;
      const typeLabel = note.command_type === '1' ? 'Tanker Dispatched' : note.command_type === '2' ? 'Field Reason' : 'Rank Check';
      const detail = note.reason_text || note.action_status || typeLabel;
      const owner = `${note.tm || 'TM'} (${note.sender_role})`;
      const parsedTime = Date.parse(note.created_at);
      const timeStr = Number.isFinite(parsedTime) ? formatIstTimestamp(new Date(parsedTime)) : note.note_date;
      return `▸ *${stationLabel}* [${typeLabel}]: ${detail} — ${owner} (${timeStr})`;
    }),
  ];

  const rowsHtml = sliced
    .map((note) => {
      const stationLabel = note.station_name ? `${note.station_name} (${note.erp_code})` : note.erp_code;
      const typeBadge =
        note.command_type === '1'
          ? 'Tanker Dispatched'
          : note.command_type === '2'
            ? 'Field Reason'
            : 'Rank Check';
      const badgeColor = note.command_type === '1' ? '#047857' : '#b45309';
      const badgeBg = note.command_type === '1' ? '#ecfdf5' : '#fffbeb';
      const detail = note.reason_text || note.action_status || typeBadge;
      const owner = `${note.tm || 'TM'} (${note.sender_role})`;
      const parsedTime = Date.parse(note.created_at);
      const timeStr = Number.isFinite(parsedTime) ? formatIstTimestamp(new Date(parsedTime)) : note.note_date;
      return `
        <tr>
          <td style="padding:6px 8px;border:1px solid #e2e8f0;font-weight:bold">${escapeHtml(stationLabel)}</td>
          <td style="padding:6px 8px;border:1px solid #e2e8f0"><span style="display:inline-block;padding:2px 6px;border-radius:4px;background:${badgeBg};color:${badgeColor};font-size:11px;font-weight:bold">${escapeHtml(typeBadge)}</span></td>
          <td style="padding:6px 8px;border:1px solid #e2e8f0">${escapeHtml(detail)}</td>
          <td style="padding:6px 8px;border:1px solid #e2e8f0;font-size:11px;color:#475569">${escapeHtml(owner)} • ${escapeHtml(timeStr)}</td>
        </tr>
      `;
    })
    .join('');

  const html = `
    <h2 style="margin:24px 0 8px;font-size:13px;color:#0f172a;text-transform:uppercase;letter-spacing:0.5px">📝 Station Field Notes &amp; WhatsApp Replies (${sliced.length}${escapeHtml(dateSuffix)})</h2>
    <table style="width:100%;border-collapse:collapse;font-size:12px;margin-bottom:18px">
      <thead>
        <tr style="background:#0f172a;color:#ffffff;text-align:left">
          <th style="padding:8px;border:1px solid #cbd5e1">Station</th>
          <th style="padding:8px;border:1px solid #cbd5e1">Update Type</th>
          <th style="padding:8px;border:1px solid #cbd5e1">Field Reason / Action</th>
          <th style="padding:8px;border:1px solid #cbd5e1">Logged By &amp; Time</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
    </table>
  `;

  return {
    text: textLines.join('\n'),
    html,
    count: sliced.length,
  };
}
