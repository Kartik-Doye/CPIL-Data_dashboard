import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildAccountabilityBannerSummary,
  createInMemoryActionLedgerStore,
  createPgActionLedgerStore,
  formatActionCounterLabel,
  formatRupeesCompactShort,
  loadActionLedgerSummary,
  reconcileActionLedger,
} from './actionLedger.js';
import type { PersonaRecommendation } from './recommendationEvidence.js';
import type { ActionLedgerItem, StationRecord, TMSummary } from '../types.js';

function makeStation(
  overrides: Partial<StationRecord> & { erp_code: string; alds_name: string },
): StationRecord {
  return {
    id: overrides.erp_code,
    erp_code: overrides.erp_code,
    alds_name: overrides.alds_name,
    type: overrides.type || 'LOCO',
    coordinator: overrides.coordinator ?? 'Coord Ravi',
    state: overrides.state || 'MH',
    tm: overrides.tm ?? 'TM Alpha',
    tank_cap: overrides.tank_cap || '10KL',
    sale_qty: overrides.sale_qty ?? 1000,
    collection: overrides.collection ?? 80000,
    new_rate: overrides.new_rate ?? 80,
    other: 0,
    diff: 0,
    erp_rate: overrides.erp_rate ?? 80,
    ret_test_cal: 0,
    free_sale_litres: 0,
    free_sale_rupees: 0,
    scheme: 0,
    paytm: 40000,
    net_cash_collection: 40000,
    closing_dip_in_ltr: overrides.closing_dip_in_ltr ?? 5000,
    remark: overrides.remark ?? '',
    net_total_collection: overrides.net_total_collection ?? 80000,
    effective_rsp: overrides.effective_rsp ?? 80,
    collection_check: 0,
    scheme_as_per_ho: 0,
    free_sale_pct: 0,
    sale_date: overrides.sale_date || '2026-11-23',
    days_left: overrides.days_left ?? 5,
    smart_days_left: overrides.smart_days_left ?? overrides.days_left ?? 5,
    rolling_7d_burn: overrides.rolling_7d_burn ?? 1000,
    prior_active_burn_lpd: overrides.prior_active_burn_lpd ?? 1000,
    trend_slope: 0,
    status_band: 'On track',
    daily_target: overrides.daily_target ?? 1000,
  };
}

function makeP1Rec(overrides: Partial<PersonaRecommendation>): PersonaRecommendation {
  return {
    id: overrides.id || 'REC-01',
    persona: overrides.persona || 'cmd',
    claim_type: 'Fact + Projection',
    priority: overrides.priority || 'P1 - Immediate',
    scope_type: overrides.scope_type || 'Station',
    target_entity: overrides.target_entity || 'Station One',
    erp_code: overrides.erp_code,
    state: overrides.state,
    tm: overrides.tm,
    decision_title: overrides.decision_title || 'Reopen zero-sale station',
    action_plan: overrides.action_plan || 'Dispatch replenishment and verify meter.',
    reason_why: 'Zero sale streak',
    explanation: 'Station has zero sales.',
    proof_summary: 'Confirmed in sale_tracker',
    evidence_ids: overrides.evidence_ids || ['EV-1'],
    what_happens_if_done: overrides.what_happens_if_done || {
      label: 'Projection',
      projection_available: true,
      capture_evidence_id: 'CAP-1',
      timeline: '30 days',
      conservative_litres_30d: 30000,
      stretch_litres_30d: 45000,
      conservative_rs_30d: 2400000,
      stretch_rs_30d: 3600000,
      projection_basis: 'Historical active burn',
      narrative: 'Restores 1,000 L/day',
    },
    what_happens_if_ignored: 'Continued daily revenue loss',
    confidence: 'High',
    confidence_score: 0.9,
    confidence_breakdown: {
      score: 0.9,
      level: 'High',
      peers_count: 5,
      history_days: 30,
      backtest_mape_pct: 5,
    },
    owner: overrides.owner || 'TM Alpha',
    verified_by_guard: true,
  };
}

