import type {
  ExecutiveTelemetry,
  MorningStoryCard,
  StationRecord,
} from '../types.js';
import type { UnitEconomicsResult } from './unitEconomics.js';
import productConfig from '../../../product-config.json';
import { fmtCurrency, fmtPct, fmtQty } from './formatting.js';

function resolveDoDDelta(station: StationRecord, operatingDate: string): number | null {
  if (!Number.isFinite(station.sale_qty)) {
    return null;
  }
  if (typeof station.dod_delta_qty === 'number' && Number.isFinite(station.dod_delta_qty)) {
    return station.dod_delta_qty;
  }
  if (
    typeof station.prev_day_sale_qty === 'number' &&
    Number.isFinite(station.prev_day_sale_qty)
  ) {
    return station.sale_qty - station.prev_day_sale_qty;
  }
  const priorDays = (station.recent_7d_sales || []).filter(
    (d) => (!operatingDate || d.date < operatingDate) && Number.isFinite(d.sale_qty),
  );
  if (priorDays.length > 0) {
    const sorted = [...priorDays].sort((a, b) => b.date.localeCompare(a.date));
    return station.sale_qty - sorted[0].sale_qty;
  }
  return null;
}

function buildRecordBreakerCard(telemetry: ExecutiveTelemetry): MorningStoryCard {
  const activeStations = (telemetry.all_stations || []).filter(
    (s) => Number.isFinite(s.sale_qty) && s.sale_qty > 0,
  );
  const activeTopPerforming = (telemetry.top_performing_stations || []).filter(
    (s) => Number.isFinite(s.sale_qty) && s.sale_qty > 0,
  );
  if (activeStations.length === 0 && activeTopPerforming.length === 0) {
    return {
      id: 'story-record_breaker',
      category: 'record_breaker',
      title: 'Record Breaker',
      headline: 'No active station sales recorded',
      metricLabel: 'DoD Surge / Top Volume',
      metricValue: 'Insufficient Data',
      subtext: 'Upload active station sales telemetry to surface top volume surges.',
      entityName: 'Network',
      severity: 'info',
      hasSufficientData: false,
      insufficientDataReason: 'No active station sales recorded for this operating date.',
    };
  }

  let bestSurge: { station: StationRecord; delta: number } | null = null;
  for (const s of activeStations) {
    const delta = resolveDoDDelta(s, telemetry.date);
    if (delta !== null && delta > 0) {
      if (!bestSurge || delta > bestSurge.delta) {
        bestSurge = { station: s, delta };
      }
    }
  }

  if (bestSurge) {
    const s = bestSurge.station;
    const prevQty = s.sale_qty - bestSurge.delta;
    const pctStr =
      prevQty > 0 ? ` (+${((bestSurge.delta / prevQty) * 100).toFixed(0)}%)` : '';
    return {
      id: 'story-record_breaker',
      category: 'record_breaker',
      title: 'Record Breaker',
      headline: `${s.alds_name} surged +${fmtQty(bestSurge.delta)} L${pctStr}`,
      metricLabel: 'DoD Volume Surge',
      metricValue: `+${fmtQty(bestSurge.delta)} L`,
      subtext: `${s.erp_code} • ${s.state} • TM ${s.tm || 'Unassigned'} (${fmtQty(s.sale_qty)} L today)`,
      entityName: s.alds_name,
      erp_code: s.erp_code,
      tm: s.tm,
      state: s.state,
      severity: 'positive',
      hasSufficientData: true,
    };
  }

  const targetBeats = activeStations
    .filter((s) => (s.daily_target || 0) > 0 && s.sale_qty >= (s.daily_target || 0))
    .sort((a, b) => b.sale_qty - (b.daily_target || 0) - (a.sale_qty - (a.daily_target || 0)));

  const topStation =
    targetBeats[0] ??
    [...activeStations].sort((a, b) => b.sale_qty - a.sale_qty)[0] ??
    activeTopPerforming[0];

  const surplus =
    (topStation.daily_target || 0) > 0
      ? topStation.sale_qty - (topStation.daily_target || 0)
      : null;

  return {
    id: 'story-record_breaker',
    category: 'record_breaker',
    title: 'Record Breaker',
    headline:
      surplus !== null && surplus >= 0
        ? `${topStation.alds_name} beat target by +${fmtQty(surplus)} L`
        : `${topStation.alds_name} led network at ${fmtQty(topStation.sale_qty)} L`,
    metricLabel: surplus !== null && surplus >= 0 ? 'Target Surplus' : 'Top Daily Sale',
    metricValue:
      surplus !== null && surplus >= 0
        ? `+${fmtQty(surplus)} L`
        : `${fmtQty(topStation.sale_qty)} L`,
    subtext: `${topStation.erp_code} • ${topStation.state} • TM ${topStation.tm || 'Unassigned'} (${fmtQty(topStation.sale_qty)} L)`,
    entityName: topStation.alds_name,
    erp_code: topStation.erp_code,
    tm: topStation.tm,
    state: topStation.state,
    severity: 'positive',
    hasSufficientData: true,
  };
}

