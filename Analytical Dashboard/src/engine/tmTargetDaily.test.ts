import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import {
  loadTmTargetDailyFromFile,
  parseTmTargetDailyWorkbook,
  type StationTargetRow,
} from './tmTargetDaily.js';
import { buildTmPersonalizedWhatsAppBrief } from './whatsappBriefing.js';
import { buildExecutivePdfBuffer } from './pdfReport.js';
import type { StationRecord } from '../types.js';

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

function getExpectedPreceding3Months(periodLabel: string): string[] {
  const match = periodLabel.match(/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\. (\d{4}) Avg\. daily Tgt\.$/);
  assert.ok(match, `Unexpected periodLabel format: "${periodLabel}"`);
  const monthIdx = MONTH_NAMES.indexOf(match[1] as (typeof MONTH_NAMES)[number]);
  const year = Number(match[2]);
  return [-3, -2, -1].map((offset) => {
    const dt = new Date(Date.UTC(year, monthIdx + offset, 1));
    const m = MONTH_NAMES[dt.getUTCMonth()];
    const yy = String(dt.getUTCFullYear()).slice(-2);
    return `${m}. ${yy}`;
  });
}

test('loads TM Target Daily.xlsx from repository root with 316 stations, 28 TMs, and valid monthly rollover invariants', async () => {
  const filePath = path.resolve(process.cwd(), 'TM Target Daily.xlsx');
  const summary = await loadTmTargetDailyFromFile(filePath);

  assert.ok(summary);
  assert.equal(summary.sourceFile, 'TM Target Daily.xlsx');
  assert.equal(summary.stationCount, 316);
  assert.equal(summary.tmCount, 28);
  assert.equal(Object.keys(summary.stationTargetsByErp).length, 316);
  assert.equal(Object.keys(summary.stationMetaByErp).length, 316);
  assert.equal(Object.keys(summary.tmTotalDailyTargets).length, 28);
  assert.equal(Object.keys(summary.tmAvgStationTargets).length, 28);
  assert.equal(Object.keys(summary.tmHistoryByTm).length, 28);
  assert.equal(
    Object.values(summary.tmStationCounts).reduce((sum, count) => sum + count, 0),
    316,
  );

  // Dynamic monthly header rollover & strictly matching preceding 3 historical months
  assert.match(
    summary.periodLabel,
    /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\. \d{4} Avg\. daily Tgt\.$/,
  );
  assert.match(
    summary.monthlyTargetLabel,
    /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\. \d{4} Mnth\. Tgt\.$/,
  );
  assert.equal(
    summary.periodLabel.slice(0, 9),
    summary.monthlyTargetLabel.slice(0, 9),
    'Daily and monthly target headers must reference the same Month YYYY',
  );
  assert.deepEqual(
    summary.historicalMonthLabels,
    getExpectedPreceding3Months(summary.periodLabel),
  );

  // Network & TM mathematical invariants (non-zero targets + sum conservation)
  assert.ok(summary.totalNetworkDailyTarget > 400000);
  assert.ok(summary.totalNetworkMonthlyTarget >= summary.totalNetworkDailyTarget * 28);
  const stationDailySum = Object.values(summary.stationTargetsByErp).reduce((s, v) => s + v, 0);
  const tmDailySum = Object.values(summary.tmTotalDailyTargets).reduce((s, v) => s + v, 0);
  assert.ok(Math.abs(stationDailySum - summary.totalNetworkDailyTarget) < 0.5);
  assert.ok(Math.abs(tmDailySum - summary.totalNetworkDailyTarget) < 0.5);

  for (const [tm, total] of Object.entries(summary.tmTotalDailyTargets)) {
    assert.ok(total > 0, `Expected positive daily target for TM ${tm}`);
    const count: number = summary.tmStationCounts[tm];
    assert.ok(count > 0, `Expected positive station count for TM ${tm}`);
    assert.equal(summary.tmAvgStationTargets[tm], Number((total / count).toFixed(2)));
    assert.ok((summary.tmHistoryByTm[tm]?.monthlyTarget ?? 0) > total * 27);
  }

  const positiveStationTargets = Object.values(summary.stationTargetsByErp).filter((v) => v > 0);
  assert.ok(
    positiveStationTargets.length >= 300,
    `Expected >= 300 positive station targets, got ${positiveStationTargets.length}`,
  );

  // Key benchmark stations & TMs remain present with valid positive targets and 3M history
  for (const erp of ['AA006', 'AN013', 'AA014'] as const) {
    const meta: StationTargetRow | undefined = summary.stationMetaByErp[erp];
    assert.ok(meta, `Expected stationMetaByErp['${erp}'] to exist`);
    assert.ok(meta.dailyTarget > 0, `Expected positive dailyTarget for ${erp}`);
    assert.ok(meta.monthlyTarget >= meta.dailyTarget * 28, `Expected valid monthlyTarget for ${erp}`);
    assert.equal(meta.historicalMonths.length, 3);
  }
  for (const tm of ['Ravi Salvi', 'Vikram Joshi', 'Ruturaj G'] as const) {
    assert.ok((summary.tmTotalDailyTargets[tm] ?? 0) > 0, `Expected positive daily target for ${tm}`);
  }

  // Consecutive 3-month decline detection mathematical invariants
  const decliningStations = Object.values(summary.stationMetaByErp).filter((m) => m.isConsecutive3mDecline);
  assert.ok(decliningStations.length > 0, 'Expected at least 1 consecutive 3-month decline station');
  for (const st of decliningStations) {
    assert.ok(st.threeMonthChangeLitres < 0, `Expected negative 3M litre change for declining station ${st.erpCode}`);
    assert.ok(st.threeMonthChangePct <= 0, `Expected non-positive 3M pct change for declining station ${st.erpCode}`);
    assert.ok(
      st.historicalMonths[0].avgDailyAch > 0 &&
      st.historicalMonths[1].avgDailyAch < st.historicalMonths[0].avgDailyAch &&
      st.historicalMonths[2].avgDailyAch < st.historicalMonths[1].avgDailyAch,
    );
  }
  assert.equal(typeof summary.stationMetaByErp['AA014'].isConsecutive3mDecline, 'boolean');
  assert.ok(Number.isFinite(summary.stationMetaByErp['AA014'].threeMonthChangePct));

  // R5 invariant: Elango R is a TM strictly mapped to TN with positive targets
  assert.ok((summary.tmTotalDailyTargets['Elango R'] ?? 0) > 0);
  assert.equal(summary.tmHistoryByTm['Elango R']?.historicalMonths.length, 3);
  const elangoStations = Object.values(summary.stationMetaByErp).filter((m) => /elango/i.test(m.tm));
  assert.ok(elangoStations.length > 0, 'Expected stations assigned to Elango R');
  assert.ok(
    elangoStations.every((m) => m.state === 'TN'),
    'All Elango R stations in TM Target Daily.xlsx must have state TN',
  );
});

