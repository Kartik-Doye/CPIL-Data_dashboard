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
  restoreRuntimeArtifacts,
  snapshotWorkspaceIntegrity,
  verifyWorkspaceIntegrity,
  type WorkspaceIntegritySnapshot,
} from './harness/envGuard.js';
import { createDbAdapter } from './harness/dbAdapter.js';
import { startServerHarness, type ServerHarnessHandle } from './harness/serverHarness.js';
import { buildInboundHandlerInput } from './harness/inboundTestHelper.js';
import {
  buildContactWorkbookBuffer,
  buildDailySalesWorkbookBuffer,
} from './harness/workbookBuilders.js';
import { loadTargetModule, pickExport, requireExport, resolveRepoFile } from './harness/targetLoader.js';
import { buildExecutiveTelemetryFixture, buildStationRecord } from './harness/telemetryFixtures.js';
import { checkVirtualTypeScriptSnippet } from './harness/tsContractChecker.js';
import { installFetchInterceptor } from './harness/mockTransports.js';

import {
  buildAuthorizedPhoneDirectory,
  lookupAuthorizedPhone,
  mergeTmContactsWithMappings,
  normalizeIndianPhone,
  normalizeIndianPhones,
  parseStationContactMappings,
} from '../../src/engine/stationContactMapping.js';
import { VALID_INDIAN_STATES, normalizeStateCode } from '../../src/engine/analyticsViews.js';
import { buildExecutiveEmail } from '../../src/engine/emailReport.js';
import {
  buildExecutiveWhatsAppMessage,
  buildTmGamificationWhatsAppDigest,
  buildTmPersonalizedWhatsAppBrief,
  countMessageWords,
} from '../../src/engine/whatsappBriefing.js';
import { generateExecutiveRecommendations } from '../../src/engine/recommendationAdvisor.js';
import { Navigation } from '../../src/components/Navigation.js';
import { MasterDashboard } from '../../src/components/MasterDashboard.js';
import productConfig from '../../../product-config.json';
import type {
  ActionLedgerItem,
  ActionLedgerSummary,
  StationFieldNote,
} from '../../src/types.js';

let rootSnapshot: WorkspaceIntegritySnapshot;
let sharedServer: ServerHarnessHandle | null = null;

async function getSharedServer(): Promise<ServerHarnessHandle> {
  if (!sharedServer) {
    sharedServer = await startServerHarness({ usePgShim: true, nodeEnv: 'production' });
  }
  await sharedServer.dbReset();
  await sharedServer.clearCapturedTransports();
  await sharedServer.setTransportBehavior({});
  return sharedServer;
}

before(() => {
  rootSnapshot = snapshotWorkspaceIntegrity();
});

after(async () => {
  if (sharedServer) {
    await sharedServer.stop();
    sharedServer = null;
  }
  if (rootSnapshot) {
    restoreRuntimeArtifacts(rootSnapshot);
    verifyWorkspaceIntegrity(rootSnapshot);
  }
});

