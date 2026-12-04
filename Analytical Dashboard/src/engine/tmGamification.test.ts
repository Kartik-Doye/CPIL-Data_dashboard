import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StationRecord, TMSummary } from '../types.js';
import { VALID_INDIAN_STATES } from './analyticsViews.js';
import {
  computeTmGamification,
  formatTmTrophyLines,
  isFridayOrMonday,
  loadTmRankSnapshotsHistory,
  mergeTmHistoryWithDerivedTargets,
  persistTmRankSnapshots,
} from './tmGamification.js';

function makeTm(overrides: Partial<TMSummary> & { tm: string }): TMSummary {
  return {
    tm: overrides.tm,
    coordinator: overrides.coordinator ?? 'Coord A',
    stations: overrides.stations ?? 4,
    total_sale_qty: overrides.total_sale_qty ?? 4000,
    total_collection: overrides.total_collection ?? 308000,
    avg_daily_sale: overrides.avg_daily_sale ?? 1000,
    zero_sale_count: overrides.zero_sale_count ?? 0,
    efficiency_pct: overrides.efficiency_pct ?? 100,
    daily_target: overrides.daily_target ?? 4000,
    mtd_achievement_pct: overrides.mtd_achievement_pct ?? 100,
    digital_pct: overrides.digital_pct ?? 40,
    cash_pct: overrides.cash_pct ?? 60,
    three_month_change_pct: overrides.three_month_change_pct ?? 0,
    primary_state: overrides.primary_state,
  };
}

function makeStation(overrides: Partial<StationRecord> & { erp_code: string; tm: string }): StationRecord {
  return {
    id: overrides.erp_code,
    erp_code: overrides.erp_code,
    alds_name: overrides.alds_name ?? overrides.erp_code,
    type: 'LOCO',
    coordinator: 'Coord A',
    state: overrides.state ?? 'MH',
    tm: overrides.tm,
    tank_cap: '10KL',
    sale_qty: overrides.sale_qty ?? 1000,
    daily_target: overrides.daily_target ?? 1000,
    collection: overrides.collection ?? 77000,
    net_total_collection: overrides.net_total_collection ?? 77000,
    new_rate: 77,
    other: 0,
    diff: 0,
    erp_rate: 77,
    ret_test_cal: 0,
    free_sale_litres: 0,
    free_sale_rupees: 0,
    scheme: 0,
    paytm: overrides.paytm ?? 30000,
    net_cash_collection: 47000,
    closing_dip_in_ltr: 3000,
    remark: '',
    effective_rsp: 77,
    collection_check: 0,
    scheme_as_per_ho: 0,
    free_sale_pct: 0,
    sale_date: '2026-11-27',
    days_left: 3,
    trend_slope: 0,
    status_band: 'Achieved',
  };
}

