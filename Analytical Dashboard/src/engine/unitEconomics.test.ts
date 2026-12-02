import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeNetContributionAndCashRisk,
  type PriorDayPaymentPoint,
} from './unitEconomics.js';
import type { StationRecord } from '../types.js';

function makeStation(
  overrides: Partial<StationRecord> & { erp_code: string; alds_name: string },
): StationRecord {
  return {
    id: overrides.erp_code,
    erp_code: overrides.erp_code,
    alds_name: overrides.alds_name,
    type: overrides.type ?? 'LOCO',
    coordinator: overrides.coordinator ?? 'Coord A',
    state: overrides.state ?? 'MH',
    tm: overrides.tm ?? 'TM Alpha',
    tank_cap: '10KL',
    sale_qty: overrides.sale_qty ?? 1000,
    collection: overrides.collection ?? 78000,
    new_rate: overrides.new_rate ?? 78,
    other: 0,
    diff: overrides.diff ?? 0,
    erp_rate: overrides.erp_rate ?? 78,
    ret_test_cal: 0,
    free_sale_litres: overrides.free_sale_litres ?? 0,
    free_sale_rupees: overrides.free_sale_rupees ?? 0,
    scheme: overrides.scheme ?? 0,
    paytm: overrides.paytm ?? 40000,
    net_cash_collection: overrides.net_cash_collection ?? 38000,
    closing_dip_in_ltr: 4000,
    remark: '',
    net_total_collection: overrides.net_total_collection ?? overrides.collection ?? 78000,
    effective_rsp: overrides.effective_rsp ?? 78,
    collection_check: overrides.collection_check ?? 0,
    scheme_as_per_ho: overrides.scheme_as_per_ho ?? 0,
    free_sale_pct: 0,
    sale_date: overrides.sale_date ?? '2026-11-27',
    days_left: 4,
    trend_slope: 0,
    status_band: 'On track',
    recent_7d_sales: overrides.recent_7d_sales,
    prior_7d_digital_pct: overrides.prior_7d_digital_pct,
    cash_spike_pct: overrides.cash_spike_pct,
  };
}

test('computes Net Contribution ₹ strictly from operatingModelMarginsPerLitre minus scheme/diff/free_sale', () => {
  const stations: StationRecord[] = [
    makeStation({
      erp_code: 'S1',
      alds_name: 'COCO Hub',
      type: 'COCO', // 4.8/L
      sale_qty: 1000,
      scheme: 500,
      diff: 100,
      free_sale_rupees: 200,
    }),
    makeStation({
      erp_code: 'S2',
      alds_name: 'DODO Point',
      type: 'DODO', // 2.2/L
      sale_qty: 500,
      scheme: 1500, // 1100 - 1500 = -400 negative contribution
    }),
    makeStation({
      erp_code: 'S3',
      alds_name: 'JODO Partner',
      type: 'JODO', // falls back to default 2.8/L
      sale_qty: 1000,
    }),
  ];

  const { netContribution } = computeNetContributionAndCashRisk(stations);

  assert.equal(netContribution.purchaseCostAvailable, false);
  assert.equal(netContribution.marginBasis, 'operating_model_proxy');
  assert.equal(netContribution.totalSaleLitres, 2500);
  // Gross: 1000*4.8 (4800) + 500*2.2 (1100) + 1000*2.8 (2800) = 8700
  assert.equal(netContribution.grossMarginRs, 8700);
  // Deductions: scheme 2000 + diff 100 + free_sale 200 = 2300
  assert.equal(netContribution.totalSchemeDiscountRs, 2000);
  assert.equal(netContribution.totalDiffRs, 100);
  assert.equal(netContribution.totalFreeSaleRs, 200);
  assert.equal(netContribution.netContributionRs, 6400);
  assert.equal(netContribution.netContributionPerLitre, 2.56);
  assert.equal(netContribution.topPositiveStations[0].erp_code, 'S1');
  assert.equal(netContribution.topPositiveStations[0].net_contribution_rs, 4000);
  assert.equal(netContribution.topMarginDragStations[0].erp_code, 'S2');
  assert.equal(netContribution.topMarginDragStations[0].net_contribution_rs, -400);

  assert.ok(netContribution.missing_data_flags.some((f) => f.field === 'purchase_cost'));
  assert.ok(
    netContribution.missing_data_flags.some(
      (f) => f.field === 'operating_model_margin_type' && f.erp_code === 'S3',
    ),
  );
});

test('keeps scheme_ho_variance_rs null when scheme_as_per_ho is missing/zero, and computes variance when populated', () => {
  const noHo = computeNetContributionAndCashRisk([
    makeStation({ erp_code: 'S1', alds_name: 'One', scheme: 1200, scheme_as_per_ho: 0 }),
  ]);
  assert.equal(noHo.netContribution.topMarginDragStations[0].scheme_ho_variance_rs, null);
  assert.ok(
    noHo.netContribution.missing_data_flags.some((f) => f.field === 'scheme_as_per_ho'),
  );

  const withHo = computeNetContributionAndCashRisk([
    makeStation({ erp_code: 'S1', alds_name: 'One', scheme: 1200, scheme_as_per_ho: 800 }),
  ]);
  assert.equal(withHo.netContribution.topMarginDragStations[0].scheme_ho_variance_rs, 400);
  assert.equal(
    withHo.netContribution.missing_data_flags.some((f) => f.field === 'scheme_as_per_ho'),
    false,
  );
});

