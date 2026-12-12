import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildIngestionVerdict,
  formatIngestionVerdictEmailHtml,
  formatIngestionVerdictWhatsApp,
} from './ingestionVerdict.js';
import { validateSpreadsheetSalesRows, type ParsedSaleRow } from './salesIngest.js';

test('buildIngestionVerdict detects Day-1 Zero Sale, scheme jumps, TM MTD milestones, and finishes under 5s SLA', () => {
  const startedAtMs = Date.now();
  const currentRows = [
    {
      erp_code: 'MH01',
      alds_name: 'Pune Highway',
      state: 'MS',
      tm: 'Ravi Salvi',
      sale_qty: 0,
      scheme: 0,
    },
    {
      erp_code: 'TN01',
      alds_name: 'Chennai North',
      state: 'ELANGO R',
      tm: 'Elango R',
      sale_qty: 3200,
      scheme: 2400,
    },
    {
      erp_code: 'KA01',
      alds_name: 'Bengaluru East',
      state: 'KA',
      tm: 'Praveen Kumar',
      sale_qty: 4000,
      scheme: 400,
    },
    ...Array.from({ length: 315 }, (_, idx) => ({
      erp_code: `ST${idx + 100}`,
      alds_name: `Station ${idx + 100}`,
      state: 'MH',
      tm: 'Ravi Salvi',
      sale_qty: 1000,
      scheme: 100,
    })),
  ];

  const priorRows = [
    { erp_code: 'MH01', alds_name: 'Pune Highway', state: 'MS', tm: 'Ravi Salvi', sale_qty: 1850, scheme: 0 },
    { erp_code: 'TN01', alds_name: 'Chennai North', state: 'TN', tm: 'Elango R', sale_qty: 3000, scheme: 800 },
    { erp_code: 'KA01', alds_name: 'Bengaluru East', state: 'KA', tm: 'Praveen Kumar', sale_qty: 3800, scheme: 350 },
  ];

  const mtdByErp: Record<string, number> = {
    TN01: 102000,
    KA01: 112000,
    MH01: 20000,
  };

  const tmTargets: Record<string, number> = {
    'Elango R': 100000, // 102% -> 100% milestone
    'Praveen Kumar': 100000, // 112% -> 110% milestone
  };

  const verdict = buildIngestionVerdict({
    saleDate: '2026-11-27',
    insertedRows: currentRows.length,
    currentRows,
    priorRows,
    mtdByErp,
    tmTargets,
    startedAtMs,
  });

  assert.equal(verdict.saleDate, '2026-11-27');
  assert.equal(verdict.insertedRows, 318);
  assert.ok(verdict.elapsedMs < 5000, `Expected elapsedMs < 5000ms, got ${verdict.elapsedMs}`);
  assert.equal(verdict.totalLitres, 322200);

  // Day-1 Zero Sale
  assert.equal(verdict.day1ZeroSaleStations.length, 1);
  assert.equal(verdict.day1ZeroSaleStations[0].erp_code, 'MH01');
  assert.equal(verdict.day1ZeroSaleStations[0].state, 'MH');
  assert.equal(verdict.day1ZeroSaleStations[0].prior_sale_qty, 1850);

  // Scheme jump
  assert.equal(verdict.schemeJumps.length, 1);
  assert.equal(verdict.schemeJumps[0].erp_code, 'TN01');
  assert.equal(verdict.schemeJumps[0].state, 'TN');
  assert.equal(verdict.schemeJumps[0].jump_rs, 1600);

  // TM MTD Milestones + Elango R -> TN
  const elangoMs = verdict.tmMtdMilestones.find((m) => m.tm === 'Elango R');
  const praveenMs = verdict.tmMtdMilestones.find((m) => m.tm === 'Praveen Kumar');
  assert.ok(elangoMs);
  assert.equal(elangoMs.state, 'TN');
  assert.equal(elangoMs.milestone_pct, 100);
  assert.ok(praveenMs);
  assert.equal(praveenMs.milestone_pct, 110);

  // Unified alerts
  assert.ok(verdict.alerts.some((a) => a.type === 'day1_zero_sale' && a.severity === 'critical'));
  assert.ok(verdict.alerts.some((a) => a.type === 'scheme_jump' && a.severity === 'warning'));
  assert.ok(verdict.alerts.some((a) => a.type === 'tm_mtd_milestone' && a.severity === 'positive'));

  // Formatters
  const waText = formatIngestionVerdictWhatsApp(verdict);
  assert.match(waText, /INSTANT UPLOAD VERDICT \| 2026-11-27/);
  assert.match(waText, /Day-1 Zero Sale \(1\)/);
  assert.match(waText, /Scheme Jumps \(1\)/);

  const html = formatIngestionVerdictEmailHtml(verdict);
  assert.match(html, /Instant Sales Upload Verdict \(2026-11-27\)/);
  assert.match(html, /Pune Highway/);
});

