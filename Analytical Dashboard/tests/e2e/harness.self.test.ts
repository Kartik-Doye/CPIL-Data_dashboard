import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ExcelJS from 'exceljs';

import {
  findEnvFiles,
  getRepoRoot,
  snapshotWorkspaceIntegrity,
  verifyWorkspaceIntegrity,
  type WorkspaceIntegritySnapshot,
} from './harness/envGuard.js';
import { PgShimDatabase, PgShimError } from './harness/pgShim.js';
import { createDbAdapter, probeLivePostgres } from './harness/dbAdapter.js';
import {
  installFetchInterceptor,
  installNodemailerStub,
  startMockWhatsAppGateway,
} from './harness/mockTransports.js';
import { startServerHarness } from './harness/serverHarness.js';
import {
  buildContactWorkbookBuffer,
  buildDailySalesWorkbookBuffer,
  buildTmTargetDailyWorkbookBuffer,
} from './harness/workbookBuilders.js';
import { loadTargetModule, resolveRepoFile } from './harness/targetLoader.js';
import { buildExecutiveTelemetryFixture } from './harness/telemetryFixtures.js';

import { readSpreadsheetRows } from '../../src/engine/excel.js';
import { validateSpreadsheetSalesRows, previewSalesWorkbookBuffer } from '../../src/engine/salesIngest.js';
import { parseStationContactMappings, normalizeIndianPhones } from '../../src/engine/stationContactMapping.js';
import { VALID_INDIAN_STATES, normalizeStateCode } from '../../src/engine/analyticsViews.js';
import { buildExecutiveEmail } from '../../src/engine/emailReport.js';
import { buildExecutiveWhatsAppMessage, buildTmPersonalizedWhatsAppBrief, countMessageWords } from '../../src/engine/whatsappBriefing.js';
import { Navigation } from '../../src/components/Navigation.js';

let rootSnapshot: WorkspaceIntegritySnapshot;

before(() => {
  rootSnapshot = snapshotWorkspaceIntegrity();
});

after(() => {
  if (rootSnapshot) verifyWorkspaceIntegrity(rootSnapshot);
});

