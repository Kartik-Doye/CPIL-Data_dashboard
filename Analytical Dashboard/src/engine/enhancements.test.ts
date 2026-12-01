import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EMAIL_CRON_EXPRESSION,
  EMAIL_SCHEDULE_LABEL,
  WHATSAPP_CRON_EXPRESSION,
  WHATSAPP_SCHEDULE_LABEL,
} from './config.js';
import { parseCronDailySlots } from './whatsappAutomation.js';
import {
  generateForecast,
  clearWalkForwardCache,
  getWalkForwardCacheDiagnostics,
} from './forecasting.js';
import { validateSpreadsheetSalesRows } from './salesIngest.js';
import {
  ensureAndLoadHolidayCalendarExcel,
  writeHolidayCalendarWorkbook,
  parseHolidaySpreadsheetRows,
  getFestivalEntry,
  HOLIDAY_EXCEL_PATH,
} from './festivalCalendar.js';
import { buildExecutiveWhatsAppMessage } from './whatsappBriefing.js';
import { predictStation7dAndDryOut } from './stationForecast.js';
import { analyzeRspElasticity } from './rspElasticity.js';
import { computeWeeklyExecutiveDigest, buildWeeklyBoardWorkbookBuffer } from './weeklyDigest.js';
import type { SpreadsheetRow } from './excel.js';

test('Email and WhatsApp cron schedules are configured to 02:15 PM & 06:30 PM Daily', () => {
  const expectedEmailCron = process.env.EMAIL_CRON_EXPRESSION || '15 14 * * *;30 18 * * *';
  const expectedEmailLabel = process.env.EMAIL_SCHEDULE_LABEL || '02:15 PM & 06:30 PM Daily';
  assert.equal(EMAIL_CRON_EXPRESSION, expectedEmailCron);
  assert.equal(WHATSAPP_CRON_EXPRESSION, '15 14 * * *;30 18 * * *');
  assert.equal(EMAIL_SCHEDULE_LABEL, expectedEmailLabel);
  assert.equal(WHATSAPP_SCHEDULE_LABEL, '02:15 PM & 06:30 PM Daily');

  const slots = parseCronDailySlots(WHATSAPP_CRON_EXPRESSION.split(';'));
  assert.deepEqual(slots, [
    { key: '14:15', minutesOfDay: 14 * 60 + 15 },
    { key: '18:30', minutesOfDay: 18 * 60 + 30 },
  ]);
});

test('Incremental walk-forward forecast cache produces identical results on exact and +1 day suffix updates', () => {
  clearWalkForwardCache();
  const baseSeries = Array.from({ length: 20 }, (_, i) => {
    const day = String(i + 1).padStart(2, '0');
    const dow = new Date(`2026-10-${day}T00:00:00Z`).getUTCDay();
    const qty = dow === 0 || dow === 6 ? 78000 + i * 250 : 94000 + i * 300;
    return { date: `2026-10-${day}`, sale_qty: qty };
  });

  const coldResult = generateForecast(baseSeries, 7);
  assert.equal(getWalkForwardCacheDiagnostics().lastMode, 'cold');
  assert.equal(getWalkForwardCacheDiagnostics().size, 1);

  const exactResult = generateForecast(baseSeries, 7);
  assert.equal(getWalkForwardCacheDiagnostics().lastMode, 'exact');
  assert.equal(exactResult.predicted_total_7d, coldResult.predicted_total_7d);
  assert.equal(exactResult.mape_ensemble, coldResult.mape_ensemble);
  assert.deepEqual(exactResult.backtest_diagnostics, coldResult.backtest_diagnostics);

  const extendedSeries = [...baseSeries, { date: '2026-10-21', sale_qty: 99500 }];
  const incrementalResult = generateForecast(extendedSeries, 7);
  assert.equal(getWalkForwardCacheDiagnostics().lastMode, 'incremental');

  // Verify incremental backtest matches a fresh cold calculation on the 21-day series
  clearWalkForwardCache();
  const freshExtendedResult = generateForecast(extendedSeries, 7);
  assert.equal(getWalkForwardCacheDiagnostics().lastMode, 'cold');
  assert.equal(incrementalResult.predicted_total_7d, freshExtendedResult.predicted_total_7d);
  assert.equal(incrementalResult.mape_ensemble, freshExtendedResult.mape_ensemble);
  assert.deepEqual(incrementalResult.backtest_diagnostics, freshExtendedResult.backtest_diagnostics);
});

