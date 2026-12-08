import type {
  ActionLedgerItem,
  ActionLedgerStatus,
  ActionLedgerSummary,
  StationRecord,
  TMSummary,
} from '../types.js';
import type { PersonaRecommendation } from './recommendationEvidence.js';
import { normalizeStateCode } from './analyticsViews.js';
import { PRODUCT_CONFIG } from './config.js';
import {
  isLoaderConfigured,
  query,
  queryLoader,
  withLoaderTransaction,
} from './db.js';
import { fmtCurrency, fmtQty } from './formatting.js';

export interface ActionLedgerStore {
  loadEntries(): Promise<ActionLedgerItem[]>;
  saveEntries(entries: ActionLedgerItem[]): Promise<void>;
}

export interface ReconcileActionLedgerInput {
  saleDate: string;
  p1Recommendations: PersonaRecommendation[];
  stationRows: StationRecord[];
  tmRows?: TMSummary[];
  previousLedgerEntries?: ActionLedgerItem[];
  store?: ActionLedgerStore;
  fallbackRsp?: number;
}

export interface ReconcileActionLedgerResult {
  entries: ActionLedgerItem[];
  bannerSummary: ActionLedgerSummary;
}

export interface PgActionLedgerDeps {
  query: typeof query;
  queryLoader: typeof queryLoader;
  withLoaderTransaction: typeof withLoaderTransaction;
  isLoaderConfigured: typeof isLoaderConfigured;
}

const SETTINGS_KEY = 'action_ledger_entries';
const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

function sanitizeKeySegment(raw: string): string {
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'UNKNOWN';
}