test('Day 1 -> Day 2 -> Day 3 reconciliation increments ignored_days and formats ₹2.4L counter', async () => {
  const store = createInMemoryActionLedgerStore();
  const station = makeStation({
    erp_code: 'MH001',
    alds_name: 'Pune Zero Hub',
    sale_qty: 0,
    effective_rsp: 80,
    prior_active_burn_lpd: 1000,
    tm: 'Rajesh Sharma',
    coordinator: 'Amit Patel',
    state: 'MH',
  });
  const rec = makeP1Rec({
    id: 'REC-CMD-1',
    erp_code: 'MH001',
    target_entity: 'Pune Zero Hub',
    state: 'MH',
    tm: 'Rajesh Sharma',
    decision_title: 'Reopen Pune Zero Hub',
  });

  // Day 1: Monday 2026-11-23
  const day1 = await reconcileActionLedger({
    saleDate: '2026-11-23',
    p1Recommendations: [rec],
    stationRows: [{ ...station, sale_date: '2026-11-23' }],
    store,
  });
  assert.equal(day1.entries.length, 1);
  assert.equal(day1.entries[0].ignored_days, 1);
  assert.equal(day1.entries[0].daily_impact_rs, 80000);
  assert.equal(day1.entries[0].cumulative_loss_rs, 80000);
  assert.equal(day1.entries[0].counter_label, 'Flagged Monday — ₹80,000/day at risk');
  assert.equal(day1.bannerSummary.ignoredCount, 1);
  assert.equal(day1.bannerSummary.day2PlusIgnoredCount, 0);

  // Day 2: Tuesday 2026-11-24
  const day2 = await reconcileActionLedger({
    saleDate: '2026-11-24',
    p1Recommendations: [rec],
    stationRows: [{ ...station, sale_date: '2026-11-24' }],
    store,
  });
  assert.equal(day2.entries[0].ignored_days, 2);
  assert.equal(day2.entries[0].cumulative_loss_rs, 160000);
  assert.equal(day2.entries[0].counter_label, 'Ignored for 2 days — ₹1.6L lost since Monday');
  assert.equal(day2.bannerSummary.day2PlusIgnoredCount, 1);

  // Day 3: Wednesday 2026-11-25
  const day3 = await reconcileActionLedger({
    saleDate: '2026-11-25',
    p1Recommendations: [rec],
    stationRows: [{ ...station, sale_date: '2026-11-25' }],
    store,
  });
  assert.equal(day3.entries[0].ignored_days, 3);
  assert.equal(day3.entries[0].cumulative_loss_rs, 240000);
  assert.equal(day3.entries[0].cumulative_loss_litres, 3000);
  assert.equal(day3.entries[0].counter_label, 'Ignored for 3 days — ₹2.4L lost since Monday');
  assert.equal(day3.entries[0].tm, 'Rajesh Sharma');
  assert.equal(day3.entries[0].coordinator, 'Amit Patel');
  assert.match(day3.entries[0].owner, /Rajesh Sharma/);
  assert.match(day3.entries[0].owner, /Amit Patel/);
  assert.equal(day3.bannerSummary.dailyBledRs, 80000);
  assert.equal(day3.bannerSummary.cumulativeLossRs, 240000);
});

test('reconcileActionLedger is idempotent when re-run for the same saleDate', async () => {
  const store = createInMemoryActionLedgerStore();
  const station = makeStation({
    erp_code: 'KA010',
    alds_name: 'Bengaluru Hub',
    sale_qty: 0,
    effective_rsp: 80,
    prior_active_burn_lpd: 1000,
    state: 'KA',
  });
  const rec = makeP1Rec({
    id: 'REC-KA-1',
    erp_code: 'KA010',
    state: 'KA',
    decision_title: 'Restore Bengaluru Hub',
  });

  await reconcileActionLedger({
    saleDate: '2026-11-23',
    p1Recommendations: [rec],
    stationRows: [station],
    store,
  });
  const secondRunSameDay = await reconcileActionLedger({
    saleDate: '2026-11-23',
    p1Recommendations: [rec],
    stationRows: [station],
    store,
  });

  assert.equal(secondRunSameDay.entries.length, 1);
  assert.equal(secondRunSameDay.entries[0].ignored_days, 1);
  assert.equal(secondRunSameDay.entries[0].cumulative_loss_rs, 80000);
});

