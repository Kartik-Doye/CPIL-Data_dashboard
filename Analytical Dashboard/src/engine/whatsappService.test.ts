import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  parseRecipientNumbers,
  getWhatsAppStatus,
  maskPhoneNumber,
  buildExecutiveWhatsAppMessage,
  buildTankerDispatchWhatsAppMessage,
  isRetryableWhatsAppInitializationError,
  isRetryableWhatsAppDispatchError,
  isWhatsAppSessionProfileLockError,
  isUnsupportedWhatsAppLoginPage,
  isUnsupportedWhatsAppLoginPageError,
  cleanStaleSessionLocks,
  hasSavedSessionOnDisk,
  setWhatsAppRecipients,
  sendWhatsAppMessage,
  setWhatsAppInboundHandler,
  extractInboundSenderPhone,
  processWhatsAppInboundEvent,
} from './whatsappService.js';
import { classifyZeroSaleReason, escapeCsvCell } from './formatting.js';
import {
  buildTmGamificationWhatsAppDigest,
  buildTmPersonalizedWhatsAppBrief,
  countMessageWords,
} from './whatsappBriefing.js';

test('parses and cleans valid recipient phone numbers including 10-digit Indian numbers', () => {
  const result = parseRecipientNumbers('+91 98765 43210, 918087018975, 9876500001, invalid, 123');
  assert.equal(result.length, 3);
  assert.equal(result[0], '+919876543210');
  assert.equal(result[1], '918087018975');
  assert.equal(result[2], '919876500001');
});

test('neutralizes CSV formula injection in exported text cells', () => {
  assert.equal(escapeCsvCell('=CMD|"/C calc"!A0'), `"'=CMD|""/C calc""!A0"`);
  assert.equal(escapeCsvCell('+SUM(A1:A2)'), `"'+SUM(A1:A2)"`);
  assert.equal(escapeCsvCell('Normal Station'), `"Normal Station"`);
  assert.equal(escapeCsvCell(1250.5), '1250.5');
});

test('only retries transient WhatsApp browser navigation failures', () => {
  assert.equal(
    isRetryableWhatsAppInitializationError(new Error('Execution context was destroyed, most likely because of a navigation.')),
    true,
  );
  assert.equal(
    isRetryableWhatsAppInitializationError(new Error("ProtocolError: Runtime.callFunctionOn timed out. Increase the 'protocolTimeout' setting")),
    true,
  );
  assert.equal(isRetryableWhatsAppInitializationError(new Error('Authentication failed.')), false);
});

test('recognizes detached frame and transient browser errors during WhatsApp dispatch for safe retry', () => {
  assert.equal(
    isRetryableWhatsAppDispatchError(new Error("Attempted to use detached Frame '978A8CE3C7E62D5AE5EB9737F44A4584'.")),
    true,
  );
  assert.equal(
    isRetryableWhatsAppDispatchError(new Error('Execution context was destroyed, most likely because of a navigation.')),
    true,
  );
  assert.equal(
    isRetryableWhatsAppDispatchError(new Error('Protocol error (Runtime.callFunctionOn): Target closed.')),
    true,
  );
  assert.equal(
    isRetryableWhatsAppDispatchError(new Error('Session closed. Most likely the page has been closed.')),
    true,
  );
  assert.equal(isRetryableWhatsAppDispatchError(new Error('This number is not registered on WhatsApp.')), false);
  assert.equal(isRetryableWhatsAppDispatchError(new Error('Authentication failed.')), false);
});

test('recognizes locked WhatsApp browser session files for safe recovery', () => {
  assert.equal(
    isWhatsAppSessionProfileLockError(new Error('EBUSY: resource busy or locked, unlink CrashpadMetrics-active.pma')),
    true,
  );
  assert.equal(
    isWhatsAppSessionProfileLockError(new Error('Error: The browser is already running for C:\\app\\.wwebjs_auth\\session-go-gas-primary. Use a different `userDataDir` or stop the running browser first.')),
    true,
  );
  assert.equal(isWhatsAppSessionProfileLockError(new Error('Authentication failed.')), false);
});