test('validateSpreadsheetSalesRows validates daily rows, flags >4500 L outliers, and rejects duplicate codes or multiple dates', () => {
  const validInput: SpreadsheetRow[] = [
    {
      __rowNumber: 2,
      'Cost Code': 'ERP101',
      'ALDS NAME': 'Pune Highway ALDS',
      STATE: 'MH',
      TM: 'Rajesh',
      Coordinator: 'Amit',
      Date: '2026-11-24',
      'SALE QTY': 1250,
      COLLECTION: 75000,
      'NEW RATE': 60,
      PAYTM: 50000,
    },
    {
      __rowNumber: 3,
      'Cost Code': 'ERP102',
      'ALDS NAME': 'Mega Hub ALDS',
      STATE: 'GJ',
      TM: 'Suresh',
      Coordinator: 'Amit',
      Date: '2026-11-24',
      'SALE QTY': 5100,
      COLLECTION: 306000,
      'NEW RATE': 60,
      PAYTM: 210000,
    },
  ];

  const parsed = validateSpreadsheetSalesRows(validInput);
  assert.equal(parsed.saleDate, '2026-11-24');
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.outlierStations.length, 1);
  assert.equal(parsed.outlierStations[0].erp_code, 'ERP102');
  assert.equal(parsed.warnings.length, 1);

  assert.throws(
    () =>
      validateSpreadsheetSalesRows([
        validInput[0],
        { ...validInput[1], __rowNumber: 4, 'Cost Code': 'ERP101' },
      ]),
    /duplicate Cost Code "ERP101"/i,
  );

  assert.throws(
    () =>
      validateSpreadsheetSalesRows([
        validInput[0],
        { ...validInput[1], __rowNumber: 4, Date: '2026-11-25' },
      ]),
    /Multiple sale dates detected/i,
  );
});

test('Holiday Calendar.xlsx generates 2026 & 2027 holidays and adjusts forecasts with station actions & weekly accuracy', async () => {
  await writeHolidayCalendarWorkbook(HOLIDAY_EXCEL_PATH);
  const summary = await ensureAndLoadHolidayCalendarExcel(HOLIDAY_EXCEL_PATH);
  assert.ok(summary.totalHolidays >= 40);
  assert.ok(summary.yearsCovered.includes(2026));
  assert.ok(summary.yearsCovered.includes(2027));
  assert.equal(getFestivalEntry(new Date('2027-10-29T00:00:00Z'))?.name, 'Diwali & Lakshmi Puja');

  const customParsed = parseHolidaySpreadsheetRows([
    { Date: '28-10-2028', 'Holiday Name': '2028 Diwali Custom', Impact: 'Dip', 'Impact %': '-12%' },
  ]);
  assert.equal(customParsed[0].date, '2028-10-28');
  assert.equal(customParsed[0].impactPct, -12);

  const series = Array.from({ length: 24 }, (_, i) => {
    const dt = new Date(Date.UTC(2027, 9, 5 + i)); // Oct 5 .. Oct 28, 2027 (next day Oct 29 is 2027 Diwali!)
    return { date: dt.toISOString().slice(0, 10), sale_qty: 95000 };
  });

  const baseline = generateForecast(series, 7);
  assert.equal(baseline.forecast[0].festival_name, 'Diwali & Lakshmi Puja');
  assert.ok(Array.isArray(baseline.weekly_accuracy) && baseline.weekly_accuracy.length >= 2);

  const mockStations: any[] = [
    { erp_code: 'ST01', alds_name: 'Maint Stn', sale_qty: 2000, rolling_7d_burn: 2000, days_left: 4, closing_dip_in_ltr: 8000, remark: '' },
  ];
  const adjusted = generateForecast(series, 7, mockStations, undefined, {
    ST01: { status: 'Dispenser Maintenance', note: 'Pump repair' },
  });
  assert.ok(adjusted.operational_adjustment);
  assert.equal(adjusted.operational_adjustment?.maintenance_stations, 1);
  assert.ok(adjusted.forecast[0].predicted_qty < baseline.forecast[0].predicted_qty);
});

