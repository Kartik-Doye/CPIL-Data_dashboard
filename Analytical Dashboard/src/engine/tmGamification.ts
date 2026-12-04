import type {
  StationRecord,
  TMSummary,
  TmGamificationData,
  TmGamificationEntry,
  TmWeeklyTrophy,
} from '../types.js';
import { normalizeStateCode, VALID_INDIAN_STATES } from './analyticsViews.js';
import {
  isLoaderConfigured,
  query,
  queryLoader,
  withLoaderTransaction,
} from './db.js';
import { fmtQty } from './formatting.js';

export interface TmDailyHistoryPoint {
  date: string;
  tm: string;
  total_sale_qty: number;
  daily_target: number;
  efficiency_pct: number;
  mtd_pct?: number;
  digital_pct?: number;
  state?: string;
}

export interface ComputeTmGamificationInput {
  currentTms: TMSummary[];
  previousDayTms?: TMSummary[];
  dailyTmHistory?: TmDailyHistoryPoint[];
  allStations?: StationRecord[];
  asOfDate: string;
  previousDate?: string | null;
}

export interface TmRankSnapshotDeps {
  query: typeof query;
  queryLoader: typeof queryLoader;
  withLoaderTransaction: typeof withLoaderTransaction;
  isLoaderConfigured: typeof isLoaderConfigured;
}

const SNAPSHOTS_SETTINGS_KEY = 'tm_rank_snapshots';

function isExcludedTm(tm?: string | null): boolean {
  const clean = (tm || '').trim();
  return !clean || clean.toLowerCase() === 'no tm';
}

export function compareTmRank(
  a: Pick<TMSummary, 'tm' | 'efficiency_pct' | 'mtd_achievement_pct' | 'total_sale_qty'>,
  b: Pick<TMSummary, 'tm' | 'efficiency_pct' | 'mtd_achievement_pct' | 'total_sale_qty'>,
): number {
  return (
    (b.efficiency_pct ?? 0) - (a.efficiency_pct ?? 0) ||
    (b.mtd_achievement_pct ?? 0) - (a.mtd_achievement_pct ?? 0) ||
    (b.total_sale_qty ?? 0) - (a.total_sale_qty ?? 0) ||
    a.tm.localeCompare(b.tm)
  );
}

