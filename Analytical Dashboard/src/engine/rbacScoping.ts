import type {
  ActionLedgerItem,
  ActionLedgerSummary,
  DatabaseDiagnostics,
  ExecutiveTelemetry,
  StationRecord,
} from '../types.js';
import {
  getStatePeriodView,
  getTMPeriodView,
  getTypePeriodView,
  normalizeStateCode,
} from './analyticsViews.js';
import type { AuthenticatedUser } from './authService.js';
import type { ExecutiveRecommendationReport } from './recommendationAdvisor.js';

function redactDbDiagnostics(diag?: DatabaseDiagnostics): DatabaseDiagnostics | undefined {
  if (!diag) return undefined;
  return {
    connected: diag.connected,
    engine: diag.engine,
    connection_string: '',
    host: '',
    port: 0,
    database: '',
    user: '',
    active_source: diag.active_source,
    latest_date: diag.latest_date,
    server_timestamp: diag.server_timestamp,
  };
}

function summarizeLedgerEntries(asOfDate: string, items: ActionLedgerItem[]): ActionLedgerSummary {
  const open = items.filter((e) => e.status === 'OPEN');
  const closed = items.filter((e) => e.status === 'CLOSED');
  return {
    asOfDate,
    closedCount: closed.length,
    closedRecoveredLitres: closed.reduce((s, e) => s + Number(e.recovered_litres || 0), 0),
    closedRecoveredRs: closed.reduce((s, e) => s + Number(e.recovered_rs || 0), 0),
    ignoredCount: open.length,
    day2PlusIgnoredCount: open.filter((e) => Number(e.ignored_days || 0) >= 2).length,
    dailyBledRs: open.reduce((s, e) => s + Number(e.daily_impact_rs || 0), 0),
    cumulativeLossRs: open.reduce((s, e) => s + Number(e.cumulative_loss_rs || 0), 0),
    items,
  };
}

function redactStationFinancials(s: StationRecord): StationRecord {
  const cloned: StationRecord = { ...s };
  cloned.collection = 0;
  cloned.net_total_collection = 0;
  cloned.net_cash_collection = 0;
  cloned.paytm = 0;
  cloned.free_sale_rupees = 0;
  cloned.free_sale = 0;
  cloned.sale_amount = 0;
  cloned.collection_check = 0;
  cloned.scheme = 0;
  cloned.scheme_as_per_ho = 0;
  cloned.discount = 0;
  cloned.diff = 0;
  cloned.other = 0;
  cloned.estimated_lost_revenue_rs = 0;
  return cloned;
}