test('reconcileActionLedger closes resolved actions with recovered litres/₹ and keeps unresolved stations OPEN', async () => {
  const store = createInMemoryActionLedgerStore();
  const zeroStation = makeStation({
    erp_code: 'TN101',
    alds_name: 'Chennai North',
    sale_qty: 0,
    effective_rsp: 80,
    prior_active_burn_lpd: 1000,
    state: 'TN',
    tm: 'Elango R',
    coordinator: 'Karthik S',
  });
  const supplyStation = makeStation({
    erp_code: 'TG202',
    alds_name: 'Hyderabad East',
    sale_qty: 900,
    rolling_7d_burn: 1000,
    smart_days_left: 1.1,
    days_left: 1.1,
    effective_rsp: 80,
    state: 'TG',
    tm: 'Suresh K',
  });

  const recs: PersonaRecommendation[] = [
    makeP1Rec({
      id: 'REC-TN-1',
      scope_type: 'Station',
      erp_code: 'TN101',
      state: 'TN',
      tm: 'Elango R',
      decision_title: 'Reopen Chennai North zero-sale station',
    }),
    makeP1Rec({
      id: 'REC-LOG-1',
      persona: 'logistics',
      scope_type: 'Supply Chain',
      erp_code: 'TG202',
      state: 'TG',
      tm: 'Suresh K',
      decision_title: 'Dispatch urgent tanker to Hyderabad East',
    }),
  ];

  // Day 1: both flagged
  await reconcileActionLedger({
    saleDate: '2026-11-23',
    p1Recommendations: recs,
    stationRows: [zeroStation, supplyStation],
    store,
  });

  // Day 2: AI omits TN101, but stationRows STILL shows sale_qty === 0 -> must stay OPEN!
  // TG202 restores tank cover (smart_days_left: 4.2) and is omitted -> should CLOSE!
  const day2 = await reconcileActionLedger({
    saleDate: '2026-11-24',
    p1Recommendations: [],
    stationRows: [
      { ...zeroStation, sale_qty: 0, sale_date: '2026-11-24' },
      { ...supplyStation, smart_days_left: 4.2, days_left: 4.2, sale_qty: 1100, sale_date: '2026-11-24' },
    ],
    store,
  });

  const tnItem = day2.entries.find((e) => e.erp_code === 'TN101');
  const tgItem = day2.entries.find((e) => e.erp_code === 'TG202');
  assert.ok(tnItem);
  assert.ok(tgItem);
  assert.equal(tnItem.status, 'OPEN');
  assert.equal(tnItem.ignored_days, 2);
  assert.equal(tgItem.status, 'CLOSED');
  assert.equal(tgItem.closed_date, '2026-11-24');
  assert.equal(tgItem.closed_reason, 'Tank cover restored');
  assert.equal(tgItem.recovered_litres, 1100);
  assert.equal(tgItem.recovered_rs, 88000);

  // Day 3: TN101 resumes sales at 1,250 L -> transitions to CLOSED
  const day3 = await reconcileActionLedger({
    saleDate: '2026-11-25',
    p1Recommendations: [],
    stationRows: [
      { ...zeroStation, sale_qty: 1250, sale_date: '2026-11-25' },
      { ...supplyStation, smart_days_left: 3.5, days_left: 3.5, sale_qty: 1100, sale_date: '2026-11-25' },
    ],
    store,
  });

  const tnClosed = day3.entries.find((e) => e.erp_code === 'TN101');
  assert.ok(tnClosed);
  assert.equal(tnClosed.status, 'CLOSED');
  assert.equal(tnClosed.closed_date, '2026-11-25');
  assert.equal(tnClosed.closed_reason, 'Station resumed sales');
  assert.equal(tnClosed.recovered_litres, 1250);
  assert.equal(tnClosed.recovered_rs, 100000);
  assert.equal(day3.bannerSummary.closedCount, 1);
  assert.equal(day3.bannerSummary.closedRecoveredLitres, 1250);
  assert.equal(day3.bannerSummary.closedRecoveredRs, 100000);
});

test('filters out P2/P3 recommendations and normalizes Elango R strictly as TM of TN', async () => {
  const tmRows: TMSummary[] = [
    {
      tm: 'Elango R',
      coordinator: 'Senthil M',
      stations: 10,
      total_sale_qty: 8500,
      total_collection: 680000,
      avg_daily_sale: 850,
      zero_sale_count: 1,
      efficiency_pct: 85,
      daily_target: 10000,
      primary_state: 'TN',
    },
  ];

  const recs: PersonaRecommendation[] = [
    makeP1Rec({
      id: 'REC-ELANGO',
      priority: 'P1 - Immediate',
      scope_type: 'TM',
      target_entity: 'Elango R',
      state: 'Elango R',
      tm: '',
      decision_title: 'Close Elango R daily target gap',
    }),
    makeP1Rec({
      id: 'REC-P2',
      priority: 'P2 - Weekly',
      scope_type: 'Network',
      decision_title: 'Weekly pricing review',
    }),
    makeP1Rec({
      id: 'REC-P3',
      priority: 'P3 - Monthly',
      scope_type: 'Network',
      decision_title: 'Monthly review',
    }),
  ];

  const result = await reconcileActionLedger({
    saleDate: '2026-11-25',
    p1Recommendations: recs,
    stationRows: [],
    tmRows,
  });

  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].tm, 'Elango R');
  assert.equal(result.entries[0].state, 'TN');
  assert.equal(result.entries[0].coordinator, 'Senthil M');
  assert.equal(result.entries[0].daily_impact_litres, 1500);
  assert.equal(result.entries[0].daily_impact_rs, 120000);
});