test('recognizes the unsupported logged-out WhatsApp login route without a socket module', () => {
  assert.equal(isUnsupportedWhatsAppLoginPage({
    pathname: '/login/',
    hasDebugVersion: true,
    hasLegacySocket: false,
  }), true);
  assert.equal(isUnsupportedWhatsAppLoginPage({
    pathname: '/login/',
    hasDebugVersion: true,
    hasLegacySocket: false,
    hasBackendEventBus: true,
  }), false);
  assert.equal(isUnsupportedWhatsAppLoginPage({
    pathname: '/',
    hasDebugVersion: true,
    hasLegacySocket: false,
  }), false);
  assert.equal(isUnsupportedWhatsAppLoginPage({
    pathname: '/login/',
    hasDebugVersion: true,
    hasLegacySocket: true,
  }), false);
  assert.equal(isUnsupportedWhatsAppLoginPage({
    pathname: '/login/',
    hasDebugVersion: false,
    hasLegacySocket: false,
  }), false);
});

test('recognizes unsupported login errors so fresh-QR requests can preserve saved credentials', () => {
  assert.equal(isUnsupportedWhatsAppLoginPageError(
    'WhatsApp Web has moved to an unsupported login page.',
  ), true);
  assert.equal(isUnsupportedWhatsAppLoginPageError('Authentication failed.'), false);
  assert.equal(isUnsupportedWhatsAppLoginPageError(undefined), false);
});

test('uses the saved recipient list for later WhatsApp sends', () => {
  const previousRecipients = parseRecipientNumbers();
  setWhatsAppRecipients(['+919876543210', '447700900123']);
  assert.deepEqual(parseRecipientNumbers(), ['+919876543210', '447700900123']);
  setWhatsAppRecipients(previousRecipients);
});

test('masks phone numbers for privacy display in UI', () => {
  assert.equal(maskPhoneNumber('918087018975'), '918****975');
  assert.equal(maskPhoneNumber('123'), '****');
});