test('validateSpreadsheetSalesRows parses dot-containing Scheme as per H.O column cleanly', () => {
  const result = validateSpreadsheetSalesRows([
    {
      __rowNumber: 2,
      'Cost Code': 'TN001',
      'ALDS NAME': 'Chennai Ambattur',
      STATE: 'TN',
      TM: 'Elango R',
      Coordinator: 'Kalyani',
      Type: 'LOCO',
      'TANK CAP': '10KL',
      'SALE QTY': 2500,
      COLLECTION: 192500,
      'NEW RATE': 77,
      'ERP RATE': 77,
      SCHEME: 1200,
      PAYTM: 85000,
      'NET CASH COLLECTION': 107500,
      'CLOSING DIP IN LTR': 4500,
      'Scheme as per H.O': 1500,
      date: '2026-11-27',
    },
  ]);

  assert.equal(result.saleDate, '2026-11-27');
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].scheme_as_per_ho, 1500);
  assert.equal(result.rows[0].scheme, 1200);
});

test('buildIngestionVerdict matches tmTargets case-insensitively and trims whitespace', () => {
  const verdict = buildIngestionVerdict({
    saleDate: '2026-11-27',
    insertedRows: 1,
    currentRows: [
      {
        erp_code: 'TN01',
        alds_name: 'Chennai North',
        state: 'ELANGO R',
        tm: 'Elango R',
        sale_qty: 3500,
        scheme: 0,
      },
    ],
    mtdByErp: { TN01: 105000 },
    tmTargets: { '  elango r  ': 100000 },
  });

  assert.equal(verdict.tmMtdMilestones.length, 1);
  assert.equal(verdict.tmMtdMilestones[0].tm, 'Elango R');
  assert.equal(verdict.tmMtdMilestones[0].state, 'TN');
  assert.equal(verdict.tmMtdMilestones[0].mtd_pct, 105);
  assert.equal(verdict.tmMtdMilestones[0].milestone_pct, 100);
});