test('createPgActionLedgerStore uses to_char DATE reads, ON CONFLICT upsert, and settings fallback', async () => {
  const queries: string[] = [];
  const loaderQueries: Array<{ sql: string; params: unknown[] }> = [];

  // 1. Primary table exists: verify to_char & ON CONFLICT (no DELETE)
  const pgStore = createPgActionLedgerStore({
    isLoaderConfigured: () => true,
    query: async <T = any>(sql: string) => {
      queries.push(sql);
      if (sql.includes('to_regclass')) {
        return [{ exists: true }] as unknown as T[];
      }
      return [
        {
          id: 7,
          action_key: 'P1:STATION:MH001',
          recommendation_id: 'REC-1',
          persona: 'cmd',
          priority: 'P1 - Immediate',
          scope_type: 'Station',
          target_entity: 'Pune',
          erp_code: 'MH001',
          state: 'MH',
          tm: 'Rajesh',
          coordinator: 'Amit',
          owner: 'TM Rajesh • Coord Amit',
          decision_title: 'Restore MH001',
          action_plan: 'Dispatch now',
          first_flagged_date: '2026-11-23',
          last_seen_date: '2026-11-25',
          status: 'OPEN',
          ignored_days: 3,
          daily_impact_rs: 80000,
          daily_impact_litres: 1000,
          cumulative_loss_rs: 240000,
          cumulative_loss_litres: 3000,
          recovered_rs: 0,
          recovered_litres: 0,
          closed_date: null,
          closed_reason: null,
          evidence_ids: ['EV-1'],
          metadata: {},
        },
      ] as unknown as T[];
    },
    queryLoader: async <T = any>(sql: string, params: unknown[] = []) => {
      loaderQueries.push({ sql, params });
      return [] as T[];
    },
    withLoaderTransaction: async (work) => {
      const fakeClient = {
        query: async (sql: string, params: unknown[] = []) => {
          loaderQueries.push({ sql, params });
          return { rows: [] };
        },
      } as any;
      return work(fakeClient);
    },
  });

  const loaded = await pgStore.loadEntries();
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].first_flagged_date, '2026-11-23');
  assert.equal(loaded[0].counter_label, 'Ignored for 3 days — ₹2.4L lost since Monday');
  assert.ok(queries.some((q) => q.includes("to_char(first_flagged_date, 'YYYY-MM-DD')")));
  assert.ok(queries.some((q) => q.includes("to_char(last_seen_date, 'YYYY-MM-DD')")));
  assert.ok(queries.some((q) => q.includes("to_char(closed_date, 'YYYY-MM-DD')")));

  await pgStore.saveEntries(loaded);
  assert.equal(loaderQueries.length, 1);
  assert.match(loaderQueries[0].sql, /INSERT INTO public\.action_ledger/i);
  assert.match(loaderQueries[0].sql, /ON CONFLICT \(action_key\) DO UPDATE/i);
  assert.equal(/\bDELETE\b/i.test(loaderQueries[0].sql), false);

  // 2. Fallback to settings when to_regclass is null
  let savedSettingsJson = '';
  const fallbackStore = createPgActionLedgerStore({
    isLoaderConfigured: () => true,
    query: async <T = any>(sql: string) => {
      if (sql.includes('to_regclass')) return [{ exists: false }] as unknown as T[];
      if (sql.includes('FROM settings')) {
        return savedSettingsJson
          ? ([{ value: JSON.parse(savedSettingsJson) }] as unknown as T[])
          : ([] as unknown as T[]);
      }
      return [] as unknown as T[];
    },
    queryLoader: async <T = any>(sql: string, params: unknown[] = []) => {
      if (sql.includes('INSERT INTO settings')) {
        savedSettingsJson = String(params[1] || '[]');
      }
      return [] as unknown as T[];
    },
    withLoaderTransaction: async () => {
      throw new Error('Should not run primary table tx when table does not exist');
    },
  });

  await fallbackStore.saveEntries(loaded);
  const reloadedFromSettings = await fallbackStore.loadEntries();
  assert.equal(reloadedFromSettings.length, 1);
  assert.equal(reloadedFromSettings[0].action_key, 'P1:STATION:MH001');

  // 3. loadActionLedgerSummary degrades safely if DB throws
  const brokenStore = {
    loadEntries: async () => {
      throw new Error('ECONNREFUSED');
    },
    saveEntries: async () => {},
  };
  const safeSummary = await loadActionLedgerSummary('2026-11-25', brokenStore);
  assert.equal(safeSummary.ignoredCount, 0);
  assert.equal(safeSummary.closedCount, 0);
  assert.deepEqual(safeSummary.items, []);

  // 4. Formatting helpers & buildAccountabilityBannerSummary ordering
  assert.equal(formatRupeesCompactShort(240000), '₹2.4L');
  assert.equal(formatRupeesCompactShort(12500000), '₹1.25Cr');
  const closedSample: ActionLedgerItem = {
    ...loaded[0],
    status: 'CLOSED',
    closed_date: '2026-11-25',
    recovered_litres: 1200,
    recovered_rs: 96000,
  };
  assert.match(formatActionCounterLabel(closedSample), /Closed \(2026-11-25\).*1,200 L/);
  const summary = buildAccountabilityBannerSummary([closedSample, loaded[0]], '2026-11-25');
  assert.equal(summary.items[0].status, 'OPEN');
  assert.equal(summary.items[1].status, 'CLOSED');
});