function buildBiggestCrashCard(telemetry: ExecutiveTelemetry): MorningStoryCard {
  const stations = telemetry.all_stations || [];
  let hasPriorHistory = (telemetry.top_declining_stations?.length ?? 0) > 0;

  let worstStationDrop: { station: StationRecord; delta: number } | null = null;
  for (const s of stations) {
    const delta = resolveDoDDelta(s, telemetry.date);
    if (delta !== null) {
      hasPriorHistory = true;
      if (delta < 0 && (!worstStationDrop || delta < worstStationDrop.delta)) {
        worstStationDrop = { station: s, delta };
      }
    }
  }

  if (!hasPriorHistory) {
    return {
      id: 'story-biggest_crash',
      category: 'biggest_crash',
      title: 'Biggest Crash',
      headline: 'Prior-day comparison unavailable',
      metricLabel: 'DoD Volume Drop',
      metricValue: 'Insufficient Data',
      subtext: 'Need at least 2 daily uploads to detect day-over-day station crashes.',
      entityName: 'Network',
      severity: 'info',
      hasSufficientData: false,
      insufficientDataReason:
        'Prior-day station sales history is unavailable to identify day-over-day crashes.',
    };
  }

  if (worstStationDrop) {
    const s = worstStationDrop.station;
    const dropAbs = Math.abs(worstStationDrop.delta);
    const prevQty = s.sale_qty - worstStationDrop.delta;
    const pctStr = prevQty > 0 ? ` (-${((dropAbs / prevQty) * 100).toFixed(0)}%)` : '';
    const isCritical = s.sale_qty === 0 || (prevQty > 0 && dropAbs / prevQty >= 0.4);
    return {
      id: 'story-biggest_crash',
      category: 'biggest_crash',
      title: 'Biggest Crash',
      headline: `${s.alds_name} dropped -${fmtQty(dropAbs)} L${pctStr}`,
      metricLabel: 'Steepest DoD Drop',
      metricValue: `-${fmtQty(dropAbs)} L`,
      subtext: `${s.erp_code} • ${s.state} • TM ${s.tm || 'Unassigned'} (${fmtQty(s.sale_qty)} L today)`,
      entityName: s.alds_name,
      erp_code: s.erp_code,
      tm: s.tm,
      state: s.state,
      severity: isCritical ? 'critical' : 'warning',
      hasSufficientData: true,
    };
  }

  const declining = [...(telemetry.top_declining_stations || [])].sort(
    (a, b) => b.drop_litres - a.drop_litres,
  )[0];
  if (declining && declining.drop_litres > 0) {
    const matchedStation = stations.find((s) => s.erp_code === declining.code);
    const tmName = matchedStation?.tm;
    return {
      id: 'story-biggest_crash',
      category: 'biggest_crash',
      title: 'Biggest Crash',
      headline: `${declining.name} fell -${fmtQty(declining.drop_litres)} L (-${declining.drop_pct.toFixed(0)}%)`,
      metricLabel: 'Steepest Drop vs Baseline',
      metricValue: `-${fmtQty(declining.drop_litres)} L`,
      subtext: `${declining.code} • ${declining.state}${tmName ? ` • TM ${tmName}` : ''} (${fmtQty(declining.current_sale)} L today)`,
      entityName: declining.name,
      erp_code: declining.code,
      tm: tmName,
      state: declining.state,
      severity: declining.current_sale === 0 || declining.drop_pct >= 40 ? 'critical' : 'warning',
      hasSufficientData: true,
    };
  }

  return {
    id: 'story-biggest_crash',
    category: 'biggest_crash',
    title: 'Biggest Crash',
    headline: 'No day-over-day volume crashes',
    metricLabel: 'DoD Volume Drop',
    metricValue: '0 Drops',
    subtext: 'All tracked stations held or improved volume versus prior operating day.',
    entityName: 'Network',
    severity: 'positive',
    hasSufficientData: true,
  };
}