test('computeTmGamification computes rank deltas, streaks, Next Rank Gap, and excludes No TM', () => {
  const currentTms: TMSummary[] = [
    makeTm({ tm: 'No TM', total_sale_qty: 99999, efficiency_pct: 999 }),
    makeTm({ tm: 'Praveen Kumar', total_sale_qty: 5500, daily_target: 5000, efficiency_pct: 110, mtd_achievement_pct: 108, digital_pct: 55 }),
    makeTm({ tm: 'Ravi Salvi', total_sale_qty: 9800, daily_target: 10000, efficiency_pct: 98, mtd_achievement_pct: 95, digital_pct: 32 }),
    makeTm({ tm: 'Elango R', total_sale_qty: 4900, daily_target: 5000, efficiency_pct: 98, mtd_achievement_pct: 92, digital_pct: 68, primary_state: 'ELANGO R' }),
    makeTm({ tm: 'Newcomer TM', total_sale_qty: 3600, daily_target: 4000, efficiency_pct: 90, mtd_achievement_pct: 88, digital_pct: 25 }),
  ];

  // Yesterday: Ravi Salvi was #1, Elango R was #2, Praveen Kumar was #3
  const previousDayTms: TMSummary[] = [
    makeTm({ tm: 'Ravi Salvi', efficiency_pct: 105, mtd_achievement_pct: 96, total_sale_qty: 10500 }),
    makeTm({ tm: 'Elango R', efficiency_pct: 101, mtd_achievement_pct: 93, total_sale_qty: 5050 }),
    makeTm({ tm: 'Praveen Kumar', efficiency_pct: 100, mtd_achievement_pct: 105, total_sale_qty: 5000 }),
  ];

  // History for streaks
  const dailyTmHistory = [
    { date: '2026-11-26', tm: 'Praveen Kumar', total_sale_qty: 5000, daily_target: 5000, efficiency_pct: 100 },
    { date: '2026-11-25', tm: 'Praveen Kumar', total_sale_qty: 5200, daily_target: 5000, efficiency_pct: 104 },
    { date: '2026-11-24', tm: 'Praveen Kumar', total_sale_qty: 4800, daily_target: 5000, efficiency_pct: 96 }, // breaks streak
    { date: '2026-11-26', tm: 'Ravi Salvi', total_sale_qty: 10500, daily_target: 10000, efficiency_pct: 105 },
  ];

  // Stations for Ravi Salvi: 1 lagging station with 1,500 L shortfall -> "1 Station Away" for 1,201 L gap
  const allStations: StationRecord[] = [
    makeStation({ erp_code: 'MH01', tm: 'Ravi Salvi', state: 'MH', sale_qty: 500, daily_target: 2000 }),
    makeStation({ erp_code: 'MH02', tm: 'Ravi Salvi', state: 'MH', sale_qty: 3100, daily_target: 3000 }),
    makeStation({ erp_code: 'TN01', tm: 'Elango R', state: 'ELANGO R', sale_qty: 4900, daily_target: 5000 }),
    makeStation({ erp_code: 'KA01', tm: 'Praveen Kumar', state: 'KA', sale_qty: 5500, daily_target: 5000 }),
  ];

  // 2026-11-27 is a Friday!
  const result = computeTmGamification({
    currentTms,
    previousDayTms,
    dailyTmHistory,
    allStations,
    asOfDate: '2026-11-27',
    previousDate: '2026-11-26',
  });

  assert.equal(result.entries.length, 4);
  assert.ok(!result.entries.some((e) => e.tm === 'No TM'));

  // #1 Praveen Kumar: was #3 -> ▲2, 3-day streak (27, 26, 25), no nextRankGap
  const p1 = result.entries[0];
  assert.equal(p1.tm, 'Praveen Kumar');
  assert.equal(p1.rank, 1);
  assert.equal(p1.rankDelta, 2);
  assert.equal(p1.rankDeltaLabel, '▲2');
  assert.equal(p1.streakDays, 3);
  assert.equal(p1.streakLabel, '🔥 3d');
  assert.equal(p1.nextRankGapLitres, null);
  assert.equal(p1.nextRankGapLabel, null);
  assert.equal(p1.primaryState, 'KA');

  // #2 Ravi Salvi: was #1 -> ▼1, missed today -> 0d streak, needs 110%*10000 - 9800 + 1 = 1201 L, 1 lagging station covers 1500 L -> "1 Station Away"
  const p2 = result.entries[1];
  assert.equal(p2.tm, 'Ravi Salvi');
  assert.equal(p2.rank, 2);
  assert.equal(p2.rankDelta, -1);
  assert.equal(p2.rankDeltaLabel, '▼1');
  assert.equal(p2.streakDays, 0);
  assert.equal(p2.nextRankTm, 'Praveen Kumar');
  assert.equal(p2.nextRankGapLitres, 1201);
  assert.equal(p2.nextRankGapStations, 1);
  assert.match(p2.nextRankGapLabel || '', /^1 Station Away \(\+1,201 L to #1 Praveen Kumar\)$/);

  // #3 Elango R: tied at 98% eff with Ravi Salvi (lower MTD 92% vs 95%) -> needs +1 L on tie!
  // Also primaryState MUST be 'TN' and valid Indian state, never 'ELANGO R'
  const p3 = result.entries[2];
  assert.equal(p3.tm, 'Elango R');
  assert.equal(p3.rank, 3);
  assert.equal(p3.primaryState, 'TN');
  assert.equal(VALID_INDIAN_STATES.has(p3.primaryState), true);
  assert.equal(p3.nextRankGapLitres, 1);
  assert.equal(p3.nextRankGapStations, 1);
  assert.match(p3.nextRankGapLabel || '', /1 Station Away \(\+1 L to #2 Ravi Salvi\)/);

  // #4 Newcomer TM: NEW rank delta
  const p4 = result.entries[3];
  assert.equal(p4.rankDelta, null);
  assert.equal(p4.rankDeltaLabel, 'NEW');
  assert.equal(p4.primaryState, 'OTHER');

  // Friday Trophy cadence
  assert.match(result.trophyPeriodLabel, /Friday Trophy Awards/);
  assert.equal(result.trophies.length, 3);
  const tmOfWeek = result.trophies.find((t) => t.award === 'TM of the Week');
  const turnaround = result.trophies.find((t) => t.award === 'Turnaround TM');
  const digitalChamp = result.trophies.find((t) => t.award === 'Digital Champion');
  assert.equal(tmOfWeek?.tm, 'Praveen Kumar');
  assert.equal(turnaround?.tm, 'Praveen Kumar'); // ▲2 climb
  assert.equal(digitalChamp?.tm, 'Elango R'); // 68% digital
  assert.equal(digitalChamp?.state, 'TN');

  const lines = formatTmTrophyLines(result);
  assert.equal(lines.length, 3);
  assert.ok(lines.some((l) => l.includes('TM of the Week: Praveen Kumar')));
  assert.ok(lines.some((l) => l.includes('Digital Champion: Elango R (TN)')));
});

test('isFridayOrMonday identifies Friday and Monday trophy days cleanly', () => {
  assert.deepEqual(isFridayOrMonday('2026-11-27'), { isAwardDay: true, dayName: 'Friday' });
  assert.deepEqual(isFridayOrMonday('2026-11-30'), { isAwardDay: true, dayName: 'Monday' });
  assert.deepEqual(isFridayOrMonday('2026-11-28'), { isAwardDay: false, dayName: '' });
});

test('persistTmRankSnapshots and loadTmRankSnapshotsHistory fall back gracefully on SQLSTATE 42P01', async () => {
  const settingsStore = new Map<string, unknown>();
  const pgMissingErr = Object.assign(new Error('relation "public.tm_rank_snapshots" does not exist'), {
    code: '42P01',
  });

  const mockDeps = {
    isLoaderConfigured: () => true,
    query: async (sql: string, params?: any[]) => {
      if (sql.includes('FROM public.tm_rank_snapshots')) {
        throw pgMissingErr;
      }
      if (sql.includes('FROM settings')) {
        const key = params?.[0];
        return settingsStore.has(key) ? [{ value: settingsStore.get(key) }] : [];
      }
      return [];
    },
    queryLoader: async (sql: string, params?: any[]) => {
      if (sql.includes('INSERT INTO settings')) {
        settingsStore.set(params?.[0], JSON.parse(params?.[1] || '{}'));
      }
      return [];
    },
    withLoaderTransaction: async (_fn: any) => {
      throw pgMissingErr;
    },
  };

  await persistTmRankSnapshots(
    '2026-11-27',
    [
      {
        tm: 'Elango R',
        primaryState: 'TN',
        rank: 1,
        previousRank: 2,
        rankDelta: 1,
        rankDeltaLabel: '▲1',
        streakDays: 2,
        streakLabel: '🔥 2d',
        nextRankTm: null,
        nextRankGapLitres: null,
        nextRankGapStations: null,
        nextRankGapLabel: null,
        mtdPct: 102,
        digitalPct: 58,
        totalSaleQty: 12000,
        dailyTarget: 11000,
      },
    ],
    mockDeps as any,
  );

  const history = await loadTmRankSnapshotsHistory('2026-11-27', 30, mockDeps as any);
  assert.equal(history.length, 1);
  assert.equal(history[0].tm, 'Elango R');
  assert.equal(history[0].state, 'TN');
  assert.equal(history[0].date, '2026-11-27');
  assert.equal(history[0].total_sale_qty, 12000);
});

test('mergeTmHistoryWithDerivedTargets enriches untargeted sale_tracker fallback points without diluting efficiency, deltas, or streaks', () => {
  // Simulate sale_tracker fallback returning daily_target: 0, efficiency_pct: 0 for prior days
  const fallbackSnapshots = [
    { date: '2026-11-25', tm: 'Small HighEff', state: 'KA', total_sale_qty: 2400, daily_target: 0, efficiency_pct: 0, digital_pct: 50 },
    { date: '2026-11-26', tm: 'Small HighEff', state: 'KA', total_sale_qty: 2400, daily_target: 0, efficiency_pct: 0, digital_pct: 50 },
    { date: '2026-11-26', tm: 'Big LowEff', state: 'MH', total_sale_qty: 8000, daily_target: 0, efficiency_pct: 0, digital_pct: 40 },
    // Untargeted older day T-3 with no derived point
    { date: '2026-11-24', tm: 'Small HighEff', state: 'KA', total_sale_qty: 2300, daily_target: 0, efficiency_pct: 0, digital_pct: 48 },
    // Genuine persisted snapshot with daily_target > 0 should be preserved
    { date: '2026-11-25', tm: 'Big LowEff', state: 'MH', total_sale_qty: 9000, daily_target: 10000, efficiency_pct: 90, digital_pct: 42 },
  ];

  const derivedPoints = [
    { date: '2026-11-25', tm: 'Small HighEff', state: 'KA', total_sale_qty: 2400, daily_target: 2000, efficiency_pct: 120, digital_pct: 52 },
    { date: '2026-11-26', tm: 'Small HighEff', state: 'KA', total_sale_qty: 2400, daily_target: 2000, efficiency_pct: 120, digital_pct: 52 },
    { date: '2026-11-26', tm: 'Big LowEff', state: 'MH', total_sale_qty: 8000, daily_target: 10000, efficiency_pct: 80, digital_pct: 40 },
    // Attempt to overwrite genuine persisted snapshot for 2026-11-25 Big LowEff should NOT overwrite
    { date: '2026-11-25', tm: 'Big LowEff', state: 'MH', total_sale_qty: 9999, daily_target: 5000, efficiency_pct: 200, digital_pct: 10 },
  ];

  const merged = mergeTmHistoryWithDerivedTargets(fallbackSnapshots, derivedPoints);

  const smallNov26 = merged.find((p) => p.date === '2026-11-26' && p.tm === 'Small HighEff');
  assert.ok(smallNov26);
  assert.equal(smallNov26.daily_target, 2000);
  assert.equal(smallNov26.efficiency_pct, 120);

  const bigNov25 = merged.find((p) => p.date === '2026-11-25' && p.tm === 'Big LowEff');
  assert.ok(bigNov25);
  assert.equal(bigNov25.daily_target, 10000);
  assert.equal(bigNov25.efficiency_pct, 90);

  const currentTms: TMSummary[] = [
    makeTm({ tm: 'Small HighEff', total_sale_qty: 2400, daily_target: 2000, efficiency_pct: 120, mtd_achievement_pct: 120, digital_pct: 55 }),
    makeTm({ tm: 'Big LowEff', total_sale_qty: 8000, daily_target: 10000, efficiency_pct: 80, mtd_achievement_pct: 80, digital_pct: 40 }),
  ];

  // 2026-11-27 is Friday
  const gamification = computeTmGamification({
    currentTms,
    dailyTmHistory: merged,
    asOfDate: '2026-11-27',
    previousDate: '2026-11-26',
  });

  const smallEntry = gamification.entries.find((e) => e.tm === 'Small HighEff')!;
  const bigEntry = gamification.entries.find((e) => e.tm === 'Big LowEff')!;

  // Small HighEff was #1 yesterday too (120% vs 80%), NOT #2 -> rankDelta = 0 ('—') and 3-day streak (27, 26, 25)
  assert.equal(smallEntry.rank, 1);
  assert.equal(smallEntry.previousRank, 1);
  assert.equal(smallEntry.rankDelta, 0);
  assert.equal(smallEntry.rankDeltaLabel, '—');
  assert.equal(smallEntry.streakDays, 3);
  assert.equal(bigEntry.previousRank, 2);
  assert.equal(bigEntry.rankDelta, 0);

  // Untargeted 2026-11-24 (0/0) must NOT dilute Small HighEff's 120% average in TM of the Week
  const tmOfWeek = gamification.trophies.find((t) => t.award === 'TM of the Week')!;
  assert.equal(tmOfWeek.tm, 'Small HighEff');
  assert.equal(tmOfWeek.metricValue, '120%');
});

test('formatTmTrophyLines gates official trophy lines strictly to Friday/Monday while computeTmGamification keeps preview trophies', () => {
  const wedResult = computeTmGamification({
    currentTms: [
      makeTm({ tm: 'Praveen Kumar', total_sale_qty: 5500, daily_target: 5000, efficiency_pct: 110 }),
    ],
    asOfDate: '2026-11-25', // Wednesday
  });
  assert.equal(wedResult.trophies.length, 3);
  assert.match(wedResult.trophyPeriodLabel, /Weekly Trophy Race/);
  assert.deepEqual(formatTmTrophyLines(wedResult), []);

  const monResult = computeTmGamification({
    currentTms: [
      makeTm({ tm: 'Praveen Kumar', total_sale_qty: 5500, daily_target: 5000, efficiency_pct: 110 }),
    ],
    asOfDate: '2026-11-30', // Monday
  });
  assert.match(monResult.trophyPeriodLabel, /Monday Trophy Awards/);
  assert.equal(formatTmTrophyLines(monResult).length, 3);
});