function recomputeTelemetryFromStations(
  base: ExecutiveTelemetry,
  scopedStations: StationRecord[],
  allowedErps: Set<string>,
  allowedStates: Set<string> | null,
  tmFilterLower: string | null,
): ExecutiveTelemetry {
  const totalSaleQty = scopedStations.reduce((s, st) => s + Number(st.sale_qty || 0), 0);
  const totalCollection = scopedStations.reduce(
    (s, st) => s + Number(st.net_total_collection || st.collection || 0),
    0,
  );
  const totalPaytm = scopedStations.reduce((s, st) => s + Number(st.paytm || 0), 0);
  const totalCash = scopedStations.reduce((s, st) => s + Number(st.net_cash_collection || 0), 0);
  const totalFreeLitres = scopedStations.reduce((s, st) => s + Number(st.free_sale_litres || 0), 0);
  const totalFreeRs = scopedStations.reduce((s, st) => s + Number(st.free_sale_rupees || 0), 0);
  const activeCount = scopedStations.filter((st) => Number(st.sale_qty || 0) > 0).length;
  const zeroSaleStations = scopedStations.filter((st) => Number(st.sale_qty || 0) <= 0);

  let rspNum = 0;
  let rspDen = 0;
  for (const st of scopedStations) {
    const qty = Number(st.sale_qty || 0);
    const rate = Number(st.new_rate || st.erp_rate || 0);
    if (qty > 0 && rate > 0) {
      rspNum += qty * rate;
      rspDen += qty;
    }
  }
  const avgRsp = rspDen > 0 ? Number((rspNum / rspDen).toFixed(2)) : base.average_rsp;
  const effRsp = totalSaleQty > 0 ? Number((totalCollection / totalSaleQty).toFixed(2)) : 0;

  const tmTotalTargets = base.tm_target_meta?.tm_total_targets;
  const tmAvgTargets = base.tm_target_meta?.tm_avg_targets;

  const statesSummary = getStatePeriodView(scopedStations);
  const tmSummary = getTMPeriodView(scopedStations, tmAvgTargets, tmTotalTargets);
  const typeSummary = getTypePeriodView(scopedStations);

  const sortedBySaleDesc = [...scopedStations].sort((a, b) => Number(b.sale_qty || 0) - Number(a.sale_qty || 0));
  const sortedActiveAsc = scopedStations
    .filter((s) => Number(s.sale_qty || 0) > 0)
    .sort((a, b) => Number(a.sale_qty || 0) - Number(b.sale_qty || 0));

  const scopedActionItems = (base.action_ledger?.items || []).filter((entry) => {
    if (entry.erp_code && allowedErps.has(entry.erp_code.trim().toUpperCase())) return true;
    if (tmFilterLower && entry.tm && entry.tm.trim().toLowerCase() === tmFilterLower) return true;
    if (allowedStates && entry.state && allowedStates.has(normalizeStateCode(entry.state))) return true;
    return false;
  });

  const scopedNotes = (base.recent_field_notes || []).filter((note) =>
    allowedErps.has(String(note.erp_code || '').trim().toUpperCase()),
  );

  const scopedMonthly = (base.station_monthly_sales || []).filter((m) =>
    allowedErps.has(String(m.erp_code || '').trim().toUpperCase()),
  );

  const scopedStockout = (base.stockout_risk_stations || []).filter((s) =>
    allowedErps.has(String(s.code || '').trim().toUpperCase()),
  );

  const scopedDeclining = (base.top_declining_stations || []).filter((s) =>
    allowedErps.has(String(s.code || '').trim().toUpperCase()),
  );

  const scopedStateForecasts = allowedStates
    ? (base.state_forecasts || []).filter((sf) => allowedStates.has(normalizeStateCode(sf.state)))
    : base.state_forecasts;

  const scopedStories = (base.morning_stories || []).filter((card) => {
    if (card.erp_code && allowedErps.has(card.erp_code.trim().toUpperCase())) return true;
    if (tmFilterLower && card.tm && card.tm.trim().toLowerCase() === tmFilterLower) return true;
    if (allowedStates && card.state && allowedStates.has(normalizeStateCode(card.state))) return true;
    return false;
  });

  const scopedNetContrib = base.net_contribution
    ? {
        ...base.net_contribution,
        topPositiveStations: base.net_contribution.topPositiveStations.filter((st) =>
          allowedErps.has(st.erp_code.trim().toUpperCase()),
        ),
        topMarginDragStations: base.net_contribution.topMarginDragStations.filter((st) =>
          allowedErps.has(st.erp_code.trim().toUpperCase()),
        ),
      }
    : undefined;

  const scopedCashRisk = base.cash_risk
    ? {
        ...base.cash_risk,
        flaggedStations: base.cash_risk.flaggedStations.filter((st) =>
          allowedErps.has(st.erp_code.trim().toUpperCase()),
        ),
      }
    : undefined;

  return {
    ...base,
    stations_total: scopedStations.length,
    stations_with_sale: activeCount,
    zero_sale_count: zeroSaleStations.length,
    total_sale_qty: Number(totalSaleQty.toFixed(2)),
    total_collection: Number(totalCollection.toFixed(2)),
    total_paytm_collection: Number(totalPaytm.toFixed(2)),
    total_cash_collection: Number(totalCash.toFixed(2)),
    total_free_sale_litres: Number(totalFreeLitres.toFixed(2)),
    total_free_sale_rupees: Number(totalFreeRs.toFixed(2)),
    average_rsp: avgRsp,
    effective_rsp: effRsp,
    collection_gap_per_l: Number((avgRsp - effRsp).toFixed(2)),
    all_stations: scopedStations,
    zero_sale_stations: zeroSaleStations,
    top_performing_stations: sortedBySaleDesc.slice(0, 10),
    bottom_performing_stations: sortedActiveAsc.slice(0, 10),
    stockout_risk_stations: scopedStockout,
    top_declining_stations: scopedDeclining,
    states_summary: statesSummary,
    tm_summary: tmSummary,
    type_summary: typeSummary,
    station_monthly_sales: scopedMonthly,
    recent_field_notes: scopedNotes,
    state_forecasts: scopedStateForecasts,
    morning_stories: scopedStories,
    net_contribution: scopedNetContrib,
    cash_risk: scopedCashRisk,
    action_ledger: base.action_ledger
      ? summarizeLedgerEntries(base.action_ledger.asOfDate || base.date, scopedActionItems)
      : undefined,
    db_diagnostics: redactDbDiagnostics(base.db_diagnostics),
  };
}