function buildRankClimberCard(telemetry: ExecutiveTelemetry): MorningStoryCard {
  const gamificationEntries = telemetry.tm_gamification?.entries || [];
  const withGamificationDelta = gamificationEntries.filter(
    (e) => typeof e.rankDelta === 'number' && Number.isFinite(e.rankDelta),
  );

  if (withGamificationDelta.length > 0) {
    const sorted = [...withGamificationDelta].sort(
      (a, b) => (b.rankDelta ?? 0) - (a.rankDelta ?? 0) || b.mtdPct - a.mtdPct,
    );
    const top = sorted[0];
    if ((top.rankDelta ?? 0) > 0) {
      const delta = top.rankDelta ?? 0;
      return {
        id: 'story-rank_climber',
        category: 'rank_climber',
        title: 'Rank Climber',
        headline: `${top.tm} climbed ▲${delta} ${delta === 1 ? 'rank' : 'ranks'} to #${top.rank}`,
        metricLabel: 'TM Rank Movement',
        metricValue: `▲${delta} ${delta === 1 ? 'Rank' : 'Ranks'}`,
        subtext: `${top.primaryState} • MTD ${fmtPct(top.mtdPct)} • ${fmtQty(top.totalSaleQty)} L`,
        entityName: top.tm,
        tm: top.tm,
        state: top.primaryState,
        severity: 'positive',
        hasSufficientData: true,
      };
    }

    return {
      id: 'story-rank_climber',
      category: 'rank_climber',
      title: 'Rank Climber',
      headline: 'Leaderboard positions held steady',
      metricLabel: 'TM Rank Movement',
      metricValue: 'Rank Held',
      subtext: `${top.tm} leads at #${top.rank} (${fmtPct(top.mtdPct)} MTD).`,
      entityName: top.tm,
      tm: top.tm,
      state: top.primaryState,
      severity: 'info',
      hasSufficientData: true,
    };
  }

  const tmsWithDelta = (telemetry.tm_summary || []).filter(
    (t) => typeof t.rank_delta === 'number' && Number.isFinite(t.rank_delta),
  );
  if (tmsWithDelta.length === 0) {
    return {
      id: 'story-rank_climber',
      category: 'rank_climber',
      title: 'Rank Climber',
      headline: 'TM rank history unavailable',
      metricLabel: 'TM Rank Movement',
      metricValue: 'Insufficient Data',
      subtext: 'Prior-day TM rank snapshots are needed to measure rank climbs.',
      entityName: 'TM Leaderboard',
      severity: 'info',
      hasSufficientData: false,
      insufficientDataReason:
        'Prior-day TM rank snapshot is unavailable to compute rank climbers.',
    };
  }

  const sortedTms = [...tmsWithDelta].sort(
    (a, b) => (b.rank_delta ?? 0) - (a.rank_delta ?? 0) || b.efficiency_pct - a.efficiency_pct,
  );
  const topTm = sortedTms[0];
  const delta = topTm.rank_delta ?? 0;

  if (delta > 0) {
    return {
      id: 'story-rank_climber',
      category: 'rank_climber',
      title: 'Rank Climber',
      headline: `${topTm.tm} climbed ▲${delta} ${delta === 1 ? 'rank' : 'ranks'}${topTm.rank ? ` to #${topTm.rank}` : ''}`,
      metricLabel: 'TM Rank Movement',
      metricValue: `▲${delta} ${delta === 1 ? 'Rank' : 'Ranks'}`,
      subtext: `${topTm.primary_state || 'Network'} • ${fmtPct(topTm.efficiency_pct)} eff • ${fmtQty(topTm.total_sale_qty)} L`,
      entityName: topTm.tm,
      tm: topTm.tm,
      state: topTm.primary_state,
      severity: 'positive',
      hasSufficientData: true,
    };
  }

  return {
    id: 'story-rank_climber',
    category: 'rank_climber',
    title: 'Rank Climber',
    headline: 'Leaderboard positions held steady',
    metricLabel: 'TM Rank Movement',
    metricValue: 'Rank Held',
    subtext: `${topTm.tm} (${fmtPct(topTm.efficiency_pct)} eff) maintained rank position.`,
    entityName: topTm.tm,
    tm: topTm.tm,
    state: topTm.primary_state,
    severity: 'info',
    hasSufficientData: true,
  };
}