test('formats WhatsApp sales brief with totals, sales alerts, and forecast', () => {
  const msg = buildExecutiveWhatsAppMessage({
    date: '2026-11-06',
    total_sale_qty: 342850,
    total_collection: 26433735,
    total_paytm_collection: 7820500,
    stations_with_sale: 312,
    stations_total: 316,
    zero_sale_count: 3,
    stockout_risk_stations: [
      { name: 'YUSUFGUDA', state: 'TG', days_left: 0.3 },
      { name: 'KAYRAMBEDU', state: 'KA', days_left: 1.2 },
    ],
    zero_sale_stations: [
      { alds_name: 'Thiravator', state: 'TN', tm: 'Suresh', remark: 'No Stock' },
      { alds_name: 'Karim Nagar', state: 'TG', tm: 'No TM', remark: '' },
      { alds_name: 'Gadag', state: 'KA', tm: 'Chinmay', remark: 'Sale Stop' },
    ],
    top_declining_stations: [
      { name: 'Viliarasampti', state: 'TN', drop_pct: 72 },
      { name: 'MKB Nagar', state: 'TN', drop_pct: 69 },
      { name: 'Belgavi', state: 'KA', drop_pct: 61 },
    ],
    top_performing_stations: [
      { alds_name: 'Nashik Adgao', sale_qty: 8200 },
      { alds_name: 'Dwarka', sale_qty: 7300 },
    ],
    history_30d: Array.from({ length: 7 }, (_, index) => ({
      date: new Date(Date.UTC(2026, 9, 30 + index)).toISOString().slice(0, 10),
      day_name: 'Monday',
      sale_qty: 320000,
      collection: 0,
      effective_rsp: 77,
      active_stations: 300,
      zero_sale_count: 0,
    })),
    forecast: {
      horizon_days: 7,
      predicted_total_7d: 2415400,
      mape_ensemble: 6.8,
      mape_linear: 7.2,
      mape_holt_winters: 7.0,
      mape_naive: 8.5,
      forecast: [
        {
          date: '2026-11-07',
          day_name: 'Saturday',
          weekday: 'Saturday',
          weekday_short: 'Sat',
          predicted: 348200,
          predicted_qty: 348200,
          p10: 320000,
          p50: 348200,
          p90: 375000,
          linear: 345000,
          linear_pred: 345000,
          holt_winters: 349000,
          holt_winters_pred: 349000,
          gradient_boosting_pred: 348000,
          naive_last_week: 340000,
          same_weekday_avg: 342000,
          ensemble: 348200,
          lower_bound: 320000,
          upper_bound: 375000,
          is_weekend: true,
          is_today: true,
          days_from_now: 1,
        },
      ],
    },
  });

  assert.match(msg, /GO GAS EXECUTIVE BRIEF \| 06 Nov/);
  assert.match(msg, /Respected Leadership, sharing today's analytical summary:/);
  assert.match(msg, /\*Sales:\* 3,42,850 L \(↑7\.1% vs 7d\) \| \*Collection:\* ₹2,64,33,735/);
  assert.match(msg, /\*Payment Mix:\* Digital 29\.6% \| Cash 70\.4%/);
  assert.match(msg, /\*Active:\* 312\/316 \| \*Forecast \(07 Nov\):\* 3,48,200 L \| \*7d Proj:\* 2415\.4K L/);
  assert.match(msg, /\*Dry-Out \(<1d\):\* YUSUFGUDA \(0\.3d\)/);
  assert.match(msg, /\*Zero-Sale:\* 3/);
  assert.match(msg, /\*Top:\* Nashik Adgao \(8\.2K L\)/);
  assert.match(msg, /Warm regards, \*GO Gas Analytics Desk\*/);
  assert.ok(msg.trim().split(/\s+/).length <= 100, `Expected <= 100 words, got ${msg.trim().split(/\s+/).length}`);
});

test('reports unavailable sales comparisons and forecasts clearly', () => {
  const msg = buildExecutiveWhatsAppMessage({
    date: '2026-11-06',
    total_sale_qty: 1000,
    total_collection: 0,
    total_paytm_collection: 0,
    stations_with_sale: 1,
    stations_total: 1,
    zero_sale_count: 0,
    stockout_risk_stations: [],
    zero_sale_stations: [],
    top_declining_stations: [],
    top_performing_stations: [],
    forecast: {
      horizon_days: 7,
      predicted_total_7d: 0,
      mape_ensemble: null,
      mape_linear: null,
      mape_holt_winters: null,
      mape_naive: null,
      forecast: [],
    },
  });

  assert.match(msg, /\*Sales:\* 1,000 L \(N\/A vs 7d\)/);
  assert.match(msg, /\*Forecast \(unavailable\):\* Unavailable/);
  assert.match(msg, /Digital N\/A/);
  assert.match(msg, /\*Dry-Out \(<1d\):\* None/);
  assert.match(msg, /\*Zero-Sale:\* 0/);
  assert.match(msg, /\*Top:\* No sales data/);
  assert.ok(msg.trim().split(/\s+/).length <= 80, `Expected <= 80 words, got ${msg.trim().split(/\s+/).length}`);
});

test('classifies zero-sale reasons without treating unknown remarks as reporting gaps', () => {
  assert.equal(classifyZeroSaleReason('No TM', ''), 'No salesperson');
  assert.equal(classifyZeroSaleReason('Suresh', 'No Stock'), 'Stock unavailable');
  assert.equal(classifyZeroSaleReason('Suresh', 'Sale Stop'), 'Commercial stop');
  assert.equal(classifyZeroSaleReason('No TM', 'No Stock'), 'Stock unavailable');
  assert.equal(classifyZeroSaleReason('Suresh', ''), 'Unclassified — verify');
});

test('formats tanker dispatch WhatsApp manifest with prioritized critical orders', () => {
  const msg = buildTankerDispatchWhatsAppMessage(
    { date: '2026-11-06' },
    [
      {
        station: {
          id: 'st-1',
          erp_code: 'JODO9',
          alds_name: 'YUSUFGUDA',
          state: 'TG',
          type: 'JODO',
          coordinator: 'Vikram',
          tm: 'Suresh',
          tank_cap: '10KL',
          sale_qty: 1400,
          collection: 108000,
          new_rate: 77.2,
          other: 0,
          diff: 0,
          erp_rate: 77.2,
          ret_test_cal: 0,
          free_sale_litres: 0,
          free_sale_rupees: 0,
          scheme: 0,
          paytm: 0,
          net_cash_collection: 108000,
          closing_dip_in_ltr: 1200,
          remark: 'Urgent stock needed',
          net_total_collection: 108000,
          effective_rsp: 77.2,
          collection_check: 0,
          scheme_as_per_ho: 0,
          free_sale_pct: 0,
          sale_date: '2026-11-06',
          days_left: 0.9,
          trend_slope: 0,
          status_band: 'Achieved',
        },
        urgency: 'Critical',
        currentStock: 1200,
        dailyBurn: 1400,
        recommendedTanker: '18-Ton / 33,000 L',
        recommendedVolumeLtr: 33000,
      },
    ]
  );

  assert.match(msg, /TANKER REPLENISHMENT DISPATCH MANIFEST/);
  assert.match(msg, /Critical \(<1\.5 Days\):\* 1 Stations/);
  assert.match(msg, /YUSUFGUDA/);
  assert.match(msg, /18-Ton \/ 33,000 L/);
  assert.ok(msg.trim().split(/\s+/).length <= 80, `Expected <= 80 words, got ${msg.trim().split(/\s+/).length}`);
});

test('reports WhatsApp Web as disconnected until a real session is authenticated', () => {
  const status = getWhatsAppStatus();
  assert.equal(status.connected, false);
  assert.equal(status.status, 'pairing_required');
});

test('does not report a successful dispatch when WhatsApp Web is disconnected', async () => {
  await assert.rejects(
    sendWhatsAppMessage('test', 'Hello Test', ['+919876543210']),
    /WhatsApp Web is not connected/
  );
});

test('formats WhatsApp sales brief with schema discount and scheme amounts when present', () => {
  const msg = buildExecutiveWhatsAppMessage({
    date: '2026-11-06',
    total_sale_qty: 342850,
    total_collection: 26433735,
    total_paytm_collection: 7820500,
    stations_with_sale: 312,
    stations_total: 316,
    zero_sale_count: 3,
    stockout_risk_stations: [],
    zero_sale_stations: [],
    top_declining_stations: [],
    top_performing_stations: [],
    all_stations: [
      {
        id: 'st-1',
        erp_code: 'JODO1',
        alds_name: 'Station 1',
        state: 'TG',
        type: 'LOCO',
        coordinator: 'Vikram',
        tm: 'Suresh',
        tank_cap: '10KL',
        sale_qty: 2000,
        collection: 154000,
        new_rate: 77,
        other: 0,
        diff: 0,
        erp_rate: 77,
        ret_test_cal: 0,
        free_sale_litres: 0,
        free_sale_rupees: 0,
        scheme: 15000,
        discount: 15000,
        paytm: 0,
        net_cash_collection: 154000,
        closing_dip_in_ltr: 1000,
        remark: '',
        net_total_collection: 154000,
        effective_rsp: 77,
        collection_check: 0,
        scheme_as_per_ho: 0,
        free_sale_pct: 0,
        sale_date: '2026-11-06',
        days_left: 2,
        trend_slope: 0,
        status_band: 'Achieved',
      },
    ],
    forecast: {
      horizon_days: 7,
      predicted_total_7d: 0,
      mape_ensemble: null,
      mape_linear: null,
      mape_holt_winters: null,
      mape_naive: null,
      forecast: [],
    },
  });

  assert.match(msg, /\*Discount \(est\.\):\* ₹15,000/);
});

test('hasSavedSessionOnDisk detects presence of saved session directory safely', () => {
  const result = hasSavedSessionOnDisk();
  assert.equal(typeof result, 'boolean');
});

test('cleanStaleSessionLocks removes unlocked lockfile and SingletonLock files across session folders', () => {
  const tmpDir = path.join(os.tmpdir(), `wwebjs-lock-test-${Date.now()}`);
  const profileDir = path.join(tmpDir, 'session-go-gas-primary');
  fs.mkdirSync(profileDir, { recursive: true });
  const lockfile = path.join(profileDir, 'lockfile');
  fs.writeFileSync(lockfile, '1234');
  assert.equal(fs.existsSync(lockfile), true);

  cleanStaleSessionLocks(tmpDir);
  assert.equal(fs.existsSync(lockfile), false);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('extractInboundSenderPhone resolves @c.us and @lid mapped numbers while rejecting groups/broadcast/unresolved @lid', () => {
  assert.equal(extractInboundSenderPhone('919876543210@c.us'), '919876543210@c.us');
  assert.equal(extractInboundSenderPhone('919876543210@s.whatsapp.net'), '919876543210@s.whatsapp.net');
  assert.equal(extractInboundSenderPhone('1234567890@lid', '919876543210@c.us'), '919876543210@c.us');
  assert.equal(extractInboundSenderPhone('1234567890@lid', null, '919876543210'), '919876543210');
  assert.equal(extractInboundSenderPhone('1234567890@lid', null, null), '');
  assert.equal(extractInboundSenderPhone('120363000111@g.us', '919876543210@c.us'), '');
  assert.equal(extractInboundSenderPhone('status@broadcast', '919876543210@c.us'), '');
});

test('processWhatsAppInboundEvent guards self/group/status/unresolved-@lid and replies with sendSeen: false', async () => {
  const sentMessages: Array<{ chatId: string; content: string; options?: Record<string, unknown> }> = [];
  const handledCalls: Array<{ fromPhone: string; body: string }> = [];

  const mockClient = {
    getContactLidAndPhone: async (ids: string[]) =>
      ids[0] === '888777666@lid' ? [{ lid: '888777666@lid', pn: '919876543210@c.us' }] : [],
    sendMessage: async (chatId: string, content: string, options?: Record<string, unknown>) => {
      sentMessages.push({ chatId, content, options });
      return {};
    },
  };

  setWhatsAppInboundHandler(async (input) => {
    handledCalls.push({ fromPhone: input.fromPhone, body: input.body });
    return {
      receivedAt: '2026-12-01T06:00:00.000Z',
      senderPhone: input.fromPhone,
      normalizedPhone: '919876543210',
      authorized: input.body !== 'IGNORE',
      commandType: '1',
      replySent: input.body === 'IGNORE' ? undefined : 'Confirmed!',
      mutatedDb: input.body !== 'IGNORE',
    };
  });

  try {
    // Ignored cases: fromMe, isStatus, broadcast, @g.us, empty body, unresolved @lid
    await processWhatsAppInboundEvent({ from: '919876543210@c.us', body: '1', fromMe: true }, mockClient);
    await processWhatsAppInboundEvent({ from: '919876543210@c.us', body: '1', isStatus: true }, mockClient);
    await processWhatsAppInboundEvent({ from: '919876543210@c.us', body: '1', broadcast: true }, mockClient);
    await processWhatsAppInboundEvent({ from: '120363001@g.us', body: '1' }, mockClient);
    await processWhatsAppInboundEvent({ from: '919876543210@c.us', body: '   ' }, mockClient);
    await processWhatsAppInboundEvent({ from: '999000111@lid', body: '1' }, mockClient);
    assert.equal(handledCalls.length, 0);
    assert.equal(sentMessages.length, 0);

    // Unmapped / no reply returned -> no sendMessage call
    await processWhatsAppInboundEvent({ from: '919876543210@c.us', body: 'IGNORE' }, mockClient);
    assert.equal(handledCalls.length, 1);
    assert.equal(sentMessages.length, 0);

    // Valid @lid with resolved PN forwards resolved phone and replies on original chat JID with sendSeen: false
    await processWhatsAppInboundEvent({ from: '888777666@lid', body: '1' }, mockClient);
    assert.equal(handledCalls.length, 2);
    assert.equal(handledCalls[1].fromPhone, '919876543210@c.us');
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].chatId, '888777666@lid');
    assert.equal(sentMessages[0].content, 'Confirmed!');
    assert.deepEqual(sentMessages[0].options, { sendSeen: false, waitUntilMsgSent: true });
  } finally {
    setWhatsAppInboundHandler(null);
  }
});

test('formats TM gamification digest, TM Pulse in executive brief, and <=100-word personalized TM brief with rank delta & Next Rank Gap', () => {
  const gamification = {
    asOfDate: '2026-11-27',
    previousDate: '2026-11-26',
    trophyPeriodLabel: 'Friday Trophy Awards (2026-11-27)',
    trophies: [
      {
        award: 'TM of the Week' as const,
        tm: 'Praveen Kumar',
        state: 'KA',
        metricLabel: '7d Avg Efficiency',
        metricValue: '110.2%',
        summaryLine: 'TM of the Week: Praveen Kumar (KA) — 110.2% target pace (🔥 3d)',
      },
      {
        award: 'Turnaround TM' as const,
        tm: 'Elango R',
        state: 'TN',
        metricLabel: 'Rank Climb',
        metricValue: '▲2 Ranks',
        summaryLine: 'Turnaround TM: Elango R (TN) — ▲2 Ranks to #2',
      },
      {
        award: 'Digital Champion' as const,
        tm: 'Elango R',
        state: 'TN',
        metricLabel: 'Digital Collection Share',
        metricValue: '66.0%',
        summaryLine: 'Digital Champion: Elango R (TN) — 66.0% Paytm/UPI digital',
      },
    ],
    entries: [
      {
        tm: 'Praveen Kumar',
        primaryState: 'KA',
        rank: 1,
        previousRank: 2,
        rankDelta: 1,
        rankDeltaLabel: '▲1',
        streakDays: 3,
        streakLabel: '🔥 3d',
        nextRankTm: null,
        nextRankGapLitres: null,
        nextRankGapStations: null,
        nextRankGapLabel: null,
        mtdPct: 108,
        digitalPct: 55,
        totalSaleQty: 5500,
        dailyTarget: 5000,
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
        nextRankGapLitres: 350,
        nextRankGapStations: 1,
        nextRankGapLabel: '1 Station Away (+350 L to #1 Praveen Kumar)',
        mtdPct: 98,
        digitalPct: 66,
        totalSaleQty: 14700,
        dailyTarget: 15000,
      },
    ],
  };

  const digest = buildTmGamificationWhatsAppDigest(gamification);
  assert.match(digest, /TM of the Week:\* Praveen Kumar \(KA\)/);
  assert.match(digest, /Turnaround TM:\* Elango R \(TN\)/);
  assert.match(digest, /Digital Champion:\* Elango R \(TN\)/);
  assert.match(digest, /1 Station Away \(\+350 L to #1 Praveen Kumar\)/);

  const execBrief = buildExecutiveWhatsAppMessage({
    date: '2026-11-27',
    total_sale_qty: 342850,
    total_collection: 26433735,
    total_paytm_collection: 7820500,
    stations_with_sale: 312,
    stations_total: 316,
    zero_sale_count: 4,
    stockout_risk_stations: [],
    zero_sale_stations: [],
    top_declining_stations: [],
    top_performing_stations: [{ alds_name: 'Kolar', sale_qty: 5500 }],
    tm_gamification: gamification,
    forecast: {
      horizon_days: 7,
      predicted_total_7d: 2415400,
      mape_ensemble: 6.8,
      mape_linear: 7.2,
      mape_holt_winters: 7.0,
      mape_naive: 8.5,
      forecast: [
        {
          date: '2026-11-28',
          day_name: 'Saturday',
          weekday: 'Saturday',
          weekday_short: 'Sat',
          predicted: 348200,
          predicted_qty: 348200,
          p10: 320000,
          p50: 348200,
          p90: 375000,
          linear: 345000,
          linear_pred: 345000,
          holt_winters: 349000,
          holt_winters_pred: 349000,
          gradient_boosting_pred: 348000,
          naive_last_week: 340000,
          same_weekday_avg: 342000,
          ensemble: 348200,
          lower_bound: 320000,
          upper_bound: 375000,
          is_weekend: true,
          is_today: true,
          days_from_now: 1,
        },
      ],
    },
  });
  assert.match(execBrief, /TM Pulse:/);
  assert.match(execBrief, /Praveen Kumar \(KA, ▲1, 🔥 3d\)/);

  const tmBrief = buildTmPersonalizedWhatsAppBrief(
    'Elango R',
    [
      {
        id: 'st-tn1',
        erp_code: 'TN01',
        alds_name: 'Ambattur',
        state: 'TN',
        tm: 'Elango R',
        coordinator: 'Kalyani',
        type: 'LOCO',
        tank_cap: '10KL',
        sale_qty: 14700,
        daily_target: 15000,
        collection: 1131900,
        net_total_collection: 1131900,
        new_rate: 77,
        other: 0,
        diff: 0,
        erp_rate: 77,
        ret_test_cal: 0,
        free_sale_litres: 0,
        free_sale_rupees: 0,
        scheme: 0,
        paytm: 750000,
        net_cash_collection: 381900,
        closing_dip_in_ltr: 4000,
        remark: '',
        effective_rsp: 77,
        collection_check: 0,
        scheme_as_per_ho: 0,
        free_sale_pct: 0,
        sale_date: '2026-11-27',
        days_left: 3,
        trend_slope: 0,
        status_band: 'On track',
      },
    ],
    '2026-11-27',
    'Nov. 2026 Avg. daily Tgt.',
    gamification.entries[1],
  );
  assert.match(tmBrief, /#2 \(▲2, 🔥 2d\)/);
  assert.match(tmBrief, /1 Station Away \(\+350 L/);
  assert.ok(countMessageWords(tmBrief) <= 100, `Expected <= 100 words, got ${countMessageWords(tmBrief)}`);
});

test('enforces <=100-word budget on combined worst-case WhatsApp executive & TM briefs and gates trophies to Friday/Monday', () => {
  const longStations = [
    {
      id: 'st-1',
      erp_code: 'KA01',
      alds_name: 'Bengaluru Kempegowda Airport Logistics Hub Station',
      state: 'KA',
      tm: 'Praveen Kumar',
      coordinator: 'Chandu',
      ss_name: 'Siddhartha Narasimha Swamy',
      type: 'LOCO',
      tank_cap: '20KL',
      sale_qty: 1200,
      daily_target: 4500,
      collection: 92400,
      net_total_collection: 92400,
      new_rate: 77,
      other: 0,
      diff: 0,
      erp_rate: 77,
      ret_test_cal: 0,
      free_sale_litres: 0,
      free_sale_rupees: 0,
      scheme: 2500,
      discount: 2500,
      paytm: 30000,
      net_cash_collection: 62400,
      closing_dip_in_ltr: 3000,
      remark: '',
      effective_rsp: 77,
      collection_check: 0,
      scheme_as_per_ho: 0,
      free_sale_pct: 0,
      sale_date: '2026-11-25',
      days_left: 2.5,
      trend_slope: -12,
      status_band: 'Behind' as const,
      starting_month_avg_daily: 3000,
      three_month_change_pct: -20,
    },
    {
      id: 'st-2',
      erp_code: 'KA02',
      alds_name: 'Mysuru Outer Ring Road Commercial Highway Depot',
      state: 'KA',
      tm: 'Praveen Kumar',
      coordinator: 'Chandu',
      ss_name: 'Venkateshwarlu Subramanyam',
      type: 'LOCO',
      tank_cap: '10KL',
      sale_qty: 900,
      daily_target: 3500,
      collection: 69300,
      net_total_collection: 69300,
      new_rate: 77,
      other: 0,
      diff: 0,
      erp_rate: 77,
      ret_test_cal: 0,
      free_sale_litres: 0,
      free_sale_rupees: 0,
      scheme: 1500,
      discount: 1500,
      paytm: 20000,
      net_cash_collection: 49300,
      closing_dip_in_ltr: 1500,
      remark: '',
      effective_rsp: 77,
      collection_check: 0,
      scheme_as_per_ho: 0,
      free_sale_pct: 0,
      sale_date: '2026-11-25',
      days_left: 1.7,
      trend_slope: -15,
      status_band: 'Behind' as const,
      starting_month_avg_daily: 2500,
      three_month_change_pct: -18,
    },
  ];

  // Without gamificationEntry + 2 long station/SS names -> must still stay <= 100 words
  const noGamificationTmBrief = buildTmPersonalizedWhatsAppBrief(
    'Praveen Kumar',
    longStations,
    '2026-11-25',
    'Nov. 2026 Avg. daily Tgt.',
  );
  assert.ok(
    countMessageWords(noGamificationTmBrief) <= 100,
    `Expected <= 100 words without gamificationEntry, got ${countMessageWords(noGamificationTmBrief)}`,
  );

  // Wednesday (non-Fri/Mon) gamification should suppress trophy award lines in WA outputs
  const wedGamification = {
    asOfDate: '2026-11-25',
    previousDate: '2026-11-24',
    trophyPeriodLabel: 'Weekly Trophy Race (2026-11-25)',
    trophies: [
      {
        award: 'TM of the Week' as const,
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
        previousRank: 2,
        rankDelta: 1,
        rankDeltaLabel: '▲1',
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
      {
        tm: 'Elango R',
        primaryState: 'TN',
        rank: 2,
        previousRank: 1,
        rankDelta: -1,
        rankDeltaLabel: '▼1',
        streakDays: 0,
        streakLabel: '0d',
        nextRankTm: 'Praveen Kumar',
        nextRankGapLitres: 250,
        nextRankGapStations: 1,
        nextRankGapLabel: '1 Station Away (+250 L to #1 Praveen Kumar)',
        mtdPct: 95,
        digitalPct: 60,
        totalSaleQty: 14000,
        dailyTarget: 15000,
      },
    ],
  };

  const wedDigest = buildTmGamificationWhatsAppDigest(wedGamification);
  assert.doesNotMatch(wedDigest, /TM of the Week:/);

  const worstCaseExec = buildExecutiveWhatsAppMessage({
    date: '2026-11-25',
    total_sale_qty: 342850,
    total_collection: 26433735,
    total_paytm_collection: 7820500,
    stations_with_sale: 310,
    stations_total: 316,
    zero_sale_count: 6,
    data_freshness: {
      latest_db_date: '2026-11-25',
      current_ist_date: '2026-11-28',
      expected_operating_date: '2026-11-27',
      lag_days: 3,
      is_stale: true,
      status_label: 'Stale by 3 days',
    },
    tm_summary: [
      {
        tm: 'Praveen Kumar',
        coordinator: 'Chandu',
        stations: 2,
        total_sale_qty: 2100,
        total_collection: 161700,
        avg_daily_sale: 1050,
        zero_sale_count: 0,
        efficiency_pct: 26.3,
        daily_target: 8000,
      },
    ],
    all_stations: longStations,
    tm_gamification: wedGamification,
    stockout_risk_stations: [{ name: 'YUSUFGUDA', state: 'TG', days_left: 0.4 }],
    zero_sale_stations: [],
    top_declining_stations: [],
    top_performing_stations: [{ alds_name: 'Nashik Adgao', sale_qty: 8200 }],
    forecast: {
      horizon_days: 7,
      predicted_total_7d: 2415400,
      mape_ensemble: 6.8,
      mape_linear: 7.2,
      mape_holt_winters: 7.0,
      mape_naive: 8.5,
      forecast: [
        {
          date: '2026-11-26',
          day_name: 'Thursday',
          weekday: 'Thursday',
          weekday_short: 'Thu',
          predicted: 348200,
          predicted_qty: 348200,
          p10: 320000,
          p50: 348200,
          p90: 375000,
          linear: 345000,
          linear_pred: 345000,
          holt_winters: 349000,
          holt_winters_pred: 349000,
          gradient_boosting_pred: 348000,
          naive_last_week: 340000,
          same_weekday_avg: 342000,
          ensemble: 348200,
          lower_bound: 320000,
          upper_bound: 375000,
          is_weekend: false,
          is_today: false,
          days_from_now: 1,
        },
      ],
    },
  });

  assert.doesNotMatch(worstCaseExec, /Trophy:/);
  assert.match(worstCaseExec, /TM Pulse:/);
  assert.ok(
    countMessageWords(worstCaseExec) <= 100,
    `Expected worst-case executive brief <= 100 words, got ${countMessageWords(worstCaseExec)}`,
  );
});