test('POST /api/sales/ingest returns <5s verdict without awaiting forecast generation and coalesces shared background refresh', async () => {
  process.env.GO_GAS_NO_AUTO_LISTEN = 'true';
  const serverModule = await import('../../server.js');
  const {
    createSalesIngestHandler,
    schedulePostIngestRefresh,
    getTelemetryData,
  } = serverModule;

  let forecastStarted = false;
  let forecastCompleted = false;
  let refreshCallCount = 0;

  const makeParsedRow = (overrides: Partial<ParsedSaleRow>): ParsedSaleRow => ({
    sourceRow: 2,
    erp_code: 'TN01',
    alds_name: 'Chennai North',
    state: 'TN',
    tm: 'Elango R',
    coordinator: 'Kalyani',
    type: 'LOCO',
    tank_cap: '10KL',
    sale_qty: 2500,
    collection: 192500,
    new_rate: 77,
    other: 0,
    diff: 0,
    erp_rate: 77,
    ret_test_cal: 0,
    free_sale_litres: 0,
    free_sale_rupees: 0,
    scheme: 0,
    paytm: 80000,
    net_cash_collection: 112500,
    closing_dip_in_ltr: 3500,
    remark: '',
    net_total_collection: 192500,
    effective_rsp: 77,
    collection_check: 0,
    scheme_as_per_ho: 0,
    free_sale_pct: 0,
    date: '2026-11-27',
    ...overrides,
  });

  const handler = createSalesIngestHandler({
    ingestWorkbook: async () => {
      const rows: ParsedSaleRow[] = [
        makeParsedRow({ erp_code: 'TN01', alds_name: 'Chennai North', state: 'ELANGO R', tm: 'Elango R', sale_qty: 2500 }),
        makeParsedRow({ sourceRow: 3, erp_code: 'KA01', alds_name: 'Kolar', state: 'KA', tm: 'Praveen Kumar', sale_qty: 2000, collection: 154000, net_total_collection: 154000 }),
      ];
      return {
        success: true,
        fileName: 'sale.xlsx',
        saleDate: '2026-11-27',
        insertedRows: 2,
        replacedRows: 0,
        totalSaleQty: 4500,
        totalCollection: 346500,
        rows,
        verdict: buildIngestionVerdict({
          saleDate: '2026-11-27',
          insertedRows: 2,
          totalSaleQty: 4500,
          currentRows: rows,
        }),
      };
    },
    loadVerdictContext: async () => ({
      priorRows: [
        { erp_code: 'TN01', alds_name: 'Chennai North', state: 'TN', tm: 'Elango R', sale_qty: 2100, scheme: 0 },
      ],
      mtdByErp: { TN01: 102000, KA01: 80000 },
    }),
    loadTmTargets: async () => null,
    scheduleRefresh: (saleDate: string) =>
      schedulePostIngestRefresh(saleDate, async (targetDate: string) => {
        refreshCallCount += 1;
        forecastStarted = true;
        await new Promise((r) => setTimeout(r, 200));
        forecastCompleted = true;
        return { date: targetDate, refreshed: true };
      }),
  });

  let statusCode = 200;
  let jsonPayload: any = null;
  const unauthRes: any = {
    status(code: number) { statusCode = code; return this; },
    json(body: any) { jsonPayload = body; return this; },
  };
  await handler({ socket: { remoteAddress: '127.0.0.1' }, body: {} } as any, unauthRes);
  assert.equal(statusCode, 403);
  await handler({ socket: { remoteAddress: '127.0.0.1' }, authUser: { id: 2, username: 'tm', role: 'TM' }, body: {} } as any, unauthRes);
  assert.equal(statusCode, 403);

  statusCode = 200;
  jsonPayload = null;
  const req: any = {
    socket: { remoteAddress: '127.0.0.1' },
    authUser: {
      id: 1,
      username: 'admin',
      displayName: 'Admin',
      email: null,
      role: 'ADMIN',
      assignedStates: [],
      assignedTm: null,
      mustChangePassword: false,
    },
    ip: '127.0.0.1',
    get: () => undefined,
    body: {
      fileName: 'sale.xlsx',
      base64Data: Buffer.from('stub-xlsx').toString('base64'),
      replaceExisting: false,
    },
  };
  const res: any = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(body: any) {
      jsonPayload = body;
      return this;
    },
  };

  const t0 = Date.now();
  await handler(req, res);
  const httpDurationMs = Date.now() - t0;

  assert.equal(statusCode, 200);
  assert.ok(jsonPayload?.verdict);
  assert.equal(jsonPayload.telemetryRefreshPending, true);
  assert.equal(forecastStarted, false, 'Forecast/heavy refresh must NOT run before HTTP response');
  assert.equal(forecastCompleted, false, 'Forecast/heavy refresh must NOT be awaited before HTTP response');
  assert.ok(httpDurationMs < 5000, `Expected <5000ms SLA, got ${httpDurationMs}ms`);
  assert.ok(jsonPayload.verdict.elapsedMs >= 1 && jsonPayload.verdict.elapsedMs < 5000);

  // Subsequent GET /api/telemetry?refresh=true&date=2026-11-27 awaits the shared in-flight promise without duplicate run
  const coalesced = await getTelemetryData(true, '2026-11-27');
  assert.deepEqual(coalesced, { date: '2026-11-27', refreshed: true });
  assert.equal(forecastCompleted, true);
  assert.equal(refreshCallCount, 1);
});