test('WhatsApp executive brief includes stale-data warning only when lag >= 2 days (respecting T-1 upload cadence)', () => {
  const baseTelemetry: any = {
    date: '2026-11-27',
    total_sale_qty: 350000,
    total_collection: 21000000,
    total_paytm_collection: 12000000,
    stations_with_sale: 295,
    stations_total: 316,
    zero_sale_count: 21,
    forecast: { predicted_total_7d: 2450000, forecast: [{ date: '2026-11-28', predicted_qty: 352000 }] },
    stockout_risk_stations: [],
    zero_sale_stations: [],
    top_declining_stations: [],
    top_performing_stations: [{ alds_name: 'Hub 1', sale_qty: 4200 }],
    data_freshness: {
      latest_db_date: '2026-11-27',
      current_ist_date: '2026-11-28',
      expected_operating_date: '2026-11-27',
      lag_days: 1,
      is_stale: false,
      status_label: 'Up to date',
    },
  };
  const freshMsg = buildExecutiveWhatsAppMessage(baseTelemetry);
  assert.ok(!freshMsg.includes('Data Freshness Notice'));

  const staleMsg = buildExecutiveWhatsAppMessage({
    ...baseTelemetry,
    date: '2026-11-25',
    data_freshness: {
      latest_db_date: '2026-11-25',
      current_ist_date: '2026-11-28',
      expected_operating_date: '2026-11-27',
      lag_days: 3,
      is_stale: true,
      status_label: 'Stale by 3 days',
    },
  });
  assert.ok(staleMsg.includes('Data Freshness Notice'));
  assert.ok(staleMsg.includes('3d behind today'));
});

test('predictStation7dAndDryOut predicts weekday-aware 7-day station burn and exact dry-out shift', () => {
  // Closing dip 1,800 L with ~1,500 L/d burn: Day 1 takes ~1,500 L -> 300 L left -> dries out Day 2 Morning Shift!
  const pred = predictStation7dAndDryOut('2026-11-26', 1800, 1500, [
    { date: '2026-11-25', sale_qty: 1500 },
    { date: '2026-11-26', sale_qty: 1500 },
  ]);
  assert.equal(pred.forecast_7d.length, 7);
  assert.equal(pred.expected_dryout_date, '2026-11-28');
  assert.equal(pred.expected_dryout_shift, 'Morning Shift (06:00–14:00)');
  assert.match(pred.expected_dryout_label, /Sat 28 Nov • Morning/);
});

test('analyzeRspElasticity detects retail price changes and estimates demand elasticity', () => {
  const series = Array.from({ length: 16 }, (_, i) => {
    const dt = new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10);
    // RSP jumps from ₹74 to ₹78 (+5.41%) at day 8, volume dips from 100,000 L to 94,000 L (-6%)
    return {
      date: dt,
      nominal_rsp: i < 8 ? 74 : 78,
      sale_qty: i < 8 ? 100000 : 94000,
    };
  });
  const res = analyzeRspElasticity(series);
  assert.ok(res.events.length >= 1);
  assert.equal(res.events[0].old_rsp, 74);
  assert.equal(res.events[0].new_rsp, 78);
  assert.ok((res.median_elasticity ?? 0) < 0);
});

test('computeWeeklyExecutiveDigest and buildWeeklyBoardWorkbookBuffer produce WoW metrics and Excel workbook', async () => {
  const history30d = Array.from({ length: 14 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 10, 14 + i)).toISOString().slice(0, 10),
    day_name: 'Monday',
    sale_qty: i < 7 ? 310000 : 341000,
    collection: i < 7 ? 21000000 : 23100000,
    paytm_collection: i < 7 ? 9000000 : 11000000,
    effective_rsp: 68,
    active_stations: 295,
    zero_sale_count: 21,
  }));
  const mockTel: any = {
    date: '2026-11-27',
    stations_total: 316,
    stations_with_sale: 295,
    zero_sale_count: 2,
    total_sale_qty: 341000,
    total_collection: 23100000,
    history_30d: history30d,
    forecast: { predicted_total_7d: 2420000, forecast: [], weekly_accuracy: [{ accuracy_pct: 94.2 }] },
    tm_summary: [{ tm: 'Vikram Joshi', coordinator: 'Coord A', stations: 12, total_sale_qty: 18000, daily_target: 16000, efficiency_pct: 112.5, zero_sale_count: 0 }],
    all_stations: [
      { erp_code: 'Z01', alds_name: 'Chronic Stn', state: 'MH', tm: 'Vikram Joshi', coordinator: 'Coord A', sale_qty: 0, zero_sale_streak_days: 9, zero_sale_sla_tier: 'Tier 3: Zonal / Coord Escalation', prior_active_burn_lpd: 1100, estimated_lost_litres: 9900, estimated_lost_revenue_rs: 742500, remark: 'PESO Renewal' },
    ],
  };

  const digest = computeWeeklyExecutiveDigest(mockTel);
  assert.equal(digest.wow_litres_pct, 10);
  assert.equal(digest.chronic_zero_count_3d_plus, 1);
  const buf = await buildWeeklyBoardWorkbookBuffer(mockTel);
  assert.ok(Buffer.isBuffer(buf) && buf.byteLength > 2000);
});