test('keeps omitted TM P1 target-gap recommendation OPEN while tmRow.total_sale_qty < tmRow.daily_target and closes once met', async () => {
  const store = createInMemoryActionLedgerStore();
  const baseTm: TMSummary = {
    tm: 'Elango R',
    coordinator: 'Senthil M',
    stations: 10,
    total_sale_qty: 8000,
    total_collection: 640000,
    avg_daily_sale: 800,
    zero_sale_count: 1,
    efficiency_pct: 80,
    daily_target: 10000,
    primary_state: 'TN',
  };

  const tmRec = makeP1Rec({
    id: 'REC-TM-ELANGO',
    scope_type: 'TM',
    target_entity: 'Elango R',
    state: 'Elango R',
    tm: 'Elango R',
    decision_title: 'Close Elango R daily target gap',
  });

  // Day 1: flagged with 2,000 L / ₹1,60,000 gap
  const day1 = await reconcileActionLedger({
    saleDate: '2026-11-23',
    p1Recommendations: [tmRec],
    stationRows: [],
    tmRows: [baseTm],
    store,
  });
  assert.equal(day1.entries.length, 1);
  assert.equal(day1.entries[0].status, 'OPEN');
  assert.equal(day1.entries[0].ignored_days, 1);
  assert.equal(day1.entries[0].daily_impact_rs, 160000);

  // Day 2: AI omits TM P1 rec, but Elango R is still at 8,500 < 10,000 target -> must remain OPEN!
  const day2 = await reconcileActionLedger({
    saleDate: '2026-11-24',
    p1Recommendations: [],
    stationRows: [],
    tmRows: [{ ...baseTm, total_sale_qty: 8500, total_collection: 680000, efficiency_pct: 85 }],
    store,
  });
  assert.equal(day2.entries.length, 1);
  assert.equal(day2.entries[0].status, 'OPEN');
  assert.equal(day2.entries[0].ignored_days, 2);
  assert.equal(day2.entries[0].cumulative_loss_litres, 4000);
  assert.equal(day2.entries[0].cumulative_loss_rs, 320000);

  // Day 3: Elango R meets daily target (10,200 >= 10,000) -> transitions to CLOSED
  const day3 = await reconcileActionLedger({
    saleDate: '2026-11-25',
    p1Recommendations: [],
    stationRows: [],
    tmRows: [{ ...baseTm, total_sale_qty: 10200, total_collection: 816000, efficiency_pct: 102 }],
    store,
  });
  assert.equal(day3.entries.length, 1);
  assert.equal(day3.entries[0].status, 'CLOSED');
  assert.equal(day3.entries[0].closed_reason, 'TM target gap closed');
  assert.equal(day3.entries[0].recovered_litres, 2000);
  assert.equal(day3.entries[0].recovered_rs, 160000);
});