function buildCashRedFlagCard(
  telemetry: ExecutiveTelemetry,
  unitEconomics?: Partial<UnitEconomicsResult> | null,
): MorningStoryCard {
  const cashRisk = unitEconomics?.cashRisk ?? telemetry.cash_risk;
  if (
    !cashRisk ||
    (cashRisk.totalDigitalRs <= 0 &&
      cashRisk.totalCashExposureRs <= 0 &&
      cashRisk.flaggedStations.length === 0)
  ) {
    return {
      id: 'story-cash_red_flag',
      category: 'cash_red_flag',
      title: 'Cash Red Flag',
      headline: 'Payment-split telemetry unavailable',
      metricLabel: 'Cash-in-Hand Exposure',
      metricValue: 'Insufficient Data',
      subtext: 'Paytm and net cash collection splits are required to audit cash exposure.',
      entityName: 'Network',
      severity: 'info',
      hasSufficientData: false,
      insufficientDataReason:
        'Collection and payment-split telemetry (Paytm and net cash collection) are unavailable for cash-risk detection.',
    };
  }

  if (cashRisk.flaggedStations.length > 0) {
    const top = cashRisk.flaggedStations[0];
    const hasShift = top.cash_spike_pct >= 15;
    return {
      id: 'story-cash_red_flag',
      category: 'cash_red_flag',
      title: 'Cash Red Flag',
      headline: hasShift
        ? `${top.alds_name} shifted +${top.cash_spike_pct.toFixed(1)}% to cash (${fmtCurrency(top.net_cash_collection)})`
        : `${top.alds_name} flagged at ${top.cash_pct.toFixed(1)}% cash (${fmtCurrency(top.net_cash_collection)})`,
      metricLabel: hasShift ? 'Digital-to-Cash Shift' : 'Cash Exposure',
      metricValue: hasShift
        ? `+${top.cash_spike_pct.toFixed(1)}% Cash`
        : `${top.cash_pct.toFixed(1)}% Cash`,
      subtext: `${top.erp_code} • ${top.state} • TM ${top.tm || 'Unassigned'} • ${top.risk_reasons[0] || 'Review cash deposit'}`,
      entityName: top.alds_name,
      erp_code: top.erp_code,
      tm: top.tm,
      state: top.state,
      severity: top.risk_level === 'High' ? 'critical' : 'warning',
      hasSufficientData: true,
    };
  }

  return {
    id: 'story-cash_red_flag',
    category: 'cash_red_flag',
    title: 'Cash Red Flag',
    headline: `No cash-spike or mismatch red flags (${cashRisk.networkDigitalPct.toFixed(1)}% digital)`,
    metricLabel: 'Network Cash Share',
    metricValue: `${cashRisk.networkCashPct.toFixed(1)}% Cash`,
    subtext: `Total cash exposure ${fmtCurrency(cashRisk.totalCashExposureRs)} of ${fmtCurrency(cashRisk.totalCollectionRs)} collected.`,
    entityName: 'Network',
    severity: 'positive',
    hasSufficientData: true,
  };
}

