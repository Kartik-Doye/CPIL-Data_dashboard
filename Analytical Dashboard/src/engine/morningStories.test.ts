import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildMorningStories } from './morningStories.js';
import { computeNetContributionAndCashRisk } from './unitEconomics.js';
import type { ExecutiveTelemetry, StationRecord, TMSummary } from '../types.js';

function makeStation(
  overrides: Partial<StationRecord> & { erp_code: string; alds_name: string },
): StationRecord {
  return {
    id: overrides.erp_code,
    erp_code: overrides.erp_code,
    alds_name: overrides.alds_name,
    type: 'LOCO',
    coordinator: 'Coord A',
    state: overrides.state ?? 'MH',
    tm: overrides.tm ?? 'TM Alpha',
    tank_cap: '10KL',
    sale_qty: overrides.sale_qty ?? 1000,
    collection: overrides.collection ?? 78000,
    new_rate: 78,
    other: 0,
    diff: 0,
    erp_rate: 78,
    ret_test_cal: 0,
    free_sale_litres: 0,
    free_sale_rupees: 0,
    scheme: 0,
    paytm: overrides.paytm ?? 40000,
    net_cash_collection: overrides.net_cash_collection ?? 38000,
    closing_dip_in_ltr: overrides.closing_dip_in_ltr ?? 4000,
    remark: '',
    net_total_collection: overrides.net_total_collection ?? 78000,
    effective_rsp: 78,
    collection_check: 0,
    scheme_as_per_ho: 0,
    free_sale_pct: 0,
    sale_date: '2026-11-27',
    days_left: overrides.days_left ?? 4,
    smart_days_left: overrides.smart_days_left,
    rolling_7d_burn: overrides.rolling_7d_burn,
    prev_day_sale_qty: overrides.prev_day_sale_qty,
    dod_delta_qty: overrides.dod_delta_qty,
    recent_7d_sales: overrides.recent_7d_sales,
    daily_target: overrides.daily_target ?? 1000,
    trend_slope: 0,
    status_band: 'On track',
  };
}

function makeBaseTelemetry(stations: StationRecord[], tmSummary: TMSummary[] = []): ExecutiveTelemetry {
  return {
    date: '2026-11-27',
    is_live: true,
    source_file: 'sale_tracker',
    stations_total: stations.length,
    stations_with_sale: stations.filter((s) => s.sale_qty > 0).length,
    zero_sale_count: stations.filter((s) => s.sale_qty === 0).length,
    total_sale_qty: stations.reduce((a, b) => a + b.sale_qty, 0),
    total_collection: stations.reduce((a, b) => a + b.net_total_collection, 0),
    average_rsp: 78,
    effective_rsp: 78,
    collection_gap_per_l: 0,
    total_free_sale_litres: 0,
    total_free_sale_rupees: 0,
    total_paytm_collection: stations.reduce((a, b) => a + b.paytm, 0),
    total_cash_collection: stations.reduce((a, b) => a + b.net_cash_collection, 0),
    health_score: 85,
    stockout_risk_stations: [],
    zero_sale_stations: stations.filter((s) => s.sale_qty === 0),
    top_declining_stations: [],
    top_performing_stations: stations.filter((s) => s.sale_qty > 0),
    bottom_performing_stations: [],
    forecast: {
      horizon_days: 7,
      predicted_total_7d: 7000,
      mape_ensemble: null,
      mape_linear: null,
      mape_holt_winters: null,
      mape_naive: null,
      forecast: [],
    },
    history_30d: [],
    states_summary: [],
    tm_summary: tmSummary,
    type_summary: [],
    all_stations: stations,
  };
}

