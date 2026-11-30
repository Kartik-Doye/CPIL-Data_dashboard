import { query } from './db.js';
import { parseTankCapacityLitres } from './tanker.js';

export interface StationDailyPoint {
  date: string; // YYYY-MM-DD
  sale_qty: number;
  closing_dip_in_ltr: number;
}

export interface StationHistorySeries {
  erp_code: string;
  state: string;
  type: string;
  tm: string;
  tank_cap: string;
  installed_tank_ltr: number;
  points: StationDailyPoint[];
}

export interface CaptureRateBacktest {
  sample_count: number;
  anchors_tested: string[];
  sufficient_history: boolean;
  conservative_p25: number | null;
  median_p50: number | null;
  stretch_p75: number | null;
}

export interface TmZeroRecoveryMetric {
  median_recovery_days: number | null;
  episodes_count: number;
}

export interface HistoricalRecommendationSummary {
  anchor_date: string;
  history_days_count: number;
  capture_backtest: CaptureRateBacktest;
  station_best_7d_avg: Record<string, number>;
  tank_cohort_p90_best_7d_avg: Record<number, number>;
  tm_zero_recovery: Record<string, TmZeroRecoveryMetric>;
}

function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const idx = (sortedAsc.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo];
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (idx - lo);
}

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`);
  return new Date(ms + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

function diffDaysIso(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

function findClosestAvailableDate(sortedDates: string[], targetIso: string, maxToleranceDays = 3): string | null {
  let best: string | null = null;
  let bestAbs = Infinity;
  for (const d of sortedDates) {
    const abs = Math.abs(diffDaysIso(d, targetIso));
    if (abs <= maxToleranceDays && abs < bestAbs) {
      bestAbs = abs;
      best = d;
    }
  }
  return best;
}

function trailing7dAvgAt(pointsAsc: StationDailyPoint[], targetDate: string): { avg: number; count: number } {
  const minDate = shiftIsoDate(targetDate, -6);
  let sum = 0;
  let count = 0;
  for (const pt of pointsAsc) {
    if (pt.date < minDate) continue;
    if (pt.date > targetDate) break;
    sum += Math.max(0, Number(pt.sale_qty) || 0);
    count++;
  }
  return {
    avg: count > 0 ? sum / count : 0,
    count,
  };
}

/**
 * Pure, deterministic backtest & ceiling computation over 120-day station series:
 * 1. Measures real 30-day peer-gap capture rates (P25 conservative / P75 stretch) across T-60, T-45, T-30 anchors.
 * 2. Computes each station's highest observed 7-day rolling average and same-tank-capacity P90 ceiling.
 * 3. Measures each Territory Manager's median zero-sale recovery speed in calendar days.
 */
export function computeHistoricalRecommendationMetrics(
  seriesList: StationHistorySeries[],
  anchorDate: string,
): HistoricalRecommendationSummary {
  const dateSet = new Set<string>();
  const normalizedSeries: StationHistorySeries[] = seriesList.map((s) => {
    const pts = [...s.points]
      .filter((p) => p.date && p.date <= anchorDate)
      .sort((a, b) => a.date.localeCompare(b.date));
    for (const p of pts) dateSet.add(p.date);
    return {
      ...s,
      erp_code: String(s.erp_code || '').trim().toUpperCase(),
      state: String(s.state || 'NA').trim().toUpperCase(),
      type: String(s.type || 'LOCO').trim().toUpperCase(),
      tm: String(s.tm || 'No TM').trim() || 'No TM',
      points: pts,
    };
  });

  const sortedDates = [...dateSet].sort((a, b) => a.localeCompare(b));

  // 1. Observed best 7-day rolling average per station & per tank size P90
  const stationBest7d: Record<string, number> = {};
  const bestsByTank = new Map<number, number[]>();

  for (const stn of normalizedSeries) {
    const pts = stn.points;
    let max7d = 0;
    if (pts.length > 0) {
      for (let i = 0; i < pts.length; i++) {
        const endDate = pts[i].date;
        const { avg, count } = trailing7dAvgAt(pts, endDate);
        if (count >= Math.min(3, pts.length) && avg > max7d) {
          max7d = avg;
        }
      }
    }
    const roundedBest = Number(max7d.toFixed(1));
    stationBest7d[stn.erp_code] = roundedBest;
    if (roundedBest > 0) {
      const tank = stn.installed_tank_ltr || 10000;
      const arr = bestsByTank.get(tank) ?? [];
      arr.push(roundedBest);
      bestsByTank.set(tank, arr);
    }
  }

  const tankCohortP90: Record<number, number> = {};
  for (const [tank, vals] of bestsByTank.entries()) {
    vals.sort((a, b) => a - b);
    tankCohortP90[tank] = Number(percentile(vals, 0.9).toFixed(1));
  }

  // 2. Backtested 30-day peer-gap capture rates across T-60, T-45, T-30
  const anchorOffsets = [60, 45, 30];
  const anchorsTested: string[] = [];
  const captureRates: number[] = [];

  for (const offset of anchorOffsets) {
    const targetAnchor = shiftIsoDate(anchorDate, -offset);
    const actualAnchor = findClosestAvailableDate(sortedDates, targetAnchor, 3);
    if (!actualAnchor) continue;
    const targetAfter30 = shiftIsoDate(actualAnchor, 30);
    const actualAfter30 = findClosestAvailableDate(sortedDates, targetAfter30, 3);
    if (!actualAfter30 || actualAfter30 <= actualAnchor) continue;
    if (anchorsTested.includes(actualAnchor)) continue;
    anchorsTested.push(actualAnchor);

    // Evaluate 7d avg at actualAnchor and actualAfter30
    const evalRows: Array<{
      stn: StationHistorySeries;
      avgAtA: number;
      avgAtA30: number;
    }> = [];

    const byStateTypeTank = new Map<string, number[]>();
    const byStateTank = new Map<string, number[]>();
    const byState = new Map<string, number[]>();
    const netPeers: number[] = [];

    for (const stn of normalizedSeries) {
      const atA = trailing7dAvgAt(stn.points, actualAnchor);
      const atA30 = trailing7dAvgAt(stn.points, actualAfter30);
      if (atA.count === 0 || atA30.count === 0) continue;

      evalRows.push({ stn, avgAtA: atA.avg, avgAtA30: atA30.avg });
      if (atA.avg > 0) {
        const tank = stn.installed_tank_ltr || 10000;
        const k1 = `${stn.state}|${stn.type}|${tank}`;
        const k2 = `${stn.state}|${tank}`;
        if (!byStateTypeTank.has(k1)) byStateTypeTank.set(k1, []);
        if (!byStateTank.has(k2)) byStateTank.set(k2, []);
        if (!byState.has(stn.state)) byState.set(stn.state, []);
        byStateTypeTank.get(k1)!.push(atA.avg);
        byStateTank.get(k2)!.push(atA.avg);
        byState.get(stn.state)!.push(atA.avg);
        netPeers.push(atA.avg);
      }
    }

    for (const arr of byStateTypeTank.values()) arr.sort((a, b) => a - b);
    for (const arr of byStateTank.values()) arr.sort((a, b) => a - b);
    for (const arr of byState.values()) arr.sort((a, b) => a - b);
    netPeers.sort((a, b) => a - b);

    for (const row of evalRows) {
      const tank = row.stn.installed_tank_ltr || 10000;
      const k1 = `${row.stn.state}|${row.stn.type}|${tank}`;
      const k2 = `${row.stn.state}|${tank}`;
      let peers = byStateTypeTank.get(k1) || [];
      if (peers.length < 3) peers = byStateTank.get(k2) || [];
      if (peers.length < 3) peers = byState.get(row.stn.state) || [];
      if (peers.length === 0) peers = netPeers;
      if (peers.length === 0) continue;

      const peerP50 = percentile(peers, 0.5);
      const gapA = peerP50 - row.avgAtA;
      // Only score meaningful gaps (> 25 L/day) so rounding noise does not distort capture ratio
      if (gapA <= 25) continue;

      const closed = row.avgAtA30 - row.avgAtA;
      const rate = Math.max(0, Math.min(1, closed / gapA));
      captureRates.push(rate);
    }
  }

  captureRates.sort((a, b) => a - b);
  const sufficientHistory = captureRates.length >= 20;
  const captureBacktest: CaptureRateBacktest = {
    sample_count: captureRates.length,
    anchors_tested: anchorsTested,
    sufficient_history: sufficientHistory,
    conservative_p25: sufficientHistory ? Number(percentile(captureRates, 0.25).toFixed(4)) : null,
    median_p50: sufficientHistory ? Number(percentile(captureRates, 0.5).toFixed(4)) : null,
    stretch_p75: sufficientHistory ? Number(percentile(captureRates, 0.75).toFixed(4)) : null,
  };

  // 3. Territory Manager Zero-Sale Recovery Speed (median days from first 0-sale day to first >0 sale day)
  const episodesByTm = new Map<string, number[]>();
  for (const stn of normalizedSeries) {
    const pts = stn.points;
    let i = 0;
    while (i < pts.length) {
      if ((pts[i].sale_qty || 0) <= 0) {
        const startDate = pts[i].date;
        let j = i + 1;
        while (j < pts.length && (pts[j].sale_qty || 0) <= 0) {
          j++;
        }
        // Only completed recovery episodes (where station returned to sale_qty > 0) measure recovery speed
        if (j < pts.length && (pts[j].sale_qty || 0) > 0) {
          const daysToRecover = Math.max(1, diffDaysIso(startDate, pts[j].date));
          const list = episodesByTm.get(stn.tm) ?? [];
          list.push(daysToRecover);
          episodesByTm.set(stn.tm, list);
        }
        i = j + 1;
      } else {
        i++;
      }
    }
  }

  const tmZeroRecovery: Record<string, TmZeroRecoveryMetric> = {};
  for (const [tm, episodes] of episodesByTm.entries()) {
    episodes.sort((a, b) => a - b);
    tmZeroRecovery[tm] = {
      median_recovery_days: episodes.length > 0 ? Number(percentile(episodes, 0.5).toFixed(1)) : null,
      episodes_count: episodes.length,
    };
  }

  return {
    anchor_date: anchorDate,
    history_days_count: sortedDates.length,
    capture_backtest: captureBacktest,
    station_best_7d_avg: stationBest7d,
    tank_cohort_p90_best_7d_avg: tankCohortP90,
    tm_zero_recovery: tmZeroRecovery,
  };
}

let cachedHistoryMetricsKey = '';
let cachedHistoryMetricsValue: HistoricalRecommendationSummary | null = null;

/**
 * Loads the last 120 days of per-station sales & dips from PostgreSQL (`bot_reader` read-only)
 * in a single pass and caches the computed metrics per anchor date.
 */
export async function loadHistoricalRecommendationMetricsFromDb(
  anchorDate: string,
  stationMetaByErp?: Map<
    string,
    { state: string; tm: string; type: string; tank_cap: string; installed_tank_ltr: number }
  >,
): Promise<HistoricalRecommendationSummary | null> {
  const cacheKey = `${anchorDate}:${stationMetaByErp?.size || 0}`;
  if (cachedHistoryMetricsKey === cacheKey && cachedHistoryMetricsValue) {
    return cachedHistoryMetricsValue;
  }

  try {
    const rows = await query<{
      erp_code: string;
      state: string;
      type: string;
      tm: string;
      tank_cap: string;
      sale_date: string;
      sale_qty: number;
      closing_dip_in_ltr: number;
    }>(
      `
      SELECT
        UPPER(TRIM(erp_code)) AS erp_code,
        COALESCE(NULLIF(TRIM(state), ''), 'NA') AS state,
        COALESCE(NULLIF(TRIM(type), ''), 'LOCO') AS type,
        COALESCE(NULLIF(TRIM(tm), ''), 'No TM') AS tm,
        COALESCE(NULLIF(TRIM(tank_cap), ''), '10 KL') AS tank_cap,
        sale_date::text AS sale_date,
        COALESCE(sale_qty, 0)::float AS sale_qty,
        COALESCE(closing_dip_in_ltr, 0)::float AS closing_dip_in_ltr
      FROM sale_tracker
      WHERE sale_date <= $1::date
        AND sale_date >= ($1::date - INTERVAL '120 days')
      ORDER BY erp_code ASC, sale_date ASC
      `,
      [anchorDate],
    );

    if (!rows || rows.length === 0) return null;

    const byStation = new Map<string, StationHistorySeries>();
    for (const r of rows) {
      const code = String(r.erp_code || '').trim().toUpperCase();
      if (!code) continue;
      let entry = byStation.get(code);
      if (!entry) {
        const meta = stationMetaByErp?.get(code);
        const tankCapStr = meta?.tank_cap || r.tank_cap || '10 KL';
        const tankLtr = meta?.installed_tank_ltr || parseTankCapacityLitres(tankCapStr) || 10000;
        entry = {
          erp_code: code,
          state: meta?.state || r.state || 'NA',
          type: meta?.type || r.type || 'LOCO',
          tm: meta?.tm || r.tm || 'No TM',
          tank_cap: tankCapStr,
          installed_tank_ltr: tankLtr,
          points: [],
        };
        byStation.set(code, entry);
      }
      entry.points.push({
        date: r.sale_date.slice(0, 10),
        sale_qty: Number(r.sale_qty) || 0,
        closing_dip_in_ltr: Number(r.closing_dip_in_ltr) || 0,
      });
    }

    const computed = computeHistoricalRecommendationMetrics([...byStation.values()], anchorDate);
    cachedHistoryMetricsKey = cacheKey;
    cachedHistoryMetricsValue = computed;
    return computed;
  } catch (err) {
    console.warn('[AI EVIDENCE HISTORY] Could not load 120d history series:', err instanceof Error ? err.message : err);
    return null;
  }
}