function buildDryOutCountdownCard(telemetry: ExecutiveTelemetry): MorningStoryCard {
  const criticalDays = productConfig.analytics.stockoutCriticalDays ?? 1.5;
  const warningDays = productConfig.analytics.stockoutWarningDays ?? 3.0;

  interface DryOutCandidate {
    erp_code: string;
    name: string;
    state: string;
    tm?: string;
    daysLeft: number;
    stockLtr: number;
    burnLpd: number;
    dryoutLabel?: string;
  }

  const candidates: DryOutCandidate[] = [];

  for (const s of telemetry.all_stations || []) {
    const burn =
      Number.isFinite(s.rolling_7d_burn) && (s.rolling_7d_burn ?? 0) > 0
        ? s.rolling_7d_burn!
        : Number.isFinite(s.sale_qty) && s.sale_qty > 0
          ? s.sale_qty
          : 0;
    const days = s.smart_days_left ?? s.days_left;
    if (burn > 0 && typeof days === 'number' && Number.isFinite(days) && days >= 0) {
      candidates.push({
        erp_code: s.erp_code,
        name: s.alds_name,
        state: s.state,
        tm: s.tm,
        daysLeft: days,
        stockLtr: Number.isFinite(s.closing_dip_in_ltr) ? s.closing_dip_in_ltr! : 0,
        burnLpd: burn,
        dryoutLabel: s.expected_dryout_label,
      });
    }
  }

  for (const r of telemetry.stockout_risk_stations || []) {
    if (Number.isFinite(r.days_left) && r.days_left >= 0) {
      const exists = candidates.some((c) => c.erp_code === r.code);
      if (!exists) {
        candidates.push({
          erp_code: r.code,
          name: r.name,
          state: r.state,
          daysLeft: r.days_left,
          stockLtr: r.stock_ltr,
          burnLpd: r.daily_burn_ltr,
        });
      }
    }
  }

  if (candidates.length === 0) {
    return {
      id: 'story-dry_out_countdown',
      category: 'dry_out_countdown',
      title: 'Dry-Out Countdown',
      headline: 'Tank cover telemetry unavailable',
      metricLabel: 'Lowest Stock Cover',
      metricValue: 'Insufficient Data',
      subtext: 'Closing dip and burn-rate data are required to compute dry-out countdown.',
      entityName: 'Network',
      severity: 'info',
      hasSufficientData: false,
      insufficientDataReason: 'Closing dip and daily burn telemetry are unavailable.',
    };
  }

  candidates.sort((a, b) => a.daysLeft - b.daysLeft || a.stockLtr - b.stockLtr);
  const lowest = candidates[0];
  const severity: MorningStoryCard['severity'] =
    lowest.daysLeft < criticalDays
      ? 'critical'
      : lowest.daysLeft < warningDays
        ? 'warning'
        : 'positive';

  const daysRounded = lowest.daysLeft.toFixed(1);
  return {
    id: 'story-dry_out_countdown',
    category: 'dry_out_countdown',
    title: 'Dry-Out Countdown',
    headline:
      severity === 'positive'
        ? `Healthiest runway: ${lowest.name} lowest at ${daysRounded}d cover`
        : `${lowest.name} has ${daysRounded} days of stock left`,
    metricLabel: 'Lowest Tank Cover',
    metricValue: `${daysRounded} Days`,
    subtext: `${lowest.erp_code} • ${lowest.state}${lowest.tm ? ` • TM ${lowest.tm}` : ''} • Dip ${fmtQty(lowest.stockLtr)} L (${fmtQty(lowest.burnLpd)} L/d burn)${lowest.dryoutLabel ? ` • ${lowest.dryoutLabel}` : ''}`,
    entityName: lowest.name,
    erp_code: lowest.erp_code,
    tm: lowest.tm,
    state: lowest.state,
    severity,
    hasSufficientData: true,
  };
}

export function buildMorningStories(
  telemetry: ExecutiveTelemetry,
  unitEconomics?: Partial<UnitEconomicsResult> | null,
): MorningStoryCard[] {
  return [
    buildRecordBreakerCard(telemetry),
    buildBiggestCrashCard(telemetry),
    buildRankClimberCard(telemetry),
    buildCashRedFlagCard(telemetry, unitEconomics),
    buildDryOutCountdownCard(telemetry),
  ];
}