function cleanCoordinatorName(raw?: string | null): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed || /^(unassigned|n\/a|na|none|-)$/i.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function getWeekdayName(dateStr: string): string {
  const normalized = (dateStr || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    return 'Day 1';
  }
  const dt = new Date(`${normalized}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) {
    return 'Day 1';
  }
  return WEEKDAY_NAMES[dt.getUTCDay()];
}

function isPgUndefinedTableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { code?: unknown; message?: unknown };
  if (record.code === '42P01') return true;
  const msg = String(record.message || '');
  return /relation\s+"?(?:public\.)?action_ledger"?\s+does not exist/i.test(msg);
}

function roundMetric(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.round(val);
}

function isElangoName(raw?: string | null): boolean {
  return (raw || '').trim().toUpperCase() === 'ELANGO R';
}

function resolveStationRsp(station: StationRecord, fallbackRsp: number): number {
  if (station.effective_rsp > 0) return station.effective_rsp;
  if (station.new_rate > 0) return station.new_rate;
  if (station.erp_rate > 0) return station.erp_rate;
  return fallbackRsp;
}

function inferIssueKind(
  scopeType: string | null | undefined,
  decisionTitle: string,
  station?: StationRecord,
): 'zero_sale' | 'supply_chain' | 'tm_target' | 'general' {
  if (scopeType === 'Supply Chain' || /stockout|dry[\s-]*out|tank\s*cover|dip/i.test(decisionTitle)) {
    return 'supply_chain';
  }
  if (
    (station && station.sale_qty <= 0) ||
    /zero[\s-]*sale|no[\s-]*sale|dormant|inactive/i.test(decisionTitle)
  ) {
    return 'zero_sale';
  }
  if (scopeType === 'TM') {
    return 'tm_target';
  }
  return 'general';
}

export function formatRupeesCompactShort(rs: number): string {
  if (!Number.isFinite(rs)) return '₹0';
  const abs = Math.abs(rs);
  const sign = rs < 0 ? '-' : '';
  if (abs >= 10_000_000) {
    return `${sign}₹${(abs / 10_000_000).toFixed(2)}Cr`;
  }
  if (abs >= 100_000) {
    return `${sign}₹${(abs / 100_000).toFixed(1)}L`;
  }
  return fmtCurrency(rs);
}

export function formatActionCounterLabel(
  item: Pick<
    ActionLedgerItem,
    | 'status'
    | 'first_flagged_date'
    | 'last_seen_date'
    | 'closed_date'
    | 'ignored_days'
    | 'daily_impact_rs'
    | 'cumulative_loss_rs'
    | 'recovered_litres'
    | 'recovered_rs'
  >,
): string {
  if (item.status === 'CLOSED') {
    const closedOn = item.closed_date || item.last_seen_date;
    return `Closed (${closedOn}) — ${fmtQty(item.recovered_litres)} L (${formatRupeesCompactShort(item.recovered_rs)}) recovered`;
  }
  const weekday = getWeekdayName(item.first_flagged_date);
  if (item.ignored_days >= 2) {
    return `Ignored for ${item.ignored_days} days — ${formatRupeesCompactShort(item.cumulative_loss_rs)} lost since ${weekday}`;
  }
  return `Flagged ${weekday} — ${formatRupeesCompactShort(item.daily_impact_rs)}/day at risk`;
}

function stripEpisodeSuffix(actionKey: string): string {
  return actionKey.replace(/#\d{4}-\d{2}-\d{2}(?:#\d+)?$/, '');
}

function buildActionKey(rec: PersonaRecommendation): string {
  const scope = sanitizeKeySegment(rec.scope_type || 'STATION');
  if (rec.erp_code?.trim()) {
    return `P1:${scope}:${rec.erp_code.trim().toUpperCase()}`;
  }
  if (rec.scope_type === 'TM' || rec.tm?.trim() || isElangoName(rec.state)) {
    const tmKey = rec.tm?.trim() || (isElangoName(rec.state) ? 'Elango R' : rec.target_entity);
    return `P1:TM:${sanitizeKeySegment(tmKey)}`;
  }
  if (rec.scope_type === 'State' || rec.state?.trim()) {
    return `P1:STATE:${normalizeStateCode(rec.state || '')}`;
  }
  return `P1:${scope}:${sanitizeKeySegment(rec.id || rec.target_entity)}`;
}

function resolveAttribution(
  rec: PersonaRecommendation,
  station: StationRecord | undefined,
  tmByName: Map<string, TMSummary>,
): {
  tm: string | null;
  tmRow: TMSummary | undefined;
  coordinator: string | null;
  state: string | null;
  owner: string;
} {
  let tm = rec.tm?.trim() || station?.tm?.trim() || null;
  if (!tm && isElangoName(rec.state)) {
    tm = 'Elango R';
  }
  if (!tm && rec.scope_type === 'TM' && rec.target_entity?.trim()) {
    const directTm = tmByName.get(rec.target_entity.trim().toLowerCase());
    if (directTm) tm = directTm.tm;
  }

  const tmRow = tm ? tmByName.get(tm.trim().toLowerCase()) : undefined;
  const coordinator =
    cleanCoordinatorName(station?.coordinator) ??
    cleanCoordinatorName(tmRow?.coordinator) ??
    null;

  const rawStateInput = isElangoName(rec.state)
    ? 'Elango R'
    : rec.state?.trim() || station?.state?.trim() || tmRow?.primary_state?.trim() || '';
  const fallbackState = station?.state?.trim() || tmRow?.primary_state?.trim() || (isElangoName(tm) ? 'TN' : undefined);
  const state =
    rawStateInput || fallbackState
      ? normalizeStateCode(rawStateInput, fallbackState)
      : null;

  let owner: string;
  if (rec.scope_type === 'Supply Chain' && (tm || coordinator)) {
    const parts = [tm ? `TM ${tm}` : null, coordinator ? `Coord ${coordinator}` : null].filter(Boolean);
    owner = `Central Logistics Hub (${parts.join(' / ')})`;
  } else if (tm && coordinator) {
    owner = `TM ${tm} • Coord ${coordinator}`;
  } else if (tm) {
    owner = `TM ${tm}`;
  } else if (coordinator) {
    owner = `Coord ${coordinator}`;
  } else {
    owner = rec.owner?.trim() || 'Operations Desk';
  }

  return { tm, tmRow, coordinator, state, owner };
}

function computeDailyImpact(
  rec: PersonaRecommendation,
  station: StationRecord | undefined,
  tmRow: TMSummary | undefined,
  state: string | null,
  stationRows: StationRecord[],
  fallbackRsp: number,
): { litres: number; rs: number } {
  if (station) {
    const rsp = resolveStationRsp(station, fallbackRsp);
    if (station.sale_qty <= 0) {
      const litres = roundMetric(
        station.prior_active_burn_lpd ||
          station.rolling_7d_burn ||
          station.daily_target ||
          PRODUCT_CONFIG.analytics.defaultStationBenchmarkLitres,
      );
      return { litres, rs: roundMetric(litres * rsp) };
    }
    if (rec.scope_type === 'Supply Chain') {
      const litres = roundMetric(station.rolling_7d_burn || station.sale_qty);
      return { litres, rs: roundMetric(litres * rsp) };
    }
    const targetDeficit = Math.max(0, (station.daily_target || 0) - station.sale_qty);
    const burnDeficit =
      station.rolling_7d_burn && station.rolling_7d_burn > station.sale_qty
        ? station.rolling_7d_burn - station.sale_qty
        : 0;
    const litres = roundMetric(targetDeficit > 0 ? targetDeficit : burnDeficit || station.sale_qty);
    return { litres, rs: roundMetric(litres * rsp) };
  }

  if (tmRow) {
    const targetGap = Math.max(0, (tmRow.daily_target || 0) - tmRow.total_sale_qty);
    const tmKey = tmRow.tm.trim().toLowerCase();
    const tmStations = stationRows.filter((s) => (s.tm || '').trim().toLowerCase() === tmKey);
    const zeroAndGapLitres = tmStations.reduce((acc, s) => {
      if (s.sale_qty <= 0) {
        return acc + (s.prior_active_burn_lpd || s.rolling_7d_burn || s.daily_target || 0);
      }
      return acc + Math.max(0, (s.daily_target || 0) - s.sale_qty);
    }, 0);
    const litres = roundMetric(targetGap > 0 ? targetGap : zeroAndGapLitres);
    const avgRsp =
      tmRow.total_sale_qty > 0 && tmRow.total_collection > 0
        ? tmRow.total_collection / tmRow.total_sale_qty
        : fallbackRsp;
    return { litres, rs: roundMetric(litres * avgRsp) };
  }

  if (state) {
    const stateStations = stationRows.filter((s) => normalizeStateCode(s.state) === state);
    if (stateStations.length > 0) {
      let litres = 0;
      let rs = 0;
      for (const s of stateStations) {
        const rsp = resolveStationRsp(s, fallbackRsp);
        const l =
          s.sale_qty <= 0
            ? s.prior_active_burn_lpd || s.rolling_7d_burn || s.daily_target || 0
            : Math.max(0, (s.daily_target || 0) - s.sale_qty);
        litres += l;
        rs += l * rsp;
      }
      if (litres > 0) {
        return { litres: roundMetric(litres), rs: roundMetric(rs) };
      }
    }
  }

  const projLitres = (rec.what_happens_if_done?.conservative_litres_30d || 0) / 30;
  const projRs = (rec.what_happens_if_done?.conservative_rs_30d || 0) / 30;
  return {
    litres: roundMetric(Math.max(0, projLitres)),
    rs: roundMetric(Math.max(0, projRs)),
  };
}

function isPreviouslyFlaggedStillUnresolved(
  prev: ActionLedgerItem,
  station: StationRecord | undefined,
  tmRow: TMSummary | undefined,
): { unresolved: boolean; closedReason: string; recoveredLitres: number; recoveredRs: number; fallbackRsp?: number } {
  const metaKind =
    typeof prev.metadata?.issue_kind === 'string'
      ? prev.metadata.issue_kind
      : inferIssueKind(prev.scope_type, prev.decision_title, station);

  if (station) {
    const rsp = resolveStationRsp(station, PRODUCT_CONFIG.analytics.fallbackRetailPricePerLitre);
    if (metaKind === 'zero_sale' && station.sale_qty <= 0) {
      return { unresolved: true, closedReason: '', recoveredLitres: 0, recoveredRs: 0 };
    }
    if (metaKind === 'supply_chain') {
      const coverDays = station.smart_days_left ?? station.days_left;
      if (!Number.isFinite(coverDays) || coverDays <= 2.2) {
        return { unresolved: true, closedReason: '', recoveredLitres: 0, recoveredRs: 0 };
      }
      const recoveredLitres = roundMetric(Math.max(prev.daily_impact_litres, station.sale_qty));
      return {
        unresolved: false,
        closedReason: 'Tank cover restored',
        recoveredLitres,
        recoveredRs: roundMetric(recoveredLitres * rsp),
      };
    }
    if (metaKind === 'zero_sale' && station.sale_qty > 0) {
      const recoveredLitres = roundMetric(station.sale_qty);
      return {
        unresolved: false,
        closedReason: 'Station resumed sales',
        recoveredLitres,
        recoveredRs: roundMetric(recoveredLitres * rsp),
      };
    }
    const recoveredLitres = roundMetric(station.sale_qty > 0 ? station.sale_qty : prev.daily_impact_litres);
    return {
      unresolved: false,
      closedReason: 'Resolved in latest upload',
      recoveredLitres,
      recoveredRs: roundMetric(recoveredLitres * rsp),
    };
  }

  if (tmRow) {
    const target = tmRow.daily_target || 0;
    const metTarget = target > 0 && tmRow.total_sale_qty >= target;
    if ((metaKind === 'tm_target' || prev.scope_type === 'TM') && target > 0 && !metTarget) {
      return {
        unresolved: true,
        closedReason: '',
        recoveredLitres: 0,
        recoveredRs: 0,
      };
    }
    const recoveredLitres = roundMetric(prev.daily_impact_litres);
    const avgRsp =
      tmRow.total_sale_qty > 0 && tmRow.total_collection > 0
        ? tmRow.total_collection / tmRow.total_sale_qty
        : PRODUCT_CONFIG.analytics.fallbackRetailPricePerLitre;
    const recoveredRs =
      prev.daily_impact_rs > 0 ? roundMetric(prev.daily_impact_rs) : roundMetric(recoveredLitres * avgRsp);
    return {
      unresolved: false,
      closedReason: metTarget ? 'TM target gap closed' : 'Resolved in latest upload',
      recoveredLitres,
      recoveredRs,
    };
  }

  return {
    unresolved: false,
    closedReason: 'Resolved in latest upload',
    recoveredLitres: roundMetric(prev.daily_impact_litres),
    recoveredRs: roundMetric(prev.daily_impact_rs),
  };
}

export function buildAccountabilityBannerSummary(
  entries: ActionLedgerItem[],
  asOfDate?: string,
): ActionLedgerSummary {
  const normalizedEntries = entries.map((item) => ({
    ...item,
    counter_label: item.counter_label || formatActionCounterLabel(item),
  }));

  const resolvedAsOfDate =
    asOfDate ||
    normalizedEntries.reduce((max, e) => (e.last_seen_date > max ? e.last_seen_date : max), '') ||
    '';

  const openItems = normalizedEntries.filter((e) => e.status === 'OPEN');
  const closedForDate = normalizedEntries.filter(
    (e) => e.status === 'CLOSED' && (!asOfDate || !e.closed_date || e.closed_date === asOfDate),
  );

  const closedCount = closedForDate.length;
  const closedRecoveredLitres = roundMetric(
    closedForDate.reduce((sum, e) => sum + (Number(e.recovered_litres) || 0), 0),
  );
  const closedRecoveredRs = roundMetric(
    closedForDate.reduce((sum, e) => sum + (Number(e.recovered_rs) || 0), 0),
  );
  const ignoredCount = openItems.length;
  const day2PlusIgnoredCount = openItems.filter((e) => e.ignored_days >= 2).length;
  const dailyBledRs = roundMetric(
    openItems.reduce((sum, e) => sum + (Number(e.daily_impact_rs) || 0), 0),
  );
  const cumulativeLossRs = roundMetric(
    openItems.reduce((sum, e) => sum + (Number(e.cumulative_loss_rs) || 0), 0),
  );

  const sortedItems = [...normalizedEntries].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'OPEN' ? -1 : 1;
    if (a.status === 'OPEN') {
      if (b.ignored_days !== a.ignored_days) return b.ignored_days - a.ignored_days;
      return (b.cumulative_loss_rs || 0) - (a.cumulative_loss_rs || 0);
    }
    const dateCmp = (b.closed_date || '').localeCompare(a.closed_date || '');
    if (dateCmp !== 0) return dateCmp;
    return (b.recovered_rs || 0) - (a.recovered_rs || 0);
  });

  return {
    asOfDate: resolvedAsOfDate,
    closedCount,
    closedRecoveredLitres,
    closedRecoveredRs,
    ignoredCount,
    day2PlusIgnoredCount,
    dailyBledRs,
    cumulativeLossRs,
    items: sortedItems,
  };
}

export async function reconcileActionLedger(
  input: ReconcileActionLedgerInput,
): Promise<ReconcileActionLedgerResult> {
  const {
    saleDate,
    p1Recommendations,
    stationRows,
    tmRows = [],
    fallbackRsp = PRODUCT_CONFIG.analytics.fallbackRetailPricePerLitre,
  } = input;

  const previousEntries =
    input.previousLedgerEntries ?? (input.store ? await input.store.loadEntries() : []);

  const stationByErp = new Map<string, StationRecord>();
  for (const s of stationRows) {
    if (s.erp_code?.trim()) {
      stationByErp.set(s.erp_code.trim().toUpperCase(), s);
    }
  }

  const tmByName = new Map<string, TMSummary>();
  for (const t of tmRows) {
    if (t.tm?.trim()) {
      tmByName.set(t.tm.trim().toLowerCase(), t);
    }
  }

  const p1Only = p1Recommendations.filter((r) =>
    String(r.priority || '').trim().toUpperCase().startsWith('P1'),
  );

  interface NormalizedP1Candidate {
    actionKey: string;
    rec: PersonaRecommendation;
    station: StationRecord | undefined;
    tm: string | null;
    tmRow: TMSummary | undefined;
    coordinator: string | null;
    state: string | null;
    owner: string;
    dailyLitres: number;
    dailyRs: number;
    evidenceIds: string[];
    issueKind: 'zero_sale' | 'supply_chain' | 'tm_target' | 'general';
  }

  const todayP1Map = new Map<string, NormalizedP1Candidate>();
  for (const rec of p1Only) {
    const actionKey = buildActionKey(rec);
    const station = rec.erp_code?.trim()
      ? stationByErp.get(rec.erp_code.trim().toUpperCase())
      : undefined;
    const attribution = resolveAttribution(rec, station, tmByName);
    const impact = computeDailyImpact(
      rec,
      station,
      attribution.tmRow,
      attribution.state,
      stationRows,
      fallbackRsp,
    );
    const existing = todayP1Map.get(actionKey);
    if (existing) {
      const mergedEvidence = Array.from(
        new Set([...existing.evidenceIds, ...(rec.evidence_ids || [])]),
      );
      existing.evidenceIds = mergedEvidence;
      if (impact.rs > existing.dailyRs) {
        existing.dailyLitres = impact.litres;
        existing.dailyRs = impact.rs;
      }
      continue;
    }

    todayP1Map.set(actionKey, {
      actionKey,
      rec,
      station,
      tm: attribution.tm,
      tmRow: attribution.tmRow,
      coordinator: attribution.coordinator,
      state: attribution.state,
      owner: attribution.owner,
      dailyLitres: impact.litres,
      dailyRs: impact.rs,
      evidenceIds: Array.from(new Set(rec.evidence_ids || [])),
      issueKind: inferIssueKind(rec.scope_type, rec.decision_title, station),
    });
  }

  const openByBaseKey = new Map<string, ActionLedgerItem>();
  const usedKeys = new Set<string>();
  const closedBaseKeys = new Set<string>();
  for (const item of previousEntries) {
    usedKeys.add(item.action_key);
    const base = stripEpisodeSuffix(item.action_key);
    if (item.status === 'OPEN') {
      openByBaseKey.set(base, item);
    } else if (item.status === 'CLOSED') {
      closedBaseKeys.add(base);
    }
  }

  const matchedPrevKeys = new Set<string>();
  const reconciled: ActionLedgerItem[] = [];

  // 1. Active today P1 items
  for (const [baseKey, candidate] of todayP1Map.entries()) {
    const prev = openByBaseKey.get(baseKey);
    if (prev) {
      matchedPrevKeys.add(prev.action_key);
      const isSameOrReplay = saleDate <= prev.last_seen_date;
      const ignoredDays = isSameOrReplay ? prev.ignored_days : prev.ignored_days + 1;
      const cumulativeLossRs = isSameOrReplay
        ? prev.cumulative_loss_rs
        : roundMetric((Number(prev.cumulative_loss_rs) || 0) + candidate.dailyRs);
      const cumulativeLossLitres = isSameOrReplay
        ? prev.cumulative_loss_litres
        : roundMetric((Number(prev.cumulative_loss_litres) || 0) + candidate.dailyLitres);

      const updated: ActionLedgerItem = {
        ...prev,
        recommendation_id: candidate.rec.id,
        persona: candidate.rec.persona,
        priority: candidate.rec.priority,
        scope_type: candidate.rec.scope_type,
        target_entity: candidate.rec.target_entity,
        erp_code: candidate.rec.erp_code?.trim().toUpperCase() || prev.erp_code || null,
        state: candidate.state ?? prev.state ?? null,
        tm: candidate.tm ?? prev.tm ?? null,
        coordinator: candidate.coordinator ?? prev.coordinator ?? null,
        owner: candidate.owner,
        decision_title: candidate.rec.decision_title,
        action_plan: candidate.rec.action_plan,
        last_seen_date: isSameOrReplay ? prev.last_seen_date : saleDate,
        status: 'OPEN',
        ignored_days: ignoredDays,
        daily_impact_rs: candidate.dailyRs,
        daily_impact_litres: candidate.dailyLitres,
        cumulative_loss_rs: cumulativeLossRs,
        cumulative_loss_litres: cumulativeLossLitres,
        recovered_rs: 0,
        recovered_litres: 0,
        closed_date: null,
        closed_reason: null,
        evidence_ids: candidate.evidenceIds,
        metadata: {
          ...(prev.metadata || {}),
          issue_kind: candidate.issueKind,
        },
      };
      updated.counter_label = formatActionCounterLabel(updated);
      reconciled.push(updated);
      continue;
    }

    let episodeKey = baseKey;
    if (closedBaseKeys.has(baseKey) || usedKeys.has(baseKey)) {
      let candidateKey = `${baseKey}#${saleDate}`;
      let suffix = 2;
      while (usedKeys.has(candidateKey)) {
        candidateKey = `${baseKey}#${saleDate}#${suffix}`;
        suffix += 1;
      }
      episodeKey = candidateKey;
    }
    usedKeys.add(episodeKey);

    const fresh: ActionLedgerItem = {
      action_key: episodeKey,
      recommendation_id: candidate.rec.id,
      persona: candidate.rec.persona,
      priority: candidate.rec.priority,
      scope_type: candidate.rec.scope_type,
      target_entity: candidate.rec.target_entity,
      erp_code: candidate.rec.erp_code?.trim().toUpperCase() || null,
      state: candidate.state,
      tm: candidate.tm,
      coordinator: candidate.coordinator,
      owner: candidate.owner,
      decision_title: candidate.rec.decision_title,
      action_plan: candidate.rec.action_plan,
      first_flagged_date: saleDate,
      last_seen_date: saleDate,
      status: 'OPEN',
      ignored_days: 1,
      daily_impact_rs: candidate.dailyRs,
      daily_impact_litres: candidate.dailyLitres,
      cumulative_loss_rs: candidate.dailyRs,
      cumulative_loss_litres: candidate.dailyLitres,
      recovered_rs: 0,
      recovered_litres: 0,
      closed_date: null,
      closed_reason: null,
      evidence_ids: candidate.evidenceIds,
      metadata: {
        issue_kind: candidate.issueKind,
      },
    };
    fresh.counter_label = formatActionCounterLabel(fresh);
    reconciled.push(fresh);
  }

  // 2. Previous items absent from today's P1 list (plus immutable CLOSED history)
  for (const prev of previousEntries) {
    if (matchedPrevKeys.has(prev.action_key)) continue;

    if (prev.status === 'CLOSED' || saleDate <= prev.last_seen_date) {
      reconciled.push({
        ...prev,
        counter_label: formatActionCounterLabel(prev),
      });
      continue;
    }

    const station = prev.erp_code?.trim()
      ? stationByErp.get(prev.erp_code.trim().toUpperCase())
      : undefined;
    const tmRow = prev.tm?.trim()
      ? tmByName.get(prev.tm.trim().toLowerCase())
      : undefined;

    const resolution = isPreviouslyFlaggedStillUnresolved(prev, station, tmRow);
    if (resolution.unresolved) {
      const stillOpen: ActionLedgerItem = {
        ...prev,
        last_seen_date: saleDate,
        ignored_days: prev.ignored_days + 1,
        cumulative_loss_rs: roundMetric((Number(prev.cumulative_loss_rs) || 0) + (Number(prev.daily_impact_rs) || 0)),
        cumulative_loss_litres: roundMetric(
          (Number(prev.cumulative_loss_litres) || 0) + (Number(prev.daily_impact_litres) || 0),
        ),
      };
      stillOpen.counter_label = formatActionCounterLabel(stillOpen);
      reconciled.push(stillOpen);
      continue;
    }

    const closedItem: ActionLedgerItem = {
      ...prev,
      last_seen_date: saleDate,
      status: 'CLOSED',
      closed_date: saleDate,
      closed_reason: resolution.closedReason,
      recovered_litres: resolution.recoveredLitres,
      recovered_rs: resolution.recoveredRs,
    };
    closedItem.counter_label = formatActionCounterLabel(closedItem);
    reconciled.push(closedItem);
  }

  if (input.store) {
    await input.store.saveEntries(reconciled);
  }

  return {
    entries: reconciled,
    bannerSummary: buildAccountabilityBannerSummary(reconciled, saleDate),
  };
}

