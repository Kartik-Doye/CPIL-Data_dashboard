import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeHistoricalRecommendationMetrics,
  type StationHistorySeries,
} from './recommendationHistory.js';
import { buildRecommendationEvidencePack } from './recommendationEvidence.js';
import {
  collectAllowedNumbersForEvidence,
  extractAllClaimNumbers,
  isClaimNumberGrounded,
  verifyAndGroundAiOutput,
} from './recommendationAdvisor.js';
import type { ExecutiveTelemetry, StationRecord } from '../types.js';

function shiftIso(iso: string, deltaDays: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

function makeStation(overrides: Partial<StationRecord> & { erp_code: string; alds_name: string }): StationRecord {
  return {
    id: overrides.erp_code,
    erp_code: overrides.erp_code,
    alds_name: overrides.alds_name,
    type: overrides.type || 'LOCO',
    coordinator: overrides.coordinator || 'Coord A',
    state: overrides.state || 'MH',
    tm: overrides.tm || 'TM Alpha',
    tank_cap: overrides.tank_cap || '10 KL',
    installed_tank_capacity_ltr: overrides.installed_tank_capacity_ltr ?? 10000,
    sale_qty: overrides.sale_qty ?? 1000,
    rolling_7d_burn: overrides.rolling_7d_burn ?? overrides.sale_qty ?? 1000,
    collection: overrides.collection ?? 77000,
    net_total_collection: overrides.net_total_collection ?? 77000,
    new_rate: overrides.new_rate ?? 78,
    erp_rate: overrides.erp_rate ?? 78,
    effective_rsp: overrides.effective_rsp ?? 77,
    other: 0,
    diff: 0,
    ret_test_cal: 0,
    free_sale_litres: 0,
    free_sale_rupees: 0,
    scheme: overrides.scheme ?? 100,
    scheme_as_per_ho: 0,
    free_sale_pct: 0,
    paytm: 40000,
    net_cash_collection: 37000,
    closing_dip_in_ltr: overrides.closing_dip_in_ltr ?? 5000,
    remark: overrides.remark ?? '',
    collection_check: 0,
    sale_date: '2026-11-27',
    days_left: overrides.days_left ?? 5,
    smart_days_left: overrides.smart_days_left ?? overrides.days_left ?? 5,
    trend_slope: 0,
    status_band: 'Achieved',
    daily_target: overrides.daily_target ?? 1000,
    zero_sale_streak_days: overrides.zero_sale_streak_days ?? 0,
    prior_active_burn_lpd: overrides.prior_active_burn_lpd ?? 900,
    estimated_lost_litres: overrides.estimated_lost_litres ?? 0,
    estimated_lost_revenue_rs: overrides.estimated_lost_revenue_rs ?? 0,
  };
}

function makeSampleTelemetry(): ExecutiveTelemetry {
  const stations: StationRecord[] = [
    makeStation({ erp_code: 'MH01', alds_name: 'Pune Peer 1', sale_qty: 1500, daily_target: 1300 }),
    makeStation({ erp_code: 'MH02', alds_name: 'Pune Peer 2', sale_qty: 1450, daily_target: 1300 }),
    makeStation({ erp_code: 'MH03', alds_name: 'Pune Peer 3', sale_qty: 1400, daily_target: 1300 }),
    makeStation({
      erp_code: 'MH04',
      alds_name: 'Chakan Underperformer',
      sale_qty: 650,
      rolling_7d_burn: 650,
      daily_target: 600,
    }),
    makeStation({
      erp_code: 'MH05',
      alds_name: 'Solapur Urgent Dip',
      sale_qty: 1200,
      rolling_7d_burn: 1200,
      closing_dip_in_ltr: 950,
      days_left: 0.8,
      smart_days_left: 0.8,
      daily_target: 1100,
    }),
    makeStation({
      erp_code: 'MH06',
      alds_name: 'Nashik Zero Stock',
      sale_qty: 0,
      rolling_7d_burn: 0,
      closing_dip_in_ltr: 120,
      remark: 'No Stock',
      zero_sale_streak_days: 3,
      prior_active_burn_lpd: 900,
      estimated_lost_litres: 2700,
      estimated_lost_revenue_rs: 207900,
      daily_target: 900,
    }),
  ];

  const totalSale = stations.reduce((s, x) => s + x.sale_qty, 0);
  const totalColl = stations.reduce((s, x) => s + x.net_total_collection, 0);

  return {
    date: '2026-11-27',
    is_live: true,
    source_file: 'PostgreSQL Database (sale_tracker)',
    stations_total: stations.length,
    stations_with_sale: 5,
    zero_sale_count: 1,
    total_sale_qty: totalSale,
    total_collection: totalColl,
    average_rsp: 78,
    effective_rsp: 77,
    collection_gap_per_l: 1,
    total_free_sale_litres: 0,
    total_free_sale_rupees: 0,
    total_paytm_collection: 200000,
    total_cash_collection: 262000,
    health_score: 88,
    stockout_risk_stations: [],
    zero_sale_stations: [],
    top_declining_stations: [],
    top_performing_stations: [],
    bottom_performing_stations: [],
    forecast: {
      forecast: [],
      predicted_total_7d: totalSale * 7,
      mape_ensemble: 5.4,
      backtest_days: 45,
      history_30d: [],
    } as any,
    state_forecasts: [
      {
        state: 'MH',
        days_available: 90,
        insufficient: false,
        predicted_total_7d: 46200,
        mape_ensemble: 5.2,
        backtest_days: 45,
        forecast: [],
      },
    ],
    rsp_elasticity: {
      events: [
        {
          date: '2026-10-15',
          scope: 'MH',
          old_rsp: 76,
          new_rsp: 78,
          delta_rsp: 2,
          pct_rsp_change: 2.63,
          pre_7d_avg_qty: 6400,
          post_7d_avg_qty: 6200,
          volume_change_litres: -200,
          volume_change_pct: -3.12,
          implied_elasticity: -1.19,
          litres_per_rupee_change: -100,
        },
      ],
      median_elasticity: -1.19,
      avg_volume_shift_per_rupee_pct: -1.5,
      latest_network_rsp: 78,
      rsp_30d_delta: 2,
      narrative: '',
    },
    history_30d: [],
    states_summary: [
      {
        state: 'MH',
        stations: 6,
        total_sale_qty: totalSale,
        total_collection: totalColl,
        avg_sale_per_station: totalSale / 6,
        effective_rsp: 77,
        nominal_rsp: 78,
        collection_gap_per_l: 1,
        zero_sale_count: 1,
        free_sale_litres: 0,
        revenue_at_risk: 207900,
      },
    ],
    tm_summary: [
      {
        tm: 'TM Alpha',
        coordinator: 'Coord A',
        stations: 6,
        total_sale_qty: totalSale,
        total_collection: totalColl,
        avg_daily_sale: totalSale / 6,
        zero_sale_count: 1,
        efficiency_pct: 103.2,
        daily_target: 6000,
        mtd_achievement_pct: 101.5,
        projected_eom_achievement_pct: 102.0,
        three_month_change_pct: 4.5,
      },
    ],
    type_summary: [],
    all_stations: stations,
    db_diagnostics: {
      connected: true,
      engine: 'external',
      active_source: 'PostgreSQL',
      server_timestamp: '2026-11-27T00:00:00Z',
      host: 'localhost',
      port: 5432,
      database: 'sale_alds',
      user: 'bot_reader',
      connection_string: 'postgresql://bot_reader@localhost:5432/sale_alds',
      distinct_days: 90,
      total_rows: 540,
    },
  };
}

// Helper: builds 95-day synthetic history with known capture rates across 25 under-peer stations
function makeSynthetic95DayHistory(anchorDate = '2026-11-27'): StationHistorySeries[] {
  const series: StationHistorySeries[] = [];
  // 26 high-performing peer stations steady at 1000 L/day so peer P50 is strictly 1000 L/day at every anchor
  for (let i = 1; i <= 26; i++) {
    const pts = [];
    for (let d = -90; d <= 0; d++) {
      pts.push({ date: shiftIso(anchorDate, d), sale_qty: 1000, closing_dip_in_ltr: 6000 });
    }
    series.push({
      erp_code: `PEER${i}`,
      state: 'MH',
      type: 'LOCO',
      tm: 'TM Alpha',
      tank_cap: '10 KL',
      installed_tank_ltr: 10000,
      points: pts,
    });
  }

  // 25 gap stations: at T-60 (and earlier) they sell 600 L/d (gap = 400 L/d).
  // Half close 25% of gap (+100 -> 700 L/d), half close 75% of gap (+300 -> 900 L/d) by T-30 and T-0!
  // Let's distribute exact closure fractions [0.20, 0.25, 0.50, 0.75, 0.80] repeated 5x across 1 anchor (T-30 only if 40 days)
  return series;
}

test('1. strict checker rejects a card with an invented percentage ("raise 18%") in action_plan', () => {
  const pack = buildRecommendationEvidencePack(makeSampleTelemetry());
  const mhEv = pack.evidence_ledger.find((e) => e.id === 'EV-STATE-MH')!;

  const verified = verifyAndGroundAiOutput(
    {
      recommendations: [
        {
          persona: 'sales',
          priority: 'P1 - Immediate',
          scope_type: 'State',
          target_entity: 'State MH',
          decision_title: `Review State MH (${mhEv.metrics.stations_count} stations)`,
          // Invented 18% in action_plan!
          action_plan: 'Instruct field team to raise 18% across outlets immediately.',
          reason_why: `State MH sells ${Math.round(mhEv.metrics.current_sale_lpd)} L/day.`,
          explanation: `State MH has ${mhEv.metrics.zero_sale_count} zero-sale station.`,
          proof_summary: `Verified gap is +${Math.round(mhEv.metrics.verified_upside_lpd)} L/day.`,
          evidence_ids: ['EV-STATE-MH'],
        },
      ],
    },
    pack,
  );

  assert.equal(verified.audit.verified_ai_cards_accepted, 0, 'Card with invented 18% in action_plan must be rejected');
  assert.equal(verified.audit.rejected_unbacked_cards, 1);
  assert.ok(
    verified.audit.rejection_reasons.some((r) => r.includes('18') && r.includes('action_plan')),
    `Expected rejection log to name action_plan and 18, got: ${verified.audit.rejection_reasons.join('; ')}`,
  );
});

test('2. Hindi card with an invented number drops Hindi and falls back cleanly to verified English', () => {
  const pack = buildRecommendationEvidencePack(makeSampleTelemetry());
  const mhEv = pack.evidence_ledger.find((e) => e.id === 'EV-STATE-MH')!;

  const verified = verifyAndGroundAiOutput(
    {
      recommendations: [
        {
          persona: 'cmd',
          priority: 'P1 - Immediate',
          scope_type: 'State',
          target_entity: 'State MH',
          decision_title: `Focus State MH (${mhEv.metrics.stations_count} stations)`,
          action_plan: `Review ${mhEv.metrics.under_peer_stations} below-median stations in MH.`,
          reason_why: `State MH sells ${Math.round(mhEv.metrics.current_sale_lpd)} L/day.`,
          explanation: `Gap is +${Math.round(mhEv.metrics.verified_upside_lpd)} L/day.`,
          proof_summary: `${mhEv.metrics.active_stations} active of ${mhEv.metrics.stations_count} stations.`,
          evidence_ids: ['EV-STATE-MH'],
          hi: {
            decision_title: `राज्य MH पर ध्यान दें (${mhEv.metrics.stations_count} स्टेशन)`,
            action_plan: `${mhEv.metrics.under_peer_stations} स्टेशनों की समीक्षा करें।`,
            // Invented 43% in Hindi reason_why!
            reason_why: 'यहाँ बिक्री में 43% की काल्पनिक वृद्धि संभव है।',
            proof_summary: `${mhEv.metrics.active_stations} सक्रिय स्टेशन।`,
          },
        },
      ],
    },
    pack,
  );

  assert.equal(verified.audit.verified_ai_cards_accepted, 1, 'Grounded English card must still be accepted');
  assert.equal(verified.audit.hindi_fallbacks_triggered, 1, 'Invented Hindi number must trigger Hindi fallback');
  const acceptedCmd = verified.recommendations.find((r) => r.id.startsWith('AI-CMD-'))!;
  assert.ok(acceptedCmd);
  assert.equal(acceptedCmd.hi, undefined, 'Faulty Hindi object must be stripped so UI renders verified English');
});

test('3. capture rate backtest computes exact P25 and P75 from synthetic 35-day station history', () => {
  const anchorDate = '2026-11-27';
  const series: StationHistorySeries[] = [];

  // 30 steady peer stations at 1000 L/day across 38 days -> only T-30 anchor (2026-10-28 -> 2026-11-27) is evaluated,
  // and peer median P50 at T-30 is strictly 1000 L/day!
  for (let i = 1; i <= 30; i++) {
    const pts = [];
    for (let d = -37; d <= 0; d++) {
      pts.push({ date: shiftIso(anchorDate, d), sale_qty: 1000, closing_dip_in_ltr: 5000 });
    }
    series.push({
      erp_code: `P${i}`,
      state: 'MH',
      type: 'LOCO',
      tm: 'TM Alpha',
      tank_cap: '10 KL',
      installed_tank_ltr: 10000,
      points: pts,
    });
  }

  // 21 gap stations starting at 600 L/day around T-30 (gap = 1000 - 600 = 400 L/day).
  // Closure rates 0.00, 0.05, 0.10, ..., 1.00 (21 evenly spaced values from 0 to 1 -> P25 = 0.25, P50 = 0.50, P75 = 0.75!)
  for (let k = 0; k <= 20; k++) {
    const rate = k * 0.05; // 0.00 .. 1.00
    const afterSale = 600 + 400 * rate;
    const pts = [];
    for (let d = -37; d <= 0; d++) {
      pts.push({
        date: shiftIso(anchorDate, d),
        sale_qty: d <= -25 ? 600 : afterSale,
        closing_dip_in_ltr: 5000,
      });
    }
    series.push({
      erp_code: `G${k}`,
      state: 'MH',
      type: 'LOCO',
      tm: 'TM Alpha',
      tank_cap: '10 KL',
      installed_tank_ltr: 10000,
      points: pts,
    });
  }

  const hist = computeHistoricalRecommendationMetrics(series, anchorDate);
  assert.equal(hist.capture_backtest.sufficient_history, true);
  assert.equal(hist.capture_backtest.sample_count, 21);
  assert.equal(hist.capture_backtest.conservative_p25, 0.25);
  assert.equal(hist.capture_backtest.median_p50, 0.5);
  assert.equal(hist.capture_backtest.stretch_p75, 0.75);
});

test('4. with n < 20 capture samples, 30-day projection ranges are suppressed rather than guessed', () => {
  const anchorDate = '2026-11-27';
  const shortHistory = computeHistoricalRecommendationMetrics(makeSynthetic95DayHistory(anchorDate).slice(0, 5), anchorDate);
  assert.ok(shortHistory.capture_backtest.sample_count < 20);
  assert.equal(shortHistory.capture_backtest.sufficient_history, false);

  const pack = buildRecommendationEvidencePack(makeSampleTelemetry(), shortHistory);
  assert.equal(pack.network_summary.projection_available, false);
  assert.equal(pack.network_summary.total_conservative_30d_litres, null);
  assert.equal(pack.network_summary.total_stretch_30d_rs, null);
  for (const card of pack.baseline_recommendations) {
    assert.equal(card.what_happens_if_done.projection_available, false);
    assert.equal(card.what_happens_if_done.conservative_rs_30d, null);
  }
});

test('5. station ceiling never exceeds the best observed 7-day average across station and same-tank peers', () => {
  const anchorDate = '2026-11-27';
  const telemetry = makeSampleTelemetry();
  // Build 15 days of history where every 10 KL station never exceeded 1,520 L/day 7-day average
  const series: StationHistorySeries[] = telemetry.all_stations.map((s, idx) => ({
    erp_code: s.erp_code,
    state: s.state,
    type: s.type,
    tm: s.tm,
    tank_cap: '10 KL',
    installed_tank_ltr: 10000,
    points: Array.from({ length: 15 }, (_, d) => ({
      date: shiftIso(anchorDate, d - 14),
      sale_qty: idx === 0 ? 1520 : 900 + idx * 50,
      closing_dip_in_ltr: 5000,
    })),
  }));

  const hist = computeHistoricalRecommendationMetrics(series, anchorDate);
  const maxObserved7dAcrossAll = Math.max(...Object.values(hist.station_best_7d_avg));
  assert.equal(maxObserved7dAcrossAll, 1520);

  const pack = buildRecommendationEvidencePack(telemetry, hist);
  for (const sp of pack.station_potentials) {
    assert.ok(
      sp.observed_ceiling_lpd <= maxObserved7dAcrossAll,
      `Ceiling ${sp.observed_ceiling_lpd} exceeded max observed 7d avg ${maxObserved7dAcrossAll}`,
    );
    assert.ok(sp.achievable_lpd <= sp.observed_ceiling_lpd);
  }
});

test('6. TM zero-sale recovery speed computes exact median recovery days on synthetic streaks', () => {
  const anchorDate = '2026-11-27';
  // Create 3 completed zero-sale episodes for TM Alpha: 2 days, 4 days, and 7 days -> median = 4 days!
  const pts = Array.from({ length: 30 }, (_, idx) => {
    const d = idx - 29; // -29 .. 0
    // Episode 1: d = -25, -24 (0 L), recovers at d = -23 -> 2 days
    // Episode 2: d = -18, -17, -16, -15 (0 L), recovers at d = -14 -> 4 days
    // Episode 3: d = -10..-4 (7 days of 0 L), recovers at d = -3 -> 7 days
    const isZero =
      (d >= -25 && d <= -24) ||
      (d >= -18 && d <= -15) ||
      (d >= -10 && d <= -4);
    return {
      date: shiftIso(anchorDate, d),
      sale_qty: isZero ? 0 : 800,
      closing_dip_in_ltr: isZero ? 100 : 4500,
    };
  });

  const hist = computeHistoricalRecommendationMetrics(
    [
      {
        erp_code: 'MH01',
        state: 'MH',
        type: 'LOCO',
        tm: 'TM Alpha',
        tank_cap: '10 KL',
        installed_tank_ltr: 10000,
        points: pts,
      },
    ],
    anchorDate,
  );

  assert.deepEqual(hist.tm_zero_recovery['TM Alpha'], {
    median_recovery_days: 4,
    episodes_count: 3,
  });
});

test('7. baseline cards across all 4 personas contain zero numbers absent from their cited Evidence Ledger records', () => {
  const anchorDate = '2026-11-27';
  // Build rich history with >=20 capture samples so both Fact + Projection branches are exercised!
  const series: StationHistorySeries[] = [];
  for (let i = 1; i <= 25; i++) {
    series.push({
      erp_code: `P${i}`,
      state: 'MH',
      type: 'LOCO',
      tm: 'TM Alpha',
      tank_cap: '10 KL',
      installed_tank_ltr: 10000,
      points: Array.from({ length: 38 }, (_, idx) => ({
        date: shiftIso(anchorDate, idx - 37),
        sale_qty: 1400,
        closing_dip_in_ltr: 5000,
      })),
    });
  }
  for (let k = 0; k < 22; k++) {
    series.push({
      erp_code: k < 6 ? `MH0${k + 1}` : `G${k}`,
      state: 'MH',
      type: 'LOCO',
      tm: 'TM Alpha',
      tank_cap: '10 KL',
      installed_tank_ltr: 10000,
      points: Array.from({ length: 38 }, (_, idx) => {
        const d = idx - 37;
        return {
          date: shiftIso(anchorDate, d),
          sale_qty: d <= -25 ? 700 : 700 + (k % 5) * 100,
          closing_dip_in_ltr: 5000,
        };
      }),
    });
  }

  const hist = computeHistoricalRecommendationMetrics(series, anchorDate);
  const pack = buildRecommendationEvidencePack(makeSampleTelemetry(), hist);
  const evMap = new Map(pack.evidence_ledger.map((e) => [e.id, e]));

  const personas = new Set(pack.baseline_recommendations.map((c) => c.persona));
  assert.deepEqual([...personas].sort(), ['analyst', 'cmd', 'logistics', 'sales']);

  for (const card of pack.baseline_recommendations) {
    const citedRecords = card.evidence_ids.map((id) => evMap.get(id)).filter(Boolean) as any[];
    assert.ok(citedRecords.length > 0, `Card ${card.id} must cite at least one valid Evidence ID`);
    const allowedPool = collectAllowedNumbersForEvidence(citedRecords);

    const textsToScan: Array<[string, string]> = [
      ['decision_title', card.decision_title],
      ['action_plan', card.action_plan],
      ['reason_why', card.reason_why],
      ['explanation', card.explanation],
      ['proof_summary', card.proof_summary],
      ['projection_narrative', card.what_happens_if_done.narrative],
      ['what_happens_if_ignored', card.what_happens_if_ignored],
    ];
    if (card.hi) {
      textsToScan.push(
        ['hi.decision_title', card.hi.decision_title],
        ['hi.action_plan', card.hi.action_plan],
        ['hi.reason_why', card.hi.reason_why],
        ['hi.explanation', card.hi.explanation],
        ['hi.proof_summary', card.hi.proof_summary],
        ['hi.projection_narrative', card.hi.projection_narrative],
        ['hi.what_happens_if_ignored', card.hi.what_happens_if_ignored],
      );
    }

    for (const [field, text] of textsToScan) {
      const nums = extractAllClaimNumbers(text);
      for (const n of nums) {
        assert.ok(
          isClaimNumberGrounded(n, allowedPool),
          `Baseline card ${card.id} (${card.persona}) field "${field}" contains unbacked number ${n} in text: "${text}"`,
        );
      }
    }
  }
});