/**
 * Checks whether the authenticated user is authorized to access or mutate a specific station.
 */
export function canUserAccessStation(
  user: AuthenticatedUser,
  station: { state?: string | null; tm?: string | null },
): boolean {
  if (user.role === 'ADMIN' || user.role === 'EXECUTIVE') return true;
  if (user.role === 'STATE_HEAD') {
    const allowed = new Set(user.assignedStates.map((s) => normalizeStateCode(s)));
    if (allowed.size === 0) return false;
    return allowed.has(normalizeStateCode(station.state || ''));
  }
  if (user.role === 'TM') {
    const expectedTm = (user.assignedTm || '').trim().toLowerCase();
    if (!expectedTm) return false;
    return String(station.tm || '').trim().toLowerCase() === expectedTm;
  }
  if (user.role === 'LOGISTICS') {
    if (user.assignedStates.length === 0) return true;
    const allowed = new Set(user.assignedStates.map((s) => normalizeStateCode(s)));
    return allowed.has(normalizeStateCode(station.state || ''));
  }
  return false;
}

/**
 * Applies role-based row-level and column-level redaction to `ExecutiveTelemetry`.
 */
export function scopeTelemetryForUser(
  telemetry: ExecutiveTelemetry,
  user: AuthenticatedUser,
): ExecutiveTelemetry {
  if (user.role === 'ADMIN') {
    return telemetry;
  }
  if (user.role === 'EXECUTIVE') {
    return {
      ...telemetry,
      db_diagnostics: redactDbDiagnostics(telemetry.db_diagnostics),
    };
  }

  if (user.role === 'STATE_HEAD') {
    const allowedStates = new Set(user.assignedStates.map((s) => normalizeStateCode(s)));
    const scopedStations = telemetry.all_stations.filter((st) =>
      allowedStates.has(normalizeStateCode(st.state)),
    );
    const allowedErps = new Set(scopedStations.map((s) => s.erp_code.trim().toUpperCase()));
    return recomputeTelemetryFromStations(telemetry, scopedStations, allowedErps, allowedStates, null);
  }

  if (user.role === 'TM') {
    const tmLower = (user.assignedTm || '').trim().toLowerCase();
    const scopedStations = tmLower
      ? telemetry.all_stations.filter((st) => (st.tm || '').trim().toLowerCase() === tmLower)
      : [];
    const allowedErps = new Set(scopedStations.map((s) => s.erp_code.trim().toUpperCase()));
    return recomputeTelemetryFromStations(telemetry, scopedStations, allowedErps, null, tmLower || '__none__');
  }

  // LOGISTICS: optional state filter + complete financial collection/margin redaction
  const hasStateScope = user.assignedStates.length > 0;
  const allowedStates = hasStateScope
    ? new Set(user.assignedStates.map((s) => normalizeStateCode(s)))
    : null;
  const baseStations = allowedStates
    ? telemetry.all_stations.filter((st) => allowedStates.has(normalizeStateCode(st.state)))
    : telemetry.all_stations;
  const redactedStations = baseStations.map(redactStationFinancials);
  const allowedErps = new Set(redactedStations.map((s) => s.erp_code.trim().toUpperCase()));
  const scoped = recomputeTelemetryFromStations(telemetry, redactedStations, allowedErps, allowedStates, null);

  return {
    ...scoped,
    total_collection: 0,
    total_paytm_collection: 0,
    total_cash_collection: 0,
    total_free_sale_rupees: 0,
    average_rsp: 0,
    effective_rsp: 0,
    collection_gap_per_l: 0,
    net_contribution: undefined,
    cash_risk: undefined,
    states_summary: scoped.states_summary.map((s) => ({
      ...s,
      total_collection: 0,
      effective_rsp: 0,
      nominal_rsp: 0,
      collection_gap_per_l: 0,
      revenue_at_risk: 0,
    })),
    tm_summary: scoped.tm_summary.map((t) => ({
      ...t,
      total_collection: 0,
      total_paytm: 0,
      total_cash: 0,
    })),
    type_summary: scoped.type_summary.map((t) => ({
      ...t,
      total_collection: 0,
    })),
  };
}

