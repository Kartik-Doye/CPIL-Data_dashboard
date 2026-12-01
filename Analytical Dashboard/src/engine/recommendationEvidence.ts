import { ExecutiveTelemetry, StationRecord, TMSummary, StateSummary } from '../types.js';
import { parseTankCapacityLitres } from './tanker.js';
import type {
  CaptureRateBacktest,
  HistoricalRecommendationSummary,
} from './recommendationHistory.js';

export type RecommendationPersona = 'cmd' | 'sales' | 'logistics' | 'analyst';

export interface EvidenceRecord {
  id: string;
  category:
    | 'Network'
    | 'State Potential'
    | 'TM Potential'
    | 'Station Potential'
    | 'Logistics & Tank'
    | 'Pricing & Leakage'
    | 'Forecast & Methodology';
  fact_or_projection: 'Fact' | 'Methodology';
  subject: string;
  erp_code?: string;
  state?: string;
  tm?: string;
  sample_size: string;
  metrics: Record<string, number>;
  proof_statement: string;
}

export interface ConfidenceBreakdown {
  score: number;
  level: 'High' | 'Medium' | 'Low';
  peers_count: number;
  history_days: number;
  backtest_mape_pct: number | null;
}

export interface StationPotentialItem {
  evidence_id: string;
  erp_code: string;
  alds_name: string;
  state: string;
  tm: string;
  type: string;
  tank_cap_label: string;
  installed_tank_ltr: number;
  closing_dip_ltr: number;
  available_ullage_ltr: number;
  current_sale_lpd: number;
  rolling_7d_lpd: number;
  daily_target_lpd: number;
  peer_cohort_label: string;
  peer_count: number;
  peer_median_lpd: number;
  peer_p75_lpd: number;
  own_best_7d_lpd: number;
  same_tank_peer_p90_lpd: number;
  observed_ceiling_lpd: number;
  achievable_lpd: number;
  upside_lpd: number;
  effective_rsp: number;
  upside_rs_per_day: number;
  projection_available: boolean;
  conservative_30d_litres: number | null;
  stretch_30d_litres: number | null;
  conservative_30d_rs: number | null;
  stretch_30d_rs: number | null;
  zero_sale_streak_days: number;
  estimated_lost_litres: number;
  estimated_lost_revenue_rs: number;
  driver:
    | 'Peer Benchmark Gap'
    | 'Observed Peak Recovery'
    | 'Zero-Sale Stockout Recovery'
    | 'Zero-Sale Technical/Ops Recovery'
    | 'Zero-Sale Structural/License';
  confidence: 'High' | 'Medium' | 'Low';
  confidence_breakdown: ConfidenceBreakdown;
}

export interface TMPotentialItem {
  evidence_id: string;
  tm: string;
  primary_state: string;
  coordinator: string;
  stations_count: number;
  zero_sale_count: number;
  under_peer_stations: number;
  current_sale_lpd: number;
  daily_target_lpd: number;
  achievement_pct: number;
  mtd_achievement_pct: number;
  projected_eom_pct: number;
  three_month_change_pct: number;
  median_zero_recovery_days: number | null;
  zero_recovery_episodes: number;
  chronic_lost_revenue_rs: number;
  verified_upside_lpd: number;
  recommended_new_target_lpd: number;
  can_raise_target: boolean;
  projection_available: boolean;
  conservative_30d_litres: number | null;
  stretch_30d_litres: number | null;
  conservative_30d_rs: number | null;
  stretch_30d_rs: number | null;
  top_station_codes: string[];
  headline_reason: string;
}

export interface StatePotentialItem {
  evidence_id: string;
  state: string;
  stations_count: number;
  active_stations: number;
  zero_sale_count: number;
  under_peer_stations: number;
  current_sale_lpd: number;
  daily_target_lpd: number;
  avg_sale_per_station: number;
  next_7d_forecast_lpd: number | null;
  forecast_vs_target_pct: number | null;
  nominal_rsp: number;
  effective_rsp: number;
  collection_gap_per_l: number;
  price_elasticity: number | null;
  chronic_lost_revenue_rs: number;
  verified_upside_lpd: number;
  projection_available: boolean;
  conservative_30d_litres: number | null;
  stretch_30d_litres: number | null;
  conservative_30d_rs: number | null;
  stretch_30d_rs: number | null;
  primary_driver: string;
}

export interface LogisticsOpportunityItem {
  evidence_id: string;
  erp_code: string;
  alds_name: string;
  state: string;
  tm: string;
  tank_cap_label: string;
  installed_tank_ltr: number;
  closing_dip_ltr: number;
  available_ullage_ltr: number;
  daily_burn_lpd: number;
  smart_days_left: number;
  expected_dryout_label: string;
  recommended_refill_ltr: number;
  protected_lpd: number;
  protected_rs_per_day: number;
  urgency: 'Critical (<1.1d)' | 'Urgent (<=2.2d)';
}

export interface ImpactProjection {
  label: 'Projection';
  projection_available: boolean;
  capture_evidence_id: string;
  timeline: string;
  conservative_litres_30d: number | null;
  stretch_litres_30d: number | null;
  conservative_rs_30d: number | null;
  stretch_rs_30d: number | null;
  projection_basis: string;
  narrative: string;
}

export interface LocalizedCardText {
  decision_title: string;
  action_plan: string;
  reason_why: string;
  explanation: string;
  proof_summary: string;
  projection_narrative: string;
  what_happens_if_ignored: string;
  standard_operating_practice?: string;
}

export interface PersonaRecommendation {
  id: string;
  persona: RecommendationPersona;
  claim_type: 'Fact + Projection' | 'Fact Only';
  priority: 'P1 - Immediate' | 'P2 - Weekly' | 'P3 - Monthly';
  scope_type: 'Network' | 'State' | 'TM' | 'Station' | 'Supply Chain' | 'Pricing';
  target_entity: string;
  erp_code?: string;
  state?: string;
  tm?: string;
  decision_title: string;
  action_plan: string;
  reason_why: string;
  explanation: string;
  proof_summary: string;
  standard_operating_practice?: string;
  evidence_ids: string[];
  what_happens_if_done: ImpactProjection;
  what_happens_if_ignored: string;
  hi?: LocalizedCardText;
  confidence: 'High' | 'Medium' | 'Low';
  confidence_score: number;
  confidence_breakdown: ConfidenceBreakdown;
  owner: string;
  verified_by_guard: boolean;
}

export interface MethodologySummary {
  capture_backtest: CaptureRateBacktest;
  ceiling_rule: string;
  confidence_formula: string;
  lost_sales_source: string;
}

export interface EvidencePack {
  date: string;
  generated_at: string;
  methodology: MethodologySummary;
  network_summary: {
    total_stations: number;
    active_stations: number;
    zero_sale_stations: number;
    current_daily_litres: number;
    current_daily_collection_rs: number;
    chronic_zero_lost_litres: number;
    chronic_zero_lost_revenue_rs: number;
    total_verified_daily_upside_lpd: number;
    projection_available: boolean;
    total_conservative_30d_litres: number | null;
    total_stretch_30d_litres: number | null;
    total_conservative_30d_rs: number | null;
    total_stretch_30d_rs: number | null;
    urgent_refill_stations_count: number;
    urgent_daily_revenue_at_risk_rs: number;
    scheme_daily_gap_rs: number;
    scheme_30d_gap_rs: number;
    forecast_mape_pct: number | null;
    history_days_analyzed: number;
  };
  board_memo_en: string;
  board_memo_hi: string;
  evidence_ledger: EvidenceRecord[];
  state_potentials: StatePotentialItem[];
  tm_potentials: TMPotentialItem[];
  station_potentials: StationPotentialItem[];
  logistics_opportunities: LogisticsOpportunityItem[];
  baseline_recommendations: PersonaRecommendation[];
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

function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('en-IN');
}

function sanitizeIdPart(raw: string): string {
  return (
    String(raw || 'NA')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 18) || 'NA'
  );
}

/**
 * Exact confidence formula from approved v2 specification:
 * score = 40 * min(1, peers/10) + 30 * min(1, history_days/90) + 30 * (1 - min(1, backtest_MAPE/25))
 * High >= 75, Medium 50-74, Low < 50
 */
export function computeEvidenceConfidence(
  peersCount: number,
  historyDays: number,
  backtestMapePct: number | null,
): ConfidenceBreakdown {
  const peerTerm = 40 * Math.min(1, Math.max(0, peersCount) / 10);
  const histTerm = 30 * Math.min(1, Math.max(0, historyDays) / 90);
  const effectiveMape = backtestMapePct !== null && Number.isFinite(backtestMapePct) ? backtestMapePct : 25;
  const mapeTerm = 30 * (1 - Math.min(1, Math.max(0, effectiveMape) / 25));
  const score = Math.round(peerTerm + histTerm + mapeTerm);
  const level: ConfidenceBreakdown['level'] = score >= 75 ? 'High' : score >= 50 ? 'Medium' : 'Low';
  return {
    score,
    level,
    peers_count: peersCount,
    history_days: historyDays,
    backtest_mape_pct: backtestMapePct,
  };
}

function classifyZeroSaleDriver(station: StationRecord): StationPotentialItem['driver'] {
  const rem = String(station.remark || '').toLowerCase();
  if (/licen|peso|legal|court|dispute|noc|closed permanently/i.test(rem) || (station.zero_sale_streak_days || 0) >= 15) {
    return 'Zero-Sale Structural/License';
  }
  if ((station.closing_dip_in_ltr || 0) < 350 || /stock|dry|tanker|lpg|shortage/i.test(rem)) {
    return 'Zero-Sale Stockout Recovery';
  }
  return 'Zero-Sale Technical/Ops Recovery';
}