export function resolveTmPrimaryState(
  tmName: string,
  allStations?: StationRecord[],
  fallbackPrimaryState?: string,
): string {
  if (/elango/i.test(tmName)) {
    return 'TN';
  }

  const stateCounts = new Map<string, number>();
  for (const s of allStations || []) {
    if ((s.tm || '').trim().toLowerCase() !== tmName.trim().toLowerCase()) continue;
    const normalized = normalizeStateCode(s.state);
    if (VALID_INDIAN_STATES.has(normalized)) {
      stateCounts.set(normalized, (stateCounts.get(normalized) ?? 0) + 1);
    }
  }

  if (stateCounts.size > 0) {
    const sorted = [...stateCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return sorted[0][0];
  }

  if (fallbackPrimaryState) {
    const normalizedFallback = normalizeStateCode(fallbackPrimaryState);
    if (VALID_INDIAN_STATES.has(normalizedFallback)) {
      return normalizedFallback;
    }
  }

  return 'OTHER';
}

export function isFridayOrMonday(dateStr: string): { isAwardDay: boolean; dayName: string } {
  const normalized = (dateStr || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    return { isAwardDay: false, dayName: '' };
  }
  const dt = new Date(`${normalized}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) {
    return { isAwardDay: false, dayName: '' };
  }
  const dow = dt.getUTCDay();
  if (dow === 5) return { isAwardDay: true, dayName: 'Friday' };
  if (dow === 1) return { isAwardDay: true, dayName: 'Monday' };
  return { isAwardDay: false, dayName: '' };
}

function didMeetDailyTarget(point: {
  total_sale_qty: number;
  daily_target?: number;
  efficiency_pct?: number;
}): boolean {
  const tgt = point.daily_target ?? 0;
  if (tgt <= 0) return false;
  return (point.efficiency_pct ?? 0) >= 100 || point.total_sale_qty >= tgt;
}

function buildRankedMap(tms: TMSummary[]): Map<string, number> {
  const valid = tms.filter((t) => !isExcludedTm(t.tm));
  const sorted = [...valid].sort(compareTmRank);
  const map = new Map<string, number>();
  sorted.forEach((t, idx) => {
    map.set(t.tm.trim().toLowerCase(), idx + 1);
  });
  return map;
}

function computeDigitalPctForTm(tm: TMSummary, tmStations: StationRecord[]): number {
  if (typeof tm.digital_pct === 'number' && Number.isFinite(tm.digital_pct) && tm.digital_pct > 0) {
    return Number(tm.digital_pct.toFixed(1));
  }
  let totalColl = 0;
  let totalPaytm = 0;
  for (const s of tmStations) {
    totalColl += s.net_total_collection || s.collection || 0;
    totalPaytm += s.paytm || 0;
  }
  if (totalColl > 0) {
    return Number(((totalPaytm / totalColl) * 100).toFixed(1));
  }
  return Number((tm.digital_pct ?? 0).toFixed(1));
}

export function computeTmGamification(input: ComputeTmGamificationInput): TmGamificationData {
  const {
    currentTms,
    previousDayTms,
    dailyTmHistory = [],
    allStations = [],
    asOfDate,
    previousDate: explicitPreviousDate,
  } = input;

  const validCurrent = currentTms.filter((t) => !isExcludedTm(t.tm));
  const ranked = [...validCurrent].sort(compareTmRank);

  // Index stations by TM (case-insensitive)
  const stationsByTm = new Map<string, StationRecord[]>();
  for (const s of allStations) {
    const key = (s.tm || '').trim().toLowerCase();
    if (!key || key === 'no tm') continue;
    const list = stationsByTm.get(key) ?? [];
    list.push(s);
    stationsByTm.set(key, list);
  }

  // Index daily history by date -> tmKey -> point
  const historyByDate = new Map<string, Map<string, TmDailyHistoryPoint>>();
  for (const pt of dailyTmHistory) {
    const d = (pt.date || '').trim().slice(0, 10);
    if (!d || isExcludedTm(pt.tm)) continue;
    const tmKey = pt.tm.trim().toLowerCase();
    let byTm = historyByDate.get(d);
    if (!byTm) {
      byTm = new Map<string, TmDailyHistoryPoint>();
      historyByDate.set(d, byTm);
    }
    byTm.set(tmKey, { ...pt, date: d });
  }

  const priorHistoryDates = [...historyByDate.keys()]
    .filter((d) => d < asOfDate)
    .sort((a, b) => b.localeCompare(a));

  const resolvedPreviousDate =
    explicitPreviousDate && explicitPreviousDate < asOfDate
      ? explicitPreviousDate
      : priorHistoryDates[0] ?? null;

  // Build previous-day rank map
  let previousRankMap = new Map<string, number>();
  if (previousDayTms && previousDayTms.length > 0) {
    previousRankMap = buildRankedMap(previousDayTms);
  } else if (resolvedPreviousDate && historyByDate.has(resolvedPreviousDate)) {
    const prevPoints = [...historyByDate.get(resolvedPreviousDate)!.values()];
    const syntheticPrevTms: TMSummary[] = prevPoints.map((pt) => ({
      tm: pt.tm,
      coordinator: '',
      stations: 0,
      total_sale_qty: pt.total_sale_qty,
      total_collection: 0,
      avg_daily_sale: 0,
      zero_sale_count: 0,
      efficiency_pct: pt.efficiency_pct,
      daily_target: pt.daily_target,
      mtd_achievement_pct: pt.mtd_pct ?? pt.efficiency_pct,
      digital_pct: pt.digital_pct,
    }));
    previousRankMap = buildRankedMap(syntheticPrevTms);
  }

  const entries: TmGamificationEntry[] = ranked.map((tmRow, index) => {
    const rank = index + 1;
    const tmKey = tmRow.tm.trim().toLowerCase();
    const tmStations = stationsByTm.get(tmKey) ?? [];
    const primaryState = resolveTmPrimaryState(tmRow.tm, allStations, tmRow.primary_state);

    // Rank delta
    const prevRank = previousRankMap.has(tmKey) ? (previousRankMap.get(tmKey) ?? null) : null;
    const rankDelta = prevRank !== null ? prevRank - rank : null;
    const rankDeltaLabel =
      rankDelta === null
        ? 'NEW'
        : rankDelta > 0
          ? `▲${rankDelta}`
          : rankDelta < 0
            ? `▼${Math.abs(rankDelta)}`
            : '—';

    // Target streak
    const dailyTarget = tmRow.daily_target ?? 0;
    const todayMet = didMeetDailyTarget({
      total_sale_qty: tmRow.total_sale_qty,
      daily_target: dailyTarget,
      efficiency_pct: tmRow.efficiency_pct,
    });
    let streakDays = 0;
    if (todayMet) {
      streakDays = 1;
      for (const d of priorHistoryDates) {
        const pt = historyByDate.get(d)?.get(tmKey);
        if (!pt || !didMeetDailyTarget(pt)) {
          break;
        }
        streakDays += 1;
      }
    }
    const streakLabel = streakDays > 0 ? `🔥 ${streakDays}d` : '0d';

    // "1 Station Away" Next Rank Gap for rank > 1
    let nextRankTm: string | null = null;
    let nextRankGapLitres: number | null = null;
    let nextRankGapStations: number | null = null;
    let nextRankGapLabel: string | null = null;

    if (rank > 1) {
      const targetAbove = ranked[rank - 2];
      nextRankTm = targetAbove.tm;
      const myEff = tmRow.efficiency_pct ?? 0;
      const aboveEff = targetAbove.efficiency_pct ?? 0;

      if (dailyTarget > 0) {
        const targetSaleToMatch = (aboveEff / 100) * dailyTarget;
        const rawGap = targetSaleToMatch - tmRow.total_sale_qty;
        nextRankGapLitres = Math.max(1, Math.floor(rawGap) + 1);
      } else {
        nextRankGapLitres = Math.max(1, Math.floor((targetAbove.total_sale_qty ?? 0) - tmRow.total_sale_qty) + 1);
      }

      // Estimate stations needed from lagging station shortfalls
      const laggingShortfalls = tmStations
        .filter((s) => (s.daily_target || 0) > 0 && s.sale_qty < (s.daily_target || 0))
        .map((s) => (s.daily_target || 0) - s.sale_qty)
        .sort((a, b) => b - a);

      if (laggingShortfalls.length > 0) {
        let acc = 0;
        let count = 0;
        for (const sf of laggingShortfalls) {
          acc += sf;
          count += 1;
          if (acc >= nextRankGapLitres) break;
        }
        if (acc < nextRankGapLitres) {
          const avgStationTgt =
            dailyTarget > 0 && (tmRow.stations || tmStations.length) > 0
              ? dailyTarget / Math.max(1, tmRow.stations || tmStations.length)
              : 500;
          const remainingGap = nextRankGapLitres - acc;
          count += Math.ceil(remainingGap / Math.max(1, avgStationTgt));
        }
        nextRankGapStations = Math.max(1, count);
      } else {
        const avgStationTgt =
          dailyTarget > 0 && (tmRow.stations || tmStations.length) > 0
            ? dailyTarget / Math.max(1, tmRow.stations || tmStations.length)
            : 500;
        nextRankGapStations = Math.max(1, Math.ceil(nextRankGapLitres / Math.max(1, avgStationTgt)));
      }

      const gapStr = fmtQty(nextRankGapLitres);
      nextRankGapLabel =
        nextRankGapStations === 1
          ? `1 Station Away (+${gapStr} L to #${rank - 1} ${targetAbove.tm})`
          : `${nextRankGapStations} Stations Away (+${gapStr} L to #${rank - 1} ${targetAbove.tm})`;
    }

    const mtdPct = Number((tmRow.mtd_achievement_pct ?? tmRow.efficiency_pct ?? 0).toFixed(1));
    const digitalPct = computeDigitalPctForTm(tmRow, tmStations);

    return {
      tm: tmRow.tm,
      primaryState,
      rank,
      previousRank: prevRank,
      rankDelta,
      rankDeltaLabel,
      streakDays,
      streakLabel,
      nextRankTm,
      nextRankGapLitres,
      nextRankGapStations,
      nextRankGapLabel,
      mtdPct,
      digitalPct,
      totalSaleQty: Number(tmRow.total_sale_qty.toFixed(2)),
      dailyTarget: Number(dailyTarget.toFixed(2)),
    };
  });

  // Compute Friday / Monday Weekly Trophies
  const { isAwardDay, dayName } = isFridayOrMonday(asOfDate);
  const trophyPeriodLabel = isAwardDay
    ? `${dayName} Trophy Awards (${asOfDate})`
    : `Weekly Trophy Race (${asOfDate})`;

  const trophies: TmWeeklyTrophy[] = [];
  if (entries.length > 0) {
    // 1. TM of the Week: highest 7-day average efficiency (or current efficiency + MTD tiebreak)
    const recent7Dates = [asOfDate, ...priorHistoryDates.slice(0, 6)];
    const tmWeeklyScores = entries.map((entry) => {
      const tmKey = entry.tm.trim().toLowerCase();
      const tmRow = ranked.find((r) => r.tm.trim().toLowerCase() === tmKey);
      const effSamples: number[] = [];
      if (tmRow) effSamples.push(tmRow.efficiency_pct ?? 0);
      for (const d of recent7Dates) {
        if (d === asOfDate) continue;
        const pt = historyByDate.get(d)?.get(tmKey);
        if (pt && (pt.daily_target > 0 || pt.efficiency_pct > 0)) {
          effSamples.push(pt.efficiency_pct);
        }
      }
      const avgEff = effSamples.reduce((s, v) => s + v, 0) / Math.max(1, effSamples.length);
      return {
        entry,
        avgEff: Number(avgEff.toFixed(1)),
        sampleDays: effSamples.length,
      };
    });

    const tmOfWeek = [...tmWeeklyScores].sort(
      (a, b) =>
        b.avgEff - a.avgEff ||
        b.entry.mtdPct - a.entry.mtdPct ||
        b.entry.totalSaleQty - a.entry.totalSaleQty,
    )[0];

    trophies.push({
      award: 'TM of the Week',
      tm: tmOfWeek.entry.tm,
      state: tmOfWeek.entry.primaryState,
      metricLabel: `${tmOfWeek.sampleDays}d Avg Efficiency`,
      metricValue: `${tmOfWeek.avgEff}%`,
      summaryLine: `TM of the Week: ${tmOfWeek.entry.tm} (${tmOfWeek.entry.primaryState}) — ${tmOfWeek.avgEff}% target pace (${tmOfWeek.entry.streakLabel})`,
    });

    // 2. Turnaround TM: highest positive rankDelta, or biggest efficiency improvement vs prior day, or best 3m change / #1 fallback
    const turnaroundCandidates = entries.map((entry) => {
      const tmKey = entry.tm.trim().toLowerCase();
      const tmRow = ranked.find((r) => r.tm.trim().toLowerCase() === tmKey);
      const currentEff = tmRow?.efficiency_pct ?? 0;
      const prevPt = resolvedPreviousDate ? historyByDate.get(resolvedPreviousDate)?.get(tmKey) : undefined;
      const effGain =
        prevPt && (prevPt.daily_target > 0 || prevPt.efficiency_pct > 0)
          ? Number((currentEff - prevPt.efficiency_pct).toFixed(1))
          : 0;
      return {
        entry,
        rankDelta: entry.rankDelta ?? -999,
        effGain,
        threeM: tmRow?.three_month_change_pct ?? 0,
      };
    });

    const turnaround = [...turnaroundCandidates].sort(
      (a, b) =>
        b.rankDelta - a.rankDelta ||
        b.effGain - a.effGain ||
        b.threeM - a.threeM ||
        a.entry.rank - b.entry.rank,
    )[0];

    const turnaroundMetricVal =
      turnaround.rankDelta > 0
        ? `▲${turnaround.rankDelta} Ranks`
        : turnaround.effGain > 0
          ? `+${turnaround.effGain}% Eff`
          : `${turnaround.entry.rankDeltaLabel} (#${turnaround.entry.rank})`;

    trophies.push({
      award: 'Turnaround TM',
      tm: turnaround.entry.tm,
      state: turnaround.entry.primaryState,
      metricLabel: turnaround.rankDelta > 0 ? 'Rank Climb' : 'Momentum Shift',
      metricValue: turnaroundMetricVal,
      summaryLine: `Turnaround TM: ${turnaround.entry.tm} (${turnaround.entry.primaryState}) — ${turnaroundMetricVal} to #${turnaround.entry.rank}`,
    });

    // 3. Digital Champion: highest digital payment %
    const digitalChamp = [...entries].sort(
      (a, b) => b.digitalPct - a.digitalPct || b.totalSaleQty - a.totalSaleQty,
    )[0];

    trophies.push({
      award: 'Digital Champion',
      tm: digitalChamp.tm,
      state: digitalChamp.primaryState,
      metricLabel: 'Digital Collection Share',
      metricValue: `${digitalChamp.digitalPct}%`,
      summaryLine: `Digital Champion: ${digitalChamp.tm} (${digitalChamp.primaryState}) — ${digitalChamp.digitalPct}% Paytm/UPI digital`,
    });
  }

  return {
    asOfDate,
    previousDate: resolvedPreviousDate,
    entries,
    trophies,
    trophyPeriodLabel,
  };
}