/**
 * Scopes AI recommendations & evidence ledger items to the user's RBAC boundary.
 */
export function scopeRecommendationsForUser(
  report: ExecutiveRecommendationReport,
  user: AuthenticatedUser,
  scopedTelemetry?: ExecutiveTelemetry,
): ExecutiveRecommendationReport {
  if (user.role === 'ADMIN' || user.role === 'EXECUTIVE') {
    return report;
  }

  const allowedErps = new Set(
    (scopedTelemetry?.all_stations || []).map((s) => s.erp_code.trim().toUpperCase()),
  );
  const allowedStates = new Set(user.assignedStates.map((s) => normalizeStateCode(s)));
  const tmLower = (user.assignedTm || '').trim().toLowerCase();

  const matchesScope = (item: {
    persona?: string;
    scope_type?: string;
    erp_code?: string;
    state?: string;
    tm?: string;
    target_entity?: string;
  }) => {
    if (user.role === 'LOGISTICS') {
      if (item.persona !== 'logistics' && item.scope_type !== 'Supply Chain') return false;
      if (allowedStates.size > 0 && item.state) {
        return allowedStates.has(normalizeStateCode(item.state));
      }
      return true;
    }
    if (user.role === 'STATE_HEAD') {
      if (item.erp_code && allowedErps.has(item.erp_code.trim().toUpperCase())) return true;
      if (item.state && allowedStates.has(normalizeStateCode(item.state))) return true;
      if (item.target_entity && allowedStates.has(normalizeStateCode(item.target_entity))) return true;
      return false;
    }
    if (user.role === 'TM') {
      if (item.erp_code && allowedErps.has(item.erp_code.trim().toUpperCase())) return true;
      if (tmLower && item.tm && item.tm.trim().toLowerCase() === tmLower) return true;
      if (tmLower && item.target_entity && item.target_entity.trim().toLowerCase() === tmLower) return true;
      return false;
    }
    return false;
  };

  return {
    ...report,
    recommendations: report.recommendations.filter((r) => matchesScope(r)),
    state_potentials:
      user.role === 'STATE_HEAD'
        ? report.state_potentials.filter((s) => allowedStates.has(normalizeStateCode(s.state)))
        : user.role === 'TM'
          ? []
          : report.state_potentials,
    tm_potentials:
      user.role === 'TM'
        ? report.tm_potentials.filter((t) => t.tm.trim().toLowerCase() === tmLower)
        : report.tm_potentials,
    station_potentials: report.station_potentials.filter((st) =>
      allowedErps.size > 0 ? allowedErps.has(st.erp_code.trim().toUpperCase()) : matchesScope(st),
    ),
    logistics_opportunities:
      user.role === 'TM'
        ? report.logistics_opportunities.filter((l) => allowedErps.has(l.erp_code.trim().toUpperCase()))
        : report.logistics_opportunities,
  };
}