describe('E2E Harness Self-Validation (Pre-M4 Baseline + R5 Safety)', () => {
  it('envGuard: verifies single root .env, zero nested .env*, and intact .wwebjs_auth/', () => {
    const repoRoot = getRepoRoot();
    const scan = findEnvFiles(repoRoot);
    assert.deepEqual(scan.actualEnvFiles, ['.env']);
    assert.deepEqual(scan.nestedEnvFiles, []);
    assert.ok(fs.existsSync(path.join(repoRoot, '.wwebjs_auth', '.active_client_id')));
    assert.ok(rootSnapshot.authSessionDirs.some((d) => d.startsWith('session-go-gas-')));
    verifyWorkspaceIntegrity(rootSnapshot);
  });

  it('pgShim: enforces bot_reader read-only, constraints, state_map merges, and transaction rollback', async () => {
    const shim = new PgShimDatabase();

    // state_map merges
    const stateRows = shim.query<{ from_state: string; to_state: string }>('SELECT * FROM state_map', [], 'bot_reader').rows;
    const byFrom = new Map(stateRows.map((r) => [r.from_state, r.to_state]));
    assert.equal(byFrom.get('MS'), 'MH');
    assert.equal(byFrom.get('AP'), 'TG');
    assert.equal(byFrom.get('KAR'), 'KA');
    assert.equal(byFrom.get('KKA'), 'KA');
    assert.equal(byFrom.get('RAJ'), 'RJ');
    assert.equal(byFrom.get('ELANGO R'), 'TN');

    // bot_reader write rejection
    assert.throws(
      () =>
        shim.query(
          "INSERT INTO action_ledger (action_key, target_entity, owner, decision_title, first_flagged_date, last_seen_date, status) VALUES ('k1','Z001','TM','Title','2026-12-01','2026-12-01','OPEN')",
          [],
          'bot_reader',
        ),
      (err: any) => err instanceof PgShimError && err.code === '42501',
    );

    // CHECK & UNIQUE constraints
    assert.throws(
      () =>
        shim.query(
          "INSERT INTO action_ledger (action_key, target_entity, owner, decision_title, first_flagged_date, last_seen_date, status) VALUES ('k1','Z001','TM','Title','2026-12-01','2026-12-01','PENDING')",
          [],
          'bot_loader',
        ),
      (err: any) => err instanceof PgShimError && err.code === '23514',
    );
    assert.throws(
      () =>
        shim.query(
          "INSERT INTO station_contact_mapping (erp_code, alds_name, state, region, tm) VALUES ('   ', 'Station', 'MH', 'West', 'TM')",
          [],
          'bot_loader',
        ),
      (err: any) => err instanceof PgShimError && err.constraint === 'station_contact_mapping_nonblank',
    );
    assert.throws(
      () =>
        shim.query(
          "INSERT INTO station_field_notes (note_date, erp_code, sender_phone, sender_role, command_type) VALUES ('2026-12-01','Z001','919876543210','TM','9')",
          [],
          'bot_loader',
        ),
      (err: any) => err instanceof PgShimError && err.code === '23514',
    );

    // Transaction rollback
    await assert.rejects(
      () =>
        shim.withTransaction('bot_loader', async () => {
          shim.query(
            "INSERT INTO action_ledger (action_key, target_entity, owner, decision_title, first_flagged_date, last_seen_date, status) VALUES ('tx-k1','Z001','TM','Title','2026-12-01','2026-12-01','OPEN')",
            [],
            'bot_loader',
          );
          throw new Error('forced rollback');
        }),
      /forced rollback/,
    );
    assert.equal(shim.getRows('action_ledger').length, 0);
  });

  it('dbAdapter: auto-selects shim when offline and never masks --live failures', async () => {
    const adapter = await createDbAdapter();
    try {
      assert.ok(adapter.mode === 'shim' || adapter.mode === 'live');
      const rows = await adapter.queryReader<{ ok: number }>('SELECT 1 as ok');
      assert.equal(rows[0]?.ok, 1);
    } finally {
      await adapter.close();
    }

    const probe = await probeLivePostgres(500);
    if (!probe.ok) {
      await assert.rejects(
        () => createDbAdapter({ forceLive: true }),
        /Live PostgreSQL mode requested/,
      );
    }
  });

  it('workbookBuilders: round-trips sale.xlsx, Contact.xlsx, and TM Target Daily.xlsx through real parsers', async () => {
    const day1Buf = await buildDailySalesWorkbookBuffer('day1');
    const day1Preview = await previewSalesWorkbookBuffer(day1Buf, 'day1.xlsx');
    assert.equal(day1Preview.valid, true);
    assert.equal(day1Preview.saleDate, '2026-12-01');
    assert.equal(day1Preview.stationCount, 7);
    assert.equal(day1Preview.zeroSaleCount, 1);

    // Invalid variants rejected by validateSpreadsheetSalesRows
    const parseBuf = async (buf: Buffer) => {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as any);
      const ws = wb.worksheets[0];
      const headers: string[] = [];
      ws.getRow(1).eachCell((c, col) => { headers[col] = String(c.value ?? ''); });
      const rows: any[] = [];
      for (let r = 2; r <= ws.rowCount; r++) {
        const obj: Record<string, any> = { __rowNumber: r };
        ws.getRow(r).eachCell((c, col) => { obj[headers[col]] = c.value; });
        rows.push(obj);
      }
      return rows;
    };

    assert.throws(() => validateSpreadsheetSalesRows([]), /empty/i);
    const dupRows = await parseBuf(await buildDailySalesWorkbookBuffer('duplicate_code'));
    assert.throws(() => validateSpreadsheetSalesRows(dupRows), /duplicate Cost Code/i);

    const multiDateRows = await parseBuf(await buildDailySalesWorkbookBuffer('multiple_dates'));
    assert.throws(() => validateSpreadsheetSalesRows(multiDateRows), /Multiple sale dates/i);

    const negRows = await parseBuf(await buildDailySalesWorkbookBuffer('negative_qty'));
    assert.throws(() => validateSpreadsheetSalesRows(negRows), /negative Sale Qty/i);

    const badSchemeRows = await parseBuf(await buildDailySalesWorkbookBuffer('bad_scheme'));
    assert.throws(() => validateSpreadsheetSalesRows(badSchemeRows), /SCHEME/i);

    // Contact.xlsx round-trip
    const contactBuf = await buildContactWorkbookBuffer();
    const contactWb = new ExcelJS.Workbook();
    await contactWb.xlsx.load(contactBuf as any);
    const contactParsed = parseStationContactMappings(contactWb);
    assert.equal(contactParsed.mappings.length, 4);
    const dodo4 = contactParsed.mappings.find((m) => m.erpCode === 'DODO4')!;
    assert.equal(dodo4.tm, 'Elango R');
    assert.equal(dodo4.state, 'TN');
    assert.equal(dodo4.tmPhone, '919876543210');
    assert.deepEqual(dodo4.ssPhones, ['919765923895', '919588439072']);
    assert.deepEqual(normalizeIndianPhones('9765923895 / 9588439072'), ['919765923895', '919588439072']);

    // TM Target Daily.xlsx structure
    const targetBuf = await buildTmTargetDailyWorkbookBuffer('Dec. 2026');
    const targetWb = new ExcelJS.Workbook();
    await targetWb.xlsx.load(targetBuf as any);
    assert.equal(targetWb.worksheets[0].rowCount, 4);
    assert.ok(typeof readSpreadsheetRows === 'function');
  });

  it('mockTransports: captures WhatsApp gateway, Gemini AQ./AIza fetch, and Nodemailer emails', async () => {
    const waGateway = await startMockWhatsAppGateway('tok-123');
    const fetchCtrl = installFetchInterceptor({
      whatsappGatewayUrl: waGateway.url,
      whatsappToken: waGateway.token,
    });
    const mailCtrl = installNodemailerStub();
    try {
      const waRes = await fetch(waGateway.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer tok-123' },
        body: JSON.stringify({ to: '919876543210', recipient: '919876543210', message: 'hi', body: 'hi' }),
      });
      assert.equal(waRes.status, 200);
      assert.equal(fetchCtrl.waCalls.length, 1);

      await fetch('https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent', {
        method: 'POST',
        headers: { 'x-goog-api-key': 'AQ.testkey' },
        body: JSON.stringify({ contents: [{ parts: [{ text: 'prompt1' }] }] }),
      });
      await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', {
        method: 'POST',
        headers: { 'x-goog-api-key': 'AIzaTestKey' },
        body: JSON.stringify({ contents: [{ parts: [{ text: 'prompt2' }] }] }),
      });
      assert.equal(fetchCtrl.geminiCalls[0].endpointType, 'vertex_express');
      assert.equal(fetchCtrl.geminiCalls[1].endpointType, 'ai_studio');

      const nodemailer = (await import('nodemailer')).default;
      const transport = nodemailer.createTransport({ service: 'gmail' } as any);
      await transport.sendMail({
        from: 'sender@gogas.local',
        to: ['cmd@gogas.local'],
        subject: 'Self Check',
        text: 'OK',
        html: '<p>OK</p>',
      });
      assert.equal(mailCtrl.capturedEmails.length, 1);
      assert.equal(mailCtrl.capturedEmails[0].subject, 'Self Check');
    } finally {
      mailCtrl.restore();
      fetchCtrl.restore();
      await waGateway.close();
    }
  });

  it('serverHarness: boots server.ts isolated on ephemeral port, ingests Day-1 sale.xlsx, and queries telemetry', async () => {
    const srv = await startServerHarness({ usePgShim: true, nodeEnv: 'production' });
    try {
      const day1Buf = await buildDailySalesWorkbookBuffer('day1');
      const ingestRes = await srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: { 'x-go-gas-email-request': 'authorized-client' },
        body: {
          fileName: 'day1.xlsx',
          base64Data: day1Buf.toString('base64'),
          replaceExisting: false,
        },
      });
      assert.equal(ingestRes.status, 200, `Expected 200 from /api/sales/ingest, got ${ingestRes.status}: ${ingestRes.text}`);
      const ingestJson = ingestRes.json();
      assert.equal(ingestJson.success, true);
      assert.equal(ingestJson.insertedRows, 7);
      assert.equal(ingestJson.saleDate, '2026-12-01');

      const telRes = await srv.request('/api/telemetry?refresh=true');
      assert.equal(telRes.status, 200);
      const tel = telRes.json();
      assert.equal(tel.date, '2026-12-01');
      assert.equal(tel.stations_total, 7);
      assert.ok(tel.states_summary.some((s: any) => s.state === 'TN'));
      assert.ok(!tel.states_summary.some((s: any) => /ELANGO/i.test(s.state)));

      const histRes = await srv.request('/api/station/ dodo4 /history');
      assert.equal(histRes.status, 200);
      assert.equal(histRes.json().history.length, 1);
    } finally {
      await srv.stop();
    }
  });

  it('Baseline UI & engine contracts: 19-tab Navigation SSR, VALID_INDIAN_STATES, email 9-bullet & WA word caps', () => {
    const navHtml = renderToStaticMarkup(
      React.createElement(Navigation, {
        activeTab: 'master',
        onChangeTab: () => {},
        zeroSaleCount: 2,
        stockoutCount: 3,
      }),
    );
    const buttonCount = (navHtml.match(/<button\b/g) || []).length;
    assert.equal(buttonCount, 19);

    assert.equal(VALID_INDIAN_STATES.has('ELANGO R' as any), false);
    assert.equal(normalizeStateCode('ELANGO R'), 'TN');

    const tel = buildExecutiveTelemetryFixture();
    const email = buildExecutiveEmail(tel);
    assert.equal((email.text.match(/•/g) || []).length, 9);

    const waExec = buildExecutiveWhatsAppMessage({ ...tel, tm_summary: [], all_stations: [] });
    assert.ok(countMessageWords(waExec) <= 100, `Expected <= 100 words, got ${countMessageWords(waExec)}`);

    const waTm = buildTmPersonalizedWhatsAppBrief('Elango R', tel.all_stations, tel.date, 'Dec 2026');
    assert.ok(countMessageWords(waTm) <= 100);
  });

  it('targetLoader: fails loudly with AssertionError on unimplemented M1-M4 target modules', async () => {
    assert.throws(
      () => resolveRepoFile('Analytical Dashboard/src/engine/__nonexistent_m4_probe__.ts'),
      (err: any) => err instanceof assert.AssertionError,
    );
    const repoRoot = getRepoRoot();
    if (!fs.existsSync(path.join(repoRoot, 'Analytical Dashboard/src/engine/tmGamification.ts'))) {
      await assert.rejects(
        () => loadTargetModule('tmGamification'),
        (err: any) => err instanceof assert.AssertionError,
      );
    }
  });
});