export function buildRecommendationEvidencePack(
  telemetry: ExecutiveTelemetry,
  historySummary?: HistoricalRecommendationSummary | null,
): EvidencePack {
  const stations = telemetry.all_stations || [];
  const statesSummary: StateSummary[] = telemetry.states_summary || [];
  const tmSummary: TMSummary[] = telemetry.tm_summary || [];
  const evidenceLedger: EvidenceRecord[] = [];

  const historyDays =
    historySummary?.history_days_count ??
    telemetry.db_diagnostics?.distinct_days ??
    telemetry.history_30d?.length ??
    0;
  const mape = telemetry.forecast?.mape_ensemble ?? null;
  const backtestDays = telemetry.forecast?.backtest_days ?? 0;
  const next7dPred = Math.round(telemetry.forecast?.predicted_total_7d || 0);

  const captureBacktest: CaptureRateBacktest = historySummary?.capture_backtest ?? {
    sample_count: 0,
    anchors_tested: [],
    sufficient_history: false,
    conservative_p25: null,
    median_p50: null,
    stretch_p75: null,
  };

  const projectionAvailable =
    captureBacktest.sufficient_history &&
    captureBacktest.conservative_p25 !== null &&
    captureBacktest.stretch_p75 !== null;
  const consRate = captureBacktest.conservative_p25;
  const stretchRate = captureBacktest.stretch_p75;
  const consRatePct = consRate !== null ? Number((consRate * 100).toFixed(1)) : 0;
  const stretchRatePct = stretchRate !== null ? Number((stretchRate * 100).toFixed(1)) : 0;
  const medianRatePct = captureBacktest.median_p50 !== null ? Number((captureBacktest.median_p50 * 100).toFixed(1)) : 0;

  const defaultRsp =
    telemetry.effective_rsp > 0
      ? telemetry.effective_rsp
      : telemetry.average_rsp > 0
        ? telemetry.average_rsp
        : 77;

  // Build peer cohorts from active selling stations + fallback observed bests per tank size
  const byStateTypeTank = new Map<string, number[]>();
  const byStateTank = new Map<string, number[]>();
  const byState = new Map<string, number[]>();
  const fallbackBestByTank = new Map<number, number[]>();
  const networkActiveBurns: number[] = [];

  for (const s of stations) {
    const tankLtr = s.installed_tank_capacity_ltr || parseTankCapacityLitres(s.tank_cap) || 10000;
    const erpKey = String(s.erp_code || '').trim().toUpperCase();
    const observed7d =
      historySummary?.station_best_7d_avg?.[erpKey] ??
      Math.max(
        Number(s.rolling_7d_burn) || 0,
        Number(s.sale_qty) || 0,
        Number(s.starting_month_avg_daily) || 0,
        Number(s.latest_month_avg_daily) || 0,
        Number(s.three_month_avg_daily) || 0,
        Number(s.prior_active_burn_lpd) || 0,
      );
    if (observed7d > 0) {
      const tb = fallbackBestByTank.get(tankLtr) ?? [];
      tb.push(observed7d);
      fallbackBestByTank.set(tankLtr, tb);
    }

    const burn = s.rolling_7d_burn && s.rolling_7d_burn > 0 ? s.rolling_7d_burn : s.sale_qty;
    if (burn <= 0) continue;
    const st = String(s.state || 'NA').toUpperCase();
    const tp = String(s.type || 'LOCO').toUpperCase();

    const k1 = `${st}|${tp}|${tankLtr}`;
    const k2 = `${st}|${tankLtr}`;
    if (!byStateTypeTank.has(k1)) byStateTypeTank.set(k1, []);
    if (!byStateTank.has(k2)) byStateTank.set(k2, []);
    if (!byState.has(st)) byState.set(st, []);

    byStateTypeTank.get(k1)!.push(burn);
    byStateTank.get(k2)!.push(burn);
    byState.get(st)!.push(burn);
    networkActiveBurns.push(burn);
  }

  for (const arr of byStateTypeTank.values()) arr.sort((a, b) => a - b);
  for (const arr of byStateTank.values()) arr.sort((a, b) => a - b);
  for (const arr of byState.values()) arr.sort((a, b) => a - b);
  for (const arr of fallbackBestByTank.values()) arr.sort((a, b) => a - b);
  networkActiveBurns.sort((a, b) => a - b);

  // Emit Methodology Evidence Records first
  evidenceLedger.push({
    id: 'EV-METHOD-CAPTURE',
    category: 'Forecast & Methodology',
    fact_or_projection: 'Methodology',
    subject: 'Backtested 30-Day Peer-Gap Capture Rate Distribution',
    sample_size: `n = ${captureBacktest.sample_count} station-anchor observations across ${captureBacktest.anchors_tested.length} historical anchors (${captureBacktest.anchors_tested.join(', ') || 'insufficient'})`,
    metrics: {
      sample_count: captureBacktest.sample_count,
      min_required_samples: 20,
      anchors_count: captureBacktest.anchors_tested.length,
      conservative_capture_pct: consRatePct,
      median_capture_pct: medianRatePct,
      stretch_capture_pct: stretchRatePct,
      window_days: 30,
    },
    proof_statement: projectionAvailable
      ? `Across ${captureBacktest.sample_count} historical station-anchor gaps (${captureBacktest.anchors_tested.join(', ')}), stations closed ${consRatePct}% (P25 conservative), ${medianRatePct}% (P50 median), and ${stretchRatePct}% (P75 stretch) of their peer median gap within 30 days.`
      : `Historical capture sample count is ${captureBacktest.sample_count} (below minimum 20 required); 30-day projection ranges are suppressed rather than guessed.`,
  });

  const tank75P90 =
    historySummary?.tank_cohort_p90_best_7d_avg?.[7500] ??
    Number(percentile(fallbackBestByTank.get(7500) || [], 0.9).toFixed(1));
  const tank100P90 =
    historySummary?.tank_cohort_p90_best_7d_avg?.[10000] ??
    Number(percentile(fallbackBestByTank.get(10000) || [], 0.9).toFixed(1));
  const tank200P90 =
    historySummary?.tank_cohort_p90_best_7d_avg?.[20000] ??
    Number(percentile(fallbackBestByTank.get(20000) || [], 0.9).toFixed(1));

  evidenceLedger.push({
    id: 'EV-METHOD-CEILING',
    category: 'Forecast & Methodology',
    fact_or_projection: 'Methodology',
    subject: 'Observed 7-Day Throughput Ceiling by Installed Tank Capacity',
    sample_size: `${stations.length} stations across ${historyDays} database days`,
    metrics: {
      stations_count: stations.length,
      history_days: historyDays,
      ceiling_window_days: 7,
      tank_7_5kl_p90_lpd: tank75P90,
      tank_10kl_p90_lpd: tank100P90,
      tank_20kl_p90_lpd: tank200P90,
    },
    proof_statement:
      `Station ceiling equals max(station best observed 7-day average, same-tank-capacity peer P90 best 7-day average) bounded by physical tank volume: 7.5 KL P90 = ${fmtInt(tank75P90)} L/day, 10 KL P90 = ${fmtInt(tank100P90)} L/day, 20 KL P90 = ${fmtInt(tank200P90)} L/day.`,
  });

  const stationPotentials: StationPotentialItem[] = [];

  for (const s of stations) {
    const erpKey = String(s.erp_code || '').trim().toUpperCase();
    const tankLtr = s.installed_tank_capacity_ltr || parseTankCapacityLitres(s.tank_cap) || 10000;
    const closingDip = Math.max(0, Number(s.closing_dip_in_ltr) || 0);
    const ullage = Math.max(0, Math.round(tankLtr - closingDip));
    const st = String(s.state || 'NA').toUpperCase();
    const tp = String(s.type || 'LOCO').toUpperCase();
    const tankLabel = s.tank_cap || `${tankLtr / 1000} KL`;

    const k1 = `${st}|${tp}|${tankLtr}`;
    const k2 = `${st}|${tankLtr}`;
    let peerList = byStateTypeTank.get(k1) || [];
    let cohortLabel = `${st} • ${tp} • ${tankLabel}`;
    if (peerList.length < 3) {
      peerList = byStateTank.get(k2) || [];
      cohortLabel = `${st} • ${tankLabel}`;
    }
    if (peerList.length < 3) {
      peerList = byState.get(st) || [];
      cohortLabel = `${st} Active Peers`;
    }
    if (peerList.length === 0) {
      peerList = networkActiveBurns;
      cohortLabel = 'All-India Active Peers';
    }

    const peerMedian = Number(percentile(peerList, 0.5).toFixed(1));
    const peerP75 = Number(percentile(peerList, 0.75).toFixed(1));

    const currentSale = Math.max(0, Number(s.sale_qty) || 0);
    const rolling7d = Math.max(0, Number(s.rolling_7d_burn ?? s.sale_qty) || 0);
    const baselineLpd = currentSale === 0 ? 0 : rolling7d > 0 ? rolling7d : currentSale;
    const dailyTarget = Math.max(0, Number(s.daily_target) || 0);

    // Observed best 7d average from history (never inflated by unachieved target)
    const ownBest7d = Number(
      (
        historySummary?.station_best_7d_avg?.[erpKey] ??
        Math.max(
          rolling7d,
          currentSale,
          Number(s.starting_month_avg_daily) || 0,
          Number(s.latest_month_avg_daily) || 0,
          Number(s.three_month_avg_daily) || 0,
          Number(s.prior_active_burn_lpd) || 0,
        )
      ).toFixed(1),
    );

    const sameTankPeerP90 = Number(
      (
        historySummary?.tank_cohort_p90_best_7d_avg?.[tankLtr] ??
        percentile(fallbackBestByTank.get(tankLtr) || [], 0.9)
      ).toFixed(1),
    );

    // Observed ceiling: highest 7-day average actually achieved by this station or same-tank peers (P90), hard-capped by tank capacity
    const rawObservedMax = Math.max(ownBest7d, sameTankPeerP90);
    const observedCeiling = Number(Math.min(tankLtr, rawObservedMax).toFixed(1));

    const rsp =
      s.effective_rsp && s.effective_rsp > 0 ? s.effective_rsp : s.new_rate || s.erp_rate || defaultRsp;

    let driver: StationPotentialItem['driver'] = 'Peer Benchmark Gap';
    let achievableLpd = 0;
    let rawUpsideLpd = 0;

    if (currentSale === 0) {
      driver = classifyZeroSaleDriver(s);
      const priorBurn =
        s.prior_active_burn_lpd && s.prior_active_burn_lpd > 0
          ? s.prior_active_burn_lpd
          : ownBest7d > 0
            ? ownBest7d
            : peerMedian;
      achievableLpd = Number(Math.min(observedCeiling, Math.max(0, priorBurn)).toFixed(1));
      // Structural/License halts are not counted as active short-term recoverable daily upside
      rawUpsideLpd = driver === 'Zero-Sale Structural/License' ? 0 : achievableLpd;
    } else {
      const targetBenchmark = Math.max(peerMedian, ownBest7d);
      achievableLpd = Number(Math.min(observedCeiling, targetBenchmark).toFixed(1));
      rawUpsideLpd = Number(Math.max(0, achievableLpd - baselineLpd).toFixed(1));
      driver = ownBest7d > peerMedian && ownBest7d > baselineLpd ? 'Observed Peak Recovery' : 'Peer Benchmark Gap';
    }

    const upsideRsPerDay = Math.round(rawUpsideLpd * rsp);
    const cons30L =
      projectionAvailable && consRate !== null ? Math.round(rawUpsideLpd * 30 * consRate) : null;
    const stretch30L =
      projectionAvailable && stretchRate !== null ? Math.round(rawUpsideLpd * 30 * stretchRate) : null;
    const cons30Rs = cons30L !== null ? Math.round(cons30L * rsp) : null;
    const stretch30Rs = stretch30L !== null ? Math.round(stretch30L * rsp) : null;

    // Reuse existing chronic zero-sale lost litres & ₹ directly from StationRecord (G6)
    const streakDays = s.zero_sale_streak_days ?? (currentSale === 0 ? 1 : 0);
    const estLostLitres =
      currentSale === 0
        ? Math.round(s.estimated_lost_litres ?? streakDays * (s.prior_active_burn_lpd || achievableLpd))
        : 0;
    const estLostRevenueRs =
      currentSale === 0
        ? Math.round(s.estimated_lost_revenue_rs ?? estLostLitres * rsp)
        : 0;

    const conf = computeEvidenceConfidence(peerList.length, historyDays, mape);
    const evId = `EV-STN-${sanitizeIdPart(s.erp_code)}`;

    stationPotentials.push({
      evidence_id: evId,
      erp_code: s.erp_code,
      alds_name: s.alds_name,
      state: st,
      tm: s.tm || 'No TM',
      type: tp,
      tank_cap_label: tankLabel,
      installed_tank_ltr: tankLtr,
      closing_dip_ltr: Math.round(closingDip),
      available_ullage_ltr: ullage,
      current_sale_lpd: Number(currentSale.toFixed(1)),
      rolling_7d_lpd: Number(rolling7d.toFixed(1)),
      daily_target_lpd: Number(dailyTarget.toFixed(1)),
      peer_cohort_label: cohortLabel,
      peer_count: peerList.length,
      peer_median_lpd: peerMedian,
      peer_p75_lpd: peerP75,
      own_best_7d_lpd: ownBest7d,
      same_tank_peer_p90_lpd: sameTankPeerP90,
      observed_ceiling_lpd: observedCeiling,
      achievable_lpd: achievableLpd,
      upside_lpd: rawUpsideLpd,
      effective_rsp: Number(rsp.toFixed(2)),
      upside_rs_per_day: upsideRsPerDay,
      projection_available: projectionAvailable,
      conservative_30d_litres: cons30L,
      stretch_30d_litres: stretch30L,
      conservative_30d_rs: cons30Rs,
      stretch_30d_rs: stretch30Rs,
      zero_sale_streak_days: streakDays,
      estimated_lost_litres: estLostLitres,
      estimated_lost_revenue_rs: estLostRevenueRs,
      driver,
      confidence: conf.level,
      confidence_breakdown: conf,
    });
  }

  stationPotentials.sort((a, b) => b.upside_rs_per_day - a.upside_rs_per_day);

  for (const sp of stationPotentials.slice(0, 18)) {
    const metricsObj: Record<string, number> = {
      current_sale_lpd: sp.current_sale_lpd,
      rolling_7d_lpd: sp.rolling_7d_lpd,
      peer_count: sp.peer_count,
      peer_median_lpd: sp.peer_median_lpd,
      peer_p75_lpd: sp.peer_p75_lpd,
      own_best_7d_lpd: sp.own_best_7d_lpd,
      observed_ceiling_lpd: sp.observed_ceiling_lpd,
      installed_tank_ltr: sp.installed_tank_ltr,
      closing_dip_ltr: sp.closing_dip_ltr,
      available_ullage_ltr: sp.available_ullage_ltr,
      achievable_lpd: sp.achievable_lpd,
      upside_lpd: sp.upside_lpd,
      effective_rsp: sp.effective_rsp,
      upside_rs_per_day: sp.upside_rs_per_day,
      zero_sale_streak_days: sp.zero_sale_streak_days,
      estimated_lost_litres: sp.estimated_lost_litres,
      estimated_lost_revenue_rs: sp.estimated_lost_revenue_rs,
      confidence_score: sp.confidence_breakdown.score,
    };
    if (sp.conservative_30d_litres !== null) metricsObj.conservative_30d_litres = sp.conservative_30d_litres;
    if (sp.stretch_30d_litres !== null) metricsObj.stretch_30d_litres = sp.stretch_30d_litres;
    if (sp.conservative_30d_rs !== null) metricsObj.conservative_30d_rs = sp.conservative_30d_rs;
    if (sp.stretch_30d_rs !== null) metricsObj.stretch_30d_rs = sp.stretch_30d_rs;

    const projClause = sp.projection_available
      ? `30-day projection (${consRatePct}%–${stretchRatePct}% measured capture): ${fmtInt(sp.conservative_30d_litres!)}–${fmtInt(sp.stretch_30d_litres!)} L (₹${fmtInt(sp.conservative_30d_rs!)}–₹${fmtInt(sp.stretch_30d_rs!)}).`
      : `30-day projection range suppressed (capture sample n=${captureBacktest.sample_count} < 20).`;

    evidenceLedger.push({
      id: sp.evidence_id,
      category: 'Station Potential',
      fact_or_projection: 'Fact',
      subject: `${sp.erp_code} — ${sp.alds_name} (${sp.state}, TM: ${sp.tm})`,
      erp_code: sp.erp_code,
      state: sp.state,
      tm: sp.tm,
      sample_size: `n = ${sp.peer_count} peers in ${sp.peer_cohort_label}; ${historyDays} history days`,
      metrics: metricsObj,
      proof_statement:
        sp.current_sale_lpd === 0
          ? `Station ${sp.erp_code} (${sp.alds_name}, ${sp.state}) recorded 0 L for ${sp.zero_sale_streak_days} day(s) (cumulative lost: ${fmtInt(sp.estimated_lost_litres)} L / ₹${fmtInt(sp.estimated_lost_revenue_rs)}; dip ${fmtInt(sp.closing_dip_ltr)} L in ${sp.tank_cap_label} tank). Observed achievable rate is ${fmtInt(sp.achievable_lpd)} L/day (ceiling ${fmtInt(sp.observed_ceiling_lpd)} L/day). ${projClause}`
          : `Station ${sp.erp_code} (${sp.alds_name}, ${sp.state}) sold ${fmtInt(sp.current_sale_lpd)} L (7d avg ${fmtInt(sp.rolling_7d_lpd)} L/day) vs peer median ${fmtInt(sp.peer_median_lpd)} L/day (n=${sp.peer_count} in ${sp.peer_cohort_label}) and own best 7d avg ${fmtInt(sp.own_best_7d_lpd)} L/day. Observed ceiling is ${fmtInt(sp.observed_ceiling_lpd)} L/day; gap is +${fmtInt(sp.upside_lpd)} L/day (₹${fmtInt(sp.upside_rs_per_day)}/day at ₹${sp.effective_rsp.toFixed(2)}/L). ${projClause}`,
    });
  }

  // Logistics & Tank Dry-Out Prevention Opportunities (purely measured burn & dip, no guessed loss-day multipliers)
  const logisticsOpportunities: LogisticsOpportunityItem[] = [];
  for (const s of stations) {
    const burn = s.rolling_7d_burn && s.rolling_7d_burn > 0 ? s.rolling_7d_burn : s.sale_qty;
    const smartDays = s.smart_days_left ?? s.days_left ?? 99;
    const rawDays = s.days_left ?? 99;
    const minDays = Math.min(smartDays, rawDays);
    if (burn <= 150 || minDays > 2.2) continue;

    const tankLtr = s.installed_tank_capacity_ltr || parseTankCapacityLitres(s.tank_cap) || 10000;
    const dip = Math.max(0, Math.round(s.closing_dip_in_ltr || 0));
    const ullage = Math.max(0, tankLtr - dip);
    const coverTargetLtr = Math.max(0, Math.round(burn * 3 - dip));
    const recommendedRefill = Math.min(ullage, Math.max(coverTargetLtr, Math.min(ullage, Math.round(burn * 2))));
    if (recommendedRefill < 500) continue;

    const rsp = s.effective_rsp && s.effective_rsp > 0 ? s.effective_rsp : defaultRsp;
    const protectedRsDay = Math.round(burn * rsp);
    const evId = `EV-LOG-${sanitizeIdPart(s.erp_code)}`;

    logisticsOpportunities.push({
      evidence_id: evId,
      erp_code: s.erp_code,
      alds_name: s.alds_name,
      state: String(s.state || 'NA').toUpperCase(),
      tm: s.tm || 'No TM',
      tank_cap_label: s.tank_cap || `${tankLtr / 1000} KL`,
      installed_tank_ltr: tankLtr,
      closing_dip_ltr: dip,
      available_ullage_ltr: ullage,
      daily_burn_lpd: Number(burn.toFixed(1)),
      smart_days_left: Number(minDays.toFixed(1)),
      expected_dryout_label: s.expected_dryout_label || `${minDays.toFixed(1)} days cover`,
      recommended_refill_ltr: recommendedRefill,
      protected_lpd: Number(burn.toFixed(1)),
      protected_rs_per_day: protectedRsDay,
      urgency: minDays <= 1.1 ? 'Critical (<1.1d)' : 'Urgent (<=2.2d)',
    });
  }
  logisticsOpportunities.sort(
    (a, b) => a.smart_days_left - b.smart_days_left || b.protected_rs_per_day - a.protected_rs_per_day,
  );

  for (const lo of logisticsOpportunities.slice(0, 12)) {
    evidenceLedger.push({
      id: lo.evidence_id,
      category: 'Logistics & Tank',
      fact_or_projection: 'Fact',
      subject: `Refill ${lo.erp_code} — ${lo.alds_name} (${lo.state})`,
      erp_code: lo.erp_code,
      state: lo.state,
      tm: lo.tm,
      sample_size: `7-day active burn + ${lo.tank_cap_label} (${fmtInt(lo.installed_tank_ltr)} L) closing dip`,
      metrics: {
        installed_tank_ltr: lo.installed_tank_ltr,
        closing_dip_ltr: lo.closing_dip_ltr,
        available_ullage_ltr: lo.available_ullage_ltr,
        daily_burn_lpd: lo.daily_burn_lpd,
        smart_days_left: lo.smart_days_left,
        recommended_refill_ltr: lo.recommended_refill_ltr,
        protected_rs_per_day: lo.protected_rs_per_day,
      },
      proof_statement:
        `Station ${lo.erp_code} (${lo.alds_name}, ${lo.state}) holds ${fmtInt(lo.closing_dip_ltr)} L dip in its ${lo.tank_cap_label} (${fmtInt(lo.installed_tank_ltr)} L) tank against ${fmtInt(lo.daily_burn_lpd)} L/day burn (${lo.smart_days_left} days left; dry-out: ${lo.expected_dryout_label}). Available ullage is ${fmtInt(lo.available_ullage_ltr)} L; refill of ${fmtInt(lo.recommended_refill_ltr)} L protects ₹${fmtInt(lo.protected_rs_per_day)}/day active sales.`,
    });
  }

  // Territory Manager (TM) Potential + Zero-Sale Recovery Speed (G7)
  const stationPotByTm = new Map<string, StationPotentialItem[]>();
  for (const sp of stationPotentials) {
    const key = sp.tm || 'No TM';
    if (!stationPotByTm.has(key)) stationPotByTm.set(key, []);
    stationPotByTm.get(key)!.push(sp);
  }

  const tmPotentials: TMPotentialItem[] = [];
  for (const tmRow of tmSummary) {
    if (!tmRow.tm || tmRow.tm === 'No TM') continue;
    const tmStations = stationPotByTm.get(tmRow.tm) || [];
    const underPeer = tmStations.filter((x) => x.upside_lpd > 0 && x.current_sale_lpd > 0);
    const verifiedUpsideLpd = Number(tmStations.reduce((s, x) => s + x.upside_lpd, 0).toFixed(1));
    const chronicLostRs = tmStations.reduce((s, x) => s + x.estimated_lost_revenue_rs, 0);

    const cons30L = projectionAvailable
      ? tmStations.reduce((s, x) => s + (x.conservative_30d_litres || 0), 0)
      : null;
    const stretch30L = projectionAvailable
      ? tmStations.reduce((s, x) => s + (x.stretch_30d_litres || 0), 0)
      : null;
    const cons30Rs = projectionAvailable
      ? tmStations.reduce((s, x) => s + (x.conservative_30d_rs || 0), 0)
      : null;
    const stretch30Rs = projectionAvailable
      ? tmStations.reduce((s, x) => s + (x.stretch_30d_rs || 0), 0)
      : null;

    const dailyTarget = Number(tmRow.daily_target) || 0;
    const achPct = Number(tmRow.efficiency_pct) || 0;
    const canRaiseTarget = achPct >= 100 && verifiedUpsideLpd >= 200;
    // Target benchmark uses measured median capture (or conservative P25 if available, else current + 0 if no backtest, or peer gap directly)
    const targetCaptureFraction =
      captureBacktest.median_p50 !== null ? captureBacktest.median_p50 : 0.5;
    const recommendedNewTarget = canRaiseTarget
      ? Math.round(Math.max(dailyTarget, tmRow.total_sale_qty) + verifiedUpsideLpd * targetCaptureFraction)
      : Math.round(Math.max(dailyTarget, tmRow.total_sale_qty));

    const recStats = historySummary?.tm_zero_recovery?.[tmRow.tm];
    const medianRecoveryDays = recStats?.median_recovery_days ?? null;
    const recoveryEpisodes = recStats?.episodes_count ?? 0;

    const topCodes = tmStations
      .filter((x) => x.upside_lpd > 0)
      .sort((a, b) => b.upside_lpd - a.upside_lpd)
      .slice(0, 3)
      .map((x) => x.erp_code);

    const recoveryText =
      medianRecoveryDays !== null
        ? `historical zero-sale recovery median ${medianRecoveryDays}d (${recoveryEpisodes} episodes)`
        : `0 completed zero-sale recovery episodes in window`;

    const headlineReason = canRaiseTarget
      ? `At ${achPct.toFixed(1)}% of ${fmtInt(dailyTarget)} L/day target, with ${underPeer.length} stations trailing peer median (+${fmtInt(verifiedUpsideLpd)} L/day gap; ${recoveryText}).`
      : `At ${achPct.toFixed(1)}% of ${fmtInt(dailyTarget)} L/day target (${tmRow.zero_sale_count} zero-sale, ${underPeer.length} below-peer stations; +${fmtInt(verifiedUpsideLpd)} L/day gap; ${recoveryText}).`;

    const evId = `EV-TM-${sanitizeIdPart(tmRow.tm)}`;
    // Determine primary state of TM from stations under them
    const stateCounts = new Map<string, number>();
    for (const stn of tmStations) {
      if (stn.state && stn.state !== 'OTHER') {
        stateCounts.set(stn.state, (stateCounts.get(stn.state) || 0) + 1);
      }
    }
    let primaryState = 'TN';
    let maxStnCount = 0;
    for (const [stName, cnt] of stateCounts.entries()) {
      if (cnt > maxStnCount) {
        maxStnCount = cnt;
        primaryState = stName;
      }
    }
    if (/elango/i.test(tmRow.tm)) {
      primaryState = 'TN';
    }

    tmPotentials.push({
      evidence_id: evId,
      tm: tmRow.tm,
      primary_state: primaryState,
      coordinator: tmRow.coordinator || 'Unassigned',
      stations_count: tmRow.stations,
      zero_sale_count: tmRow.zero_sale_count,
      under_peer_stations: underPeer.length,
      current_sale_lpd: Number(tmRow.total_sale_qty.toFixed(1)),
      daily_target_lpd: Number(dailyTarget.toFixed(1)),
      achievement_pct: achPct,
      mtd_achievement_pct: Number(tmRow.mtd_achievement_pct ?? achPct),
      projected_eom_pct: Number(tmRow.projected_eom_achievement_pct ?? achPct),
      three_month_change_pct: Number(tmRow.three_month_change_pct ?? 0),
      median_zero_recovery_days: medianRecoveryDays,
      zero_recovery_episodes: recoveryEpisodes,
      chronic_lost_revenue_rs: chronicLostRs,
      verified_upside_lpd: verifiedUpsideLpd,
      recommended_new_target_lpd: recommendedNewTarget,
      can_raise_target: canRaiseTarget,
      projection_available: projectionAvailable,
      conservative_30d_litres: cons30L,
      stretch_30d_litres: stretch30L,
      conservative_30d_rs: cons30Rs,
      stretch_30d_rs: stretch30Rs,
      top_station_codes: topCodes,
      headline_reason: headlineReason,
    });
  }
  tmPotentials.sort((a, b) => b.verified_upside_lpd - a.verified_upside_lpd);

  for (const tp of tmPotentials.slice(0, 12)) {
    const metricsObj: Record<string, number> = {
      stations_count: tp.stations_count,
      zero_sale_count: tp.zero_sale_count,
      under_peer_stations: tp.under_peer_stations,
      current_sale_lpd: tp.current_sale_lpd,
      daily_target_lpd: tp.daily_target_lpd,
      achievement_pct: tp.achievement_pct,
      mtd_achievement_pct: tp.mtd_achievement_pct,
      projected_eom_pct: tp.projected_eom_pct,
      three_month_change_pct: tp.three_month_change_pct,
      zero_recovery_episodes: tp.zero_recovery_episodes,
      chronic_lost_revenue_rs: tp.chronic_lost_revenue_rs,
      verified_upside_lpd: tp.verified_upside_lpd,
      recommended_new_target_lpd: tp.recommended_new_target_lpd,
    };
    if (tp.median_zero_recovery_days !== null) {
      metricsObj.median_zero_recovery_days = tp.median_zero_recovery_days;
    }
    if (tp.conservative_30d_litres !== null) metricsObj.conservative_30d_litres = tp.conservative_30d_litres;
    if (tp.stretch_30d_litres !== null) metricsObj.stretch_30d_litres = tp.stretch_30d_litres;
    if (tp.conservative_30d_rs !== null) metricsObj.conservative_30d_rs = tp.conservative_30d_rs;
    if (tp.stretch_30d_rs !== null) metricsObj.stretch_30d_rs = tp.stretch_30d_rs;

    evidenceLedger.push({
      id: tp.evidence_id,
      category: 'TM Potential',
      fact_or_projection: 'Fact',
      subject: `Territory Manager (TM): ${tp.tm} (State: ${tp.primary_state}, ${tp.stations_count} stations, Coord: ${tp.coordinator})`,
      tm: tp.tm,
      state: tp.primary_state,
      sample_size: `n = ${tp.stations_count} stations in ${tp.primary_state}; ${tp.zero_recovery_episodes} historical zero-sale recovery episodes`,
      metrics: metricsObj,
      proof_statement:
        `TM ${tp.tm} manages ${tp.stations_count} stations selling ${fmtInt(tp.current_sale_lpd)} L/day (${tp.achievement_pct}% of ${fmtInt(tp.daily_target_lpd)} L/day target, MTD ${tp.mtd_achievement_pct}%, 3M change ${tp.three_month_change_pct}%, zero-sale recovery median ${tp.median_zero_recovery_days !== null ? `${tp.median_zero_recovery_days}d` : 'N/A'}). ${tp.under_peer_stations} active stations trail peer median and ${tp.zero_sale_count} are at 0 L (lost ₹${fmtInt(tp.chronic_lost_revenue_rs)}), yielding +${fmtInt(tp.verified_upside_lpd)} L/day verified gap.`,
    });
  }

  // State Potential Aggregation + Forecast vs Target % + Exact rspElasticity Scope (G8)
  const stationPotByState = new Map<string, StationPotentialItem[]>();
  const stateDailyTargetMap = new Map<string, number>();
  for (const sp of stationPotentials) {
    if (!stationPotByState.has(sp.state)) stationPotByState.set(sp.state, []);
    stationPotByState.get(sp.state)!.push(sp);
    stateDailyTargetMap.set(sp.state, (stateDailyTargetMap.get(sp.state) || 0) + sp.daily_target_lpd);
  }

  const stateForecast7dTotalMap = new Map<string, number>();
  for (const sf of telemetry.state_forecasts || []) {
    if (!sf.insufficient && sf.predicted_total_7d > 0) {
      stateForecast7dTotalMap.set(String(sf.state).trim().toUpperCase(), sf.predicted_total_7d);
    }
  }

  // Exact scope match against rspElasticity.ts (scope === state code e.g. 'MH')
  const stateElasticitiesList = new Map<string, number[]>();
  for (const ev of telemetry.rsp_elasticity?.events || []) {
    if (ev.implied_elasticity !== null && ev.scope && ev.scope !== 'Network') {
      const exactCode = String(ev.scope).trim().toUpperCase();
      const arr = stateElasticitiesList.get(exactCode) ?? [];
      arr.push(ev.implied_elasticity);
      stateElasticitiesList.set(exactCode, arr);
    }
  }

  const statePotentials: StatePotentialItem[] = [];
  for (const stRow of statesSummary) {
    const code = String(stRow.state || 'NA').trim().toUpperCase();
    const stStations = stationPotByState.get(code) || [];
    const underPeer = stStations.filter((x) => x.upside_lpd > 0 && x.current_sale_lpd > 0).length;
    const verifiedUpsideLpd = Number(stStations.reduce((s, x) => s + x.upside_lpd, 0).toFixed(1));
    const chronicLostRs = stStations.reduce((s, x) => s + x.estimated_lost_revenue_rs, 0);

    const cons30L = projectionAvailable
      ? stStations.reduce((s, x) => s + (x.conservative_30d_litres || 0), 0)
      : null;
    const stretch30L = projectionAvailable
      ? stStations.reduce((s, x) => s + (x.stretch_30d_litres || 0), 0)
      : null;
    const cons30Rs = projectionAvailable
      ? stStations.reduce((s, x) => s + (x.conservative_30d_rs || 0), 0)
      : null;
    const stretch30Rs = projectionAvailable
      ? stStations.reduce((s, x) => s + (x.stretch_30d_rs || 0), 0)
      : null;

    const activeCount = Math.max(0, stRow.stations - stRow.zero_sale_count);
    const stateDailyTgt = Number((stateDailyTargetMap.get(code) || 0).toFixed(1));
    const next7dTotal = stateForecast7dTotalMap.get(code) ?? null;
    const fcstLpd = next7dTotal !== null ? Number((next7dTotal / 7).toFixed(1)) : null;
    const fcstVsTargetPct =
      next7dTotal !== null && stateDailyTgt > 0
        ? Number(((next7dTotal / (stateDailyTgt * 7)) * 100).toFixed(1))
        : null;

    const elastArr = stateElasticitiesList.get(code);
    let elastMedian: number | null = null;
    if (elastArr && elastArr.length > 0) {
      const sortedE = [...elastArr].sort((a, b) => a - b);
      elastMedian = Number(percentile(sortedE, 0.5).toFixed(2));
    }

    let primaryDriver = 'Peer Station Gap';
    if (stRow.zero_sale_count > 0 && chronicLostRs > 0) {
      primaryDriver = `Zero-Sale Recovery (${stRow.zero_sale_count} stations, ₹${fmtInt(chronicLostRs)} lost)`;
    } else if (stRow.collection_gap_per_l >= 1.2) {
      primaryDriver = `RSP Realization Gap (₹${stRow.collection_gap_per_l.toFixed(2)}/L)`;
    } else if (underPeer > 0) {
      primaryDriver = `Below-Median Active Stations (${underPeer})`;
    }

    const evId = `EV-STATE-${sanitizeIdPart(code)}`;
    statePotentials.push({
      evidence_id: evId,
      state: code,
      stations_count: stRow.stations,
      active_stations: activeCount,
      zero_sale_count: stRow.zero_sale_count,
      under_peer_stations: underPeer,
      current_sale_lpd: Number(stRow.total_sale_qty.toFixed(1)),
      daily_target_lpd: stateDailyTgt,
      avg_sale_per_station: Number(stRow.avg_sale_per_station.toFixed(1)),
      next_7d_forecast_lpd: fcstLpd,
      forecast_vs_target_pct: fcstVsTargetPct,
      nominal_rsp: Number(stRow.nominal_rsp.toFixed(2)),
      effective_rsp: Number(stRow.effective_rsp.toFixed(2)),
      collection_gap_per_l: Number(stRow.collection_gap_per_l.toFixed(2)),
      price_elasticity: elastMedian,
      chronic_lost_revenue_rs: chronicLostRs,
      verified_upside_lpd: verifiedUpsideLpd,
      projection_available: projectionAvailable,
      conservative_30d_litres: cons30L,
      stretch_30d_litres: stretch30L,
      conservative_30d_rs: cons30Rs,
      stretch_30d_rs: stretch30Rs,
      primary_driver: primaryDriver,
    });

    const stMetrics: Record<string, number> = {
      stations_count: stRow.stations,
      active_stations: activeCount,
      zero_sale_count: stRow.zero_sale_count,
      under_peer_stations: underPeer,
      current_sale_lpd: Number(stRow.total_sale_qty.toFixed(1)),
      daily_target_lpd: stateDailyTgt,
      avg_sale_per_station: Number(stRow.avg_sale_per_station.toFixed(1)),
      nominal_rsp: Number(stRow.nominal_rsp.toFixed(2)),
      effective_rsp: Number(stRow.effective_rsp.toFixed(2)),
      collection_gap_per_l: Number(stRow.collection_gap_per_l.toFixed(2)),
      chronic_lost_revenue_rs: chronicLostRs,
      verified_upside_lpd: verifiedUpsideLpd,
    };
    if (fcstLpd !== null) stMetrics.next_7d_forecast_lpd = fcstLpd;
    if (fcstVsTargetPct !== null) stMetrics.forecast_vs_target_pct = fcstVsTargetPct;
    if (elastMedian !== null) stMetrics.price_elasticity = elastMedian;
    if (cons30L !== null) stMetrics.conservative_30d_litres = cons30L;
    if (stretch30L !== null) stMetrics.stretch_30d_litres = stretch30L;
    if (cons30Rs !== null) stMetrics.conservative_30d_rs = cons30Rs;
    if (stretch30Rs !== null) stMetrics.stretch_30d_rs = stretch30Rs;

    evidenceLedger.push({
      id: evId,
      category: 'State Potential',
      fact_or_projection: 'Fact',
      subject: `State ${code} (${activeCount}/${stRow.stations} active stations)`,
      state: code,
      sample_size: `n = ${stRow.stations} stations in ${code}`,
      metrics: stMetrics,
      proof_statement:
        `State ${code} operates ${stRow.stations} stations (${activeCount} active, ${stRow.zero_sale_count} zero-sale) selling ${fmtInt(stRow.total_sale_qty)} L/day vs target ${fmtInt(stateDailyTgt)} L/day${fcstVsTargetPct !== null ? ` (7d forecast vs target: ${fcstVsTargetPct}%)` : ''}. Effective RSP is ₹${stRow.effective_rsp.toFixed(2)} vs nominal ₹${stRow.nominal_rsp.toFixed(2)} (gap ₹${stRow.collection_gap_per_l.toFixed(2)}/L). ${underPeer} active stations trail peer median, yielding +${fmtInt(verifiedUpsideLpd)} L/day verified gap.`,
    });
  }
  statePotentials.sort((a, b) => b.verified_upside_lpd - a.verified_upside_lpd);

  // Pricing & Realization Gap Evidence (measured facts only)
  const varianceStations = stations.filter((s) => {
    const schemeAmt = Number(s.scheme) || 0;
    const hoScheme = Number(s.scheme_as_per_ho) || 0;
    return Math.max(0, schemeAmt - hoScheme) > 0 || (s.sale_qty > 0 && (s.new_rate || s.erp_rate) - s.effective_rsp > 1.5);
  });
  const dailyGapRs = Math.round(
    Math.max(0, telemetry.collection_gap_per_l > 0 ? telemetry.total_sale_qty * telemetry.collection_gap_per_l : 0),
  );
  const gap30dRs = dailyGapRs * 30;
  evidenceLedger.push({
    id: 'EV-PRC-NET',
    category: 'Pricing & Leakage',
    fact_or_projection: 'Fact',
    subject: 'Network RSP Realization & Scheme Variance',
    sample_size: `n = ${stations.length} stations (${varianceStations.length} with scheme or realization variance)`,
    metrics: {
      total_stations: stations.length,
      nominal_rsp: Number(telemetry.average_rsp.toFixed(2)),
      effective_rsp: Number(telemetry.effective_rsp.toFixed(2)),
      collection_gap_per_l: Number(telemetry.collection_gap_per_l.toFixed(2)),
      daily_sale_litres: Math.round(telemetry.total_sale_qty),
      flagged_stations: varianceStations.length,
      daily_gap_rs: dailyGapRs,
      gap_30d_rs: gap30dRs,
      window_days: 30,
      free_sale_litres: Number((telemetry.total_free_sale_litres || 0).toFixed(1)),
    },
    proof_statement:
      `Nominal RSP ₹${telemetry.average_rsp.toFixed(2)}/L vs effective realized ₹${telemetry.effective_rsp.toFixed(2)}/L equals ₹${telemetry.collection_gap_per_l.toFixed(2)}/L across ${fmtInt(telemetry.total_sale_qty)} L/day (₹${fmtInt(dailyGapRs)}/day; ₹${fmtInt(gap30dRs)} at 30 days) across ${varianceStations.length} stations.`,
  });

  // Network Summary Evidence
  const totalVerifiedUpsideLpd = Number(stationPotentials.reduce((s, x) => s + x.upside_lpd, 0).toFixed(1));
  const totalChronicLostLitres = stationPotentials.reduce((s, x) => s + x.estimated_lost_litres, 0);
  const totalChronicLostRs = stationPotentials.reduce((s, x) => s + x.estimated_lost_revenue_rs, 0);
  const totalCons30L = projectionAvailable
    ? stationPotentials.reduce((s, x) => s + (x.conservative_30d_litres || 0), 0)
    : null;
  const totalStretch30L = projectionAvailable
    ? stationPotentials.reduce((s, x) => s + (x.stretch_30d_litres || 0), 0)
    : null;
  const totalCons30Rs = projectionAvailable
    ? stationPotentials.reduce((s, x) => s + (x.conservative_30d_rs || 0), 0)
    : null;
  const totalStretch30Rs = projectionAvailable
    ? stationPotentials.reduce((s, x) => s + (x.stretch_30d_rs || 0), 0)
    : null;
  const urgentDailyRiskRs = logisticsOpportunities.reduce((s, x) => s + x.protected_rs_per_day, 0);

  const netMetrics: Record<string, number> = {
    total_stations: telemetry.stations_total,
    active_stations: telemetry.stations_with_sale,
    zero_sale_stations: telemetry.zero_sale_count,
    current_daily_litres: Math.round(telemetry.total_sale_qty),
    current_daily_collection_rs: Math.round(telemetry.total_collection),
    chronic_zero_lost_litres: totalChronicLostLitres,
    chronic_zero_lost_revenue_rs: totalChronicLostRs,
    total_verified_daily_upside_lpd: totalVerifiedUpsideLpd,
    urgent_refill_stations_count: logisticsOpportunities.length,
    urgent_cover_threshold_days: 2.2,
    urgent_daily_revenue_at_risk_rs: urgentDailyRiskRs,
    next_7d_forecast_litres: next7dPred,
    history_days_analyzed: historyDays,
    backtest_days: backtestDays,
    window_7d: 7,
    window_30d: 30,
  };
  if (mape !== null) netMetrics.forecast_mape_pct = mape;
  if (totalCons30L !== null) netMetrics.total_conservative_30d_litres = totalCons30L;
  if (totalStretch30L !== null) netMetrics.total_stretch_30d_litres = totalStretch30L;
  if (totalCons30Rs !== null) netMetrics.total_conservative_30d_rs = totalCons30Rs;
  if (totalStretch30Rs !== null) netMetrics.total_stretch_30d_rs = totalStretch30Rs;

  evidenceLedger.unshift({
    id: 'EV-NET-01',
    category: 'Network',
    fact_or_projection: 'Fact',
    subject: `All-India Network (${telemetry.date})`,
    sample_size: `n = ${telemetry.stations_total} stations across ${historyDays} historical PostgreSQL days`,
    metrics: netMetrics,
    proof_statement:
      `On ${telemetry.date}, ${telemetry.stations_with_sale} of ${telemetry.stations_total} stations sold ${fmtInt(telemetry.total_sale_qty)} L (₹${fmtInt(telemetry.total_collection)}); ${telemetry.zero_sale_count} zero-sale stations account for ${fmtInt(totalChronicLostLitres)} L (₹${fmtInt(totalChronicLostRs)}) cumulative lost sales. Peer-cohort and observed-ceiling audit measures +${fmtInt(totalVerifiedUpsideLpd)} L/day untapped potential.`,
  });

  evidenceLedger.push({
    id: 'EV-FCST-METHOD',
    category: 'Forecast & Methodology',
    fact_or_projection: 'Methodology',
    subject: 'Walk-Forward Demand Forecast & Confidence Calibration',
    sample_size: `${backtestDays} walk-forward scored days across ${historyDays} database days`,
    metrics: {
      history_days: historyDays,
      backtest_days: backtestDays,
      mape_pct: mape ?? 0,
      next_7d_forecast_litres: next7dPred,
      window_7d: 7,
    },
    proof_statement:
      `Walk-forward ensemble predicts ${fmtInt(next7dPred)} L over the next 7 days with out-of-sample MAPE ${mape !== null ? `${mape}%` : 'N/A'} across ${backtestDays} scored days (${historyDays} total database days).`,
  });

  const netConfidence = computeEvidenceConfidence(telemetry.stations_with_sale, historyDays, mape);

  // Build bilingual Board Memo strictly from EV-NET-01 & EV-METHOD-CAPTURE numbers
  const boardMemoEn = projectionAvailable
    ? `On ${telemetry.date}, ${telemetry.stations_with_sale} of ${telemetry.stations_total} stations delivered ${fmtInt(telemetry.total_sale_qty)} L (₹${fmtInt(telemetry.total_collection)}), with ${telemetry.zero_sale_count} zero-sale stations representing ₹${fmtInt(totalChronicLostRs)} in cumulative lost revenue. Observed-ceiling peer benchmarking identifies +${fmtInt(totalVerifiedUpsideLpd)} L/day potential; at backtested 30-day capture rates of ${consRatePct}%–${stretchRatePct}% (n=${captureBacktest.sample_count}), 30-day projected lift is ${fmtInt(totalCons30L!)}–${fmtInt(totalStretch30L!)} L (₹${fmtInt(totalCons30Rs!)}–₹${fmtInt(totalStretch30Rs!)}).`
    : `On ${telemetry.date}, ${telemetry.stations_with_sale} of ${telemetry.stations_total} stations delivered ${fmtInt(telemetry.total_sale_qty)} L (₹${fmtInt(telemetry.total_collection)}), with ${telemetry.zero_sale_count} zero-sale stations representing ₹${fmtInt(totalChronicLostRs)} in cumulative lost revenue. Observed-ceiling peer benchmarking identifies +${fmtInt(totalVerifiedUpsideLpd)} L/day daily gap; 30-day projection ranges are withheld until at least 20 historical anchor samples accumulate (current n=${captureBacktest.sample_count}).`;

  const boardMemoHi = projectionAvailable
    ? `${telemetry.date} को ${telemetry.stations_total} में से ${telemetry.stations_with_sale} सक्रिय स्टेशनों ने ${fmtInt(telemetry.total_sale_qty)} L (₹${fmtInt(telemetry.total_collection)}) की बिक्री दर्ज की, जबकि ${telemetry.zero_sale_count} ज़ीरो-सेल स्टेशनों से ₹${fmtInt(totalChronicLostRs)} की संचयी हानि हुई। पीयर बेंचमार्किंग से +${fmtInt(totalVerifiedUpsideLpd)} L/दिन की प्रमाणित क्षमता सामने आई है; ${consRatePct}%–${stretchRatePct}% मापी गई 30-दिन कैप्चर दर (n=${captureBacktest.sample_count}) के आधार पर 30-दिन का अनुमानित लाभ ${fmtInt(totalCons30L!)}–${fmtInt(totalStretch30L!)} L (₹${fmtInt(totalCons30Rs!)}–₹${fmtInt(totalStretch30Rs!)}) है।`
    : `${telemetry.date} को ${telemetry.stations_total} में से ${telemetry.stations_with_sale} सक्रिय स्टेशनों ने ${fmtInt(telemetry.total_sale_qty)} L (₹${fmtInt(telemetry.total_collection)}) की बिक्री दर्ज की, जबकि ${telemetry.zero_sale_count} ज़ीरो-सेल स्टेशनों से ₹${fmtInt(totalChronicLostRs)} की संचयी हानि हुई। पीयर बेंचमार्किंग से +${fmtInt(totalVerifiedUpsideLpd)} L/दिन का अंतर प्रमाणित है; 20 ऐतिहासिक सैंपल पूरे होने तक 30-दिन की अनुमानित रेंज नहीं दिखाई गई है (वर्तमान n=${captureBacktest.sample_count})।`;

  // Helper to format ImpactProjection strictly from measured backtest
  const makeImpact = (
    consL: number | null,
    strL: number | null,
    consR: number | null,
    strR: number | null,
    dailyGapLpd: number,
  ): { impact: ImpactProjection; hiNarrative: string } => {
    if (projectionAvailable && consL !== null && strL !== null && consR !== null && strR !== null) {
      return {
        impact: {
          label: 'Projection',
          projection_available: true,
          capture_evidence_id: 'EV-METHOD-CAPTURE',
          timeline: '30 Days',
          conservative_litres_30d: consL,
          stretch_litres_30d: strL,
          conservative_rs_30d: consR,
          stretch_rs_30d: strR,
          projection_basis: `Measured ${consRatePct}% (P25) to ${stretchRatePct}% (P75) 30-day peer-gap capture across n=${captureBacktest.sample_count} historical samples [EV-METHOD-CAPTURE]`,
          narrative: `Projection (not guaranteed fact): closing ${consRatePct}%–${stretchRatePct}% of the +${fmtInt(dailyGapLpd)} L/day gap yields ${fmtInt(consL)}–${fmtInt(strL)} L and ₹${fmtInt(consR)}–₹${fmtInt(strR)} over 30 days.`,
        },
        hiNarrative: `अनुमान (तथ्य नहीं): +${fmtInt(dailyGapLpd)} L/दिन के अंतर का ${consRatePct}%–${stretchRatePct}% पूरा करने पर 30 दिनों में ${fmtInt(consL)}–${fmtInt(strL)} L और ₹${fmtInt(consR)}–₹${fmtInt(strR)} प्राप्त होने का अनुमान है।`,
      };
    }
    return {
      impact: {
        label: 'Projection',
        projection_available: false,
        capture_evidence_id: 'EV-METHOD-CAPTURE',
        timeline: '30 Days',
        conservative_litres_30d: null,
        stretch_litres_30d: null,
        conservative_rs_30d: null,
        stretch_rs_30d: null,
        projection_basis: `Insufficient historical capture samples (n=${captureBacktest.sample_count}, minimum 20 required)`,
        narrative: `Insufficient history: 30-day range not shown (n=${captureBacktest.sample_count} < 20). Measured current gap is +${fmtInt(dailyGapLpd)} L/day.`,
      },
      hiNarrative: `अपर्याप्त इतिहास: 30-दिन की रेंज उपलब्ध नहीं है (n=${captureBacktest.sample_count} < 20)। वर्तमान प्रमाणित अंतर +${fmtInt(dailyGapLpd)} L/दिन है।`,
    };
  };

  // Build baseline recommendations — every single number appears in cited EvidenceRecord.metrics!
  const baselineRecommendations: PersonaRecommendation[] = [];

  // 1. CMD Card 1: Top State Mandate
  const topState = statePotentials[0];
  if (topState) {
    const { impact, hiNarrative } = makeImpact(
       totalCons30L,
      totalStretch30L,
      totalCons30Rs,
      totalStretch30Rs,
      totalVerifiedUpsideLpd,
    );
    const cmdConf = computeEvidenceConfidence(topState.stations_count, historyDays, mape);
    baselineRecommendations.push({
      id: 'REC-CMD-01',
      persona: cmdConf.level === 'Low' ? 'analyst' : 'cmd',
      claim_type: projectionAvailable ? 'Fact + Projection' : 'Fact Only',
      priority: 'P1 - Immediate',
      scope_type: 'State',
      target_entity: `State ${topState.state} & Network Mandate`,
      state: topState.state,
      decision_title: `Prioritize State ${topState.state} (+${fmtInt(topState.verified_upside_lpd)} L/day gap across ${topState.stations_count} stations)`,
      action_plan: `Direct State ${topState.state} leadership to review the ${topState.under_peer_stations} below-median active stations and ${topState.zero_sale_count} zero-sale stations contributing to the +${fmtInt(totalVerifiedUpsideLpd)} L/day network gap.`,
      reason_why: `State ${topState.state} sells ${fmtInt(topState.current_sale_lpd)} L/day across ${topState.active_stations} active stations out of ${topState.stations_count}, carrying +${fmtInt(topState.verified_upside_lpd)} L/day of the +${fmtInt(totalVerifiedUpsideLpd)} L/day network gap.`,
      explanation: `Station potential in ${topState.state} is measured against matched state-type-tank peer medians and bounded by observed 7-day throughput ceilings.`,
      proof_summary: `${topState.state}: ${topState.active_stations}/${topState.stations_count} active, ${topState.zero_sale_count} zero-sale (₹${fmtInt(topState.chronic_lost_revenue_rs)} cumulative lost), ${topState.under_peer_stations} below peer median, +${fmtInt(topState.verified_upside_lpd)} L/day gap.`,
      standard_operating_practice: 'Conduct weekly state review call with Territory Managers and log station action status in the dashboard.',
      evidence_ids: ['EV-NET-01', topState.evidence_id, 'EV-METHOD-CAPTURE', 'EV-METHOD-CEILING'],
      what_happens_if_done: impact,
      what_happens_if_ignored: `Measured gap of +${fmtInt(topState.verified_upside_lpd)} L/day in ${topState.state} and ₹${fmtInt(topState.chronic_lost_revenue_rs)} cumulative zero-sale loss remain unaddressed.`,
      hi: {
        decision_title: `राज्य ${topState.state} को प्राथमिकता दें (${topState.stations_count} स्टेशनों पर +${fmtInt(topState.verified_upside_lpd)} L/दिन का अंतर)`,
        action_plan: `राज्य ${topState.state} में पीयर मीडियन से नीचे चल रहे ${topState.under_peer_stations} सक्रिय स्टेशनों और ${topState.zero_sale_count} ज़ीरो-सेल स्टेशनों की समीक्षा करें, जो कुल +${fmtInt(totalVerifiedUpsideLpd)} L/दिन नेटवर्क अंतर का हिस्सा हैं।`,
        reason_why: `राज्य ${topState.state} के ${topState.stations_count} में से ${topState.active_stations} सक्रिय स्टेशन ${fmtInt(topState.current_sale_lpd)} L/दिन बेच रहे हैं और यहाँ +${fmtInt(topState.verified_upside_lpd)} L/दिन की प्रमाणित क्षमता है।`,
        explanation: `${topState.state} की क्षमता समान राज्य, मॉडल और टैंक क्षमता वाले स्टेशनों के पीयर मीडियन और वास्तविक 7-दिन अधिकतम औसत से मापी गई है।`,
        proof_summary: `${topState.state}: ${topState.active_stations}/${topState.stations_count} सक्रिय, ${topState.zero_sale_count} ज़ीरो-सेल (₹${fmtInt(topState.chronic_lost_revenue_rs)} संचयी हानि), ${topState.under_peer_stations} पीयर मीडियन से कम, +${fmtInt(topState.verified_upside_lpd)} L/दिन अंतर।`,
        projection_narrative: hiNarrative,
        what_happens_if_ignored: `${topState.state} में +${fmtInt(topState.verified_upside_lpd)} L/दिन का अंतर और ₹${fmtInt(topState.chronic_lost_revenue_rs)} की ज़ीरो-सेल हानि बनी रहेगी।`,
        standard_operating_practice: 'टेरिटरी मैनेजरों के साथ साप्ताहिक समीक्षा बैठक करें और स्टेशन एक्शन स्टेटस अपडेट रखें।',
      },
      confidence: cmdConf.level,
      confidence_score: cmdConf.score,
      confidence_breakdown: cmdConf,
      owner: `CMD & State Head (${topState.state})`,
      verified_by_guard: true,
    });
  }

  // 2. CMD Card 2: RSP & Scheme Variance Fact Audit
  if (dailyGapRs > 0) {
    const prcConf = computeEvidenceConfidence(stations.length, historyDays, mape);
    baselineRecommendations.push({
      id: 'REC-CMD-02',
      persona: prcConf.level === 'Low' ? 'analyst' : 'cmd',
      claim_type: 'Fact Only',
      priority: 'P2 - Weekly',
      scope_type: 'Pricing',
      target_entity: `RSP Realization Audit (${varianceStations.length} Stations)`,
      decision_title: `Audit ₹${telemetry.collection_gap_per_l.toFixed(2)}/L realization gap across ${varianceStations.length} stations (₹${fmtInt(dailyGapRs)}/day)`,
      action_plan: `Reconcile station-level scheme deductions against HO-approved rates at the ${varianceStations.length} flagged stations out of ${stations.length} total stations.`,
      reason_why: `Nominal RSP is ₹${telemetry.average_rsp.toFixed(2)}/L while effective realized collection is ₹${telemetry.effective_rsp.toFixed(2)}/L across ${fmtInt(telemetry.total_sale_qty)} L/day.`,
      explanation: `Measured realization gap equals ₹${telemetry.collection_gap_per_l.toFixed(2)}/L, or ₹${fmtInt(dailyGapRs)}/day (₹${fmtInt(gap30dRs)} across 30 days) with ${fmtInt(telemetry.total_free_sale_litres || 0)} L recorded free-sale volume.`,
      proof_summary: `Nominal ₹${telemetry.average_rsp.toFixed(2)}/L − Effective ₹${telemetry.effective_rsp.toFixed(2)}/L = ₹${telemetry.collection_gap_per_l.toFixed(2)}/L × ${fmtInt(telemetry.total_sale_qty)} L = ₹${fmtInt(dailyGapRs)}/day (${varianceStations.length} stations flagged).`,
      standard_operating_practice: 'Cross-check ERP rate, HO scheme circular, and POS settlement sheet before approving credit notes.',
      evidence_ids: ['EV-PRC-NET'],
      what_happens_if_done: {
        label: 'Projection',
        projection_available: false,
        capture_evidence_id: 'EV-PRC-NET',
        timeline: '30 Days',
        conservative_litres_30d: null,
        stretch_litres_30d: null,
        conservative_rs_30d: null,
        stretch_rs_30d: null,
        projection_basis: 'Measured accounting variance audit (not a demand elasticity forecast)',
        narrative: `Fact: current daily variance is ₹${fmtInt(dailyGapRs)}/day (₹${fmtInt(gap30dRs)} over 30 days) across ${varianceStations.length} stations.`,
      },
      what_happens_if_ignored: `Current variance of ₹${fmtInt(dailyGapRs)}/day across ${varianceStations.length} stations continues un-reconciled.`,
      hi: {
        decision_title: `${varianceStations.length} स्टेशनों पर ₹${telemetry.collection_gap_per_l.toFixed(2)}/L वसूली अंतर का ऑडिट करें (₹${fmtInt(dailyGapRs)}/दिन)`,
        action_plan: `कुल ${stations.length} में से चिन्हित ${varianceStations.length} स्टेशनों पर स्कीम कटौती का HO स्वीकृत दरों से मिलान करें।`,
        reason_why: `${fmtInt(telemetry.total_sale_qty)} L/दिन की बिक्री पर नॉमिनल RSP ₹${telemetry.average_rsp.toFixed(2)}/L और वास्तविक वसूली ₹${telemetry.effective_rsp.toFixed(2)}/L है।`,
        explanation: `मापा गया अंतर ₹${telemetry.collection_gap_per_l.toFixed(2)}/L यानी ₹${fmtInt(dailyGapRs)}/दिन (30 दिनों में ₹${fmtInt(gap30dRs)}) है तथा फ्री-सेल ${fmtInt(telemetry.total_free_sale_litres || 0)} L है।`,
        proof_summary: `₹${telemetry.average_rsp.toFixed(2)}/L − ₹${telemetry.effective_rsp.toFixed(2)}/L = ₹${telemetry.collection_gap_per_l.toFixed(2)}/L × ${fmtInt(telemetry.total_sale_qty)} L = ₹${fmtInt(dailyGapRs)}/दिन (${varianceStations.length} स्टेशन)।`,
        projection_narrative: `तथ्य: ${varianceStations.length} स्टेशनों पर वर्तमान दैनिक अंतर ₹${fmtInt(dailyGapRs)}/दिन (30 दिनों में ₹${fmtInt(gap30dRs)}) है।`,
        what_happens_if_ignored: `${varianceStations.length} स्टेशनों पर ₹${fmtInt(dailyGapRs)}/दिन का अंतर बिना मिलान के जारी रहेगा।`,
        standard_operating_practice: 'क्रेडिट नोट स्वीकृत करने से पहले ERP दर और HO स्कीम परिपत्र का मिलान करें।',
      },
      confidence: prcConf.level,
      confidence_score: prcConf.score,
      confidence_breakdown: prcConf,
      owner: 'CMD & Finance / Commercial Audit',
      verified_by_guard: true,
    });
  }

  // 3. Sales Head Card 1: TM Target Step-Up or Top TM Opportunity
  const raiseTargetTm = tmPotentials.find((t) => t.can_raise_target);
  if (raiseTargetTm) {
    const { impact, hiNarrative } = makeImpact(
      raiseTargetTm.conservative_30d_litres,
      raiseTargetTm.stretch_30d_litres,
      raiseTargetTm.conservative_30d_rs,
      raiseTargetTm.stretch_30d_rs,
      raiseTargetTm.verified_upside_lpd,
    );
    const tmConf = computeEvidenceConfidence(raiseTargetTm.stations_count, historyDays, mape);
    baselineRecommendations.push({
      id: 'REC-SALES-01',
      persona: tmConf.level === 'Low' ? 'analyst' : 'sales',
      claim_type: projectionAvailable ? 'Fact + Projection' : 'Fact Only',
      priority: 'P2 - Weekly',
      scope_type: 'TM',
      target_entity: `TM: ${raiseTargetTm.tm} (${raiseTargetTm.stations_count} Stations)`,
      tm: raiseTargetTm.tm,
      decision_title: `Raise TM ${raiseTargetTm.tm} benchmark from ${fmtInt(raiseTargetTm.daily_target_lpd)} L to ${fmtInt(raiseTargetTm.recommended_new_target_lpd)} L/day`,
      action_plan: `Revise daily benchmark for TM ${raiseTargetTm.tm} (${raiseTargetTm.stations_count} stations) and focus on the ${raiseTargetTm.under_peer_stations} below-median stations (${raiseTargetTm.top_station_codes.join(', ') || 'assigned outlets'}).`,
      reason_why: `TM ${raiseTargetTm.tm} is at ${raiseTargetTm.achievement_pct}% of the ${fmtInt(raiseTargetTm.daily_target_lpd)} L/day target (${fmtInt(raiseTargetTm.current_sale_lpd)} L/day), while ${raiseTargetTm.under_peer_stations} stations still show +${fmtInt(raiseTargetTm.verified_upside_lpd)} L/day peer-benchmarked gap.`,
      explanation: `Benchmark increase to ${fmtInt(raiseTargetTm.recommended_new_target_lpd)} L/day is derived from measured station peer medians and observed 7-day ceilings across ${raiseTargetTm.stations_count} stations.`,
      proof_summary: `Current: ${fmtInt(raiseTargetTm.current_sale_lpd)} L/day vs ${fmtInt(raiseTargetTm.daily_target_lpd)} L/day (${raiseTargetTm.achievement_pct}%, MTD ${raiseTargetTm.mtd_achievement_pct}%); ${raiseTargetTm.under_peer_stations} stations below peer median = +${fmtInt(raiseTargetTm.verified_upside_lpd)} L/day.`,
      standard_operating_practice: 'Share station-wise benchmark sheet with the Territory Manager during monthly target sign-off.',
      evidence_ids: [raiseTargetTm.evidence_id, 'EV-METHOD-CAPTURE', 'EV-METHOD-CEILING'],
      what_happens_if_done: impact,
      what_happens_if_ignored: `+${fmtInt(raiseTargetTm.verified_upside_lpd)} L/day gap across ${raiseTargetTm.under_peer_stations} below-median stations remains outside TM quota.`,
      hi: {
        decision_title: `TM ${raiseTargetTm.tm} का दैनिक लक्ष्य ${fmtInt(raiseTargetTm.daily_target_lpd)} L से बढ़ाकर ${fmtInt(raiseTargetTm.recommended_new_target_lpd)} L/दिन करें`,
        action_plan: `TM ${raiseTargetTm.tm} (${raiseTargetTm.stations_count} स्टेशन) का लक्ष्य संशोधित करें और पीयर मीडियन से नीचे चल रहे ${raiseTargetTm.under_peer_stations} स्टेशनों (${raiseTargetTm.top_station_codes.join(', ')}) पर ध्यान केंद्रित करें।`,
        reason_why: `TM ${raiseTargetTm.tm} ने ${fmtInt(raiseTargetTm.daily_target_lpd)} L/दिन लक्ष्य का ${raiseTargetTm.achievement_pct}% (${fmtInt(raiseTargetTm.current_sale_lpd)} L/दिन) प्राप्त किया है, फिर भी ${raiseTargetTm.under_peer_stations} स्टेशनों में +${fmtInt(raiseTargetTm.verified_upside_lpd)} L/दिन की क्षमता शेष है।`,
        explanation: `${fmtInt(raiseTargetTm.recommended_new_target_lpd)} L/दिन का नया लक्ष्य ${raiseTargetTm.stations_count} स्टेशनों के पीयर मीडियन और वास्तविक 7-दिन अधिकतम औसत पर आधारित है।`,
        proof_summary: `वर्तमान: ${fmtInt(raiseTargetTm.current_sale_lpd)} L/दिन बनाम ${fmtInt(raiseTargetTm.daily_target_lpd)} L/दिन (${raiseTargetTm.achievement_pct}%, MTD ${raiseTargetTm.mtd_achievement_pct}%); ${raiseTargetTm.under_peer_stations} स्टेशनों में +${fmtInt(raiseTargetTm.verified_upside_lpd)} L/दिन अंतर।`,
        projection_narrative: hiNarrative,
        what_happens_if_ignored: `${raiseTargetTm.under_peer_stations} स्टेशनों का +${fmtInt(raiseTargetTm.verified_upside_lpd)} L/दिन अंतर लक्ष्य से बाहर रह जाएगा।`,
        standard_operating_practice: 'मासिक लक्ष्य निर्धारण के समय स्टेशन-वार बेंचमार्क शीट साझा करें।',
      },
      confidence: tmConf.level,
      confidence_score: tmConf.score,
      confidence_breakdown: tmConf,
      owner: `Sales Head & TM ${raiseTargetTm.tm}`,
      verified_by_guard: true,
    });
  }

  const topRecoveryTm = tmPotentials.find((t) => !t.can_raise_target) || tmPotentials[0];
  if (topRecoveryTm && topRecoveryTm !== raiseTargetTm) {
    const { impact, hiNarrative } = makeImpact(
      topRecoveryTm.conservative_30d_litres,
      topRecoveryTm.stretch_30d_litres,
      topRecoveryTm.conservative_30d_rs,
      topRecoveryTm.stretch_30d_rs,
      topRecoveryTm.verified_upside_lpd,
    );
    const tmConf = computeEvidenceConfidence(topRecoveryTm.stations_count, historyDays, mape);
    baselineRecommendations.push({
      id: 'REC-SALES-02',
      persona: tmConf.level === 'Low' ? 'analyst' : 'sales',
      claim_type: projectionAvailable ? 'Fact + Projection' : 'Fact Only',
      priority: 'P1 - Immediate',
      scope_type: 'TM',
      target_entity: `TM: ${topRecoveryTm.tm} (${topRecoveryTm.stations_count} Stations)`,
      tm: topRecoveryTm.tm,
      decision_title: `Close +${fmtInt(topRecoveryTm.verified_upside_lpd)} L/day gap in TM ${topRecoveryTm.tm}'s territory (${topRecoveryTm.achievement_pct}% of target)`,
      action_plan: `Review ${topRecoveryTm.under_peer_stations} below-median stations and ${topRecoveryTm.zero_sale_count} zero-sale stations (${topRecoveryTm.top_station_codes.join(', ') || 'territory list'}) with TM ${topRecoveryTm.tm}.`,
      reason_why: `TM ${topRecoveryTm.tm} is selling ${fmtInt(topRecoveryTm.current_sale_lpd)} L/day against ${fmtInt(topRecoveryTm.daily_target_lpd)} L/day target (${topRecoveryTm.achievement_pct}%), with ₹${fmtInt(topRecoveryTm.chronic_lost_revenue_rs)} cumulative zero-sale loss.`,
      explanation:
        topRecoveryTm.median_zero_recovery_days !== null
          ? `Historical zero-sale recovery median for TM ${topRecoveryTm.tm} is ${topRecoveryTm.median_zero_recovery_days} days across ${topRecoveryTm.zero_recovery_episodes} episodes.`
          : `Territory has ${topRecoveryTm.zero_recovery_episodes} completed zero-sale recovery episodes in the historical window.`,
      proof_summary: `${topRecoveryTm.stations_count} stations: ${fmtInt(topRecoveryTm.current_sale_lpd)} L/day vs ${fmtInt(topRecoveryTm.daily_target_lpd)} L/day (${topRecoveryTm.achievement_pct}%, EOM proj ${topRecoveryTm.projected_eom_pct}%); gap +${fmtInt(topRecoveryTm.verified_upside_lpd)} L/day.`,
      standard_operating_practice: 'Dispatch personalized TM WhatsApp action card and track 48-hour field verification.',
      evidence_ids: [topRecoveryTm.evidence_id, 'EV-METHOD-CAPTURE'],
      what_happens_if_done: impact,
      what_happens_if_ignored: `Projected EOM achievement stands at ${topRecoveryTm.projected_eom_pct}% with +${fmtInt(topRecoveryTm.verified_upside_lpd)} L/day uncaptured.`,
      hi: {
        decision_title: `TM ${topRecoveryTm.tm} के क्षेत्र में +${fmtInt(topRecoveryTm.verified_upside_lpd)} L/दिन का अंतर पूरा करें (लक्ष्य का ${topRecoveryTm.achievement_pct}%)`,
        action_plan: `TM ${topRecoveryTm.tm} के साथ ${topRecoveryTm.under_peer_stations} कम बिक्री वाले स्टेशनों और ${topRecoveryTm.zero_sale_count} ज़ीरो-सेल स्टेशनों (${topRecoveryTm.top_station_codes.join(', ')}) की समीक्षा करें।`,
        reason_why: `TM ${topRecoveryTm.tm} की बिक्री ${fmtInt(topRecoveryTm.daily_target_lpd)} L/दिन लक्ष्य के मुकाबले ${fmtInt(topRecoveryTm.current_sale_lpd)} L/दिन (${topRecoveryTm.achievement_pct}%) है और ज़ीरो-सेल संचयी हानि ₹${fmtInt(topRecoveryTm.chronic_lost_revenue_rs)} है।`,
        explanation:
          topRecoveryTm.median_zero_recovery_days !== null
            ? `TM ${topRecoveryTm.tm} का ऐतिहासिक ज़ीरो-सेल रिकवरी मीडियन ${topRecoveryTm.zero_recovery_episodes} मामलों में ${topRecoveryTm.median_zero_recovery_days} दिन रहा है।`
            : `इस क्षेत्र में ऐतिहासिक अवधि के दौरान ${topRecoveryTm.zero_recovery_episodes} पूर्ण रिकवरी मामले दर्ज हैं।`,
        proof_summary: `${topRecoveryTm.stations_count} स्टेशन: ${fmtInt(topRecoveryTm.current_sale_lpd)} L/दिन बनाम ${fmtInt(topRecoveryTm.daily_target_lpd)} L/दिन (${topRecoveryTm.achievement_pct}%, EOM अनुमान ${topRecoveryTm.projected_eom_pct}%); अंतर +${fmtInt(topRecoveryTm.verified_upside_lpd)} L/दिन।`,
        projection_narrative: hiNarrative,
        what_happens_if_ignored: `माह-अंत (EOM) उपलब्धि ${topRecoveryTm.projected_eom_pct}% पर सीमित रहेगी और +${fmtInt(topRecoveryTm.verified_upside_lpd)} L/दिन का अंतर बना रहेगा।`,
        standard_operating_practice: 'TM व्हाट्सऐप एक्शन कार्ड भेजें और फ़ील्ड निरीक्षण लॉग करें।',
      },
      confidence: tmConf.level,
      confidence_score: tmConf.score,
      confidence_breakdown: tmConf,
      owner: `TM ${topRecoveryTm.tm} & Coordinator ${topRecoveryTm.coordinator}`,
      verified_by_guard: true,
    });
  }

  const topActiveStation = stationPotentials.find((s) => s.current_sale_lpd > 0 && s.upside_lpd > 50);
  if (topActiveStation) {
    const { impact, hiNarrative } = makeImpact(
      topActiveStation.conservative_30d_litres,
      topActiveStation.stretch_30d_litres,
      topActiveStation.conservative_30d_rs,
      topActiveStation.stretch_30d_rs,
      topActiveStation.upside_lpd,
    );
    baselineRecommendations.push({
      id: 'REC-SALES-03',
      persona: topActiveStation.confidence === 'Low' ? 'analyst' : 'sales',
      claim_type: projectionAvailable ? 'Fact + Projection' : 'Fact Only',
      priority: 'P2 - Weekly',
      scope_type: 'Station',
      target_entity: `${topActiveStation.erp_code} — ${topActiveStation.alds_name} (${topActiveStation.state})`,
      erp_code: topActiveStation.erp_code,
      state: topActiveStation.state,
      tm: topActiveStation.tm,
      decision_title: `Close +${fmtInt(topActiveStation.upside_lpd)} L/day peer gap at ${topActiveStation.erp_code} (${topActiveStation.alds_name})`,
      action_plan: `Review ${topActiveStation.erp_code} (7d avg ${fmtInt(topActiveStation.rolling_7d_lpd)} L/day, dip ${fmtInt(topActiveStation.closing_dip_ltr)} L in ${topActiveStation.tank_cap_label} tank) against ${topActiveStation.peer_cohort_label} benchmark (${fmtInt(topActiveStation.achievable_lpd)} L/day achievable).`,
      reason_why: `${topActiveStation.erp_code} sold ${fmtInt(topActiveStation.current_sale_lpd)} L (7d avg ${fmtInt(topActiveStation.rolling_7d_lpd)} L/day) vs peer median ${fmtInt(topActiveStation.peer_median_lpd)} L/day and own best 7d avg ${fmtInt(topActiveStation.own_best_7d_lpd)} L/day.`,
      explanation: `Observed ceiling for ${topActiveStation.erp_code} is ${fmtInt(topActiveStation.observed_ceiling_lpd)} L/day within its ${fmtInt(topActiveStation.installed_tank_ltr)} L (${topActiveStation.tank_cap_label}) tank, leaving +${fmtInt(topActiveStation.upside_lpd)} L/day (₹${fmtInt(topActiveStation.upside_rs_per_day)}/day at ₹${topActiveStation.effective_rsp.toFixed(2)}/L).`,
      proof_summary: `Cohort ${topActiveStation.peer_cohort_label} (n=${topActiveStation.peer_count}): median ${fmtInt(topActiveStation.peer_median_lpd)} L/day, P75 ${fmtInt(topActiveStation.peer_p75_lpd)} L/day, own best 7d ${fmtInt(topActiveStation.own_best_7d_lpd)} L/day vs current 7d ${fmtInt(topActiveStation.rolling_7d_lpd)} L/day.`,
      standard_operating_practice: 'Inspect shift operating hours, dispenser pressure, and local customer uptime during TM site visit.',
      evidence_ids: [topActiveStation.evidence_id, 'EV-METHOD-CAPTURE', 'EV-METHOD-CEILING'],
      what_happens_if_done: impact,
      what_happens_if_ignored: `Station continues ₹${fmtInt(topActiveStation.upside_rs_per_day)}/day below matched ${topActiveStation.peer_cohort_label} benchmark.`,
      hi: {
        decision_title: `स्टेशन ${topActiveStation.erp_code} (${topActiveStation.alds_name}) पर +${fmtInt(topActiveStation.upside_lpd)} L/दिन का पीयर अंतर पूरा करें`,
        action_plan: `स्टेशन ${topActiveStation.erp_code} (7d औसत ${fmtInt(topActiveStation.rolling_7d_lpd)} L/दिन, ${topActiveStation.tank_cap_label} टैंक में डिप ${fmtInt(topActiveStation.closing_dip_ltr)} L) की ${topActiveStation.peer_cohort_label} बेंचमार्क (${fmtInt(topActiveStation.achievable_lpd)} L/दिन) के सापेक्ष समीक्षा करें।`,
        reason_why: `${topActiveStation.erp_code} ने ${fmtInt(topActiveStation.current_sale_lpd)} L (7d औसत ${fmtInt(topActiveStation.rolling_7d_lpd)} L/दिन) बेचा, जबकि पीयर मीडियन ${fmtInt(topActiveStation.peer_median_lpd)} L/दिन और स्वयं का उच्चतम 7d औसत ${fmtInt(topActiveStation.own_best_7d_lpd)} L/दिन है।`,
        explanation: `${fmtInt(topActiveStation.installed_tank_ltr)} L (${topActiveStation.tank_cap_label}) टैंक सीमा के भीतर वास्तविक अधिकतम क्षमता ${fmtInt(topActiveStation.observed_ceiling_lpd)} L/दिन है, जिससे +${fmtInt(topActiveStation.upside_lpd)} L/दिन (₹${topActiveStation.effective_rsp.toFixed(2)}/L पर ₹${fmtInt(topActiveStation.upside_rs_per_day)}/दिन) का अंतर सिद्ध होता है।`,
        proof_summary: `${topActiveStation.peer_cohort_label} (n=${topActiveStation.peer_count}): मीडियन ${fmtInt(topActiveStation.peer_median_lpd)} L/दिन, P75 ${fmtInt(topActiveStation.peer_p75_lpd)} L/दिन, उच्चतम 7d ${fmtInt(topActiveStation.own_best_7d_lpd)} L/दिन बनाम वर्तमान 7d ${fmtInt(topActiveStation.rolling_7d_lpd)} L/दिन।`,
        projection_narrative: hiNarrative,
        what_happens_if_ignored: `स्टेशन अपने पीयर बेंचमार्क से ₹${fmtInt(topActiveStation.upside_rs_per_day)}/दिन पीछे बना रहेगा।`,
        standard_operating_practice: 'साइट विज़िट में शिफ्ट समय और डिस्पेंसर प्रेशर की जाँच करें।',
      },
      confidence: topActiveStation.confidence,
      confidence_score: topActiveStation.confidence_breakdown.score,
      confidence_breakdown: topActiveStation.confidence_breakdown,
      owner: `TM ${topActiveStation.tm}`,
      verified_by_guard: true,
    });
  }

  // 4. Logistics Hub Card: Urgent Tank Refill Dispatch (pure measured burn, dip, and ullage)
  if (logisticsOpportunities.length > 0) {
    const topLog = logisticsOpportunities[0];
    const logConf = computeEvidenceConfidence(logisticsOpportunities.length, historyDays, mape);
    baselineRecommendations.push({
      id: 'REC-LOG-01',
      persona: 'logistics',
      claim_type: 'Fact Only',
      priority: 'P1 - Immediate',
      scope_type: 'Supply Chain',
      target_entity: `${topLog.erp_code} — ${topLog.alds_name} (+${logisticsOpportunities.length} urgent stations)`,
      erp_code: topLog.erp_code,
      state: topLog.state,
      tm: topLog.tm,
      decision_title: `Dispatch ${fmtInt(topLog.recommended_refill_ltr)} L to ${topLog.erp_code} (${topLog.smart_days_left} days cover left; ${logisticsOpportunities.length} stations urgent)`,
      action_plan: `Load ${fmtInt(topLog.recommended_refill_ltr)} L within ${topLog.erp_code}'s ${fmtInt(topLog.available_ullage_ltr)} L ullage (${topLog.tank_cap_label} / ${fmtInt(topLog.installed_tank_ltr)} L tank, closing dip ${fmtInt(topLog.closing_dip_ltr)} L) and prioritize all ${logisticsOpportunities.length} stations below 2.2 days cover.`,
      reason_why: `${topLog.erp_code} burns ${fmtInt(topLog.daily_burn_lpd)} L/day with ${fmtInt(topLog.closing_dip_ltr)} L closing dip (${topLog.smart_days_left} days cover); network has ${logisticsOpportunities.length} stations carrying ₹${fmtInt(urgentDailyRiskRs)}/day in active throughput near dry-out.`,
      explanation: `Recommended load (${fmtInt(topLog.recommended_refill_ltr)} L) fits inside measured available ullage (${fmtInt(topLog.available_ullage_ltr)} L = ${fmtInt(topLog.installed_tank_ltr)} L tank − ${fmtInt(topLog.closing_dip_ltr)} L dip).`,
      proof_summary: `${topLog.erp_code}: ${fmtInt(topLog.closing_dip_ltr)} L dip ÷ ${fmtInt(topLog.daily_burn_lpd)} L/day = ${topLog.smart_days_left} days left; protects ₹${fmtInt(topLog.protected_rs_per_day)}/day (network urgent total: ₹${fmtInt(urgentDailyRiskRs)}/day across ${logisticsOpportunities.length} stations).`,
      standard_operating_practice: 'Confirm physical dip gauge reading and PESO decanting safety checklist prior to tanker dispatch.',
      evidence_ids: [topLog.evidence_id, 'EV-NET-01'],
      what_happens_if_done: {
        label: 'Projection',
        projection_available: false,
        capture_evidence_id: topLog.evidence_id,
        timeline: `${topLog.smart_days_left} Days Cover Window`,
        conservative_litres_30d: null,
        stretch_litres_30d: null,
        conservative_rs_30d: null,
        stretch_rs_30d: null,
        projection_basis: 'Measured daily active burn protected against tank depletion',
        narrative: `Fact: protects ${fmtInt(topLog.daily_burn_lpd)} L/day (₹${fmtInt(topLog.protected_rs_per_day)}/day) at ${topLog.erp_code} and ₹${fmtInt(urgentDailyRiskRs)}/day across ${logisticsOpportunities.length} urgent stations.`,
      },
      what_happens_if_ignored: `Tank dip of ${fmtInt(topLog.closing_dip_ltr)} L depletes in ${topLog.smart_days_left} days at ${fmtInt(topLog.daily_burn_lpd)} L/day, halting ₹${fmtInt(topLog.protected_rs_per_day)}/day active sales.`,
      hi: {
        decision_title: `स्टेशन ${topLog.erp_code} को ${fmtInt(topLog.recommended_refill_ltr)} L डिस्पैच करें (${topLog.smart_days_left} दिन का स्टॉक शेष; कुल ${logisticsOpportunities.length} स्टेशन तात्कालिक)`,
        action_plan: `${topLog.erp_code} के ${fmtInt(topLog.available_ullage_ltr)} L खाली उलेज (${topLog.tank_cap_label} / ${fmtInt(topLog.installed_tank_ltr)} L टैंक, क्लोज़िंग डिप ${fmtInt(topLog.closing_dip_ltr)} L) में ${fmtInt(topLog.recommended_refill_ltr)} L रीफ़िल भेजें तथा सभी ${logisticsOpportunities.length} तात्कालिक स्टेशनों को प्राथमिकता दें।`,
        reason_why: `${topLog.erp_code} की खपत ${fmtInt(topLog.daily_burn_lpd)} L/दिन है और डिप ${fmtInt(topLog.closing_dip_ltr)} L (${topLog.smart_days_left} दिन शेष) है; कुल ${logisticsOpportunities.length} स्टेशनों पर ₹${fmtInt(urgentDailyRiskRs)}/दिन की सक्रिय बिक्री जोखिम में है।`,
        explanation: `${fmtInt(topLog.recommended_refill_ltr)} L की मात्रा उपलब्ध उलेज (${fmtInt(topLog.available_ullage_ltr)} L = ${fmtInt(topLog.installed_tank_ltr)} L टैंक − ${fmtInt(topLog.closing_dip_ltr)} L डिप) के भीतर है।`,
        proof_summary: `${topLog.erp_code}: ${fmtInt(topLog.closing_dip_ltr)} L डिप ÷ ${fmtInt(topLog.daily_burn_lpd)} L/दिन = ${topLog.smart_days_left} दिन शेष; ₹${fmtInt(topLog.protected_rs_per_day)}/दिन की सुरक्षा (कुल ${logisticsOpportunities.length} स्टेशनों पर ₹${fmtInt(urgentDailyRiskRs)}/दिन)।`,
        projection_narrative: `तथ्य: ${topLog.erp_code} पर ${fmtInt(topLog.daily_burn_lpd)} L/दिन (₹${fmtInt(topLog.protected_rs_per_day)}/दिन) और ${logisticsOpportunities.length} स्टेशनों पर ₹${fmtInt(urgentDailyRiskRs)}/दिन की सक्रिय बिक्री सुरक्षित रहती है।`,
        what_happens_if_ignored: `${fmtInt(topLog.closing_dip_ltr)} L डिप ${fmtInt(topLog.daily_burn_lpd)} L/दिन की दर से ${topLog.smart_days_left} दिन में समाप्त हो जाएगा, जिससे ₹${fmtInt(topLog.protected_rs_per_day)}/दिन की बिक्री रुकेगी।`,
        standard_operating_practice: 'टैंकर डिस्पैच से पहले भौतिक डिप गेज की पुष्टि करें।',
      },
      confidence: logConf.level,
      confidence_score: logConf.score,
      confidence_breakdown: logConf,
      owner: 'Central Logistics Hub',
      verified_by_guard: true,
    });
  }

  // 5. Data Analyst Methodology & Proof Governance Card
  baselineRecommendations.push({
    id: 'REC-DATA-01',
    persona: 'analyst',
    claim_type: 'Fact Only',
    priority: 'P2 - Weekly',
    scope_type: 'Network',
    target_entity: `Model & Proof Governance (${historyDays} DB Days, n=${captureBacktest.sample_count} Capture Samples)`,
    decision_title: `Align 7-day procurement (${fmtInt(next7dPred)} L forecast) with observed tank ceilings and backtested capture rates`,
    action_plan: `Schedule bulk procurement against the ${fmtInt(next7dPred)} L 7-day forecast (${backtestDays} walk-forward days) and enforce observed tank ceilings (7.5 KL P90: ${fmtInt(tank75P90)} L/day, 10 KL P90: ${fmtInt(tank100P90)} L/day, 20 KL P90: ${fmtInt(tank200P90)} L/day) when setting targets across ${telemetry.stations_total} stations.`,
    reason_why: `Walk-forward evaluation across ${backtestDays} days (${historyDays} total database days) yields MAPE ${mape !== null ? `${mape}%` : '0%'}, while ${captureBacktest.sample_count} historical station-anchor samples measure actual 30-day gap closure.`,
    explanation: projectionAvailable
      ? `Measured 30-day capture rates are ${consRatePct}% (P25), ${medianRatePct}% (P50), and ${stretchRatePct}% (P75) across ${captureBacktest.sample_count} samples, eliminating arbitrary percentage assumptions.`
      : `Current capture sample count is ${captureBacktest.sample_count} (minimum 20 required), so 30-day ranges are automatically withheld rather than guessed.`,
    proof_summary: `7-day forecast: ${fmtInt(next7dPred)} L (MAPE ${mape !== null ? `${mape}%` : '0%'}, ${backtestDays} days); tank P90 ceilings: ${fmtInt(tank75P90)} / ${fmtInt(tank100P90)} / ${fmtInt(tank200P90)} L/day; capture n=${captureBacktest.sample_count}.`,
    standard_operating_practice: 'Re-run walk-forward calibration automatically after each daily T-1 sales upload.',
    evidence_ids: ['EV-FCST-METHOD', 'EV-METHOD-CAPTURE', 'EV-METHOD-CEILING', 'EV-NET-01'],
    what_happens_if_done: {
      label: 'Projection',
      projection_available: false,
      capture_evidence_id: 'EV-METHOD-CAPTURE',
      timeline: '7 Days',
      conservative_litres_30d: null,
      stretch_litres_30d: null,
      conservative_rs_30d: null,
      stretch_rs_30d: null,
      projection_basis: `Walk-forward backtest (${backtestDays} days) and observed ceiling audit (${historyDays} days)`,
      narrative: `Fact: anchors planning to ${fmtInt(next7dPred)} L 7-day demand forecast and ${fmtInt(totalVerifiedUpsideLpd)} L/day verified station potential across ${telemetry.stations_total} stations.`,
    },
    what_happens_if_ignored: `Targets set without observed ceilings (${fmtInt(tank75P90)} / ${fmtInt(tank100P90)} / ${fmtInt(tank200P90)} L/day) distort station benchmarks across ${telemetry.stations_total} outlets.`,
    hi: {
      decision_title: `7-दिन की खरीद (${fmtInt(next7dPred)} L पूर्वानुमान) को वास्तविक टैंक सीमा और बैकटेस्टेड कैप्चर दरों से जोड़ें`,
      action_plan: `${fmtInt(next7dPred)} L के 7-दिन पूर्वानुमान (${backtestDays} वॉक-फॉरवर्ड दिन) के अनुसार आपूर्ति नियोजित करें और ${telemetry.stations_total} स्टेशनों पर टैंक P90 सीमा (7.5 KL: ${fmtInt(tank75P90)} L/दिन, 10 KL: ${fmtInt(tank100P90)} L/दिन, 20 KL: ${fmtInt(tank200P90)} L/दिन) लागू करें।`,
      reason_why: `${historyDays} डेटाबेस दिनों में ${backtestDays} दिनों के वॉक-फॉरवर्ड परीक्षण से MAPE ${mape !== null ? `${mape}%` : '0%'} प्राप्त हुआ है और ${captureBacktest.sample_count} सैंपलों से वास्तविक 30-दिन कैप्चर मापा गया है।`,
      explanation: projectionAvailable
        ? `${captureBacktest.sample_count} सैंपलों में मापी गई 30-दिन कैप्चर दरें ${consRatePct}% (P25), ${medianRatePct}% (P50), और ${stretchRatePct}% (P75) हैं।`
        : `वर्तमान सैंपल संख्या ${captureBacktest.sample_count} (न्यूनतम 20 आवश्यक) होने के कारण 30-दिन रेंज अनुमानित नहीं की गई है।`,
      proof_summary: `7-दिन पूर्वानुमान: ${fmtInt(next7dPred)} L (MAPE ${mape !== null ? `${mape}%` : '0%'}, ${backtestDays} दिन); टैंक P90 सीमा: ${fmtInt(tank75P90)} / ${fmtInt(tank100P90)} / ${fmtInt(tank200P90)} L/दिन; सैंपल n=${captureBacktest.sample_count}।`,
      projection_narrative: `तथ्य: ${telemetry.stations_total} स्टेशनों के लिए ${fmtInt(next7dPred)} L 7-दिन पूर्वानुमान और +${fmtInt(totalVerifiedUpsideLpd)} L/दिन प्रमाणित क्षमता स्थापित करता है।`,
      what_happens_if_ignored: `वास्तविक टैंक सीमा (${fmtInt(tank75P90)} / ${fmtInt(tank100P90)} / ${fmtInt(tank200P90)} L/दिन) के बिना ${telemetry.stations_total} स्टेशनों के लक्ष्य असंतुलित रहेंगे।`,
      standard_operating_practice: 'प्रत्येक T-1 बिक्री अपलोड के बाद वॉक-फॉरवर्ड मॉडल स्वतः अपडेट करें।',
    },
    confidence: netConfidence.level,
    confidence_score: netConfidence.score,
    confidence_breakdown: netConfidence,
    owner: 'Data Analyst / MIS Desk',
    verified_by_guard: true,
  });

  return {
    date: telemetry.date,
    generated_at: new Date().toISOString(),
    methodology: {
      capture_backtest: captureBacktest,
      ceiling_rule:
        'ceiling = min(installed_tank_ltr, max(station_best_7d_avg_120d, same_tank_peers_P90_best_7d_avg_120d))',
      confidence_formula:
        'score = 40·min(1, peers/10) + 30·min(1, history_days/90) + 30·(1 − min(1, backtest_MAPE/25))',
      lost_sales_source: 'StationRecord.estimated_lost_litres & estimated_lost_revenue_rs (Master Dashboard parity)',
    },
    network_summary: {
      total_stations: telemetry.stations_total,
      active_stations: telemetry.stations_with_sale,
      zero_sale_stations: telemetry.zero_sale_count,
      current_daily_litres: Math.round(telemetry.total_sale_qty),
      current_daily_collection_rs: Math.round(telemetry.total_collection),
      chronic_zero_lost_litres: totalChronicLostLitres,
      chronic_zero_lost_revenue_rs: totalChronicLostRs,
      total_verified_daily_upside_lpd: totalVerifiedUpsideLpd,
      projection_available: projectionAvailable,
      total_conservative_30d_litres: totalCons30L,
      total_stretch_30d_litres: totalStretch30L,
      total_conservative_30d_rs: totalCons30Rs,
      total_stretch_30d_rs: totalStretch30Rs,
      urgent_refill_stations_count: logisticsOpportunities.length,
      urgent_daily_revenue_at_risk_rs: urgentDailyRiskRs,
      scheme_daily_gap_rs: dailyGapRs,
      scheme_30d_gap_rs: gap30dRs,
      forecast_mape_pct: mape,
      history_days_analyzed: historyDays,
    },
    board_memo_en: boardMemoEn,
    board_memo_hi: boardMemoHi,
    evidence_ledger: evidenceLedger,
    state_potentials: statePotentials,
    tm_potentials: tmPotentials,
    station_potentials: stationPotentials,
    logistics_opportunities: logisticsOpportunities,
    baseline_recommendations: baselineRecommendations,
  };
}