test('returns unavailable nulls when operatingModelMarginsPerLitre config is empty', () => {
  const { netContribution } = computeNetContributionAndCashRisk(
    [makeStation({ erp_code: 'S1', alds_name: 'One', sale_qty: 1000 })],
    [],
    { operatingModelMarginsPerLitre: {} },
  );
  assert.equal(netContribution.marginBasis, 'unavailable');
  assert.equal(netContribution.grossMarginRs, null);
  assert.equal(netContribution.netContributionRs, null);
  assert.equal(netContribution.netContributionPerLitre, null);
  assert.equal(netContribution.topPositiveStations.length, 0);
});

test('detects digital-to-cash shifts, cash-heavy exposure, and collection mismatches while filtering sub-threshold noise', () => {
  const stations: StationRecord[] = [
    // High risk: 70% prior digital -> 20% today (+50 pts cash shift) & 80% cash (>=75%)
    makeStation({
      erp_code: 'CASH_SHIFT',
      alds_name: 'Nagpur Highway',
      net_total_collection: 50000,
      paytm: 10000,
      net_cash_collection: 40000,
      collection_check: 0,
    }),
    // Elevated: collection mismatch ₹600 (>= ₹500 -> High!)
    makeStation({
      erp_code: 'MISMATCH1',
      alds_name: 'Jaipur South',
      net_total_collection: 20000,
      paytm: 12000,
      net_cash_collection: 8000,
      collection_check: -600,
    }),
    // Sub-threshold noise: 100% cash, but net_total_collection = ₹800 (< ₹1,000) and check = 0
    makeStation({
      erp_code: 'SMALL_NOISE',
      alds_name: 'Small Booth',
      net_total_collection: 800,
      collection: 800,
      paytm: 0,
      net_cash_collection: 800,
      collection_check: 0,
    }),
  ];

  const priorDays: PriorDayPaymentPoint[] = [
    {
      date: '2026-11-26',
      erp_code: 'CASH_SHIFT',
      paytm: 35000,
      net_total_collection: 50000,
    },
    {
      date: '2026-11-26',
      erp_code: 'MISMATCH1',
      paytm: 12000,
      net_total_collection: 20000,
    },
  ];

  const { cashRisk } = computeNetContributionAndCashRisk(stations, priorDays);

  assert.equal(cashRisk.totalCollectionRs, 70800);
  assert.equal(cashRisk.totalDigitalRs, 22000);
  assert.equal(cashRisk.totalCashExposureRs, 48800);
  assert.equal(cashRisk.digitalToCashShiftCount, 1);
  assert.equal(cashRisk.collectionMismatchCount, 1);
  assert.equal(cashRisk.highRiskStationCount, 2);
  assert.equal(cashRisk.flaggedStations.length, 2);
  assert.equal(cashRisk.flaggedStations[0].erp_code, 'CASH_SHIFT');
  assert.equal(cashRisk.flaggedStations[0].prior_7d_digital_pct, 70);
  assert.equal(cashRisk.flaggedStations[0].digital_pct, 20);
  assert.equal(cashRisk.flaggedStations[0].cash_spike_pct, 50);
  assert.equal(cashRisk.flaggedStations[0].risk_level, 'High');
  assert.equal(
    cashRisk.flaggedStations.some((s) => s.erp_code === 'SMALL_NOISE'),
    false,
  );
  const partialPriorFlag = cashRisk.missing_data_flags.find(
    (f) => f.field === 'prior_7d_digital_pct',
  );
  assert.ok(partialPriorFlag);
  assert.match(partialPriorFlag.reason, /1\/3 stations lack prior 7-day payment mix history/);
});

test('never fabricates missing payment splits or missing prior-7d payment history', () => {
  const stations: StationRecord[] = [
    makeStation({
      erp_code: 'MISSING_SPLIT',
      alds_name: 'Unrecorded Split',
      net_total_collection: 65000,
      collection: 65000,
      paytm: 0,
      net_cash_collection: 0,
      new_rate: 0,
      erp_rate: 0,
    }),
  ];

  const { netContribution, cashRisk } = computeNetContributionAndCashRisk(stations);

  // Must NOT invent 100% cash when paytm and net_cash_collection are both 0
  assert.equal(cashRisk.totalCashExposureRs, 0);
  assert.equal(cashRisk.flaggedStations.length, 0);
  assert.ok(
    cashRisk.missing_data_flags.some(
      (f) => f.field === 'paytm_and_net_cash_collection' && f.erp_code === 'MISSING_SPLIT',
    ),
  );
  assert.ok(cashRisk.missing_data_flags.some((f) => f.field === 'prior_7d_digital_pct'));
  assert.ok(
    netContribution.missing_data_flags.some(
      (f) => f.field === 'new_rate_or_erp_rate' && f.erp_code === 'MISSING_SPLIT',
    ),
  );
});