test('buildMorningStories returns all 5 ordered cards with accurate telemetry and unitEconomics', () => {
  const stations: StationRecord[] = [
    makeStation({
      erp_code: 'MH01',
      alds_name: 'Pune Surge',
      state: 'MH',
      tm: 'Aarav',
      sale_qty: 2100,
      prev_day_sale_qty: 1200,
      dod_delta_qty: 900,
      rolling_7d_burn: 1500,
      closing_dip_in_ltr: 6000,
      days_left: 4.0,
    }),
    makeStation({
      erp_code: 'RJ02',
      alds_name: 'Jaipur Crash',
      state: 'RJ',
      tm: 'Vikram',
      sale_qty: 400,
      prev_day_sale_qty: 1500,
      dod_delta_qty: -1100,
      rolling_7d_burn: 1200,
      closing_dip_in_ltr: 1200,
      days_left: 1.0,
      smart_days_left: 1.0,
      paytm: 5000,
      net_cash_collection: 45000,
      net_total_collection: 50000,
    }),
  ];

  const tms: TMSummary[] = [
    {
      tm: 'Elango R',
      coordinator: 'Senthil',
      stations: 8,
      total_sale_qty: 9500,
      total_collection: 740000,
      avg_daily_sale: 1187,
      zero_sale_count: 0,
      efficiency_pct: 108,
      primary_state: 'TN',
      rank: 2,
      rank_delta: 3,
    },
  ];

  const unitEconomics = computeNetContributionAndCashRisk(stations, [
    { date: '2026-11-26', erp_code: 'RJ02', paytm: 35000, net_total_collection: 50000 },
  ]);

  const telemetry = makeBaseTelemetry(stations, tms);
  const stories = buildMorningStories(telemetry, unitEconomics);

  assert.equal(stories.length, 5);
  assert.deepEqual(
    stories.map((s) => s.category),
    ['record_breaker', 'biggest_crash', 'rank_climber', 'cash_red_flag', 'dry_out_countdown'],
  );
  assert.ok(stories.every((s) => s.hasSufficientData === true));

  assert.equal(stories[0].erp_code, 'MH01');
  assert.equal(stories[0].metricValue, '+900 L');

  assert.equal(stories[1].erp_code, 'RJ02');
  assert.equal(stories[1].metricValue, '-1,100 L');
  assert.equal(stories[1].severity, 'critical');

  assert.equal(stories[2].tm, 'Elango R');
  assert.equal(stories[2].state, 'TN');
  assert.equal(stories[2].metricValue, '▲3 Ranks');

  assert.equal(stories[3].erp_code, 'RJ02');
  assert.equal(stories[3].severity, 'critical');
  assert.match(stories[3].metricValue, /\+60\.0% Cash/);

  assert.equal(stories[4].erp_code, 'RJ02');
  assert.equal(stories[4].metricValue, '1.0 Days');
  assert.equal(stories[4].severity, 'critical');
});

test('marks biggest_crash, rank_climber, and cash_red_flag as insufficient data when history is missing', () => {
  const stations: StationRecord[] = [
    makeStation({
      erp_code: 'KA05',
      alds_name: 'Mysuru Solo',
      state: 'KA',
      sale_qty: 1200,
      prev_day_sale_qty: null,
      dod_delta_qty: null,
      recent_7d_sales: undefined,
      days_left: 2.2,
    }),
  ];
  const telemetry = makeBaseTelemetry(stations, [
    {
      tm: 'TM Solo',
      coordinator: 'Coord',
      stations: 1,
      total_sale_qty: 1200,
      total_collection: 93600,
      avg_daily_sale: 1200,
      zero_sale_count: 0,
      efficiency_pct: 100,
    },
  ]);

  const stories = buildMorningStories(telemetry, null);
  assert.equal(stories.length, 5);
  assert.equal(stories[0].hasSufficientData, true); // Record breaker uses today's active station
  assert.equal(stories[1].hasSufficientData, false); // biggest_crash
  assert.ok(stories[1].insufficientDataReason);
  assert.equal(stories[2].hasSufficientData, false); // rank_climber
  assert.ok(stories[2].insufficientDataReason);
  assert.equal(stories[3].hasSufficientData, false); // cash_red_flag
  assert.ok(stories[3].insufficientDataReason);
  assert.equal(stories[4].hasSufficientData, true); // dry_out_countdown
  assert.equal(stories[4].severity, 'warning'); // 2.2d < 3.0 warning threshold
});

test('renders positive cash_red_flag when collections exist with zero flagged stations', () => {
  const stations = [
    makeStation({
      erp_code: 'TN01',
      alds_name: 'Madurai Digital',
      state: 'TN',
      net_total_collection: 100000,
      paytm: 80000,
      net_cash_collection: 20000,
      days_left: 5.5,
    }),
  ];
  const unitEconomics = computeNetContributionAndCashRisk(stations);
  const telemetry = makeBaseTelemetry(stations);
  const stories = buildMorningStories(telemetry, unitEconomics);

  assert.equal(stories[3].hasSufficientData, true);
  assert.equal(stories[3].severity, 'positive');
  assert.equal(stories[3].metricValue, '20.0% Cash');
  assert.equal(stories[4].severity, 'positive');
});

test('marks dry_out_countdown insufficient when burn and stockout telemetry are absent', () => {
  const telemetry = makeBaseTelemetry([]);
  const stories = buildMorningStories(telemetry);
  assert.equal(stories[0].hasSufficientData, false);
  assert.equal(stories[4].hasSufficientData, false);
  assert.ok(stories[4].insufficientDataReason);
});

test('marks cash_red_flag as insufficient data when collections exist without payment splits', () => {
  const stations = [
    makeStation({
      erp_code: 'KA10',
      alds_name: 'Hubli Unsplit',
      state: 'KA',
      net_total_collection: 100000,
      collection: 100000,
      paytm: 0,
      net_cash_collection: 0,
    }),
  ];
  const unitEconomics = computeNetContributionAndCashRisk(stations);
  const telemetry = makeBaseTelemetry(stations);
  const stories = buildMorningStories(telemetry, unitEconomics);
  const cashCard = stories.find((s) => s.category === 'cash_red_flag');

  assert.ok(cashCard);
  assert.equal(cashCard.hasSufficientData, false);
  assert.equal(cashCard.severity, 'info');
  assert.equal(cashCard.metricValue, 'Insufficient Data');
  assert.ok(cashCard.insufficientDataReason);
});