test('parses deterministic November 2026 TM Target Daily workbook with exact headers, newline normalization, TM totals, and 3M decline', () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow([
    'ERP Code', 'Sr. No.', 'Station Name', 'State', 'TM', 'SS', 'Type',
    'Aug. 26 Ach.', 'Aug. 26 Avg. Daily Ach.',
    'Sep. 26 Ach.', 'Sep. 26 Avg. Daily Ach.',
    'Oct. 26 Ach.', 'Oct. 26 Avg. Daily Ach.',
    'Nov. 2026 Avg. daily Tgt.', 'Nov. 2026\nMnth. Tgt.',
  ]);
  ws.addRow([
    'AA006', 1, 'Ahmednagar', 'MS', 'Ravi Salvi', 'Dnyaneshwar Karande', 'LOCO',
    55800, 1800, 51000, 1700, 49600, 1600, 1838, 55140,
  ]);
  ws.addRow([
    'AA014', 2, 'Ahmednagar-Bholegaon', 'MS', 'Ravi Salvi', 'Namdev Waghmare', 'LOCO',
    33682.12, 1086.52, 26089.8, 869.66, 23486.53, 757.63, 1019, 30570,
  ]);
  ws.addRow([
    'AN013', 15, 'Nashik Adgaon', 'MS', 'Vikram Joshi', 'Dhanaji Shinde', 'LOCO',
    310000, 10000, 315000, 10500, 325500, 10500, 11655, 349650,
  ]);
  ws.addRow([
    'AC004', 20, 'Coimbatore Bypass', 'TN', 'Elango R', 'Suresh K', 'LOCO',
    18600, 600, 18000, 600, 19220, 620, 590, 17700,
  ]);

  const summary = parseTmTargetDailyWorkbook(wb, 'TM Target Daily.xlsx');
  assert.equal(summary.stationCount, 4);
  assert.equal(summary.tmCount, 3);
  assert.equal(summary.periodLabel, 'Nov. 2026 Avg. daily Tgt.');
  assert.equal(summary.monthlyTargetLabel, 'Nov. 2026 Mnth. Tgt.');
  assert.deepEqual(summary.historicalMonthLabels, ['Aug. 26', 'Sep. 26', 'Oct. 26']);
  assert.equal(summary.stationTargetsByErp['AA006'], 1838);
  assert.equal(summary.stationTargetsByErp['AN013'], 11655);
  assert.equal(summary.tmTotalDailyTargets['Ravi Salvi'], 2857);
  assert.equal(summary.tmAvgStationTargets['Ravi Salvi'], 1428.5);
  assert.equal(summary.tmHistoryByTm['Ravi Salvi']?.monthlyTarget, 85710);
  assert.equal(summary.tmTotalDailyTargets['Vikram Joshi'], 11655);
  assert.equal(summary.tmTotalDailyTargets['Elango R'], 590);
  assert.equal(summary.totalNetworkDailyTarget, 15102);
  assert.equal(summary.totalNetworkMonthlyTarget, 453060);
  assert.equal(summary.stationMetaByErp['AA014'].isConsecutive3mDecline, true);
  assert.equal(summary.stationMetaByErp['AA014'].threeMonthChangePct, -30.3);
  assert.equal(summary.stationMetaByErp['AA014'].threeMonthChangeLitres, -328.89);
  assert.equal(summary.stationMetaByErp['AN013'].isConsecutive3mDecline, false);
  assert.equal(summary.stationMetaByErp['AC004'].state, 'TN');
});