export function formatTmTrophyLines(data?: TmGamificationData | null): string[] {
  if (!data || !data.trophies || data.trophies.length === 0) return [];
  if (!isFridayOrMonday(data.asOfDate).isAwardDay) return [];
  return data.trophies.map((t) => t.summaryLine);
}

export function mergeTmHistoryWithDerivedTargets(
  snapshotHistory: TmDailyHistoryPoint[],
  derivedPoints: TmDailyHistoryPoint[],
): TmDailyHistoryPoint[] {
  const mergedByKey = new Map<string, TmDailyHistoryPoint>();
  for (const pt of snapshotHistory) {
    const d = (pt.date || '').trim().slice(0, 10);
    if (!d || isExcludedTm(pt.tm)) continue;
    const key = `${d}|${pt.tm.trim().toLowerCase()}`;
    const existing = mergedByKey.get(key);
    if (!existing || (existing.daily_target <= 0 && pt.daily_target > 0)) {
      mergedByKey.set(key, { ...pt, date: d });
    }
  }

  for (const derived of derivedPoints) {
    const d = (derived.date || '').trim().slice(0, 10);
    if (!d || isExcludedTm(derived.tm)) continue;
    const key = `${d}|${derived.tm.trim().toLowerCase()}`;
    const existing = mergedByKey.get(key);
    if (!existing) {
      mergedByKey.set(key, { ...derived, date: d });
    } else if (existing.daily_target <= 0 && derived.daily_target > 0) {
      const saleQty = existing.total_sale_qty > 0 ? existing.total_sale_qty : derived.total_sale_qty;
      mergedByKey.set(key, {
        ...existing,
        date: d,
        state: existing.state || derived.state,
        total_sale_qty: Number(saleQty.toFixed(2)),
        daily_target: derived.daily_target,
        efficiency_pct: Number(((saleQty / derived.daily_target) * 100).toFixed(1)),
        digital_pct:
          typeof existing.digital_pct === 'number' && existing.digital_pct > 0
            ? existing.digital_pct
            : derived.digital_pct,
      });
    }
  }

  return [...mergedByKey.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function isPgUndefinedTableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { code?: unknown; message?: unknown };
  if (record.code === '42P01') return true;
  const msg = String(record.message || '');
  return /relation\s+"?(?:public\.)?tm_rank_snapshots"?\s+does not exist/i.test(msg);
}

const DEFAULT_SNAPSHOT_DEPS: TmRankSnapshotDeps = {
  query,
  queryLoader,
  withLoaderTransaction,
  isLoaderConfigured,
};

export async function persistTmRankSnapshots(
  asOfDate: string,
  entries: TmGamificationEntry[],
  deps: TmRankSnapshotDeps = DEFAULT_SNAPSHOT_DEPS,
): Promise<void> {
  if (!asOfDate || entries.length === 0 || !deps.isLoaderConfigured()) return;

  const upsertIntoSettings = async () => {
    const existingRows = await deps.query<{ value: unknown }>(
      'SELECT value FROM settings WHERE key = $1',
      [SNAPSHOTS_SETTINGS_KEY],
    ).catch(() => []);
    const existing =
      existingRows[0]?.value && typeof existingRows[0].value === 'object' && !Array.isArray(existingRows[0].value)
        ? (existingRows[0].value as Record<string, TmDailyHistoryPoint[]>)
        : {};
    const nextStore: Record<string, TmDailyHistoryPoint[]> = {
      ...existing,
      [asOfDate]: entries.map((e) => ({
        date: asOfDate,
        tm: e.tm,
        state: e.primaryState,
        total_sale_qty: e.totalSaleQty,
        daily_target: e.dailyTarget,
        efficiency_pct: e.dailyTarget > 0 ? Number(((e.totalSaleQty / e.dailyTarget) * 100).toFixed(1)) : 0,
        mtd_pct: e.mtdPct,
        digital_pct: e.digitalPct,
      })),
    };
    const sortedDates = Object.keys(nextStore).sort();
    while (sortedDates.length > 45) {
      const oldest = sortedDates.shift();
      if (oldest) delete nextStore[oldest];
    }
    await deps.queryLoader(
      `INSERT INTO settings (key, value)
       VALUES ($1, $2::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [SNAPSHOTS_SETTINGS_KEY, JSON.stringify(nextStore)],
    );
  };

  try {
    await deps.withLoaderTransaction(async (client) => {
      for (const e of entries) {
        const effPct = e.dailyTarget > 0 ? Number(((e.totalSaleQty / e.dailyTarget) * 100).toFixed(1)) : 0;
        await client.query(
          `INSERT INTO public.tm_rank_snapshots (
             snapshot_date, tm, state, rank, total_sale_qty, daily_target,
             efficiency_pct, mtd_pct, digital_pct, streak_days, created_at
           ) VALUES ($1::date, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
           ON CONFLICT (snapshot_date, tm) DO UPDATE SET
             state = EXCLUDED.state,
             rank = EXCLUDED.rank,
             total_sale_qty = EXCLUDED.total_sale_qty,
             daily_target = EXCLUDED.daily_target,
             efficiency_pct = EXCLUDED.efficiency_pct,
             mtd_pct = EXCLUDED.mtd_pct,
             digital_pct = EXCLUDED.digital_pct,
             streak_days = EXCLUDED.streak_days`,
          [
            asOfDate,
            e.tm,
            e.primaryState,
            e.rank,
            e.totalSaleQty,
            e.dailyTarget,
            effPct,
            e.mtdPct,
            e.digitalPct,
            e.streakDays,
          ],
        );
      }
    });
  } catch (err) {
    if (isPgUndefinedTableError(err)) {
      await upsertIntoSettings().catch(() => {});
      return;
    }
    // Non-fatal fallback
    await upsertIntoSettings().catch(() => {});
  }
}

export async function loadTmRankSnapshotsHistory(
  asOfDate: string,
  lookbackDays = 30,
  deps: Pick<TmRankSnapshotDeps, 'query'> = DEFAULT_SNAPSHOT_DEPS,
): Promise<TmDailyHistoryPoint[]> {
  if (!asOfDate) return [];

  const loadFromSettingsOrSaleTracker = async (): Promise<TmDailyHistoryPoint[]> => {
    try {
      const settingsRows = await deps.query<{ value: unknown }>(
        'SELECT value FROM settings WHERE key = $1',
        [SNAPSHOTS_SETTINGS_KEY],
      );
      const raw = settingsRows[0]?.value;
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const store = raw as Record<string, TmDailyHistoryPoint[]>;
        const cutoff = new Date(Date.parse(`${asOfDate}T00:00:00Z`) - lookbackDays * 86_400_000)
          .toISOString()
          .slice(0, 10);
        const points: TmDailyHistoryPoint[] = [];
        for (const [d, list] of Object.entries(store)) {
          if (d <= asOfDate && d >= cutoff && Array.isArray(list)) {
            for (const item of list) {
              points.push({ ...item, date: d });
            }
          }
        }
        if (points.length > 0) {
          return points.sort((a, b) => a.date.localeCompare(b.date));
        }
      }
    } catch {
      // ignore and fall back to sale_tracker
    }

    try {
      const trackerRows = await deps.query<{
        date: string;
        tm: string;
        state: string | null;
        total_sale_qty: number;
        total_collection: number;
        total_paytm: number;
      }>(
        `SELECT
           sale_date::text AS date,
           COALESCE(NULLIF(TRIM(tm), ''), 'No TM') AS tm,
           MAX(NULLIF(TRIM(state), '')) AS state,
           SUM(COALESCE(sale_qty, 0))::float AS total_sale_qty,
           SUM(COALESCE(net_total_collection, collection, 0))::float AS total_collection,
           SUM(COALESCE(paytm, 0))::float AS total_paytm
         FROM sale_tracker
         WHERE sale_date <= $1::date
           AND sale_date >= ($1::date - ($2::int * INTERVAL '1 day'))
         GROUP BY sale_date, COALESCE(NULLIF(TRIM(tm), ''), 'No TM')
         ORDER BY sale_date ASC`,
        [asOfDate, lookbackDays],
      );
      return trackerRows
        .filter((r) => !isExcludedTm(r.tm))
        .map((r) => {
          const totalColl = Number(r.total_collection) || 0;
          const paytm = Number(r.total_paytm) || 0;
          return {
            date: String(r.date).slice(0, 10),
            tm: r.tm,
            state: r.state || undefined,
            total_sale_qty: Number(r.total_sale_qty) || 0,
            daily_target: 0,
            efficiency_pct: 0,
            digital_pct: totalColl > 0 ? Number(((paytm / totalColl) * 100).toFixed(1)) : 0,
          };
        });
    } catch {
      return [];
    }
  };

  try {
    const rows = await deps.query<{
      snapshot_date: string;
      tm: string;
      state: string | null;
      total_sale_qty: number;
      daily_target: number;
      efficiency_pct: number;
      mtd_pct: number;
      digital_pct: number;
    }>(
      `SELECT
         snapshot_date::text AS snapshot_date,
         tm,
         state,
         total_sale_qty::float AS total_sale_qty,
         daily_target::float AS daily_target,
         efficiency_pct::float AS efficiency_pct,
         mtd_pct::float AS mtd_pct,
         digital_pct::float AS digital_pct
       FROM public.tm_rank_snapshots
       WHERE snapshot_date <= $1::date
         AND snapshot_date >= ($1::date - ($2::int * INTERVAL '1 day'))
       ORDER BY snapshot_date ASC, rank ASC`,
      [asOfDate, lookbackDays],
    );
    if (rows.length > 0) {
      return rows.map((r) => ({
        date: String(r.snapshot_date).slice(0, 10),
        tm: r.tm,
        state: r.state || undefined,
        total_sale_qty: Number(r.total_sale_qty) || 0,
        daily_target: Number(r.daily_target) || 0,
        efficiency_pct: Number(r.efficiency_pct) || 0,
        mtd_pct: Number(r.mtd_pct) || 0,
        digital_pct: Number(r.digital_pct) || 0,
      }));
    }
    return await loadFromSettingsOrSaleTracker();
  } catch (err) {
    if (isPgUndefinedTableError(err)) {
      return await loadFromSettingsOrSaleTracker();
    }
    return await loadFromSettingsOrSaleTracker();
  }
}