export function createInMemoryActionLedgerStore(
  initialEntries: ActionLedgerItem[] = [],
): ActionLedgerStore {
  let entries = initialEntries.map((e) => ({ ...e }));
  return {
    async loadEntries() {
      return entries.map((e) => ({ ...e }));
    },
    async saveEntries(nextEntries: ActionLedgerItem[]) {
      entries = nextEntries.map((e) => ({ ...e }));
    },
  };
}

interface PgLedgerRow {
  id: number;
  action_key: string;
  recommendation_id: string | null;
  persona: string | null;
  priority: string;
  scope_type: string | null;
  target_entity: string;
  erp_code: string | null;
  state: string | null;
  tm: string | null;
  coordinator: string | null;
  owner: string;
  decision_title: string;
  action_plan: string | null;
  first_flagged_date: string;
  last_seen_date: string;
  status: ActionLedgerStatus;
  ignored_days: number;
  daily_impact_rs: number | string;
  daily_impact_litres: number | string;
  cumulative_loss_rs: number | string;
  cumulative_loss_litres: number | string;
  recovered_rs: number | string;
  recovered_litres: number | string;
  closed_date: string | null;
  closed_reason: string | null;
  evidence_ids: unknown;
  metadata: unknown;
}

function mapPgRowToLedgerItem(row: PgLedgerRow): ActionLedgerItem {
  const item: ActionLedgerItem = {
    id: row.id,
    action_key: row.action_key,
    recommendation_id: row.recommendation_id,
    persona: row.persona,
    priority: row.priority || 'P1 - Immediate',
    scope_type: row.scope_type,
    target_entity: row.target_entity,
    erp_code: row.erp_code,
    state: row.state,
    tm: row.tm,
    coordinator: row.coordinator,
    owner: row.owner,
    decision_title: row.decision_title,
    action_plan: row.action_plan,
    first_flagged_date: String(row.first_flagged_date || '').slice(0, 10),
    last_seen_date: String(row.last_seen_date || '').slice(0, 10),
    status: row.status === 'CLOSED' ? 'CLOSED' : 'OPEN',
    ignored_days: Number(row.ignored_days) || 1,
    daily_impact_rs: Number(row.daily_impact_rs) || 0,
    daily_impact_litres: Number(row.daily_impact_litres) || 0,
    cumulative_loss_rs: Number(row.cumulative_loss_rs) || 0,
    cumulative_loss_litres: Number(row.cumulative_loss_litres) || 0,
    recovered_rs: Number(row.recovered_rs) || 0,
    recovered_litres: Number(row.recovered_litres) || 0,
    closed_date: row.closed_date ? String(row.closed_date).slice(0, 10) : null,
    closed_reason: row.closed_reason,
    evidence_ids: Array.isArray(row.evidence_ids)
      ? row.evidence_ids.map((id) => String(id))
      : [],
    metadata:
      row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
        ? (row.metadata as Record<string, unknown>)
        : {},
  };
  item.counter_label = formatActionCounterLabel(item);
  return item;
}

