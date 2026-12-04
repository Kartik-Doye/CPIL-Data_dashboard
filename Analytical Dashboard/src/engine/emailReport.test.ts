import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import { buildExecutiveEmail, buildStationWorkbook, getEmailConfigStatus, readEmailConfig } from './emailReport.js';

test('builds a concise executive email with the same WhatsApp-ready sections', () => {
  const { subject, text, html } = buildExecutiveEmail({
    date: '2026-11-05',
    stations_with_sale: 312,
    stations_total: 316,
    zero_sale_count: 4,
    total_sale_qty: 342850,
    total_collection: 26433735,
    effective_rsp: 77.1,
    total_free_sale_litres: 820,
    total_paytm_collection: 7820500,
    forecast: {
      predicted_total_7d: 2415400,
      mape_ensemble: 6.8,
      backtest_days: 14,
      forecast: [{ date: '2026-11-06', predicted_qty: 348200, p10: 320000, p90: 375000 }],
    },
    stockout_risk_stations: [
      { code: 'JODO9', name: 'YUSUFGUDA', days_left: 0.9, stock_ltr: 1200 },
      { code: 'KA04', name: 'KAYRAMBEDU', days_left: 1.2, stock_ltr: 1660 },
    ],
  });

  assert.equal(subject, 'GO Gas Daily Operations Brief | 05 Nov 2026');
  assert.match(text, /GO GAS EXECUTIVE MORNING BRIEFING — 05 Nov 2026/);
  assert.match(text, /\*PERFORMANCE\*/);
  assert.match(text, /Total Sales: \*3,42,850\.00 L\* \| Collection: \*₹2,64,33,735\.00\*/);
  assert.doesNotMatch(text, /Network sales:/i);
  assert.match(text, /\*EXCEPTIONS\*/);
  assert.match(text, /Stock risk: \*1 CRITICAL\* \(<1 day\), \*1 HIGH\* \(1–2 days\), 0 monitor \(2–3 days\)/);
  assert.match(text, /NEXT-DAY FORECAST — 06 Nov 2026/);
  assert.match(text, /Forecast for 06 Nov 2026: \*3,48,200\.00 L\* \(range 3,20,000\.00 L–3,75,000\.00 L\)/);
  assert.match(text, /Historical MAPE \*6\.8%\* across 14 scored days/);
  assert.doesNotMatch(text, /DATA LIMITATION|Plan, margin, credit, receivables, and banked cash/);
  assert.equal((text.match(/•/g) || []).length, 9);
  assert.match(html, /src="cid:company-logo"/);
  assert.match(html, /alt="Confidence Group"/);
  assert.match(html, /<th[^>]*>Metric \/ Action<\/th>/);
  assert.match(html, /<th[^>]*>Details<\/th>/);
  assert.match(html, /<h2[^>]*color:#15803d[^>]*>🟢 PERFORMANCE<\/h2>/);
  assert.match(html, /<h2[^>]*color:#1d4ed8[^>]*>🔵 NEXT-DAY FORECAST — 06 Nov 2026<\/h2>/);
  assert.match(html, /<strong style="color:#15803d">3,42,850\.00 L<\/strong>/);
  assert.match(html, /<strong style="color:#1d4ed8">6\.8%<\/strong>/);
  assert.match(html, /Forecast for 06 Nov 2026/);
  assert.match(html, /3,48,200\.00 L/);
  assert.match(html, /3,20,000\.00 L–3,75,000\.00 L/);
  assert.match(html, /Thanks,<\/p><p[^>]*><img src="cid:kartik-signature"/);
  assert.match(text, /\n\nThanks,\n$/);
  assert.doesNotMatch(text, /stockout risk \(under three days\)/);
});

test('reports unavailable forecasts and empty priority lists clearly', () => {
  const { text } = buildExecutiveEmail({
    date: '2026-11-05',
    stations_with_sale: 0,
    stations_total: 0,
    zero_sale_count: 0,
    total_sale_qty: 0,
    total_collection: 0,
    effective_rsp: 0,
    total_free_sale_litres: 0,
    total_paytm_collection: 0,
    forecast: {
      predicted_total_7d: 0,
      mape_ensemble: null,
      backtest_days: 0,
      forecast: [],
    },
    stockout_risk_stations: [],
  });

  assert.match(text, /Zero-sale stations: \*0\*\./);
  assert.match(text, /Stock risk: \*0 CRITICAL\*/);
  assert.match(text, /Next-day forecast is unavailable/);
  assert.match(text, /Historical MAPE unavailable/);
  assert.doesNotMatch(text, /DATA LIMITATION|Plan, margin, credit, receivables, and banked cash/);
  assert.equal((text.match(/•/g) || []).length, 9);
});

test('builds a filterable station workbook with proposed owners and actions', async () => {
  const buffer = await buildStationWorkbook({
    all_stations: [
      {
        erp_code: 'ST001',
        alds_name: 'Critical Station',
        state: 'MH',
        tm: 'TM One',
        coordinator: 'Coordinator One',
        sale_qty: 1000,
        collection: 77000,
        closing_dip_in_ltr: 500,
        days_left: 0.5,
        remark: '',
      },
      {
        erp_code: 'ST002',
        alds_name: 'Zero Sale Station',
        state: 'KA',
        tm: 'TM Two',
        coordinator: 'Coordinator Two',
        sale_qty: 0,
        collection: 0,
        closing_dip_in_ltr: 0,
        days_left: 0,
        remark: 'No Stock',
      },
    ],
    stockout_risk_stations: [{
      code: 'ST001',
      name: 'Critical Station',
      state: 'MH',
      stock_ltr: 500,
      daily_burn_ltr: 1000,
      days_left: 0.5,
      remark: '',
    }],
    top_declining_stations: [],
  });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.read(Readable.from([buffer]));
  const sheet = workbook.getWorksheet('Station Detail');
  const stateSheet = workbook.getWorksheet('State MIS Summary');
  const tmSheet = workbook.getWorksheet('TM Leaderboard');
  const dispatchSheet = workbook.getWorksheet('Tanker Dispatch Manifest');

  assert.ok(sheet);
  assert.ok(stateSheet);
  assert.ok(tmSheet);
  assert.ok(dispatchSheet);
  assert.equal(sheet.autoFilter, 'A1:P1');
  assert.equal(sheet.rowCount, 3);
  assert.equal(sheet.getRow(2).getCell(10).value, 'Critical (<1 day)');
  assert.equal(sheet.getRow(2).getCell(14).value, 'Arrange immediate replenishment; confirm dispatch');
  assert.equal(sheet.getRow(2).getCell(15).value, 'TM One / Coordinator One');
  assert.equal(sheet.getRow(2).getCell(16).value, 'Today, EOD');
  assert.equal(sheet.getRow(3).getCell(11).value, 'Stock unavailable');
  assert.equal(stateSheet.rowCount, 3);
  assert.equal(tmSheet.rowCount, 3);
  assert.equal(dispatchSheet.rowCount, 3);
});

test('parses and validates CC email addresses alongside To recipients', () => {
  const prevSender = process.env.REPORT_SENDER_EMAIL;
  const prevTo = process.env.REPORT_RECIPIENT_EMAILS;
  const prevCc = process.env.REPORT_CC_EMAILS;
  const prevPass = process.env.REPORT_SENDER_APP_PASSWORD;

  try {
    process.env.REPORT_SENDER_EMAIL = 'ops@gogas.com';
    process.env.REPORT_RECIPIENT_EMAILS = 'cmd@gogas.com';
    process.env.REPORT_CC_EMAILS = 'statehead@gogas.com, audit@gogas.com';
    process.env.REPORT_SENDER_APP_PASSWORD = 'abcd efgh ijkl mnop';

    const status = getEmailConfigStatus();
    assert.equal(status.configured, true);
    assert.equal(status.ccCount, 2);
    assert.equal(status.ccEmails, 'statehead@gogas.com, audit@gogas.com');

    const cfg = readEmailConfig();
    assert.deepEqual(cfg.cc, ['statehead@gogas.com', 'audit@gogas.com']);

    process.env.REPORT_CC_EMAILS = 'not-an-email';
    assert.throws(() => readEmailConfig(), /invalid sender, recipient, or CC address/);
  } finally {
    if (prevSender === undefined) delete process.env.REPORT_SENDER_EMAIL;
    else process.env.REPORT_SENDER_EMAIL = prevSender;
    if (prevTo === undefined) delete process.env.REPORT_RECIPIENT_EMAILS;
    else process.env.REPORT_RECIPIENT_EMAILS = prevTo;
    if (prevCc === undefined) delete process.env.REPORT_CC_EMAILS;
    else process.env.REPORT_CC_EMAILS = prevCc;
    if (prevPass === undefined) delete process.env.REPORT_SENDER_APP_PASSWORD;
    else process.env.REPORT_SENDER_APP_PASSWORD = prevPass;
  }
});

test('includes Fastest Target-Achieving TMs and Gemini AI Strategic Recommendations in Gmail and Excel workbook', async () => {
  const sampleAiReport = {
    engine_used: 'gemini' as const,
    model_used: 'gemini-2.5-flash',
    executive_board_memo:
      'On 2026-11-29, 309 of 316 stations delivered 3,27,164 L, with +1,88,224 L/day peer-benchmarked potential.',
    recommendations: [
      {
        id: 'AI-SALES-1',
        persona: 'sales' as const,
        claim_type: 'Fact + Projection' as const,
        priority: 'P1 - Immediate' as const,
        scope_type: 'TM' as const,
        target_entity: 'TM: Praveen Kumar (State KA, 7 Stations)',
        state: 'KA',
        tm: 'Praveen Kumar',
        decision_title: 'Raise TM Praveen Kumar benchmark from 5,121 L to 5,754 L/day',
        action_plan: 'Revise daily benchmark for TM Praveen Kumar and focus on 3 trailing stations.',
        reason_why: 'TM Praveen Kumar achieved 112.4% of daily target (5,754 / 5,121 L).',
        explanation: 'Derived from station peer medians and observed 7-day ceilings.',
        proof_summary: 'Current: 5,754 L/day vs 5,121 L/day (112.4%, MTD 103.5%).',
        evidence_ids: ['EV-TM-PRAVEEN_KUMAR', 'EV-METHOD-CAPTURE'],
        what_happens_if_done: {
          label: 'Projection' as const,
          projection_available: true,
          capture_evidence_id: 'EV-METHOD-CAPTURE',
          timeline: '30 Days',
          conservative_litres_30d: 0,
          stretch_litres_30d: 7628,
          conservative_rs_30d: 0,
          stretch_rs_30d: 604538,
          projection_basis: 'Measured 0%–10% 30-day capture',
          narrative: 'Projection: closing 0%–10% of gap yields 0–7,628 L over 30 days.',
        },
        what_happens_if_ignored: '+2,551 L/day gap remains unaddressed.',
        confidence: 'High' as const,
        confidence_score: 90,
        confidence_breakdown: {
          score: 90,
          level: 'High' as const,
          peers_count: 7,
          history_days: 90,
          backtest_mape_pct: 4.2,
        },
        owner: 'Sales Head & TM Praveen Kumar',
        verified_by_guard: true,
      },
    ],
  };

  const tmSummary = [
    {
      tm: 'Elango R',
      coordinator: 'Kalyani',
      stations: 23,
      total_sale_qty: 11821,
      total_collection: 910217,
      avg_daily_sale: 513.9,
      zero_sale_count: 1,
      efficiency_pct: 77,
      daily_target: 15344,
      target_variance_qty: -3523,
      stations_met_target: 5,
      mtd_achievement_pct: 86.6,
      monthly_target_achieved_pct: 83.7,
      projected_eom_achievement_pct: 86.6,
      three_month_change_pct: 4.2,
      digital_pct: 38,
      cash_pct: 62,
    },
    {
      tm: 'Praveen Kumar',
      coordinator: 'Chandu',
      stations: 7,
      total_sale_qty: 5754,
      total_collection: 443058,
      avg_daily_sale: 822,
      zero_sale_count: 0,
      efficiency_pct: 112.4,
      daily_target: 5121,
      target_variance_qty: 633,
      stations_met_target: 5,
      mtd_achievement_pct: 103.5,
      monthly_target_achieved_pct: 99.8,
      projected_eom_achievement_pct: 103.8,
      three_month_change_pct: 8.5,
      digital_pct: 52,
      cash_pct: 48,
    },
  ];

  const { text, html } = buildExecutiveEmail(
    {
      date: '2026-11-29',
      stations_with_sale: 309,
      stations_total: 316,
      zero_sale_count: 7,
      total_sale_qty: 327164,
      total_collection: 25128886,
      effective_rsp: 76.81,
      total_free_sale_litres: 3432,
      total_paytm_collection: 9100000,
      tm_summary: tmSummary,
      forecast: {
        predicted_total_7d: 2310000,
        mape_ensemble: 4.0,
        backtest_days: 60,
        forecast: [{ date: '2026-11-30', predicted_qty: 332000, p10: 315000, p90: 349000 }],
      },
      stockout_risk_stations: [],
    },
    sampleAiReport,
  );

  // 1. Total Sales replaces Network sales
  assert.match(text, /Total Sales: \*3,27,164\.00 L\*/);
  assert.doesNotMatch(text, /Network sales:/i);
  assert.match(html, /Total Sales/);

  // 2. Fastest Target-Achieving TMs ranked first (Praveen Kumar 112.4% ahead of Elango R 77%)
  assert.match(text, /Fastest Target-Achieving TMs \(1 achieved ≥100% daily target\): \*Praveen Kumar\* \(\*112\.4%\*/);
  assert.match(text, /Fastest TMs on Monthly Target Pace \(MTD\): \*Praveen Kumar\* \(\*103\.5%\* MTD pace/);
  assert.match(html, /Fastest Target-Achieving TMs \(Daily &amp; Monthly Pace Leaders\)/);
  assert.ok(html.indexOf('Praveen Kumar') < html.indexOf('Elango R'));

  // 3. Gemini AI Strategic Recommendations included in both text & HTML
  assert.match(text, /AI STRATEGIC RECOMMENDATIONS \(Google Gemini \(gemini-2\.5-flash\)/);
  assert.match(text, /Raise TM Praveen Kumar benchmark from 5,121 L to 5,754 L\/day/);
  assert.match(html, /AI Strategic Recommendations \(Google Gemini: gemini-2\.5-flash • Proof-Verified\)/);
  assert.match(html, /Executive Board Memo:/);
  assert.match(html, /EV-TM-PRAVEEN_KUMAR, EV-METHOD-CAPTURE/);

  // 4. Workbook includes AI Recommendations sheet and ranked TM Leaderboard
  const wbBuf = await buildStationWorkbook(
    {
      all_stations: [
        {
          erp_code: 'AK017',
          alds_name: 'Kolar',
          state: 'KA',
          tm: 'Praveen Kumar',
          coordinator: 'Chandu',
          sale_qty: 950,
          collection: 73150,
          closing_dip_in_ltr: 4200,
          days_left: 4.4,
          remark: '',
        },
      ],
      tm_summary: tmSummary,
      stockout_risk_stations: [],
      top_declining_stations: [],
    },
    sampleAiReport,
  );
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.read(Readable.from([wbBuf]));
  const aiSheet = wb.getWorksheet('AI Recommendations');
  const tmSheet = wb.getWorksheet('TM Leaderboard');
  assert.ok(aiSheet);
  assert.equal(aiSheet.rowCount, 2);
  assert.equal(aiSheet.getRow(2).getCell(5).value, 'Raise TM Praveen Kumar benchmark from 5,121 L to 5,754 L/day');
  assert.ok(tmSheet);
  assert.equal(tmSheet.getRow(2).getCell(2).value, 'Praveen Kumar');
});

test('buildExecutiveEmail stays synchronous, preserves 9 core bullets, and renders R3 field notes and R4 TM gamification/trophies', () => {
  const { text, html } = buildExecutiveEmail({
    date: '2026-11-27',
    previous_date: '2026-11-26',
    stations_with_sale: 312,
    stations_total: 316,
    zero_sale_count: 4,
    total_sale_qty: 342850,
    total_collection: 26433735,
    effective_rsp: 77.1,
    total_free_sale_litres: 820,
    total_paytm_collection: 7820500,
    forecast: {
      predicted_total_7d: 2415400,
      mape_ensemble: 6.8,
      backtest_days: 14,
      forecast: [{ date: '2026-11-28', predicted_qty: 348200, p10: 320000, p90: 375000 }],
    },
    stockout_risk_stations: [],
    tm_gamification: {
      asOfDate: '2026-11-27',
      previousDate: '2026-11-26',
      trophyPeriodLabel: 'Friday Trophy Awards (2026-11-27)',
      trophies: [
        {
          award: 'TM of the Week',
          tm: 'Praveen Kumar',
          state: 'KA',
          metricLabel: '7d Avg Efficiency',
          metricValue: '109.2%',
          summaryLine: 'TM of the Week: Praveen Kumar (KA) — 109.2% target pace (🔥 4d)',
        },
        {
          award: 'Turnaround TM',
          tm: 'Elango R',
          state: 'TN',
          metricLabel: 'Rank Climb',
          metricValue: '▲2 Ranks',
          summaryLine: 'Turnaround TM: Elango R (TN) — ▲2 Ranks to #2',
        },
        {
          award: 'Digital Champion',
          tm: 'Elango R',
          state: 'TN',
          metricLabel: 'Digital Collection Share',
          metricValue: '64.5%',
          summaryLine: 'Digital Champion: Elango R (TN) — 64.5% Paytm/UPI digital',
        },
      ],
      entries: [
        {
          tm: 'Praveen Kumar',
          primaryState: 'KA',
          rank: 1,
          previousRank: 1,
          rankDelta: 0,
          rankDeltaLabel: '—',
          streakDays: 4,
          streakLabel: '🔥 4d',
          nextRankTm: null,
          nextRankGapLitres: null,
          nextRankGapStations: null,
          nextRankGapLabel: null,
          mtdPct: 105.4,
          digitalPct: 52.1,
          totalSaleQty: 5754,
          dailyTarget: 5121,
        },
        {
          tm: 'Elango R',
          primaryState: 'TN',
          rank: 2,
          previousRank: 4,
          rankDelta: 2,
          rankDeltaLabel: '▲2',
          streakDays: 2,
          streakLabel: '🔥 2d',
          nextRankTm: 'Praveen Kumar',
          nextRankGapLitres: 420,
          nextRankGapStations: 1,
          nextRankGapLabel: '1 Station Away (+420 L to #1 Praveen Kumar)',
          mtdPct: 98.5,
          digitalPct: 64.5,
          totalSaleQty: 14800,
          dailyTarget: 15000,
        },
      ],
    },
    recent_field_notes: [
      {
        note_date: '2026-11-27',
        erp_code: 'TN01',
        station_name: 'Chennai North',
        tm: 'Elango R',
        sender_phone: '919876543210',
        sender_role: 'TM',
        command_type: '2',
        action_status: 'Open',
        reason_text: 'Dispenser valve calibration in progress',
        created_at: '2026-11-27T08:15:00.000Z',
      },
      {
        note_date: '2026-11-27',
        erp_code: 'KA02',
        station_name: 'Kolar Highway',
        tm: 'Praveen Kumar',
        sender_phone: '919876500001',
        sender_role: 'TM',
        command_type: '1',
        action_status: 'Tanker Dispatched',
        reason_text: 'Tanker Dispatched by TM Praveen Kumar',
        created_at: '2026-11-27T07:45:00.000Z',
      },
    ],
  });

  // Core 9-bullet & ending invariants preserved
  assert.equal((text.match(/•/g) || []).length, 9);
  assert.match(text, /\n\nThanks,\n$/);

  // R3 field notes in text & HTML
  assert.match(text, /FIELD REASONS & WHATSAPP DISPATCH UPDATES \(2\)/);
  assert.match(text, /Dispenser valve calibration in progress/);
  assert.match(html, /Station Field Notes &amp; WhatsApp Replies/);
  assert.match(html, /Dispenser valve calibration in progress/);
  assert.match(html, /Tanker Dispatched/);

  // R4 gamification & Friday/Monday trophy lines in text & HTML
  assert.match(text, /Friday Trophy Awards/);
  assert.match(text, /TM of the Week: Praveen Kumar \(KA\)/);
  assert.match(text, /Turnaround TM: Elango R \(TN\)/);
  assert.match(text, /Digital Champion: Elango R \(TN\)/);
  assert.match(text, /1 Station Away \(\+420 L to #1 Praveen Kumar\)/);
  assert.match(html, /Live TM Gamification/);
  assert.match(html, /1 Station Away \(\+420 L to #1 Praveen Kumar\)/);
  // HTML should NOT duplicate TM Rank Deltas row inside the core Performance table when Live TM Gamification table is rendered
  assert.doesNotMatch(html, /TM Rank Deltas, Streaks &amp; Next Rank Gap/);
});

test('buildExecutiveEmail renders Action Ledger summary, gates Wednesday trophies, and sanitizes literal bullets in notes/ledger', () => {
  const { text, html } = buildExecutiveEmail({
    date: '2026-11-25', // Wednesday (non-trophy day)
    stations_with_sale: 310,
    stations_total: 316,
    zero_sale_count: 6,
    total_sale_qty: 320000,
    total_collection: 24640000,
    effective_rsp: 77,
    total_free_sale_litres: 500,
    total_paytm_collection: 7500000,
    forecast: {
      predicted_total_7d: 2240000,
      mape_ensemble: 5.1,
      backtest_days: 14,
      forecast: [{ date: '2026-11-26', predicted_qty: 325000, p10: 300000, p90: 350000 }],
    },
    stockout_risk_stations: [],
    tm_gamification: {
      asOfDate: '2026-11-25', // Wednesday
      previousDate: '2026-11-24',
      trophyPeriodLabel: 'Weekly Trophy Race (2026-11-25)',
      trophies: [
        {
          award: 'TM of the Week',
          tm: 'Praveen Kumar',
          state: 'KA',
          metricLabel: '7d Avg Efficiency',
          metricValue: '108.0%',
          summaryLine: 'TM of the Week: Praveen Kumar (KA) — 108.0% target pace',
        },
      ],
      entries: [
        {
          tm: 'Praveen Kumar',
          primaryState: 'KA',
          rank: 1,
          previousRank: 1,
          rankDelta: 0,
          rankDeltaLabel: '—',
          streakDays: 3,
          streakLabel: '🔥 3d',
          nextRankTm: null,
          nextRankGapLitres: null,
          nextRankGapStations: null,
          nextRankGapLabel: null,
          mtdPct: 104,
          digitalPct: 50,
          totalSaleQty: 5400,
          dailyTarget: 5000,
        },
      ],
    },
    recent_field_notes: [
      {
        note_date: '2026-11-25',
        erp_code: 'TN01',
        station_name: 'Chennai North',
        tm: 'Elango R',
        sender_phone: '919876543210',
        sender_role: 'TM',
        command_type: '2',
        action_status: 'Open',
        reason_text: 'Valve issue • awaiting spare <script>alert(1)</script>',
        created_at: '2026-11-25T08:15:00.000Z',
      },
    ],
    action_ledger: {
      asOfDate: '2026-11-25',
      closedCount: 1,
      closedRecoveredLitres: 2400,
      closedRecoveredRs: 184800,
      ignoredCount: 1,
      day2PlusIgnoredCount: 1,
      dailyBledRs: 92400,
      cumulativeLossRs: 277200,
      items: [
        {
          action_key: 'ZERO_SALE:TN02',
          priority: 'P1 - Immediate',
          target_entity: 'TN02 — Madurai Bypass',
          owner: 'Elango R / Kalyani',
          decision_title: 'Restore zero-sale station • TN02',
          first_flagged_date: '2026-11-23',
          last_seen_date: '2026-11-25',
          status: 'OPEN',
          ignored_days: 3,
          daily_impact_rs: 92400,
          daily_impact_litres: 1200,
          cumulative_loss_rs: 277200,
          cumulative_loss_litres: 3600,
          recovered_rs: 0,
          recovered_litres: 0,
          counter_label: 'Ignored for 3 days — ₹2.77L lost since Monday',
        },
      ],
    },
  });

  assert.equal((text.match(/•/g) || []).length, 9);
  assert.match(text, /\n\nThanks,\n$/);
  assert.doesNotMatch(text, /TM of the Week:/);
  assert.doesNotMatch(html, /🏆 TM of the Week/);
  assert.match(text, /ACTION MEMORY & ACCOUNTABILITY LEDGER/);
  assert.match(text, /Elango R \/ Kalyani/);
  assert.match(html, /Action Memory &amp; Accountability Ledger/);
  assert.match(html, /Ignored for 3 days/);
  assert.doesNotMatch(html, /<script>/);
});
