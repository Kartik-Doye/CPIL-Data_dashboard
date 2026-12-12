import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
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
  it('envGuard: verifies single root .env, zero nested .env*, and intact .wwebjs_auth/ including depth>=1 checks', () => {
    const repoRoot = getRepoRoot();
    const scan = findEnvFiles(repoRoot);
    assert.deepEqual(scan.actualEnvFiles, ['.env']);
    assert.deepEqual(scan.nestedEnvFiles, []);
    assert.ok(fs.existsSync(path.join(repoRoot, '.wwebjs_auth', '.active_client_id')));
    assert.ok(rootSnapshot.authSessionDirs.some((d) => d.startsWith('session-go-gas-')));
    verifyWorkspaceIntegrity(rootSnapshot);

    const probeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gogas-envguard-self-'));
    try {
      fs.writeFileSync(path.join(probeRoot, '.env'), 'PORT=5050\n', 'utf-8');
      const sessionDir = path.join(probeRoot, '.wwebjs_auth', 'session-go-gas-probe');
      const idxDir = path.join(sessionDir, 'IndexedDB');
      fs.mkdirSync(idxDir, { recursive: true });
      fs.writeFileSync(path.join(probeRoot, '.wwebjs_auth', '.active_client_id'), 'go-gas-probe', 'utf-8');
      const cookiesPath = path.join(sessionDir, 'Cookies');
      const ldbPath = path.join(idxDir, '000001.ldb');
      fs.writeFileSync(cookiesPath, 'cookie-data-v1', 'utf-8');
      fs.writeFileSync(ldbPath, 'ldb-data-v1', 'utf-8');

      const probeSnap = snapshotWorkspaceIntegrity(probeRoot);

      // Transient runtime lockfile must be ignored
      fs.writeFileSync(path.join(sessionDir, 'lockfile'), '1234', 'utf-8');
      verifyWorkspaceIntegrity(probeSnap);

      // Same-size 1-byte modification on depth-1 file must be caught (sha256)
      fs.writeFileSync(cookiesPath, 'cookie-data-v2', 'utf-8');
      assert.throws(() => verifyWorkspaceIntegrity(probeSnap), /hash altered/i);

      // Size change on depth-1 file must be caught
      fs.writeFileSync(cookiesPath, 'cookie-data-v1-extended', 'utf-8');
      assert.throws(() => verifyWorkspaceIntegrity(probeSnap), /size altered/i);
      fs.writeFileSync(cookiesPath, 'cookie-data-v1', 'utf-8');

      // Deletion of depth-2 file must be caught
      fs.unlinkSync(ldbPath);
      assert.throws(() => verifyWorkspaceIntegrity(probeSnap), /file count changed/i);
    } finally {
      fs.rmSync(probeRoot, { recursive: true, force: true });
    }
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

  it('pgShim: supports to_char, COUNT(*) key, OR/LIKE/ILIKE/interval WHERE, DDL validation, and bot_loader DELETE grants', async () => {
    const shim = new PgShimDatabase();
    const ledgerMod = await loadTargetModule('actionLedger');
    const gamMod = await loadTargetModule('tmGamification');

    await shim.query(
      `INSERT INTO action_ledger (
         action_key, target_entity, owner, decision_title,
         first_flagged_date, last_seen_date, status, daily_impact_rs
       ) VALUES ('k-tochar', 'Z001', 'Ravi Salvi', 'Restart Z001', '2026-12-01', '2026-12-01', 'OPEN', 78000)`,
      [],
      'bot_loader',
    );
    await shim.query(
      `UPDATE action_ledger SET erp_code = 'Z001' WHERE action_key = 'k-tochar'`,
      [],
      'bot_loader',
    );

    // to_char + createPgActionLedgerStore().loadEntries() returns real YYYY-MM-DD dates
    const createStore = ledgerMod.createPgActionLedgerStore;
    const store = createStore({
      query: async (sql: string, params: any[] = []) => shim.query(sql, params, 'bot_reader').rows,
      queryLoader: async (sql: string, params: any[] = []) => shim.query(sql, params, 'bot_loader').rows,
      withLoaderTransaction: async (fn: any) =>
        shim.withTransaction('bot_loader', () =>
          fn({ query: async (sql: string, params: any[] = []) => shim.query(sql, params, 'bot_loader') }),
        ),
      isLoaderConfigured: () => true,
    });
    const loaded = await store.loadEntries();
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].first_flagged_date, '2026-12-01');
    assert.equal(loaded[0].last_seen_date, '2026-12-01');

    // SELECT COUNT(*) without AS alias returns key 'count'
    const cntRes = shim.query('SELECT COUNT(*) FROM action_ledger', [], 'bot_reader');
    assert.equal(cntRes.rows[0].count, 1);
    assert.equal('count___' in cntRes.rows[0], false);

    // WHERE LIKE / ILIKE / OR
    assert.equal(shim.query("SELECT * FROM action_ledger WHERE erp_code LIKE 'NO_MATCH%'", [], 'bot_reader').rows.length, 0);
    assert.equal(shim.query("SELECT * FROM action_ledger WHERE erp_code ILIKE 'z00%'", [], 'bot_reader').rows.length, 1);
    assert.equal(shim.query("SELECT * FROM action_ledger WHERE status = 'CLOSED' OR status = 'OPEN'", [], 'bot_reader').rows.length, 1);

    // Unsupported WHERE operator throws 0A000 instead of matching silently
    assert.throws(
      () => shim.query("SELECT * FROM action_ledger WHERE erp_code ~ 'Z001'", [], 'bot_reader'),
      (err: any) => err instanceof PgShimError && err.code === '0A000',
    );

    // Date interval arithmetic in loadTmRankSnapshotsHistory filters out-of-window rows
    await shim.query(
      `INSERT INTO tm_rank_snapshots (snapshot_date, tm, state, rank, total_sale_qty, daily_target, efficiency_pct, mtd_pct, digital_pct, streak_days)
       VALUES ('2026-10-01', 'Elango R', 'TN', 1, 1500, 1400, 107, 100, 60, 1),
              ('2026-12-01', 'Elango R', 'TN', 1, 2000, 1800, 111, 105, 65, 2)`,
      [],
      'bot_loader',
    );
    const snapHistory = await gamMod.loadTmRankSnapshotsHistory('2026-12-01', 30, {
      query: async (sql: string, params: any[] = []) => shim.query(sql, params, 'bot_reader').rows,
    });
    assert.deepEqual(
      snapHistory.map((p: any) => p.date),
      ['2026-12-01'],
    );

    // Malformed DDL throws 42601
    assert.throws(
      () => shim.query('CREATE TABLE broken ( @@@ INVALID )', [], 'admin'),
      (err: any) => err instanceof PgShimError && err.code === '42601',
    );

    // bot_loader DELETE disallowed on 03/04 tables, allowed on sale_tracker
    for (const tbl of ['action_ledger', 'station_field_notes', 'whatsapp_inbound_log', 'tm_rank_snapshots', 'station_contact_mapping']) {
      assert.throws(
        () => shim.query(`DELETE FROM ${tbl}`, [], 'bot_loader'),
        (err: any) => err instanceof PgShimError && err.code === '42501',
      );
    }
    shim.query(
      `INSERT INTO sale_tracker (erp_code, sale_date, sale_qty) VALUES ('DODO4', '2026-12-01', 1000)`,
      [],
      'bot_loader',
    );
    const delTracker = shim.query(`DELETE FROM sale_tracker WHERE sale_date = '2026-12-01'`, [], 'bot_loader');
    assert.equal(delTracker.rowCount, 1);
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

  it('serverHarness: boots server.ts isolated on ephemeral port, ingests Day-1 sale.xlsx, dispatches WA+Email, and cleans up timers', async () => {
    const beforeResources: string[] = (process as any).getActiveResourcesInfo?.() || [];
    const beforeTimeouts = beforeResources.filter((r) => r === 'Timeout').length;
    const srv = await startServerHarness({ usePgShim: true, nodeEnv: 'production' });
    try {
      const day1Buf = await buildDailySalesWorkbookBuffer('day1');
      const authHdrs = await srv.adminHeaders();
      const ingestRes = await srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: authHdrs,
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

      const telRes = await srv.request('/api/telemetry?refresh=true', { headers: authHdrs });
      assert.equal(telRes.status, 200);
      const tel = telRes.json();
      assert.equal(tel.date, '2026-12-01');
      assert.equal(tel.stations_total, 7);
      assert.ok(tel.states_summary.some((s: any) => s.state === 'TN'));
      assert.ok(!tel.states_summary.some((s: any) => /ELANGO/i.test(s.state)));

      const histRes = await srv.request('/api/station/ dodo4 /history', { headers: authHdrs });
      assert.equal(histRes.status, 200);
      assert.equal(histRes.json().history.length, 1);

      const dispatchRes = await srv.request('/api/alerts/dispatch-now', {
        method: 'POST',
        headers: authHdrs,
        body: { saleDate: '2026-12-01' },
      });
      assert.equal(dispatchRes.status, 200);
      const dispatchJson = dispatchRes.json();
      assert.equal(dispatchJson.whatsapp?.ok, true);
      assert.equal(dispatchJson.email?.ok, true);
      const transports = await srv.getCapturedTransports();
      assert.ok(transports.whatsapp.length >= 1);
      assert.ok(transports.emails.length >= 1);
    } finally {
      await srv.stop();
    }
    const afterResources: string[] = (process as any).getActiveResourcesInfo?.() || [];
    const afterTimeouts = afterResources.filter((r) => r === 'Timeout').length;
    assert.ok(afterTimeouts <= beforeTimeouts, `Expected no leaked Timeout handles (before=${beforeTimeouts}, after=${afterTimeouts})`);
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
