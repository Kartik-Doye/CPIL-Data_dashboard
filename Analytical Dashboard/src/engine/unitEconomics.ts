import type {
  CashRiskStationItem,
  CashRiskSummary,
  MissingDataFlag,
  NetContributionStationItem,
  NetContributionSummary,
  StationRecord,
} from '../types.js';
import productConfig from '../../../product-config.json';

export interface PriorDayPaymentPoint {
  date: string;
  erp_code?: string;
  paytm?: number;
  collection?: number;
  net_total_collection?: number;
  sale_qty?: number;
}

export interface UnitEconomicsConfig {
  operatingModelMarginsPerLitre?: Record<string, number>;
  cashHeavyThresholdPct?: number;
  minCollectionForPaymentMixRs?: number;
  cashSpikeThresholdPct?: number;
  collectionMismatchThresholdRs?: number;
}

export interface UnitEconomicsResult {
  netContribution: NetContributionSummary;
  cashRisk: CashRiskSummary;
}

function finiteNonNeg(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function finiteNum(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
}

function resolveFiniteCollection(netTotalVal: unknown, collectionVal: unknown): number {
  const net = Number(netTotalVal);
  if (Number.isFinite(net) && net > 0) return net;
  const coll = Number(collectionVal);
  if (Number.isFinite(coll) && coll > 0) return coll;
  return 0;
}

function round2(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Number(val.toFixed(2));
}

function round1(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Number(val.toFixed(1));
}

function indexPriorDaysByErp(
  priorDays: PriorDayPaymentPoint[] | Record<string, PriorDayPaymentPoint[]>,
): Map<string, PriorDayPaymentPoint[]> {
  const map = new Map<string, PriorDayPaymentPoint[]>();
  if (Array.isArray(priorDays)) {
    for (const row of priorDays) {
      const code = (row.erp_code || '').trim().toUpperCase();
      if (!code) continue;
      const list = map.get(code) || [];
      list.push(row);
      map.set(code, list);
    }
    return map;
  }

  if (priorDays && typeof priorDays === 'object') {
    for (const [rawCode, rows] of Object.entries(priorDays)) {
      const code = rawCode.trim().toUpperCase();
      if (!code || !Array.isArray(rows)) continue;
      map.set(code, rows);
    }
  }
  return map;
}

export function computeNetContributionAndCashRisk(
  stations: StationRecord[],
  priorDays: PriorDayPaymentPoint[] | Record<string, PriorDayPaymentPoint[]> = [],
  config: UnitEconomicsConfig = {},
): UnitEconomicsResult {
  const marginsMap: Record<string, number> =
    config.operatingModelMarginsPerLitre ??
    (productConfig.analytics.operatingModelMarginsPerLitre as Record<string, number>);
  const hasMarginConfig = Boolean(
    marginsMap &&
      Object.keys(marginsMap).length > 0 &&
      (Number.isFinite(marginsMap.default) ||
        Object.values(marginsMap).some((v) => typeof v === 'number' && Number.isFinite(v))),
  );

  const asOfDate =
    stations.reduce((max, s) => ((s.sale_date || '') > max ? s.sale_date : max), '') || '';

  const netFlags: MissingDataFlag[] = [
    {
      field: 'purchase_cost',
      scope: 'network',
      reason:
        'Wholesale LPG purchase cost / COGS column is not present in sale.xlsx or PostgreSQL sale_tracker.',
      impact: hasMarginConfig
        ? 'Gross margin and Net Contribution use product-config.json operatingModelMarginsPerLitre proxy.'
        : 'No margin proxy configured; Gross Margin and Net Contribution returned as null.',
    },
  ];

  const hasAnyHoScheme = stations.some(
    (s) => Number.isFinite(Number(s.scheme_as_per_ho)) && Number(s.scheme_as_per_ho) > 0,
  );
  if (stations.length > 0 && !hasAnyHoScheme) {
    netFlags.push({
      field: 'scheme_as_per_ho',
      scope: 'network',
      reason: 'Column scheme_as_per_ho is absent or zero across all stations.',
      impact:
        'scheme_ho_variance_rs is reported as null; unauthorized scheme excess cannot be separated from approved HO schemes.',
    });
  }

  let totalSaleLitres = 0;
  let totalGrossMarginRs = 0;
  let totalSchemeDiscountRs = 0;
  let totalDiffRs = 0;
  let totalFreeSaleRs = 0;
  let totalNetContributionRs = 0;

  const netItems: NetContributionStationItem[] = [];

  for (const s of stations) {
    const saleQty = finiteNonNeg(s.sale_qty);
    if (s.sale_qty !== undefined && s.sale_qty !== null && !Number.isFinite(Number(s.sale_qty))) {
      netFlags.push({
        field: 'sale_qty',
        scope: 'station',
        erp_code: s.erp_code,
        alds_name: s.alds_name,
        reason: 'Station sale_qty is non-finite (Infinity or NaN).',
        impact: 'Treated as 0 L rather than propagating non-finite values into Net Contribution.',
      });
    }
    const typeKey = (s.type || '').trim().toUpperCase();
    const hasExplicitTypeMargin = Boolean(
      hasMarginConfig &&
        typeKey &&
        Object.prototype.hasOwnProperty.call(marginsMap, typeKey) &&
        Number.isFinite(marginsMap[typeKey]),
    );
    const marginPerL = hasMarginConfig
      ? hasExplicitTypeMargin
        ? marginsMap[typeKey]
        : Number.isFinite(marginsMap.default)
          ? marginsMap.default
          : 0
      : 0;

    if (hasMarginConfig && !hasExplicitTypeMargin && saleQty > 0) {
      netFlags.push({
        field: 'operating_model_margin_type',
        scope: 'station',
        erp_code: s.erp_code,
        alds_name: s.alds_name,
        reason: `Operating model '${s.type || 'blank'}' has no explicit per-litre margin key in operatingModelMarginsPerLitre.`,
        impact: `Fell back to default margin proxy (₹${marginPerL}/L).`,
      });
    }

    if (saleQty > 0 && finiteNonNeg(s.new_rate) <= 0 && finiteNonNeg(s.erp_rate) <= 0) {
      netFlags.push({
        field: 'new_rate_or_erp_rate',
        scope: 'station',
        erp_code: s.erp_code,
        alds_name: s.alds_name,
        reason: 'Active station is missing both new_rate and erp_rate.',
        impact: 'Rate-based validation cannot be performed for this station.',
      });
    }

    const grossMarginRs = round2(saleQty * marginPerL);
    const schemeRs = finiteNonNeg(s.scheme);
    const diffRs = finiteNum(s.diff);
    const freeSaleRs = finiteNonNeg(s.free_sale_rupees);
    const netContribRs = round2(grossMarginRs - schemeRs - diffRs - freeSaleRs);
    const netContribPerL = saleQty > 0 ? round2(netContribRs / saleQty) : 0;
    const hoSchemeVal = finiteNonNeg(s.scheme_as_per_ho);
    const hasStationHoScheme = hoSchemeVal > 0;
    if (hasAnyHoScheme && schemeRs > 0 && !hasStationHoScheme) {
      netFlags.push({
        field: 'scheme_as_per_ho',
        scope: 'station',
        erp_code: s.erp_code,
        alds_name: s.alds_name,
        reason: 'Station has positive scheme discount while scheme_as_per_ho is zero/missing.',
        impact: 'scheme_ho_variance_rs reported as null for this station.',
      });
    }
    const schemeHoVariance = hasStationHoScheme
      ? round2(schemeRs - hoSchemeVal)
      : null;

    totalSaleLitres += saleQty;
    totalGrossMarginRs += grossMarginRs;
    totalSchemeDiscountRs += schemeRs;
    totalDiffRs += diffRs;
    totalFreeSaleRs += freeSaleRs;
    totalNetContributionRs += netContribRs;

    netItems.push({
      erp_code: s.erp_code,
      alds_name: s.alds_name,
      state: s.state,
      tm: s.tm,
      type: s.type,
      sale_qty: round2(saleQty),
      gross_margin_per_litre: round2(marginPerL),
      gross_margin_rs: grossMarginRs,
      scheme_discount_rs: round2(schemeRs),
      diff_rs: round2(diffRs),
      free_sale_rupees: round2(freeSaleRs),
      net_contribution_rs: netContribRs,
      net_contribution_per_litre: netContribPerL,
      scheme_ho_variance_rs: schemeHoVariance,
    });
  }

  const roundedTotalLitres = round2(totalSaleLitres);
  const summaryGrossMarginRs = hasMarginConfig ? round2(totalGrossMarginRs) : null;
  const summaryNetContributionRs = hasMarginConfig ? round2(totalNetContributionRs) : null;
  const summaryNetContributionPerL =
    hasMarginConfig && roundedTotalLitres > 0 && summaryNetContributionRs !== null
      ? round2(summaryNetContributionRs / roundedTotalLitres)
      : null;

  const topPositiveStations = hasMarginConfig
    ? [...netItems]
        .filter((i) => i.sale_qty > 0 || i.net_contribution_rs > 0)
        .sort((a, b) => b.net_contribution_rs - a.net_contribution_rs)
        .slice(0, 10)
    : [];

  const topMarginDragStations = hasMarginConfig
    ? [...netItems]
        .filter(
          (i) =>
            i.net_contribution_rs < 0 ||
            i.scheme_discount_rs > 0 ||
            i.free_sale_rupees > 0 ||
            i.diff_rs > 0,
        )
        .sort((a, b) => a.net_contribution_rs - b.net_contribution_rs)
        .slice(0, 10)
    : [];

  const netContribution: NetContributionSummary = {
    asOfDate,
    totalSaleLitres: roundedTotalLitres,
    grossMarginRs: summaryGrossMarginRs,
    totalSchemeDiscountRs: round2(totalSchemeDiscountRs),
    totalDiffRs: round2(totalDiffRs),
    totalFreeSaleRs: round2(totalFreeSaleRs),
    netContributionRs: summaryNetContributionRs,
    netContributionPerLitre: summaryNetContributionPerL,
    purchaseCostAvailable: false,
    marginBasis: hasMarginConfig ? 'operating_model_proxy' : 'unavailable',
    topPositiveStations,
    topMarginDragStations,
    missing_data_flags: netFlags,
  };

  // =========================================================================
  // Cash-in-Hand Risk
  // =========================================================================
  const perfCfg = productConfig.analytics.performanceInsights;
  const cashHeavyThresholdPct =
    config.cashHeavyThresholdPct ?? perfCfg.cashHeavyThresholdPct ?? 75;
  const minColl =
    config.minCollectionForPaymentMixRs ?? perfCfg.minCollectionForPaymentMixRs ?? 1000;
  const cashSpikeThresholdPct = config.cashSpikeThresholdPct ?? 15;
  const mismatchThresholdRs = config.collectionMismatchThresholdRs ?? 10;

  const priorIndex = indexPriorDaysByErp(priorDays);
  const cashFlags: MissingDataFlag[] = [];
  let missingPriorPaymentHistoryCount = 0;

  let totalCollectionRs = 0;
  let totalDigitalRs = 0;
  let totalCashExposureRs = 0;
  let highRiskStationCount = 0;
  let digitalToCashShiftCount = 0;
  let collectionMismatchCount = 0;

  const flaggedStations: CashRiskStationItem[] = [];

  for (const s of stations) {
    const netTotal = resolveFiniteCollection(s.net_total_collection, s.collection);
    const paytm = finiteNonNeg(s.paytm);
    const rawCash = Number(s.net_cash_collection);

    let cash = 0;
    if (netTotal > 0 && paytm === 0 && (!Number.isFinite(rawCash) || rawCash <= 0)) {
      cash = 0;
      cashFlags.push({
        field: 'paytm_and_net_cash_collection',
        scope: 'station',
        erp_code: s.erp_code,
        alds_name: s.alds_name,
        reason:
          'net_total_collection is positive, but both paytm and net_cash_collection are zero/missing.',
        impact:
          'Cash exposure is not fabricated; station payment split is excluded from cash-heavy risk.',
      });
    } else if (Number.isFinite(rawCash) && rawCash > 0) {
      cash = rawCash;
      if (paytm === 0 && netTotal > cash + 1) {
        cashFlags.push({
          field: 'paytm',
          scope: 'station',
          erp_code: s.erp_code,
          alds_name: s.alds_name,
          reason: `paytm is zero while net_total_collection (₹${round2(netTotal)}) exceeds net_cash_collection (₹${round2(cash)}) by ₹${round2(netTotal - cash)}.`,
          impact: 'Unexplained non-cash collection gap is not attributed to Paytm without digital settlement data.',
        });
      }
    } else if (paytm > 0 && netTotal > paytm + 1) {
      cash = round2(netTotal - paytm);
      cashFlags.push({
        field: 'net_cash_collection',
        scope: 'station',
        erp_code: s.erp_code,
        alds_name: s.alds_name,
        reason: 'net_cash_collection is zero/missing while net_total_collection exceeds paytm.',
        impact: 'Residual cash exposure derived strictly from net_total_collection minus paytm.',
      });
    }

    const hasPaymentSplit = paytm + cash > 0;
    const denom = hasPaymentSplit ? Math.max(netTotal, paytm + cash) : netTotal;
    const digitalPct = hasPaymentSplit && denom > 0 ? round1((paytm / denom) * 100) : 0;
    const cashPct = hasPaymentSplit && denom > 0 ? round1((cash / denom) * 100) : 0;

    const codeKey = (s.erp_code || '').trim().toUpperCase();
    const priorRowsForStation = (priorIndex.get(codeKey) || []).filter((r) => {
      const rowColl = resolveFiniteCollection(r.net_total_collection, r.collection);
      const beforeDate = !s.sale_date || !r.date || r.date < s.sale_date;
      return beforeDate && rowColl > 0;
    });

    let prior7dDigitalPct: number;
    if (priorRowsForStation.length > 0) {
      let priorPaytmSum = 0;
      let priorCollSum = 0;
      for (const r of priorRowsForStation) {
        priorPaytmSum += finiteNonNeg(r.paytm);
        priorCollSum += resolveFiniteCollection(r.net_total_collection, r.collection);
      }
      prior7dDigitalPct = priorCollSum > 0 ? round1((priorPaytmSum / priorCollSum) * 100) : digitalPct;
    } else if (
      s.prior_7d_digital_pct !== undefined &&
      s.prior_7d_digital_pct !== null &&
      Number.isFinite(Number(s.prior_7d_digital_pct)) &&
      (Boolean(s.recent_7d_sales?.some((d) => d.date < s.sale_date && d.sale_qty > 0)) ||
        (s.cash_spike_pct !== undefined && Number(s.prior_7d_digital_pct) !== digitalPct))
    ) {
      prior7dDigitalPct = round1(Number(s.prior_7d_digital_pct));
    } else {
      missingPriorPaymentHistoryCount += 1;
      prior7dDigitalPct = digitalPct;
    }

    const cashSpikePct = hasPaymentSplit ? round1(prior7dDigitalPct - digitalPct) : 0;
    const collectionCheck = round2(finiteNum(s.collection_check));

    totalCollectionRs += netTotal;
    totalDigitalRs += paytm;
    totalCashExposureRs += cash;

    const isDigitalShift =
      hasPaymentSplit && netTotal >= minColl && cashSpikePct >= cashSpikeThresholdPct;
    const isCashHeavy =
      hasPaymentSplit && netTotal >= minColl && cashPct >= cashHeavyThresholdPct;
    const isMismatch = Math.abs(collectionCheck) >= mismatchThresholdRs;

    const riskReasons: string[] = [];
    if (isDigitalShift) {
      digitalToCashShiftCount += 1;
      riskReasons.push(
        `Digital-to-cash shift: +${cashSpikePct.toFixed(1)} pts cash vs prior 7d (${prior7dDigitalPct.toFixed(1)}% -> ${digitalPct.toFixed(1)}% digital)`,
      );
    }
    if (isCashHeavy) {
      riskReasons.push(`Cash-heavy collection: ${cashPct.toFixed(1)}% cash`);
    }
    if (isMismatch) {
      collectionMismatchCount += 1;
      riskReasons.push(`Collection check mismatch: ₹${Math.abs(collectionCheck).toFixed(0)}`);
    }

    let riskLevel: 'High' | 'Elevated' | 'Normal' = 'Normal';
    if (
      (isDigitalShift && isCashHeavy) ||
      (hasPaymentSplit && netTotal >= minColl && cashSpikePct >= 25) ||
      (hasPaymentSplit && netTotal >= minColl && cashPct >= 90) ||
      Math.abs(collectionCheck) >= 500
    ) {
      riskLevel = 'High';
      highRiskStationCount += 1;
    } else if (isDigitalShift || isCashHeavy || isMismatch) {
      riskLevel = 'Elevated';
    }

    if (riskLevel !== 'Normal') {
      flaggedStations.push({
        erp_code: s.erp_code,
        alds_name: s.alds_name,
        state: s.state,
        tm: s.tm,
        coordinator: s.coordinator,
        net_total_collection: round2(netTotal),
        paytm: round2(paytm),
        net_cash_collection: round2(cash),
        cash_pct: cashPct,
        digital_pct: digitalPct,
        prior_7d_digital_pct: prior7dDigitalPct,
        cash_spike_pct: cashSpikePct,
        collection_check: collectionCheck,
        risk_level: riskLevel,
        risk_reasons: riskReasons,
      });
    }
  }

  if (stations.length > 0 && missingPriorPaymentHistoryCount > 0) {
    cashFlags.push({
      field: 'prior_7d_digital_pct',
      scope: 'network',
      reason: `${missingPriorPaymentHistoryCount}/${stations.length} stations lack prior 7-day payment mix history; cash_spike_pct defaults to 0% for those stations.`,
      impact: 'Digital-to-cash shift detection (cash_spike_pct) defaults to 0% for stations without prior payment mix history.',
    });
  }

  flaggedStations.sort((a, b) => {
    if (a.risk_level !== b.risk_level) {
      return a.risk_level === 'High' ? -1 : 1;
    }
    if (b.cash_spike_pct !== a.cash_spike_pct) {
      return b.cash_spike_pct - a.cash_spike_pct;
    }
    return b.net_cash_collection - a.net_cash_collection;
  });

  const paymentTrackedTotal = totalDigitalRs + totalCashExposureRs;
  const networkDenom =
    paymentTrackedTotal > 0
      ? Math.max(totalCollectionRs, paymentTrackedTotal)
      : totalCollectionRs;

  const cashRisk: CashRiskSummary = {
    asOfDate,
    totalCollectionRs: round2(totalCollectionRs),
    totalDigitalRs: round2(totalDigitalRs),
    totalCashExposureRs: round2(totalCashExposureRs),
    networkCashPct:
      paymentTrackedTotal > 0 && networkDenom > 0
        ? round1((totalCashExposureRs / networkDenom) * 100)
        : 0,
    networkDigitalPct:
      paymentTrackedTotal > 0 && networkDenom > 0
        ? round1((totalDigitalRs / networkDenom) * 100)
        : 0,
    highRiskStationCount,
    digitalToCashShiftCount,
    collectionMismatchCount,
    flaggedStations,
    missing_data_flags: cashFlags,
  };

  return { netContribution, cashRisk };
}