describe('Tier 1 E2E: Primary Feature Coverage (F1-F13, 65 tests)', () => {
  // =========================================================================
  // F1: SQL Migrations & Role Grants
  // =========================================================================
  describe('F1: SQL Migrations & Role Grants', () => {
    it('F1-T1-1: executes 01, 03, 04 SQL migrations in order and re-runs idempotently', async () => {
      const adapter = await createDbAdapter({ forceShim: true });
      try {
        const sql1 = fs.readFileSync(resolveRepoFile('Manual Work/01_create_table.sql'), 'utf-8');
        const sql3 = fs.readFileSync(resolveRepoFile('Manual Work/03_station_contact_mapping.sql'), 'utf-8');
        const sql4 = fs.readFileSync(resolveRepoFile('Manual Work/04_action_ledger_and_bot.sql'), 'utf-8');

        await adapter.executeScript(sql1, 'admin');
        await adapter.executeScript(sql3, 'admin');
        await adapter.executeScript(sql4, 'admin');
        // Second run must succeed idempotently
        await adapter.executeScript(sql3, 'admin');
        await adapter.executeScript(sql4, 'admin');

        const tables = ['action_ledger', 'station_field_notes', 'whatsapp_inbound_log', 'tm_rank_snapshots', 'station_contact_mapping'];
        for (const tbl of tables) {
          const reg = await adapter.queryReader<{ ok: boolean }>(`SELECT to_regclass('public.${tbl}') IS NOT NULL AS ok`);
          assert.equal(reg[0]?.ok, true, `Table ${tbl} must exist after migrations`);
        }
      } finally {
        await adapter.close();
      }
    });

    it('F1-T1-2: bot_loader performs full CRUD lifecycle on action_ledger with JSONB defaults', async () => {
      const adapter = await createDbAdapter({ forceShim: true });
      try {
        await adapter.reset();
        const key = '2026-12-01:Z001:ZERO_SALE';
        await adapter.queryLoader(
          `INSERT INTO action_ledger (
             action_key, recommendation_id, persona, priority, scope_type, target_entity,
             erp_code, state, tm, coordinator, owner, decision_title, action_plan,
             first_flagged_date, last_seen_date, status, daily_impact_rs, daily_impact_litres,
             cumulative_loss_rs, cumulative_loss_litres
           ) VALUES (
             $1, 'REC-1', 'cmd', 'P1 - Immediate', 'Station', 'Pune West Zero ALDS',
             'Z001', 'MH', 'Ravi Salvi', 'Bhavna', 'Ravi Salvi / Bhavna', 'Restart Zero-Sale Station', 'Dispatch tanker',
             '2026-12-01', '2026-12-01', 'OPEN', 77000, 1000, 77000, 1000
           )`,
          [key],
        );

        await adapter.queryLoader(
          `UPDATE action_ledger
           SET ignored_days = 2, last_seen_date = '2026-12-02', cumulative_loss_rs = 154000
           WHERE action_key = $1`,
          [key],
        );

        await adapter.queryLoader(
          `UPDATE action_ledger
           SET status = 'CLOSED', closed_date = '2026-12-03', recovered_rs = 85800, recovered_litres = 1100
           WHERE action_key = $1`,
          [key],
        );

        const rows = await adapter.queryReader<any>('SELECT * FROM action_ledger WHERE action_key = $1', [key]);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].status, 'CLOSED');
        assert.equal(rows[0].ignored_days, 2);
        assert.equal(Number(rows[0].cumulative_loss_rs), 154000);
        assert.equal(Number(rows[0].recovered_litres), 1100);
        assert.deepEqual(rows[0].evidence_ids, []);
        assert.deepEqual(rows[0].metadata, {});
      } finally {
        await adapter.close();
      }
    });

    it('F1-T1-3: bot_loader inserts station_field_notes (1, 2, MY) & whatsapp_inbound_log audit entries', async () => {
      const adapter = await createDbAdapter({ forceShim: true });
      try {
        await adapter.reset();
        for (const cmd of ['1', '2', 'MY'] as const) {
          await adapter.queryLoader(
            `INSERT INTO station_field_notes (
               note_date, erp_code, station_name, tm, sender_phone, sender_role,
               command_type, action_status, reason_text
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            ['2026-12-01', 'DODO4', 'Erode Bypass', 'Elango R', '919876543210', 'TM', cmd, cmd === '1' ? 'Tanker Dispatched' : null, cmd === '2' ? 'Highway delay' : null],
          );
        }

        await adapter.queryLoader(
          `INSERT INTO whatsapp_inbound_log (sender_phone, normalized_phone, authorized, mapped_name, mapped_role, raw_body, command_parsed, erp_code, reply_sent)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          ['919876543210@c.us', '919876543210', true, 'Elango R', 'TM', '1', '1', 'DODO4', 'Dispatched'],
        );
        await adapter.queryLoader(
          `INSERT INTO whatsapp_inbound_log (sender_phone, normalized_phone, authorized, raw_body, command_parsed, error_message)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          ['919999900000@c.us', '919999900000', false, '1', '1', 'Unmapped sender'],
        );

        const notes = await adapter.queryReader('SELECT * FROM station_field_notes ORDER BY id ASC');
        assert.equal(notes.length, 3);
        const logs = await adapter.queryReader('SELECT * FROM whatsapp_inbound_log ORDER BY id ASC');
        assert.equal(logs.length, 2);
        assert.equal(logs[0].authorized, true);
        assert.equal(logs[1].authorized, false);
      } finally {
        await adapter.close();
      }
    });

    it('F1-T1-4: bot_reader SELECT succeeds across all new tables', async () => {
      const adapter = await createDbAdapter({ forceShim: true });
      try {
        for (const table of ['action_ledger', 'station_field_notes', 'whatsapp_inbound_log', 'tm_rank_snapshots', 'station_contact_mapping']) {
          const res = await adapter.queryReader(`SELECT COUNT(*)::int AS cnt FROM ${table}`);
          assert.ok(typeof res[0]?.cnt === 'number');
        }
      } finally {
        await adapter.close();
      }
    });

    it('F1-T1-5: extended station_contact_mapping persists tm_phone, coordinator, coordinator_phone, ss_name, ss_phone', async () => {
      const adapter = await createDbAdapter({ forceShim: true });
      try {
        await adapter.reset();
        await adapter.queryLoader(
          `INSERT INTO station_contact_mapping (
             erp_code, alds_name, state, region, tm, tm_phone, coordinator, coordinator_phone, ss_name, ss_phone, source_file
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT (erp_code) DO UPDATE SET tm_phone = EXCLUDED.tm_phone`,
          ['DODO4', 'Erode Bypass ALDS', 'TN', 'South', 'Elango R', '919876543210', 'Bhavna', '919811122233', 'Karthik', '919765923895', 'Contact.xlsx'],
        );

        const rows = await adapter.queryReader<any>("SELECT * FROM station_contact_mapping WHERE erp_code = 'DODO4'");
        assert.equal(rows.length, 1);
        assert.equal(rows[0].tm_phone, '919876543210');
        assert.equal(rows[0].coordinator, 'Bhavna');
        assert.equal(rows[0].coordinator_phone, '919811122233');
        assert.equal(rows[0].ss_name, 'Karthik');
        assert.equal(rows[0].ss_phone, '919765923895');
      } finally {
        await adapter.close();
      }
    });
  });

  // =========================================================================
  // F2: Extended Contact Mapping
  // =========================================================================
  describe('F2: Extended Contact Mapping', () => {
    it('F2-T1-1: parses Contact.xlsx Row-2 header extracting TM, coordinator, and SS phones', async () => {
      const buf = await buildContactWorkbookBuffer();
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as any);
      const parsed = parseStationContactMappings(wb);
      assert.equal(parsed.mappings.length, 4);
      const z001 = parsed.mappings.find((m) => m.erpCode === 'Z001')!;
      assert.equal(z001.tm, 'Ravi Salvi');
      assert.equal(z001.tmPhone, '919325555560');
      assert.equal(z001.coordinator, 'Bhavna');
      assert.equal(z001.coordinatorPhone, '919811122233');
      assert.equal(z001.ssName, 'Mahesh');
      assert.equal(z001.ssPhone, '919822001122');
    });

    it('F2-T1-2: normalizeIndianPhone normalizes 10-digit, +91, 91-, 0-prefixed, and canonical formats identically', () => {
      const variants = ['9876543210', '+91 98765 43210', '91-9876543210', '09876543210', '919876543210'];
      for (const v of variants) {
        assert.equal(normalizeIndianPhone(v), '919876543210');
      }
    });

    it('F2-T1-3: extracts primary and secondary phones from slash-separated Mobile No. strings', () => {
      const phones = normalizeIndianPhones('9765923895 / 9588439072');
      assert.deepEqual(phones, ['919765923895', '919588439072']);
    });

    it('F2-T1-4: merges Contact.xlsx mappings with runtime tm_whatsapp_contacts into authorized phone directory', async () => {
      const buf = await buildContactWorkbookBuffer([
        { erpCode: 'ST01', stationName: 'Station One', state: 'MH', region: 'West', tm: 'TM Alpha', tmPhone: '9800000001' },
        { erpCode: 'ST02', stationName: 'Station Two', state: 'KA', region: 'South', tm: 'TM Beta' },
      ]);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as any);
      const parsed = parseStationContactMappings(wb);
      const merged = mergeTmContactsWithMappings(parsed.mappings, { 'TM Beta': '9800000002' });
      const dir = buildAuthorizedPhoneDirectory(merged, { 'TM Beta': '9800000002' });

      assert.equal(lookupAuthorizedPhone('9800000001', dir)?.primaryName, 'TM Alpha');
      assert.equal(lookupAuthorizedPhone('9800000002', dir)?.primaryName, 'TM Beta');
    });

    it('F2-T1-5: maps Elango R strictly under state TN', async () => {
      const buf = await buildContactWorkbookBuffer([
        { erpCode: 'DODO4', stationName: 'Erode Bypass', state: 'TN', region: 'South', tm: 'Elango R', tmPhone: '9876543211' },
      ]);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as any);
      const parsed = parseStationContactMappings(wb);
      assert.equal(parsed.mappings[0].state, 'TN');
      assert.equal(parsed.mappings[0].tm, 'Elango R');
      assert.equal(parsed.mappings[0].tmPhone, '919876543211');
    });
  });

  // =========================================================================
  // F3: Shared Domain Types
  // =========================================================================
  describe('F3: Shared Domain Types', () => {
    it('F3-T1-1: R1-R4 domain contracts compile cleanly against types.ts', () => {
      const res = checkVirtualTypeScriptSnippet(`
        import type {
          ActionLedgerItem,
          ActionLedgerSummary,
          NetContributionSummary,
          CashRiskSummary,
          MorningStoryCard,
          StationFieldNote,
          TmGamificationData,
          IngestionVerdict,
        } from './Analytical Dashboard/src/types';

        export const item: ActionLedgerItem = {
          action_key: '2026-12-01:Z001',
          priority: 'P1 - Immediate',
          target_entity: 'Z001',
          owner: 'Elango R',
          decision_title: 'Restart',
          first_flagged_date: '2026-12-01',
          last_seen_date: '2026-12-01',
          status: 'OPEN',
          ignored_days: 1,
          daily_impact_rs: 50000,
          daily_impact_litres: 650,
          cumulative_loss_rs: 50000,
          cumulative_loss_litres: 650,
          recovered_rs: 0,
          recovered_litres: 0,
        };
        export const summary: ActionLedgerSummary = {
          asOfDate: '2026-12-01',
          closedCount: 0,
          closedRecoveredLitres: 0,
          closedRecoveredRs: 0,
          ignoredCount: 1,
          day2PlusIgnoredCount: 0,
          dailyBledRs: 50000,
          cumulativeLossRs: 50000,
          items: [item],
        };
      `);
      assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    });

    it('F3-T1-2: ExecutiveTelemetry accepts both legacy and upgraded R1-R4 fields', () => {
      const res = checkVirtualTypeScriptSnippet(`
        import type { ExecutiveTelemetry } from './Analytical Dashboard/src/types';
        export function accept(t: ExecutiveTelemetry) {
          return {
            date: t.date,
            ledger: t.action_ledger,
            nc: t.net_contribution,
            cr: t.cash_risk,
            stories: t.morning_stories,
            gamification: t.tm_gamification,
          };
        }
      `);
      assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    });

    it('F3-T1-3: MorningStoryCategory enforces exact 5 story categories', () => {
      const res = checkVirtualTypeScriptSnippet(`
        import type { MorningStoryCategory } from './Analytical Dashboard/src/types';
        export const cats: MorningStoryCategory[] = [
          'record_breaker',
          'biggest_crash',
          'rank_climber',
          'cash_red_flag',
          'dry_out_countdown',
        ];
      `);
      assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    });

    it('F3-T1-4: MissingDataFlag enforces explicit field, scope, reason, and impact', () => {
      const res = checkVirtualTypeScriptSnippet(`
        import type { MissingDataFlag, NetContributionSummary } from './Analytical Dashboard/src/types';
        const flag: MissingDataFlag = {
          field: 'purchase_cost',
          scope: 'network',
          reason: 'Absent in sale_tracker',
          impact: 'Using operating model proxy margin',
        };
        export const nc: Pick<NetContributionSummary, 'missing_data_flags'> = {
          missing_data_flags: [flag],
        };
      `);
      assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    });

    it('F3-T1-5: IngestionVerdict contract matches POST /api/sales/ingest payload', () => {
      const res = checkVirtualTypeScriptSnippet(`
        import type { IngestionVerdict } from './Analytical Dashboard/src/types';
        export const verdict: IngestionVerdict = {
          saleDate: '2026-12-02',
          elapsedMs: 120,
          insertedRows: 7,
          totalLitres: 12600,
          day1ZeroSaleStations: [],
          schemeJumps: [],
          tmMtdMilestones: [],
          alerts: [],
        };
      `);
      assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    });
  });

  // =========================================================================
  // F4: P1 Action Memory & Accountability Ledger Engine (M2)
  // =========================================================================
  describe('F4: P1 Action Memory & Accountability Ledger Engine', () => {
    it('F4-T1-1: persists Day-1 P1 recommendations as OPEN with ignored_days = 1 and owner', async () => {
      const mod = await loadTargetModule('actionLedger');
      const reconcile = pickExport<Function>(mod, ['reconcileActionLedger'], 'actionLedger');
      const out = await reconcile({
        saleDate: '2026-12-01',
        p1Recommendations: [
          {
            id: 'REC-Z001',
            persona: 'cmd',
            priority: 'P1 - Immediate',
            scope_type: 'Station',
            target_entity: 'Pune West Zero ALDS',
            erp_code: 'Z001',
            state: 'MH',
            tm: 'Ravi Salvi',
            coordinator: 'Bhavna',
            owner: 'Ravi Salvi / Bhavna',
            decision_title: 'Restart Zero-Sale Station Z001',
            action_plan: 'Dispatch tanker immediately',
            what_happens_if_ignored: { expected_litres: -1200, expected_revenue_rs: -93600 },
            evidence_ids: ['EV-1'],
          },
        ],
        stationRows: [buildStationRecord({ erp_code: 'Z001', sale_qty: 0, closing_dip_in_ltr: 120, prior_active_burn_lpd: 1200 })],
        tmRows: [],
        previousLedgerEntries: [],
      });
      assert.equal(out.entries.length, 1);
      assert.equal(out.entries[0].status, 'OPEN');
      assert.equal(out.entries[0].ignored_days, 1);
      assert.ok(out.entries[0].owner.includes('Ravi Salvi'));
    });

    it('F4-T1-2: increments ignored_days (1 -> 2 -> 3) and cumulative loss across sequential uploads', async () => {
      const mod = await loadTargetModule('actionLedger');
      const reconcile = pickExport<Function>(mod, ['reconcileActionLedger'], 'actionLedger');
      const p1 = [{
        id: 'REC-Z001',
        persona: 'cmd',
        priority: 'P1 - Immediate',
        scope_type: 'Station',
        target_entity: 'Pune West Zero ALDS',
        erp_code: 'Z001',
        state: 'MH',
        tm: 'Ravi Salvi',
        coordinator: 'Bhavna',
        owner: 'Ravi Salvi / Bhavna',
        decision_title: 'Restart Zero-Sale Station Z001',
        action_plan: 'Dispatch tanker',
        what_happens_if_ignored: { expected_litres: -1000, expected_revenue_rs: -78000 },
      }];
      const zeroStation = [buildStationRecord({ erp_code: 'Z001', sale_qty: 0, closing_dip_in_ltr: 100, prior_active_burn_lpd: 1000 })];

      const d1 = await reconcile({ saleDate: '2026-12-01', p1Recommendations: p1, stationRows: zeroStation, tmRows: [], previousLedgerEntries: [] });
      const d2 = await reconcile({ saleDate: '2026-12-02', p1Recommendations: p1, stationRows: zeroStation, tmRows: [], previousLedgerEntries: d1.entries });
      const d3 = await reconcile({ saleDate: '2026-12-03', p1Recommendations: p1, stationRows: zeroStation, tmRows: [], previousLedgerEntries: d2.entries });

      assert.equal(d3.entries[0].ignored_days, 3);
      assert.ok(d3.entries[0].cumulative_loss_rs > d1.entries[0].daily_impact_rs);
      assert.match(String(d3.entries[0].counter_label || ''), /3\s*days?/i);
    });

    it('F4-T1-3: marks resolved station as CLOSED with recovered_litres > 0 and recovered_rs > 0', async () => {
      const mod = await loadTargetModule('actionLedger');
      const reconcile = pickExport<Function>(mod, ['reconcileActionLedger'], 'actionLedger');
      const d1 = await reconcile({
        saleDate: '2026-12-01',
        p1Recommendations: [{
          id: 'REC-Z001',
          priority: 'P1 - Immediate',
          scope_type: 'Station',
          target_entity: 'Pune West Zero ALDS',
          erp_code: 'Z001',
          tm: 'Ravi Salvi',
          coordinator: 'Bhavna',
          owner: 'Ravi Salvi / Bhavna',
          decision_title: 'Restart Zero-Sale Station Z001',
          what_happens_if_ignored: { expected_litres: -1000, expected_revenue_rs: -78000 },
        }],
        stationRows: [buildStationRecord({ erp_code: 'Z001', sale_qty: 0, closing_dip_in_ltr: 100, prior_active_burn_lpd: 1000 })],
        tmRows: [],
        previousLedgerEntries: [],
      });

      const d2 = await reconcile({
        saleDate: '2026-12-02',
        p1Recommendations: [],
        stationRows: [buildStationRecord({ erp_code: 'Z001', sale_qty: 1100, collection: 85800, closing_dip_in_ltr: 6500 })],
        tmRows: [],
        previousLedgerEntries: d1.entries,
      });

      assert.equal(d2.entries[0].status, 'CLOSED');
      assert.ok(d2.entries[0].recovered_litres > 0);
      assert.ok(d2.entries[0].recovered_rs > 0);
      assert.ok(d2.bannerSummary.closedCount >= 1);
    });

    it('F4-T1-4: aggregates mixed Closed and Ignored items accurately in bannerSummary', async () => {
      const mod = await loadTargetModule('actionLedger');
      const reconcile = pickExport<Function>(mod, ['reconcileActionLedger'], 'actionLedger');
      const prev: ActionLedgerItem[] = [
        {
          action_key: '2026-12-01:Z001:ZERO_SALE',
          priority: 'P1 - Immediate',
          target_entity: 'Z001',
          erp_code: 'Z001',
          tm: 'Ravi Salvi',
          owner: 'Ravi Salvi',
          decision_title: 'Restart Z001',
          first_flagged_date: '2026-12-01',
          last_seen_date: '2026-12-01',
          status: 'OPEN',
          ignored_days: 1,
          daily_impact_rs: 80000,
          daily_impact_litres: 1000,
          cumulative_loss_rs: 80000,
          cumulative_loss_litres: 1000,
          recovered_rs: 0,
          recovered_litres: 0,
        },
        {
          action_key: '2026-12-01:LOW1:STOCKOUT',
          priority: 'P1 - Immediate',
          target_entity: 'LOW1',
          erp_code: 'LOW1',
          tm: 'Suresh Nair',
          owner: 'Suresh Nair',
          decision_title: 'Refill LOW1',
          first_flagged_date: '2026-12-01',
          last_seen_date: '2026-12-01',
          status: 'OPEN',
          ignored_days: 1,
          daily_impact_rs: 50000,
          daily_impact_litres: 650,
          cumulative_loss_rs: 50000,
          cumulative_loss_litres: 650,
          recovered_rs: 0,
          recovered_litres: 0,
        },
      ];
      const out = await reconcile({
        saleDate: '2026-12-02',
        p1Recommendations: [{
          id: 'REC-NEW',
          priority: 'P1 - Immediate',
          scope_type: 'Station',
          target_entity: 'DODO4',
          erp_code: 'DODO4',
          tm: 'Elango R',
          owner: 'Elango R',
          decision_title: 'Fix scheme jump',
          what_happens_if_ignored: { expected_litres: -200, expected_revenue_rs: -15600 },
        }],
        stationRows: [
          buildStationRecord({ erp_code: 'Z001', sale_qty: 0, closing_dip_in_ltr: 100 }),
          buildStationRecord({ erp_code: 'LOW1', sale_qty: 1350, closing_dip_in_ltr: 6500, days_left: 4.5 }),
          buildStationRecord({ erp_code: 'DODO4', sale_qty: 0, closing_dip_in_ltr: 500 }),
        ],
        tmRows: [],
        previousLedgerEntries: prev,
      });
      assert.equal(out.bannerSummary.closedCount, 1);
      assert.equal(out.bannerSummary.ignoredCount, 2);
      assert.equal(out.bannerSummary.day2PlusIgnoredCount, 1);
      assert.ok(out.bannerSummary.dailyBledRs > 0);
    });

    it('F4-T1-5: resolves owner deterministically for TM+Coordinator, No TM, and Network scopes', async () => {
      const mod = await loadTargetModule('actionLedger');
      const reconcile = pickExport<Function>(mod, ['reconcileActionLedger'], 'actionLedger');
      const out = await reconcile({
        saleDate: '2026-12-01',
        p1Recommendations: [
          { id: 'R1', priority: 'P1 - Immediate', scope_type: 'Station', target_entity: 'S1', erp_code: 'S1', tm: 'Elango R', coordinator: 'Bhavna', decision_title: 'T1' },
          { id: 'R2', priority: 'P1 - Immediate', scope_type: 'Station', target_entity: 'S2', erp_code: 'S2', tm: 'No TM', coordinator: 'Bhavna', decision_title: 'T2' },
          { id: 'R3', priority: 'P1 - Immediate', scope_type: 'Network', target_entity: 'Network', decision_title: 'T3' },
        ],
        stationRows: [
          buildStationRecord({ erp_code: 'S1', sale_qty: 0, tm: 'Elango R', coordinator: 'Bhavna' }),
          buildStationRecord({ erp_code: 'S2', sale_qty: 0, tm: 'No TM', coordinator: 'Bhavna' }),
        ],
        tmRows: [],
        previousLedgerEntries: [],
      });
      for (const e of out.entries) {
        assert.ok(e.owner && e.owner !== 'undefined', `Owner must be deterministic: ${e.owner}`);
      }
      assert.ok(out.entries[0].owner.includes('Elango R'));
      assert.ok(out.entries[1].owner.includes('Bhavna'));
    });
  });

  // =========================================================================
  // F5: Accountability Ledger Top Banner UI (M2)
  // =========================================================================
  describe('F5: Accountability Ledger Top Banner UI', () => {
    it('F5-T1-1: renders Closed recovery and Ignored bled metrics with named owners', async () => {
      const mod = await loadTargetModule('AccountabilityBanner');
      const Banner = requireExport<React.ComponentType<any>>(mod, 'AccountabilityBanner', 'AccountabilityBanner');
      const summary: ActionLedgerSummary = {
        asOfDate: '2026-12-02',
        closedCount: 1,
        closedRecoveredLitres: 1350,
        closedRecoveredRs: 105300,
        ignoredCount: 1,
        day2PlusIgnoredCount: 1,
        dailyBledRs: 80000,
        cumulativeLossRs: 240000,
        items: [
          {
            action_key: 'k1',
            priority: 'P1 - Immediate',
            target_entity: 'Pune West Zero ALDS',
            erp_code: 'Z001',
            tm: 'Elango R',
            coordinator: 'Bhavna',
            owner: 'Elango R / Bhavna',
            decision_title: 'Restart Z001',
            first_flagged_date: '2026-11-30',
            last_seen_date: '2026-12-02',
            status: 'OPEN',
            ignored_days: 3,
            daily_impact_rs: 80000,
            daily_impact_litres: 1000,
            cumulative_loss_rs: 240000,
            cumulative_loss_litres: 3000,
            recovered_rs: 0,
            recovered_litres: 0,
            counter_label: 'Ignored for 3 days — ₹2.40 L lost since 30 Nov',
          },
        ],
      };
      const html = renderToStaticMarkup(React.createElement(Banner, { summary }));
      assert.match(html, /Closed/i);
      assert.match(html, /Ignored/i);
      assert.match(html, /Elango R/);
      assert.match(html, /1,350|1350/);
    });

    it('F5-T1-2: displays Day-2+ ignored counter label and cumulative ₹ loss', async () => {
      const mod = await loadTargetModule('AccountabilityBanner');
      const Banner = requireExport<React.ComponentType<any>>(mod, 'AccountabilityBanner', 'AccountabilityBanner');
      const summary: ActionLedgerSummary = {
        asOfDate: '2026-12-03',
        closedCount: 0,
        closedRecoveredLitres: 0,
        closedRecoveredRs: 0,
        ignoredCount: 1,
        day2PlusIgnoredCount: 1,
        dailyBledRs: 80000,
        cumulativeLossRs: 240000,
        items: [{
          action_key: 'k1',
          priority: 'P1 - Immediate',
          target_entity: 'Z001',
          owner: 'Elango R',
          decision_title: 'Restart Z001',
          first_flagged_date: '2026-12-01',
          last_seen_date: '2026-12-03',
          status: 'OPEN',
          ignored_days: 3,
          daily_impact_rs: 80000,
          daily_impact_litres: 1000,
          cumulative_loss_rs: 240000,
          cumulative_loss_litres: 3000,
          recovered_rs: 0,
          recovered_litres: 0,
          counter_label: 'Ignored for 3 days — ₹2.4L lost since Monday',
        }],
      };
      const html = renderToStaticMarkup(React.createElement(Banner, { summary }));
      assert.match(html, /Day-2\+|Day 2\+/i);
      assert.match(html, /2\.4L|2,40,000/);
      assert.match(html, /Elango R/);
    });

    it('F5-T1-3: renders per-item breakdown for ignored items without crashing', async () => {
      const mod = await loadTargetModule('AccountabilityBanner');
      const Banner = requireExport<React.ComponentType<any>>(mod, 'AccountabilityBanner', 'AccountabilityBanner');
      const summary: ActionLedgerSummary = {
        asOfDate: '2026-12-02',
        closedCount: 0,
        closedRecoveredLitres: 0,
        closedRecoveredRs: 0,
        ignoredCount: 2,
        day2PlusIgnoredCount: 1,
        dailyBledRs: 120000,
        cumulativeLossRs: 180000,
        items: [
          {
            action_key: 'k1', priority: 'P1 - Immediate', target_entity: 'Z001', owner: 'Ravi Salvi',
            decision_title: 'Fix Z001', first_flagged_date: '2026-12-01', last_seen_date: '2026-12-02',
            status: 'OPEN', ignored_days: 2, daily_impact_rs: 80000, daily_impact_litres: 1000,
            cumulative_loss_rs: 160000, cumulative_loss_litres: 2000, recovered_rs: 0, recovered_litres: 0,
          },
          {
            action_key: 'k2', priority: 'P1 - Immediate', target_entity: 'LOW1', owner: 'Suresh Nair',
            decision_title: 'Refill LOW1', first_flagged_date: '2026-12-02', last_seen_date: '2026-12-02',
            status: 'OPEN', ignored_days: 1, daily_impact_rs: 40000, daily_impact_litres: 500,
            cumulative_loss_rs: 40000, cumulative_loss_litres: 500, recovered_rs: 0, recovered_litres: 0,
          },
        ],
      };
      const html = renderToStaticMarkup(React.createElement(Banner, { summary }));
      assert.match(html, /Ravi Salvi/);
      assert.match(html, /Suresh Nair/);
    });

    it('F5-T1-4: renders positive recovery summary when all P1 items are Closed', async () => {
      const mod = await loadTargetModule('AccountabilityBanner');
      const Banner = requireExport<React.ComponentType<any>>(mod, 'AccountabilityBanner', 'AccountabilityBanner');
      const summary: ActionLedgerSummary = {
        asOfDate: '2026-12-03',
        closedCount: 3,
        closedRecoveredLitres: 3200,
        closedRecoveredRs: 250000,
        ignoredCount: 0,
        day2PlusIgnoredCount: 0,
        dailyBledRs: 0,
        cumulativeLossRs: 0,
        items: [],
      };
      const html = renderToStaticMarkup(React.createElement(Banner, { summary }));
      assert.match(html, /3/);
      assert.match(html, /Closed/i);
    });

    it('F5-T1-5: formats large INR values cleanly in Indian Lakhs/Crores in compact and default modes', async () => {
      const mod = await loadTargetModule('AccountabilityBanner');
      const Banner = requireExport<React.ComponentType<any>>(mod, 'AccountabilityBanner', 'AccountabilityBanner');
      const summary: ActionLedgerSummary = {
        asOfDate: '2026-12-03',
        closedCount: 1,
        closedRecoveredLitres: 5000,
        closedRecoveredRs: 390000,
        ignoredCount: 1,
        day2PlusIgnoredCount: 1,
        dailyBledRs: 150000,
        cumulativeLossRs: 12500000,
        items: [],
      };
      const htmlDefault = renderToStaticMarkup(React.createElement(Banner, { summary, isCompact: false }));
      const htmlCompact = renderToStaticMarkup(React.createElement(Banner, { summary, isCompact: true }));
      assert.match(htmlDefault, /₹/);
      assert.match(htmlCompact, /₹/);
    });
  });

  // =========================================================================
  // F6: Net Contribution ₹ & Cash-in-Hand Risk Engine (M2)
  // =========================================================================
  describe('F6: Net Contribution ₹ & Cash-in-Hand Risk Engine', () => {
    it('F6-T1-1: computes Net Contribution ₹ from operatingModelMarginsPerLitre minus scheme/diff/free_sale_rupees', async () => {
      const mod = await loadTargetModule('unitEconomics');
      const compute = pickExport<Function>(mod, ['computeNetContributionAndCashRisk'], 'unitEconomics');
      const stations = [
        buildStationRecord({
          erp_code: 'C1',
          type: 'COCO',
          sale_qty: 1000,
          scheme: 500,
          diff: 100,
          free_sale_rupees: 200,
          scheme_as_per_ho: 500,
        }),
      ];
      const out = compute(stations, [], productConfig);
      const expectedGross = 1000 * productConfig.analytics.operatingModelMarginsPerLitre.COCO;
      const expectedNet = expectedGross - (500 + 100 + 200);
      assert.ok(Math.abs(out.netContribution.netContributionRs - expectedNet) < 0.01);
    });

    it('F6-T1-2: reconciles per-station Net Contribution sum with network total', async () => {
      const mod = await loadTargetModule('unitEconomics');
      const compute = pickExport<Function>(mod, ['computeNetContributionAndCashRisk'], 'unitEconomics');
      const stations = [
        buildStationRecord({ erp_code: 'C1', type: 'COCO', sale_qty: 1000, scheme: 100, scheme_as_per_ho: 100 }),
        buildStationRecord({ erp_code: 'L1', type: 'LOCO', sale_qty: 2000, scheme: 300, scheme_as_per_ho: 300 }),
        buildStationRecord({ erp_code: 'D1', type: 'DODO', sale_qty: 1500, scheme: 0, scheme_as_per_ho: 0 }),
      ];
      const out = compute(stations, [], productConfig);
      const byErp = new Map<string, any>();
      for (const item of [...(out.netContribution.topPositiveStations || []), ...(out.netContribution.topMarginDragStations || [])]) {
        byErp.set(item.erp_code, item);
      }
      assert.equal(byErp.size, 3);
      const sumPerStation = [...byErp.values()].reduce((sum, item) => sum + Number(item.net_contribution_rs), 0);
      assert.ok(
        Math.abs(sumPerStation - out.netContribution.netContributionRs) < 0.01,
        `Expected per-station sum ${sumPerStation} to reconcile with network total ${out.netContribution.netContributionRs}`,
      );
    });

    it('F6-T1-3: detects Cash-in-Hand Risk when station shifts +45 pts from digital to 90% cash', async () => {
      const mod = await loadTargetModule('unitEconomics');
      const compute = pickExport<Function>(mod, ['computeNetContributionAndCashRisk'], 'unitEconomics');
      const stations = [
        buildStationRecord({
          erp_code: 'CASH1',
          alds_name: 'Hyderabad East ALDS',
          sale_qty: 1500,
          collection: 100000,
          net_total_collection: 100000,
          paytm: 10000,
          net_cash_collection: 90000,
          prior_7d_digital_pct: 55,
          cash_pct: 90,
          digital_pct: 10,
          cash_spike_pct: 45,
        }),
      ];
      const out = compute(stations, [], productConfig);
      assert.ok(out.cashRisk.highRiskStationCount >= 1);
      const flagged = out.cashRisk.flaggedStations.find((s: any) => s.erp_code === 'CASH1');
      assert.ok(flagged);
      assert.equal(flagged.net_cash_collection, 90000);
      assert.ok(flagged.cash_spike_pct >= 40);
    });

    it('F6-T1-4: detects collection discrepancy when collection_check != 0 or collection != net_total_collection', async () => {
      const mod = await loadTargetModule('unitEconomics');
      const compute = pickExport<Function>(mod, ['computeNetContributionAndCashRisk'], 'unitEconomics');
      const stations = [
        buildStationRecord({
          erp_code: 'MIS1',
          sale_qty: 1000,
          collection: 78000,
          net_total_collection: 74000,
          collection_check: 4000,
          paytm: 37000,
          net_cash_collection: 37000,
        }),
      ];
      const out = compute(stations, [], productConfig);
      assert.ok(out.cashRisk.collectionMismatchCount >= 1);
    });

    it('F6-T1-5: explicitly flags purchase_cost absence in sale_tracker even on clean dataset', async () => {
      const mod = await loadTargetModule('unitEconomics');
      const compute = pickExport<Function>(mod, ['computeNetContributionAndCashRisk'], 'unitEconomics');
      const stations = [
        buildStationRecord({
          erp_code: 'OK1',
          sale_qty: 1200,
          collection: 93600,
          net_total_collection: 93600,
          paytm: 50000,
          net_cash_collection: 43600,
          scheme: 100,
          scheme_as_per_ho: 100,
          new_rate: 78,
        }),
      ];
      const out = compute(stations, [], productConfig);
      assert.equal(out.netContribution.purchaseCostAvailable, false);
      assert.ok(
        out.netContribution.missing_data_flags.some((f: any) => /purchase_cost/i.test(f.field)),
      );
    });
  });

  // =========================================================================
  // F7: 60-Second Morning Stories Engine & Swipeable UI (M2)
  // =========================================================================
  describe('F7: 60-Second Morning Stories Engine & Swipeable UI', () => {
    it('F7-T1-1: returns 5 ordered MorningStoryCard items backed by deterministic telemetry', async () => {
      const mod = await loadTargetModule('morningStories');
      const build = pickExport<Function>(mod, ['buildMorningStories'], 'morningStories');
      const tel = buildExecutiveTelemetryFixture();
      const cards = build(tel, { netContribution: tel.net_contribution, cashRisk: tel.cash_risk });
      assert.equal(cards.length, 5);
      assert.deepEqual(
        cards.map((c: any) => c.category),
        ['record_breaker', 'biggest_crash', 'rank_climber', 'cash_red_flag', 'dry_out_countdown'],
      );
    });

    it('F7-T1-2: selects REC1 (4800 L) for record_breaker and CRASH1 (-65%) for biggest_crash', async () => {
      const mod = await loadTargetModule('morningStories');
      const build = pickExport<Function>(mod, ['buildMorningStories'], 'morningStories');
      const tel = buildExecutiveTelemetryFixture({
        date: '2026-12-02',
        stations: [
          buildStationRecord({ erp_code: 'REC1', alds_name: 'Coimbatore Prime ALDS', state: 'TN', tm: 'Elango R', sale_qty: 4800, prev_day_sale_qty: 2400, dod_delta_qty: 2400, dod_delta_pct: 100 }),
          buildStationRecord({ erp_code: 'CRASH1', alds_name: 'Hubli South ALDS', state: 'KA', tm: 'Suresh Nair', sale_qty: 700, prev_day_sale_qty: 2000, dod_delta_qty: -1300, dod_delta_pct: -65 }),
        ],
      });
      const cards = build(tel);
      assert.equal(cards[0].erp_code, 'REC1');
      assert.match(`${cards[0].headline} ${cards[0].metricValue} ${cards[0].subtext}`, /4,800|4800/);
      assert.equal(cards[1].erp_code, 'CRASH1');
      assert.match(`${cards[1].headline} ${cards[1].metricValue} ${cards[1].subtext}`, /65/);
      assert.match(`${cards[1].headline} ${cards[1].metricValue} ${cards[1].subtext}`, /1,300|1300/);
    });

    it('F7-T1-3: populates rank_climber, cash_red_flag, and dry_out_countdown accurately', async () => {
      const mod = await loadTargetModule('morningStories');
      const econMod = await loadTargetModule('unitEconomics');
      const build = pickExport<Function>(mod, ['buildMorningStories'], 'morningStories');
      const computeEcon = pickExport<Function>(econMod, ['computeNetContributionAndCashRisk'], 'unitEconomics');
      const tel = buildExecutiveTelemetryFixture({
        stations: [
          buildStationRecord({ erp_code: 'CASH1', alds_name: 'Hyderabad East ALDS', paytm: 10000, net_cash_collection: 90000, net_total_collection: 100000, prior_7d_digital_pct: 55, cash_pct: 90, cash_spike_pct: 45 }),
          buildStationRecord({ erp_code: 'LOW1', alds_name: 'Mysore Ring ALDS', closing_dip_in_ltr: 800, days_left: 0.7, smart_days_left: 0.7 }),
        ],
        tmSummary: [
          { tm: 'Elango R', coordinator: 'Bhavna', primary_state: 'TN', stations: 1, total_sale_qty: 4800, total_collection: 374400, avg_daily_sale: 4800, zero_sale_count: 0, efficiency_pct: 130, rank: 1, rank_delta: 3, rank_delta_label: '▲3' },
        ],
      });
      const econ = computeEcon(tel.all_stations, [], productConfig);
      const cards = build(tel, econ);
      assert.ok(cards[2].entityName.includes('Elango R'));
      assert.equal(cards[3].erp_code, 'CASH1');
      assert.equal(cards[4].erp_code, 'LOW1');
    });

    it('F7-T1-4: MorningStoriesCarousel renders all 5 cards in swipeable SSR markup', async () => {
      const storiesMod = await loadTargetModule('morningStories');
      const uiMod = await loadTargetModule('MorningStoriesCarousel');
      const build = pickExport<Function>(storiesMod, ['buildMorningStories'], 'morningStories');
      const Carousel = requireExport<React.ComponentType<any>>(uiMod, 'MorningStoriesCarousel', 'MorningStoriesCarousel');
      const cards = build(buildExecutiveTelemetryFixture());
      const html = renderToStaticMarkup(React.createElement(Carousel, { stories: cards }));
      assert.match(html, /What Moved Today|Morning Stories/i);
      for (const c of cards) {
        assert.ok(html.includes(c.title) || html.includes(c.headline), `Missing card ${c.category} in carousel HTML`);
      }
    });

    it('F7-T1-5: preserves all 19 Navigation tabs and MasterDashboard KPI rendering', () => {
      const navHtml = renderToStaticMarkup(
        React.createElement(Navigation, { activeTab: 'master', onChangeTab: () => {} }),
      );
      assert.equal((navHtml.match(/<button\b/g) || []).length, 19);
      const tel = buildExecutiveTelemetryFixture();
      const dashHtml = renderToStaticMarkup(
        React.createElement(MasterDashboard, {
          data: tel,
          filteredStations: tel.all_stations,
          onNavigateToTab: () => {},
        }),
      );
      assert.match(dashHtml, /Daily Sales Volume/);
    });
  });

  // =========================================================================
  // F8: Two-Way WhatsApp Inbound Reply Bot Engine (M3)
  // =========================================================================
  describe('F8: Two-Way WhatsApp Inbound Reply Bot Engine', () => {
    it('F8-T1-1: command "1" from mapped TM marks Tanker Dispatched with timestamp & TM name', async () => {
      const mod = await loadTargetModule('whatsappInbound');
      const handle = pickExport<Function>(mod, ['handleInboundWhatsAppMessage'], 'whatsappInbound');
      const adapter = await createDbAdapter({ forceShim: true });
      try {
        const res = await handle(buildInboundHandlerInput({
          fromPhone: '919876543210@c.us',
          body: '1',
          now: new Date('2026-12-01T08:00:00Z'),
          telemetry: buildExecutiveTelemetryFixture(),
          mappings: [{ erpCode: 'DODO4', stationName: 'Erode Bypass', state: 'TN', region: 'South', tm: 'Elango R', tmPhone: '919876543210' }],
          db: adapter,
        }));
        assert.equal(res.authorized, true);
        assert.equal(res.commandType, '1');
        assert.equal(res.mutatedDb, true);
        assert.match(res.replySent || '', /Tanker Dispatched|Dispatched/i);
        const notes = await adapter.queryReader<any>('SELECT * FROM station_field_notes');
        assert.equal(notes.length, 1);
        assert.equal(notes[0].action_status, 'Tanker Dispatched');
        assert.equal(notes[0].tm, 'Elango R');
      } finally {
        await adapter.close();
      }
    });

    it('F8-T1-2: command "1 JODO9" from mapped coordinator targets JODO9 with COORDINATOR role', async () => {
      const mod = await loadTargetModule('whatsappInbound');
      const handle = pickExport<Function>(mod, ['handleInboundWhatsAppMessage'], 'whatsappInbound');
      const adapter = await createDbAdapter({ forceShim: true });
      try {
        const res = await handle(buildInboundHandlerInput({
          fromPhone: '919811122233@c.us',
          body: '1 JODO9',
          now: new Date('2026-12-01T08:05:00Z'),
          telemetry: buildExecutiveTelemetryFixture({
            stations: [buildStationRecord({ erp_code: 'JODO9', coordinator: 'Bhavna', tm: 'Ravi Salvi' })],
          }),
          mappings: [{ erpCode: 'JODO9', stationName: 'Solapur Bypass', state: 'MH', region: 'West', tm: 'Ravi Salvi', coordinator: 'Bhavna', coordinatorPhone: '919811122233' }],
          db: adapter,
        }));
        assert.equal(res.authorized, true);
        assert.equal(res.mappedRole, 'COORDINATOR');
        assert.equal(res.erpCode, 'JODO9');
      } finally {
        await adapter.close();
      }
    });

    it('F8-T1-3: command "2 <reason>" logs field reason into station_field_notes & audit log', async () => {
      const mod = await loadTargetModule('whatsappInbound');
      const handle = pickExport<Function>(mod, ['handleInboundWhatsAppMessage'], 'whatsappInbound');
      const adapter = await createDbAdapter({ forceShim: true });
      try {
        const res = await handle(buildInboundHandlerInput({
          fromPhone: '919876543210@c.us',
          body: '2 Tanker stuck at highway toll',
          now: new Date('2026-12-01T08:10:00Z'),
          telemetry: buildExecutiveTelemetryFixture(),
          mappings: [{ erpCode: 'DODO4', stationName: 'Erode Bypass', state: 'TN', region: 'South', tm: 'Elango R', tmPhone: '919876543210' }],
          db: adapter,
        }));
        assert.equal(res.authorized, true);
        assert.equal(res.commandType, '2');
        const notes = await adapter.queryReader<any>('SELECT * FROM station_field_notes');
        assert.equal(notes[0].command_type, '2');
        assert.equal(notes[0].reason_text, 'Tanker stuck at highway toll');
      } finally {
        await adapter.close();
      }
    });

    it('F8-T1-4: command "MY" (case-insensitive) replies with live rank, MTD %, and litres needed for #1 without DB mutation', async () => {
      const mod = await loadTargetModule('whatsappInbound');
      const handle = pickExport<Function>(mod, ['handleInboundWhatsAppMessage'], 'whatsappInbound');
      const adapter = await createDbAdapter({ forceShim: true });
      try {
        const res = await handle(buildInboundHandlerInput({
          fromPhone: '919845012345@c.us',
          body: 'my',
          now: new Date('2026-12-01T08:15:00Z'),
          telemetry: buildExecutiveTelemetryFixture(),
          mappings: [{ erpCode: 'LOW1', stationName: 'Mysore Ring', state: 'KA', region: 'South', tm: 'Suresh Nair', tmPhone: '919845012345' }],
          db: adapter,
        }));
        assert.equal(res.authorized, true);
        assert.equal(res.commandType, 'MY');
        assert.equal(res.mutatedDb, false);
        assert.match(res.replySent || '', /#2|Rank/i);
        assert.match(res.replySent || '', /MTD/i);
        assert.match(res.replySent || '', /#1/);
      } finally {
        await adapter.close();
      }
    });

    it('F8-T1-5: normalizes +91 / @c.us / hyphenated inbound phone numbers against 10-digit stored contact', async () => {
      const mod = await loadTargetModule('whatsappInbound');
      const handle = pickExport<Function>(mod, ['handleInboundWhatsAppMessage'], 'whatsappInbound');
      const adapter = await createDbAdapter({ forceShim: true });
      try {
        const res = await handle(buildInboundHandlerInput({
          fromPhone: '+91 98765-43210@c.us',
          body: 'MY',
          now: new Date('2026-12-01T08:20:00Z'),
          telemetry: buildExecutiveTelemetryFixture(),
          mappings: [{ erpCode: 'DODO4', stationName: 'Erode Bypass', state: 'TN', region: 'South', tm: 'Elango R', tmPhone: '9876543210' }],
          db: adapter,
        }));
        assert.equal(res.authorized, true);
        assert.equal(res.normalizedPhone, '919876543210');
      } finally {
        await adapter.close();
      }
    });
  });

  // =========================================================================
  // F9: Station 360 Field Reason UI Integration (M3)
  // =========================================================================
  describe('F9: Station 360 Field Reason UI Integration', () => {
    it('F9-T1-1: Station360Drawer renders Tanker Dispatched status, timestamp, and TM name', async () => {
      const mod = await loadTargetModule('Station360Drawer');
      const Drawer = requireExport<React.ComponentType<any>>(mod, 'Station360Drawer', 'Station360Drawer');
      const note: StationFieldNote = {
        note_date: '2026-12-01',
        erp_code: 'DODO4',
        station_name: 'Erode Bypass ALDS',
        tm: 'Elango R',
        sender_phone: '919876543210',
        sender_role: 'TM',
        command_type: '1',
        action_status: 'Tanker Dispatched',
        created_at: '2026-12-01T08:00:00Z',
      };
      const station = buildStationRecord({ erp_code: 'DODO4', tm: 'Elango R', latest_field_notes: [note] });
      const html = renderToStaticMarkup(React.createElement(Drawer, { station, onClose: () => {} }));
      assert.match(html, /Tanker Dispatched/i);
      assert.match(html, /Elango R/);
    });

    it('F9-T1-2: Station360Drawer renders chronological 2 <reason> field notes', async () => {
      const mod = await loadTargetModule('Station360Drawer');
      const Drawer = requireExport<React.ComponentType<any>>(mod, 'Station360Drawer', 'Station360Drawer');
      const notes: StationFieldNote[] = [
        { note_date: '2026-12-01', erp_code: 'DODO4', tm: 'Elango R', sender_phone: '919876543210', sender_role: 'TM', command_type: '2', reason_text: 'Dispenser nozzle calibration', created_at: '2026-12-01T09:00:00Z' },
        { note_date: '2026-12-01', erp_code: 'DODO4', tm: 'Elango R', sender_phone: '919811122233', sender_role: 'COORDINATOR', command_type: '2', reason_text: 'Highway toll backlog', created_at: '2026-12-01T10:00:00Z' },
      ];
      const station = buildStationRecord({ erp_code: 'DODO4', latest_field_notes: notes });
      const html = renderToStaticMarkup(React.createElement(Drawer, { station, onClose: () => {} }));
      assert.match(html, /Dispenser nozzle calibration/);
      assert.match(html, /Highway toll backlog/);
    });

    it('F9-T1-3: displays distinct sender_role attribution for Coordinator vs TM notes', async () => {
      const mod = await loadTargetModule('Station360Drawer');
      const Drawer = requireExport<React.ComponentType<any>>(mod, 'Station360Drawer', 'Station360Drawer');
      const notes: StationFieldNote[] = [
        { note_date: '2026-12-01', erp_code: 'DODO4', tm: 'Elango R', sender_phone: '919811122233', sender_role: 'COORDINATOR', command_type: '2', reason_text: 'Coordinator update', created_at: '2026-12-01T10:00:00Z' },
      ];
      const html = renderToStaticMarkup(
        React.createElement(Drawer, { station: buildStationRecord({ erp_code: 'DODO4', latest_field_notes: notes }), onClose: () => {} }),
      );
      assert.match(html, /COORDINATOR|Coordinator/i);
    });

    it('F9-T1-4: GET /api/station/:erpCode/history returns field_notes matching PostgreSQL rows', async () => {
      // Ensure M3 whatsappInbound module exists before asserting M3 API wiring
      await loadTargetModule('whatsappInbound');
      const srv = await getSharedServer();
      const authHdrs = await srv.adminHeaders();
      const day1Buf = await buildDailySalesWorkbookBuffer('day1');
      await srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: authHdrs,
        body: { fileName: 'day1.xlsx', base64Data: day1Buf.toString('base64') },
      });
      await srv.dbQuery(
        `INSERT INTO station_field_notes (note_date, erp_code, station_name, tm, sender_phone, sender_role, command_type, action_status, reason_text)
         VALUES ('2026-12-01', 'DODO4', 'Erode Bypass ALDS', 'Elango R', '919876543210', 'TM', '2', NULL, 'Power outage at forecourt')`,
      );
      const hist = await srv.request('/api/station/DODO4/history', { headers: authHdrs });
      assert.equal(hist.status, 200);
      const payload = hist.json();
      assert.ok(Array.isArray(payload.field_notes) && payload.field_notes.length === 1);
      assert.equal(payload.field_notes[0].reason_text, 'Power outage at forecourt');
    });

    it('F9-T1-5: SSR renders Station360Drawer containing ERP code, reason text, and dispatch badge', async () => {
      const mod = await loadTargetModule('Station360Drawer');
      const Drawer = requireExport<React.ComponentType<any>>(mod, 'Station360Drawer', 'Station360Drawer');
      const station = buildStationRecord({
        erp_code: 'DODO4',
        latest_field_notes: [{
          note_date: '2026-12-01', erp_code: 'DODO4', tm: 'Elango R', sender_phone: '919876543210',
          sender_role: 'TM', command_type: '1', action_status: 'Tanker Dispatched', reason_text: 'En route', created_at: '2026-12-01T08:00:00Z',
        }],
      });
      const html = renderToStaticMarkup(React.createElement(Drawer, { station, onClose: () => {} }));
      assert.match(html, /DODO4/);
      assert.match(html, /Tanker Dispatched/);
    });
  });

  // =========================================================================
  // F10: Live TM Gamification Engine (M4)
  // =========================================================================
  describe('F10: Live TM Gamification Engine', () => {
    it('F10-T1-1: computes ▲ / ▼ / — rank movement deltas between Day N and Day N-1', async () => {
      const mod = await loadTargetModule('tmGamification');
      const compute = pickExport<Function>(mod, ['computeTmGamification'], 'tmGamification');
      const tel = buildExecutiveTelemetryFixture();
      const out = compute({
        currentTms: [
          { ...tel.tm_summary[0], tm: 'Elango R', efficiency_pct: 120, total_sale_qty: 2500 },
          { ...tel.tm_summary[1], tm: 'Suresh Nair', efficiency_pct: 80, total_sale_qty: 1200 },
        ],
        previousDayTms: [
          { ...tel.tm_summary[1], tm: 'Suresh Nair', efficiency_pct: 110, total_sale_qty: 2000 },
          { ...tel.tm_summary[0], tm: 'Elango R', efficiency_pct: 90, total_sale_qty: 1500 },
        ],
        dailyTmHistory: [],
        asOfDate: '2026-12-02',
      });
      const elango = out.entries.find((e: any) => e.tm === 'Elango R');
      const suresh = out.entries.find((e: any) => e.tm === 'Suresh Nair');
      assert.equal(elango.rankDelta, 1);
      assert.match(elango.rankDeltaLabel, /▲/);
      assert.equal(suresh.rankDelta, -1);
      assert.match(suresh.rankDeltaLabel, /▼/);
    });

    it('F10-T1-2: computes active target streak 🔥 for consecutive >=100% days', async () => {
      const mod = await loadTargetModule('tmGamification');
      const compute = pickExport<Function>(mod, ['computeTmGamification'], 'tmGamification');
      const tel = buildExecutiveTelemetryFixture();
      const out = compute({
        currentTms: [{ ...tel.tm_summary[0], tm: 'Elango R', total_sale_qty: 2160, daily_target: 2000, efficiency_pct: 108 }],
        previousDayTms: [],
        dailyTmHistory: [
          { date: '2026-11-28', tm: 'Elango R', total_sale_qty: 2040, daily_target: 2000, efficiency_pct: 102 },
          { date: '2026-11-29', tm: 'Elango R', total_sale_qty: 2100, daily_target: 2000, efficiency_pct: 105 },
          { date: '2026-11-30', tm: 'Elango R', total_sale_qty: 2020, daily_target: 2000, efficiency_pct: 101 },
          { date: '2026-12-01', tm: 'Elango R', total_sale_qty: 2160, daily_target: 2000, efficiency_pct: 108 },
        ],
        asOfDate: '2026-12-01',
      });
      const elango = out.entries.find((e: any) => e.tm === 'Elango R');
      assert.equal(elango.streakDays, 4);
      assert.match(elango.streakLabel, /🔥/);
    });

    it('F10-T1-3: computes "1 Station Away" Next Rank Gap nudge with exact litres gap', async () => {
      const mod = await loadTargetModule('tmGamification');
      const compute = pickExport<Function>(mod, ['computeTmGamification'], 'tmGamification');
      const tel = buildExecutiveTelemetryFixture();
      const out = compute({
        currentTms: [
          { ...tel.tm_summary[0], tm: 'Elango R', efficiency_pct: 105, total_sale_qty: 2100, daily_target: 2000, stations: 2 },
          { ...tel.tm_summary[1], tm: 'Suresh Nair', efficiency_pct: 95, total_sale_qty: 1900, daily_target: 2000, stations: 2 },
        ],
        previousDayTms: [],
        dailyTmHistory: [],
        asOfDate: '2026-12-02',
      });
      const suresh = out.entries.find((e: any) => e.tm === 'Suresh Nair');
      assert.ok(suresh.nextRankGapLitres > 0);
      assert.match(String(suresh.nextRankGapLabel || ''), /1 Station Away/i);
    });

    it('F10-T1-4: awards TM of the Week, Turnaround TM, and Digital Champion on Monday/Friday', async () => {
      const mod = await loadTargetModule('tmGamification');
      const compute = pickExport<Function>(mod, ['computeTmGamification'], 'tmGamification');
      const tel = buildExecutiveTelemetryFixture();
      // 2026-12-04 is a Friday
      const out = compute({
        currentTms: tel.tm_summary,
        previousDayTms: [
          { ...tel.tm_summary[2], rank: 1 },
          { ...tel.tm_summary[1], rank: 2 },
          { ...tel.tm_summary[0], rank: 3 },
        ],
        dailyTmHistory: [],
        asOfDate: '2026-12-04',
      });
      const awards = out.trophies.map((t: any) => t.award);
      assert.ok(awards.includes('TM of the Week'));
      assert.ok(awards.includes('Turnaround TM'));
      assert.ok(awards.includes('Digital Champion'));
    });

    it('F10-T1-5: enforces Elango R strictly as a TM of TN and never as a state', async () => {
      const mod = await loadTargetModule('tmGamification');
      const compute = pickExport<Function>(mod, ['computeTmGamification'], 'tmGamification');
      assert.equal(normalizeStateCode('ELANGO R'), 'TN');
      assert.equal(VALID_INDIAN_STATES.has('ELANGO R' as any), false);

      const tel = buildExecutiveTelemetryFixture();
      const out = compute({
        currentTms: [{ ...tel.tm_summary[0], tm: 'Elango R', primary_state: 'ELANGO R' }],
        previousDayTms: [],
        dailyTmHistory: [],
        asOfDate: '2026-12-01',
      });
      const elango = out.entries.find((e: any) => e.tm === 'Elango R');
      assert.equal(elango.primaryState, 'TN');
    });
  });

  // =========================================================================
  // F11: Gamification & Field Reasons in Reports & Leaderboard (M4)
  // =========================================================================
  describe('F11: Gamification & Field Reasons in Reports & Leaderboard', () => {
    it('F11-T1-1: TMLeaderboard SSR DOM displays ▲/▼ deltas, 🔥 streak, "1 Station Away", and trophies', async () => {
      await loadTargetModule('tmGamification');
      const lbMod = await loadTargetModule('TMLeaderboard');
      const Leaderboard = requireExport<React.ComponentType<any>>(lbMod, 'TMLeaderboard', 'TMLeaderboard');
      const tel = buildExecutiveTelemetryFixture({
        overrides: {
          tm_gamification: {
            asOfDate: '2026-12-04',
            previousDate: '2026-12-03',
            trophyPeriodLabel: 'Friday Weekly Trophies',
            entries: [
              {
                tm: 'Elango R', primaryState: 'TN', rank: 1, previousRank: 2, rankDelta: 1, rankDeltaLabel: '▲1',
                streakDays: 4, streakLabel: '🔥 4d', nextRankTm: null, nextRankGapLitres: null, nextRankGapStations: null, nextRankGapLabel: null,
                mtdPct: 105, digitalPct: 64, totalSaleQty: 2200, dailyTarget: 2000,
              },
              {
                tm: 'Suresh Nair', primaryState: 'KA', rank: 2, previousRank: 1, rankDelta: -1, rankDeltaLabel: '▼1',
                streakDays: 0, streakLabel: '', nextRankTm: 'Elango R', nextRankGapLitres: 200, nextRankGapStations: 1, nextRankGapLabel: '1 Station Away (200 L)',
                mtdPct: 85, digitalPct: 50, totalSaleQty: 1200, dailyTarget: 1400,
              },
            ],
            trophies: [
              { award: 'TM of the Week', tm: 'Elango R', state: 'TN', metricLabel: 'Target %', metricValue: '110%', summaryLine: 'Elango R (TN) leads at 110%' },
            ],
          },
        },
      });
      const html = renderToStaticMarkup(
        React.createElement(Leaderboard, {
          tms: tel.tm_summary,
          stations: tel.all_stations,
          date: '2026-12-04',
          tmGamification: tel.tm_gamification,
        }),
      );
      assert.match(html, /▲1/);
      assert.match(html, /4d/);
      assert.match(html, /lucide-flame|🔥/);
      assert.match(html, /1 Station Away/);
      assert.match(html, /TM of the Week/);
    });

    it('F11-T1-2: WhatsApp gamification briefing includes deltas, streaks, and trophies when enabled', async () => {
      const mod = await loadTargetModule('tmGamification');
      const formatTrophies = pickExport<Function>(mod, ['formatTmTrophyLines'], 'tmGamification');
      const gam = {
        asOfDate: '2026-12-04',
        previousDate: '2026-12-03',
        trophyPeriodLabel: 'Friday Trophy Awards (2026-12-04)',
        entries: [{
          tm: 'Elango R', primaryState: 'TN', rank: 1, previousRank: 2, rankDelta: 1, rankDeltaLabel: '▲1',
          streakDays: 3, streakLabel: '🔥 3d', nextRankTm: null, nextRankGapLitres: null, nextRankGapStations: null, nextRankGapLabel: null,
          mtdPct: 105, digitalPct: 64, totalSaleQty: 2200, dailyTarget: 2000,
        }],
        trophies: [{ award: 'TM of the Week', tm: 'Elango R', state: 'TN', metricLabel: 'Target', metricValue: '110%', summaryLine: 'TM of the Week: Elango R (TN) — 110%' }],
      };
      const trophyLines: string[] = formatTrophies(gam);
      assert.ok(trophyLines.length >= 1);
      assert.match(trophyLines[0], /TM of the Week: Elango R/);

      const tel = buildExecutiveTelemetryFixture({ date: '2026-12-04', overrides: { tm_gamification: gam as any } });
      const execWa = buildExecutiveWhatsAppMessage({ ...tel, tm_summary: [], all_stations: [] });
      assert.match(execWa, /Elango R/);
      assert.match(execWa, /▲1/);
      assert.match(execWa, /🔥 3d/);

      const tmWa = buildTmPersonalizedWhatsAppBrief('Elango R', tel.all_stations, '2026-12-04', 'Dec 2026', gam.entries[0] as any);
      assert.match(tmWa, /#1/);
      assert.match(tmWa, /▲1/);
      assert.match(tmWa, /🔥 3d/);

      const digestWa = buildTmGamificationWhatsAppDigest(gam as any);
      assert.match(digestWa, /TM of the Week/);
      assert.match(digestWa, /Elango R/);
      assert.match(digestWa, /▲1/);
    });

    it('F11-T1-3: buildExecutiveEmail surfaces R4 gamification summary and R3 2 <reason> field notes', async () => {
      await loadTargetModule('tmGamification');
      const tel = buildExecutiveTelemetryFixture({
        overrides: {
          recent_field_notes: [{
            note_date: '2026-12-01', erp_code: 'DODO4', station_name: 'Erode Bypass ALDS', tm: 'Elango R',
            sender_phone: '919876543210', sender_role: 'TM', command_type: '2', reason_text: 'Nozzle maintenance completed',
            created_at: '2026-12-01T08:00:00Z',
          }],
          tm_gamification: {
            asOfDate: '2026-12-04',
            previousDate: '2026-12-03',
            trophyPeriodLabel: 'Friday Weekly Trophies',
            entries: [{
              tm: 'Elango R', primaryState: 'TN', rank: 1, previousRank: 2, rankDelta: 1, rankDeltaLabel: '▲1',
              streakDays: 3, streakLabel: '🔥 3d', nextRankTm: null, nextRankGapLitres: null, nextRankGapStations: null, nextRankGapLabel: null,
              mtdPct: 105, digitalPct: 64, totalSaleQty: 2200, dailyTarget: 2000,
            }],
            trophies: [{ award: 'TM of the Week', tm: 'Elango R', state: 'TN', metricLabel: 'Target', metricValue: '110%', summaryLine: 'Elango R (TN) leads at 110%' }],
          },
        },
      });
      const email = buildExecutiveEmail(tel);
      assert.match(email.html, /Nozzle maintenance completed/);
      assert.match(email.html, /TM of the Week/);
    });

    it('F11-T1-4: preserves baseline 9-bullet emailReport & <=100-word WhatsApp brief contracts', () => {
      const tel = buildExecutiveTelemetryFixture();
      const email = buildExecutiveEmail(tel);
      assert.equal((email.text.match(/•/g) || []).length, 9);
      assert.ok(countMessageWords(buildExecutiveWhatsAppMessage({ ...tel, tm_summary: [], all_stations: [] })) <= 100);
      assert.ok(countMessageWords(buildTmPersonalizedWhatsAppBrief('Elango R', tel.all_stations, tel.date, 'Dec 2026')) <= 100);
    });

    it('F11-T1-5: HTML-escapes special characters (<, >, &) in 2 <reason> field notes inside CMD email', async () => {
      await loadTargetModule('tmGamification');
      const tel = buildExecutiveTelemetryFixture({
        overrides: {
          recent_field_notes: [{
            note_date: '2026-12-01', erp_code: 'DODO4', station_name: 'Erode Bypass ALDS', tm: 'Elango R',
            sender_phone: '919876543210', sender_role: 'TM', command_type: '2',
            reason_text: 'Valve & meter <script>alert(1)</script> fixed',
            created_at: '2026-12-01T08:00:00Z',
          }],
        },
      });
      const email = buildExecutiveEmail(tel);
      assert.ok(!email.html.includes('<script>alert(1)</script>'), 'Raw <script> tag must never appear in email HTML');
      assert.ok(email.html.includes('&lt;script&gt;') || email.html.includes('Valve &amp; meter'));
    });
  });

  // =========================================================================
  // F12: Instant Excel Upload Anomaly Alarm (<5s) & 1-Click Dispatch (M4)
  // =========================================================================
  describe('F12: Instant Excel Upload Anomaly Alarm (<5s) & 1-Click Dispatch', () => {
    it('F12-T1-1: POST /api/sales/ingest returns <5s verdict with insertedRows & totalLitres without waiting for Gemini', async () => {
      await loadTargetModule('ingestionVerdict');
      const srv = await getSharedServer();
      const authHdrs = await srv.adminHeaders();
      const day1Buf = await buildDailySalesWorkbookBuffer('day1');
      const t0 = Date.now();
      const res = await srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: authHdrs,
        body: { fileName: 'day1.xlsx', base64Data: day1Buf.toString('base64') },
      });
      const elapsed = Date.now() - t0;
      assert.equal(res.status, 200);
      const payload = res.json();
      assert.ok(payload.verdict, 'POST /api/sales/ingest must return verdict');
      assert.ok(payload.verdict.elapsedMs < 5000 && elapsed < 5000);
      assert.equal(payload.verdict.insertedRows, 7);
      assert.ok(payload.verdict.totalLitres > 0);
    });

    it('F12-T1-2: verdict flags Day-1 Zero Sale stations separately from chronic Day-2+ zero sales', async () => {
      const mod = await loadTargetModule('ingestionVerdict');
      const build = pickExport<Function>(mod, ['buildIngestionVerdict'], 'ingestionVerdict');
      const verdict = build({
        saleDate: '2026-12-02',
        insertedRows: 2,
        totalSaleQty: 0,
        currentRows: [
          { erp_code: 'Z_DAY1', alds_name: 'New Zero', state: 'TN', tm: 'Elango R', sale_qty: 0, scheme: 0 },
          { erp_code: 'Z_CHRONIC', alds_name: 'Chronic Zero', state: 'MH', tm: 'Ravi Salvi', sale_qty: 0, scheme: 0 },
        ],
        priorRows: [
          { erp_code: 'Z_DAY1', sale_qty: 1200, scheme: 0 },
          { erp_code: 'Z_CHRONIC', sale_qty: 0, scheme: 0 },
        ],
        tmTargets: {},
      });
      assert.ok(verdict.day1ZeroSaleStations.some((s: any) => s.erp_code === 'Z_DAY1'));
      assert.ok(!verdict.day1ZeroSaleStations.some((s: any) => s.erp_code === 'Z_CHRONIC'));
    });

    it('F12-T1-3: verdict detects schemeJumps and tmMtdMilestones', async () => {
      const mod = await loadTargetModule('ingestionVerdict');
      const build = pickExport<Function>(mod, ['buildIngestionVerdict'], 'ingestionVerdict');
      const verdict = build({
        saleDate: '2026-12-02',
        insertedRows: 1,
        totalSaleQty: 2050,
        currentRows: [
          { erp_code: 'JUMP1', alds_name: 'Nashik Highway', state: 'MH', tm: 'Ravi Salvi', sale_qty: 2050, scheme: 2500 },
        ],
        priorRows: [
          { erp_code: 'JUMP1', sale_qty: 2000, scheme: 100 },
        ],
        mtdByErp: { JUMP1: 31620 },
        tmTargets: { 'Ravi Salvi': 31000 },
      });
      assert.ok(verdict.schemeJumps.some((j: any) => j.erp_code === 'JUMP1'));
      const raviMs = verdict.tmMtdMilestones.find((m: any) => m.tm === 'Ravi Salvi');
      assert.ok(raviMs, 'Expected Ravi Salvi MTD milestone');
      assert.equal(raviMs.milestone_pct, 100);
      assert.equal(raviMs.mtd_pct, 102);
    });

    it('F12-T1-4: SalesUploadModal & verdict dispatch contract handles preview -> ingest -> Dispatch Alerts Now payload', async () => {
      const verdictMod = await loadTargetModule('ingestionVerdict');
      const formatWa = pickExport<Function>(verdictMod, ['formatIngestionVerdictWhatsApp'], 'ingestionVerdict');
      const formatHtml = pickExport<Function>(verdictMod, ['formatIngestionVerdictEmailHtml'], 'ingestionVerdict');
      const modalMod = await loadTargetModule('SalesUploadModal');
      const Modal = requireExport<React.ComponentType<any>>(modalMod, 'SalesUploadModal', 'SalesUploadModal');

      const closedHtml = renderToStaticMarkup(
        React.createElement(Modal, { isOpen: false, onClose: () => {}, onUploadSuccess: () => {} }),
      );
      assert.equal(closedHtml, '');

      const openHtml = renderToStaticMarkup(
        React.createElement(Modal, { isOpen: true, onClose: () => {}, onUploadSuccess: () => {} }),
      );
      assert.match(openHtml, /In-App Daily Sales Workbook Uploader/i);
      assert.match(openHtml, /Commit to PostgreSQL/i);

      const srv = await getSharedServer();
      const authHdrs = await srv.adminHeaders();
      const d1Buf = await buildDailySalesWorkbookBuffer('day1');
      await srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: authHdrs,
        body: { fileName: 'day1.xlsx', base64Data: d1Buf.toString('base64') },
      });

      const d2Buf = await buildDailySalesWorkbookBuffer('day2');
      const previewRes = await srv.request('/api/sales/preview', {
        method: 'POST',
        headers: authHdrs,
        body: { fileName: 'day2.xlsx', base64Data: d2Buf.toString('base64') },
      });
      assert.equal(previewRes.status, 200);
      assert.equal(previewRes.json().valid, true);

      const ingestRes = await srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: authHdrs,
        body: { fileName: 'day2.xlsx', base64Data: d2Buf.toString('base64') },
      });
      assert.equal(ingestRes.status, 200);
      const verdict = ingestRes.json().verdict;
      assert.ok(verdict && verdict.elapsedMs < 5000);
      assert.equal(verdict.saleDate, '2026-12-02');
      assert.ok(verdict.schemeJumps.some((j: any) => j.erp_code === 'JUMP1'));

      const waVerdictText: string = formatWa(verdict);
      const emailVerdictHtml: string = formatHtml(verdict);
      assert.match(waVerdictText, /2026-12-02/);
      assert.match(emailVerdictHtml, /Instant Sales Upload Verdict/i);

      // Exact payload dispatched by SalesUploadModal's "Dispatch Alerts Now" CTA
      const dispatchRes = await srv.request('/api/alerts/dispatch-now', {
        method: 'POST',
        headers: authHdrs,
        body: { saleDate: verdict.saleDate, verdict },
      });
      assert.equal(dispatchRes.status, 200);
      const dispatchPayload = dispatchRes.json();
      assert.equal(dispatchPayload.whatsapp?.ok, true);
      assert.equal(dispatchPayload.email?.ok, true);
      const transports = await srv.getCapturedTransports();
      assert.ok(transports.whatsapp.length >= 1);
      assert.match(transports.whatsapp[0].message, /INSTANT UPLOAD VERDICT/i);
      assert.ok(transports.emails.length >= 1);
    });

    it('F12-T1-5: POST /api/alerts/dispatch-now triggers both WhatsApp and Gmail dispatch paths', async () => {
      await loadTargetModule('ingestionVerdict');
      const srv = await getSharedServer();
      const authHdrs = await srv.adminHeaders();
      const day1Buf = await buildDailySalesWorkbookBuffer('day1');
      await srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: authHdrs,
        body: { fileName: 'day1.xlsx', base64Data: day1Buf.toString('base64') },
      });
      const dispatchRes = await srv.request('/api/alerts/dispatch-now', {
        method: 'POST',
        headers: authHdrs,
        body: { saleDate: '2026-12-01' },
      });
      assert.equal(dispatchRes.status, 200);
      const payload = dispatchRes.json();
      assert.equal(payload.whatsapp?.ok, true, `Expected whatsapp.ok === true, got: ${JSON.stringify(payload.whatsapp)}`);
      assert.equal(payload.email?.ok, true, `Expected email.ok === true, got: ${JSON.stringify(payload.email)}`);
      const transports = await srv.getCapturedTransports();
      assert.ok(transports.whatsapp.length >= 1, 'Expected >= 1 captured WhatsApp gateway call');
      assert.ok(transports.emails.length >= 1, 'Expected >= 1 captured email');
    });
  });

  // =========================================================================
  // F13: Full Server & Dashboard Integration + R5 Guardrails (M4)
  // =========================================================================
  describe('F13: Full Server & Dashboard Integration + R5 Guardrails', () => {
    it('F13-T1-1: preserves single root .env and untouched .wwebjs_auth/ session files', () => {
      const repoRoot = getRepoRoot();
      const scan = findEnvFiles(repoRoot);
      assert.deepEqual(scan.actualEnvFiles, ['.env']);
      assert.deepEqual(scan.nestedEnvFiles, []);
      verifyWorkspaceIntegrity(rootSnapshot);
    });

    it('F13-T1-2: Gemini AQ. (Vertex Express) and AIza (AI Studio) keys route to expected endpoints and pass verification', async () => {
      const tel = buildExecutiveTelemetryFixture();
      const prevKey = process.env.GEMINI_API_KEY;
      const ctrl = installFetchInterceptor({
        geminiResponder: () => ({
          status: 200,
          body: {
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    executive_board_memo: 'Network sold 3,400 L across 3 stations.',
                    executive_board_memo_hi: 'नेटवर्क ने 3,400 लीटर की बिक्री की।',
                    recommendations: [],
                  }),
                }],
              },
            }],
          },
        }),
      });
      try {
        process.env.GEMINI_API_KEY = 'AQ.VertexTestKey123';
        const rVertex = await generateExecutiveRecommendations(tel, {
          forceRefresh: true,
          overrideProvider: 'gemini',
          injectedHistory: null,
        });
        assert.equal(rVertex.engine_used, 'gemini');
        assert.equal(ctrl.geminiCalls[0].endpointType, 'vertex_express');

        process.env.GEMINI_API_KEY = 'AIzaStudioTestKey123';
        const rStudio = await generateExecutiveRecommendations(tel, {
          forceRefresh: true,
          overrideProvider: 'gemini',
          injectedHistory: null,
        });
        assert.equal(rStudio.engine_used, 'gemini');
        assert.equal(ctrl.geminiCalls[1].endpointType, 'ai_studio');
      } finally {
        ctrl.restore();
        if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevKey;
      }
    });

    it('F13-T1-3: verifyAndGroundAiOutput rejects unbacked claims and enforces Elango R -> TN', async () => {
      const tel = buildExecutiveTelemetryFixture();
      const prevKey = process.env.GEMINI_API_KEY;
      const ctrl = installFetchInterceptor({
        geminiResponder: () => ({
          status: 200,
          body: {
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    executive_board_memo: 'Verified memo',
                    executive_board_memo_hi: 'सत्यापित मेमो',
                    recommendations: [
                      {
                        id: 'BAD-1',
                        persona: 'cmd',
                        priority: 'P1 - Immediate',
                        scope_type: 'Network',
                        target_entity: 'Network',
                        decision_title: 'Unbacked claim',
                        action_plan: 'Grow by 99.9% tomorrow',
                        reason_why: 'Invented 99.9% surge',
                        evidence_ids: ['EV-NET-1'],
                        what_happens_if_done: { expected_litres: 999999, expected_revenue_rs: 9999999, narrative: 'Fake 999999 L' },
                        what_happens_if_ignored: { expected_litres: 0, expected_revenue_rs: 0, narrative: 'None' },
                        confidence: 'High',
                      },
                    ],
                  }),
                }],
              },
            }],
          },
        }),
      });
      try {
        process.env.GEMINI_API_KEY = 'AIzaStudioTestKey456';
        const rep = await generateExecutiveRecommendations(tel, {
          forceRefresh: true,
          overrideProvider: 'gemini',
          injectedHistory: null,
        });
        assert.equal(rep.verification_audit.zero_assumption_enforced, true);
        assert.ok(rep.verification_audit.rejected_unbacked_cards >= 1);
        assert.equal(VALID_INDIAN_STATES.has('ELANGO R' as any), false);
      } finally {
        ctrl.restore();
        if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevKey;
      }
    });

    it('F13-T1-4: GET /api/telemetry exposes R1-R4 fields (action_ledger, net_contribution, cash_risk, morning_stories, tm_gamification)', async () => {
      await loadTargetModule('actionLedger');
      await loadTargetModule('unitEconomics');
      await loadTargetModule('morningStories');
      await loadTargetModule('tmGamification');
      const srv = await getSharedServer();
      const authHdrs = await srv.adminHeaders();
      const day1Buf = await buildDailySalesWorkbookBuffer('day1');
      await srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: authHdrs,
        body: { fileName: 'day1.xlsx', base64Data: day1Buf.toString('base64') },
      });
      const telRes = await srv.request('/api/telemetry?refresh=true', { headers: authHdrs });
      assert.equal(telRes.status, 200);
      const tel = telRes.json();
      assert.deepEqual(
        tel.history_all.map((point: { date: string }) => point.date).reverse(),
        tel.available_dates,
        'all-history telemetry should contain every PostgreSQL operating date',
      );
      assert.ok(tel.action_ledger, 'action_ledger missing from telemetry');
      assert.ok(tel.net_contribution, 'net_contribution missing from telemetry');
      assert.ok(tel.cash_risk, 'cash_risk missing from telemetry');
      assert.equal(tel.morning_stories?.length, 5);
      assert.ok(tel.tm_gamification, 'tm_gamification missing from telemetry');
    });

    it('F13-T1-5: production Express server serves dist/index.html with HTTP 200 and valid asset links', async () => {
      const distIndex = path.join(getRepoRoot(), 'dist/index.html');
      assert.ok(fs.existsSync(distIndex), 'dist/index.html must exist from vite build');
      const srv = await getSharedServer();
      const res = await srv.request('/');
      assert.equal(res.status, 200);
      assert.match(res.text, /<div id="root"/i);
      assert.match(res.text, /assets\//);
    });
  });
});
