import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildIngestionVerdict,
  formatIngestionVerdictEmailHtml,
  formatIngestionVerdictWhatsApp,
} from './ingestionVerdict.js';
import { validateSpreadsheetSalesRows } from './salesIngest.js';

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