test('dynamically detects updated monthly target column headers without hardcoding the month name', () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow(['ERP Code', 'Sr. No.', 'Station Name', 'State', 'TM', 'SS', 'Type', 'Dec. 2026 Avg. daily Tgt.']);
  ws.addRow(['AA006', 1, 'Ahmednagar', 'MS', 'Ravi Salvi', 'Dnyaneshwar Karande', 'LOCO', 2100]);
  ws.addRow(['AA014', 2, 'Ahmednagar-Bholegaon', 'MS', 'Ravi Salvi', 'Namdev Waghmare', 'LOCO', 1400]);

  const summary = parseTmTargetDailyWorkbook(wb, 'TM Target Daily.xlsx');
  assert.equal(summary.periodLabel, 'Dec. 2026 Avg. daily Tgt.');
  assert.equal(summary.stationCount, 2);
  assert.equal(summary.tmTotalDailyTargets['Ravi Salvi'], 3500);
  assert.equal(summary.tmAvgStationTargets['Ravi Salvi'], 1750);
});

const SAMPLE_STATIONS: StationRecord[] = [
  {
    id: 'AA006',
    erp_code: 'AA006',
    alds_name: 'Ahmednagar',
    state: 'MS',
    coordinator: 'Coord 1',
    tm: 'Ravi Salvi',
    ss_name: 'Dnyaneshwar Karande',
    type: 'LOCO',
    tank_cap: '10KL',
    sale_date: '2026-11-18',
    sale_qty: 1200,
    daily_target: 1838,
    monthly_target: 55140,
    mtd_sale_qty: 24000,
    mtd_reporting_days: 18,
    mtd_pro_rata_target: 33084,
    mtd_achievement_pct: 72.5,
    monthly_target_achieved_pct: 43.5,
    required_asking_rate_l_per_day: 2595,
    projected_eom_sale_qty: 40000,
    projected_eom_achievement_pct: 72.5,
    target_variance_qty: -638,
    target_achievement_pct: 65.3,
    collection: 96000,
    net_total_collection: 96000,
    paytm: 16000,
    net_cash_collection: 80000,
    digital_pct: 16.7,
    cash_pct: 83.3,
    prior_7d_digital_pct: 35.0,
    cash_spike_pct: 18.3,
    other: 0,
    diff: 0,
    new_rate: 80,
    erp_rate: 80,
    ret_test_cal: 0,
    free_sale_litres: 0,
    free_sale_rupees: 0,
    scheme: 0,
    closing_dip_in_ltr: 1800,
    remark: '',
    effective_rsp: 80,
    collection_check: 0,
    scheme_as_per_ho: 0,
    free_sale_pct: 0,
    rolling_7d_burn: 1200,
    days_left: 1.5,
    trend_slope: -12,
    status_band: 'Behind',
    historical_months: [
      { monthLabel: 'Aug. 26', totalAch: 51000, avgDailyAch: 1645 },
      { monthLabel: 'Sep. 26', totalAch: 46500, avgDailyAch: 1550 },
      { monthLabel: 'Oct. 26', totalAch: 43400, avgDailyAch: 1400 },
    ],
    starting_month_avg_daily: 1645,
    latest_month_avg_daily: 1400,
    three_month_change_pct: -14.9,
    is_consecutive_3m_decline: true,
    target_vs_starting_month_pct: -27.1,
  },
];

test('builds personalized per-TM WhatsApp action card and vector PDF dossier buffer', () => {
  const brief = buildTmPersonalizedWhatsAppBrief('Ravi Salvi', SAMPLE_STATIONS, '2026-11-18', 'Nov. 2026 Avg. daily Tgt.');
  assert.ok(brief.includes('*GO GAS TERRITORY RESEARCH BRIEF — TM Ravi Salvi'));
  assert.ok(brief.includes('Dear *Ravi Salvi*, sharing your concise daily insights:'));
  assert.ok(brief.includes('2,595 L/day'));
  assert.ok(brief.includes('*Projection:* Next-Day ~*1,200 L* | 7d ~*8.4K L* | EOM Landing: *72.5%*'));
  assert.ok(brief.includes('[SS: Dnyaneshwar Karande]'));
  assert.ok(brief.includes('Ahmednagar'));
  assert.ok(brief.includes('Warm regards, *GO Gas Analytics*'));
  const wordCount = brief.trim().split(/\s+/).length;
  assert.ok(wordCount <= 100, `Expected TM WhatsApp brief <= 100 words, got ${wordCount}`);

  const pdfBuffer = buildExecutivePdfBuffer({
    date: '2026-11-18',
    stations: SAMPLE_STATIONS,
  });
  assert.ok(Buffer.isBuffer(pdfBuffer));
  assert.ok(pdfBuffer.length > 1000);
  assert.equal(pdfBuffer.subarray(0, 8).toString('latin1'), '%PDF-1.4');
});