export function createPgActionLedgerStore(
  deps: PgActionLedgerDeps = {
    query,
    queryLoader,
    withLoaderTransaction,
    isLoaderConfigured,
  },
): ActionLedgerStore {
  async function hasActionLedgerTable(): Promise<boolean> {
    try {
      const rows = await deps.query<{ exists: boolean }>(
        `SELECT to_regclass('public.action_ledger') IS NOT NULL AS exists`,
      );
      return Boolean(rows[0]?.exists);
    } catch (err) {
      if (isPgUndefinedTableError(err)) return false;
      throw err;
    }
  }

  async function loadFromSettings(): Promise<ActionLedgerItem[]> {
    try {
      const rows = await deps.query<{ value: unknown }>(
        `SELECT value FROM settings WHERE key = $1`,
        [SETTINGS_KEY],
      );
      const raw = rows[0]?.value;
      if (!Array.isArray(raw)) return [];
      return (raw as ActionLedgerItem[]).map((item) => ({
        ...item,
        counter_label: formatActionCounterLabel(item),
      }));
    } catch (err) {
      if (isPgUndefinedTableError(err)) return [];
      throw err;
    }
  }

  async function saveToSettings(entries: ActionLedgerItem[]): Promise<void> {
    if (!deps.isLoaderConfigured()) return;
    await deps.queryLoader(
      `INSERT INTO settings (key, value)
       VALUES ($1, $2::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [SETTINGS_KEY, JSON.stringify(entries)],
    );
  }

  return {
    async loadEntries(): Promise<ActionLedgerItem[]> {
      const tableAvailable = await hasActionLedgerTable();
      if (!tableAvailable) {
        return loadFromSettings();
      }

      try {
        const rows = await deps.query<PgLedgerRow>(
          `SELECT
             id,
             action_key,
             recommendation_id,
             persona,
             priority,
             scope_type,
             target_entity,
             erp_code,
             state,
             tm,
             coordinator,
             owner,
             decision_title,
             action_plan,
             to_char(first_flagged_date, 'YYYY-MM-DD') AS first_flagged_date,
             to_char(last_seen_date, 'YYYY-MM-DD') AS last_seen_date,
             status,
             ignored_days,
             daily_impact_rs::float AS daily_impact_rs,
             daily_impact_litres::float AS daily_impact_litres,
             cumulative_loss_rs::float AS cumulative_loss_rs,
             cumulative_loss_litres::float AS cumulative_loss_litres,
             recovered_rs::float AS recovered_rs,
             recovered_litres::float AS recovered_litres,
             to_char(closed_date, 'YYYY-MM-DD') AS closed_date,
             closed_reason,
             evidence_ids,
             metadata
           FROM public.action_ledger
           ORDER BY status ASC, ignored_days DESC, cumulative_loss_rs DESC`,
        );
        return rows.map(mapPgRowToLedgerItem);
      } catch (err) {
        if (isPgUndefinedTableError(err)) {
          return loadFromSettings();
        }
        throw err;
      }
    },

    async saveEntries(entries: ActionLedgerItem[]): Promise<void> {
      if (!deps.isLoaderConfigured() || entries.length === 0) {
        return;
      }
      const tableAvailable = await hasActionLedgerTable();
      if (!tableAvailable) {
        await saveToSettings(entries);
        return;
      }

      try {
        await deps.withLoaderTransaction(async (client) => {
          for (const item of entries) {
            await client.query(
              `INSERT INTO public.action_ledger (
                 action_key, recommendation_id, persona, priority, scope_type, target_entity,
                 erp_code, state, tm, coordinator, owner, decision_title, action_plan,
                 first_flagged_date, last_seen_date, status, ignored_days,
                 daily_impact_rs, daily_impact_litres, cumulative_loss_rs, cumulative_loss_litres,
                 recovered_rs, recovered_litres, closed_date, closed_reason,
                 evidence_ids, metadata, updated_at
               ) VALUES (
                 $1, $2, $3, $4, $5, $6,
                 $7, $8, $9, $10, $11, $12, $13,
                 $14::date, $15::date, $16, $17,
                 $18, $19, $20, $21,
                 $22, $23, $24::date, $25,
                 $26::jsonb, $27::jsonb, NOW()
               )
               ON CONFLICT (action_key) DO UPDATE SET
                 recommendation_id = EXCLUDED.recommendation_id,
                 persona = EXCLUDED.persona,
                 priority = EXCLUDED.priority,
                 scope_type = EXCLUDED.scope_type,
                 target_entity = EXCLUDED.target_entity,
                 erp_code = EXCLUDED.erp_code,
                 state = EXCLUDED.state,
                 tm = EXCLUDED.tm,
                 coordinator = EXCLUDED.coordinator,
                 owner = EXCLUDED.owner,
                 decision_title = EXCLUDED.decision_title,
                 action_plan = EXCLUDED.action_plan,
                 first_flagged_date = EXCLUDED.first_flagged_date,
                 last_seen_date = EXCLUDED.last_seen_date,
                 status = EXCLUDED.status,
                 ignored_days = EXCLUDED.ignored_days,
                 daily_impact_rs = EXCLUDED.daily_impact_rs,
                 daily_impact_litres = EXCLUDED.daily_impact_litres,
                 cumulative_loss_rs = EXCLUDED.cumulative_loss_rs,
                 cumulative_loss_litres = EXCLUDED.cumulative_loss_litres,
                 recovered_rs = EXCLUDED.recovered_rs,
                 recovered_litres = EXCLUDED.recovered_litres,
                 closed_date = EXCLUDED.closed_date,
                 closed_reason = EXCLUDED.closed_reason,
                 evidence_ids = EXCLUDED.evidence_ids,
                 metadata = EXCLUDED.metadata,
                 updated_at = NOW()`,
              [
                item.action_key,
                item.recommendation_id ?? null,
                item.persona ?? null,
                item.priority || 'P1 - Immediate',
                item.scope_type ?? null,
                item.target_entity,
                item.erp_code ?? null,
                item.state ?? null,
                item.tm ?? null,
                item.coordinator ?? null,
                item.owner,
                item.decision_title,
                item.action_plan ?? null,
                item.first_flagged_date,
                item.last_seen_date,
                item.status,
                item.ignored_days,
                item.daily_impact_rs,
                item.daily_impact_litres,
                item.cumulative_loss_rs,
                item.cumulative_loss_litres,
                item.recovered_rs,
                item.recovered_litres,
                item.closed_date ?? null,
                item.closed_reason ?? null,
                JSON.stringify(item.evidence_ids || []),
                JSON.stringify(item.metadata || {}),
              ],
            );
          }
        });
      } catch (err) {
        if (isPgUndefinedTableError(err)) {
          await saveToSettings(entries);
          return;
        }
        throw err;
      }
    },
  };
}

export async function loadActionLedgerSummary(
  asOfDate?: string,
  store: ActionLedgerStore = createPgActionLedgerStore(),
): Promise<ActionLedgerSummary> {
  try {
    const entries = await store.loadEntries();
    return buildAccountabilityBannerSummary(entries, asOfDate);
  } catch {
    return {
      asOfDate: asOfDate || '',
      closedCount: 0,
      closedRecoveredLitres: 0,
      closedRecoveredRs: 0,
      ignoredCount: 0,
      day2PlusIgnoredCount: 0,
      dailyBledRs: 0,
      cumulativeLossRs: 0,
      items: [],
    };
  }
}
