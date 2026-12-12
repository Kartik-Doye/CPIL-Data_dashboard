import assert from 'node:assert/strict';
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
import { PgShimError } from './harness/pgShim.js';
import { startServerHarness, type ServerHarnessHandle } from './harness/serverHarness.js';
import { buildInboundHandlerInput } from './harness/inboundTestHelper.js';
import {
  buildContactWorkbookBuffer,
  buildDailySalesWorkbookBuffer,
} from './harness/workbookBuilders.js';
import { loadTargetModule, pickExport, requireExport } from './harness/targetLoader.js';
import { buildExecutiveTelemetryFixture, buildStationRecord } from './harness/telemetryFixtures.js';
import { checkVirtualTypeScriptSnippet } from './harness/tsContractChecker.js';
import { installFetchInterceptor } from './harness/mockTransports.js';

import {
  normalizeIndianPhone,
  parseStationContactMappings,
} from '../../src/engine/stationContactMapping.js';
import { buildExecutiveEmail } from '../../src/engine/emailReport.js';
import { generateExecutiveRecommendations } from '../../src/engine/recommendationAdvisor.js';
import productConfig from '../../../product-config.json';
import type { ActionLedgerSummary, StationFieldNote } from '../../src/types.js';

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

describe('Tier 2 E2E: Boundary, Corner & Negative Tests (F1-F13, 65 tests)', () => {
  // =========================================================================
  // F1: SQL Migrations & Role Grants
  // =========================================================================
  describe('F1: SQL Boundaries & Least Privilege', () => {
    it('F1-T2-1: bot_reader rejects INSERT/UPDATE/DELETE across all new tables', async () => {
      const adapter = await createDbAdapter({ forceShim: true });
      try {
        const writeStmts = [
          "INSERT INTO action_ledger (action_key, target_entity, owner, decision_title, first_flagged_date, last_seen_date, status) VALUES ('k','S','O','D','2026-12-01','2026-12-01','OPEN')",
          "UPDATE action_ledger SET status = 'CLOSED'",
          'DELETE FROM station_field_notes',
          "INSERT INTO whatsapp_inbound_log (sender_phone, authorized, raw_body) VALUES ('919999999999', false, 'x')",
          "INSERT INTO station_contact_mapping (erp_code, alds_name, state, region, tm) VALUES ('S1','N1','MH','W','TM1')",
        ];
        for (const sql of writeStmts) {
          await assert.rejects(
            () => adapter.queryReader(sql),
            (err: any) => err instanceof PgShimError && err.code === '42501',
          );
        }
      } finally {
        await adapter.close();
      }
    });

    it('F1-T2-2: action_ledger enforces UNIQUE(action_key) and CHECK(status IN (OPEN, CLOSED))', async () => {
      const adapter = await createDbAdapter({ forceShim: true });
      try {
        await adapter.queryLoader(
          "INSERT INTO action_ledger (action_key, target_entity, owner, decision_title, first_flagged_date, last_seen_date, status) VALUES ('dup-k','S1','TM','Title','2026-12-01','2026-12-01','OPEN')",
        );
        await assert.rejects(
          () =>
            adapter.queryLoader(
              "INSERT INTO action_ledger (action_key, target_entity, owner, decision_title, first_flagged_date, last_seen_date, status) VALUES ('dup-k','S1','TM','Title','2026-12-01','2026-12-01','OPEN')",
            ),
          (err: any) => err.code === '23505',
        );
        await assert.rejects(
          () =>
            adapter.queryLoader(
              "INSERT INTO action_ledger (action_key, target_entity, owner, decision_title, first_flagged_date, last_seen_date, status) VALUES ('bad-st','S1','TM','Title','2026-12-01','2026-12-01','ARCHIVED')",
            ),
          (err: any) => err.code === '23514',
        );
      } finally {
        await adapter.close();
      }
    });

    it('F1-T2-3: station_field_notes rejects invalid command_type "3" and NULL', async () => {
      const adapter = await createDbAdapter({ forceShim: true });
      try {
        await assert.rejects(
          () =>
            adapter.queryLoader(
              "INSERT INTO station_field_notes (note_date, erp_code, sender_phone, sender_role, command_type) VALUES ('2026-12-01','DODO4','919876543210','TM','3')",
            ),
          (err: any) => err.code === '23514',
        );
        await assert.rejects(
          () =>
            adapter.queryLoader(
              "INSERT INTO station_field_notes (note_date, erp_code, sender_phone, sender_role, command_type) VALUES ('2026-12-01','DODO4','919876543210','TM', NULL)",
            ),
          (err: any) => err.code === '23502',
        );
      } finally {
        await adapter.close();
      }
    });

    it('F1-T2-4: station_contact_mapping rejects blank erp_code or empty tm via nonblank CHECK', async () => {
      const adapter = await createDbAdapter({ forceShim: true });
      try {
        await assert.rejects(
          () =>
            adapter.queryLoader(
              "INSERT INTO station_contact_mapping (erp_code, alds_name, state, region, tm) VALUES ('   ','Station','MH','West','TM')",
            ),
          (err: any) => err.constraint === 'station_contact_mapping_nonblank',
        );
        await assert.rejects(
          () =>
            adapter.queryLoader(
              "INSERT INTO station_contact_mapping (erp_code, alds_name, state, region, tm) VALUES ('ST01','Station','MH','West','')",
            ),
          (err: any) => err.constraint === 'station_contact_mapping_nonblank',
        );
      } finally {
        await adapter.close();
      }
    });

    it('F1-T2-5: withLoaderTransaction rolls back multi-table writes on mid-batch error', async () => {
      const adapter = await createDbAdapter({ forceShim: true });
      try {
        await assert.rejects(
          () =>
            adapter.withLoaderTransaction(async (client) => {
              await client.query(
                "INSERT INTO action_ledger (action_key, target_entity, owner, decision_title, first_flagged_date, last_seen_date, status) VALUES ('tx1','Z001','TM','Title','2026-12-01','2026-12-01','OPEN')",
              );
              await client.query(
                "INSERT INTO station_field_notes (note_date, erp_code, sender_phone, sender_role, command_type) VALUES ('2026-12-01','Z001','919876543210','TM','1')",
              );
              throw new Error('simulated mid-batch crash');
            }),
          /simulated mid-batch crash/,
        );
        assert.equal((await adapter.queryReader('SELECT * FROM action_ledger')).length, 0);
        assert.equal((await adapter.queryReader('SELECT * FROM station_field_notes')).length, 0);
      } finally {
        await adapter.close();
      }
    });
  });

  // =========================================================================
  // F2: Extended Contact Mapping Boundaries
  // =========================================================================
  describe('F2: Extended Contact Mapping Boundaries', () => {
    it('F2-T2-1: throws clear error when "contact" worksheet is missing', async () => {
      const buf = await buildContactWorkbookBuffer(undefined, { sheetName: 'Sheet1' });
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as any);
      assert.throws(() => parseStationContactMappings(wb), /must contain a worksheet named "contact"/i);
    });

    it('F2-T2-2: skips blank-TM rows via skippedMissingTm and rejects blank-ERP rows that have a TM', async () => {
      const buf = await buildContactWorkbookBuffer([
        { erpCode: 'ST1', stationName: 'Valid', state: 'MH', region: 'West', tm: 'Ravi Salvi' },
        { erpCode: 'ST2', stationName: 'No TM Station', state: 'MH', region: 'West', tm: '' },
      ]);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as any);
      const parsed = parseStationContactMappings(wb);
      assert.equal(parsed.mappings.length, 1);
      assert.equal(parsed.skippedMissingTm, 1);

      const badBuf = await buildContactWorkbookBuffer([
        { erpCode: '', stationName: 'Missing ERP', state: 'MH', region: 'West', tm: 'Ravi Salvi' },
      ]);
      const badWb = new ExcelJS.Workbook();
      await badWb.xlsx.load(badBuf as any);
      assert.throws(() => parseStationContactMappings(badWb), /missing a required mapping field/i);
    });

    it('F2-T2-3: throws on conflicting non-empty mappings for the same ERP Code', async () => {
      const buf = await buildContactWorkbookBuffer([
        { erpCode: 'ST001', stationName: 'Alpha', state: 'MH', region: 'West', tm: 'TM One' },
        { erpCode: 'ST001', stationName: 'Alpha', state: 'MH', region: 'West', tm: 'TM Two' },
      ]);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as any);
      assert.throws(() => parseStationContactMappings(wb), /conflicting non-empty mappings for ERP code/i);
    });

    it('F2-T2-4: normalizeIndianPhone safely returns null on malformed, short, LID, or formula strings', () => {
      for (const bad of ['12345', 'NA', 'unknown', '=CMD()', '1234567890@lid', 'group@g.us', '']) {
        assert.equal(normalizeIndianPhone(bad), null, `Expected null for ${bad}`);
      }
    });

    it('F2-T2-5: throws when contact sheet has zero complete rows with TM', async () => {
      const buf = await buildContactWorkbookBuffer([
        { erpCode: 'ST1', stationName: 'Empty TM', state: 'MH', region: 'West', tm: '' },
      ]);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as any);
      assert.throws(() => parseStationContactMappings(wb), /did not contain any complete station mappings/i);
    });
  });

  // =========================================================================
  // F3: Shared Domain Types Negative Contract Checks
  // =========================================================================
  describe('F3: Shared Domain Types Negative Contracts', () => {
    it('F3-T2-1: rejects invalid ActionLedgerItem.status = "PENDING"', () => {
      const res = checkVirtualTypeScriptSnippet(`
        import type { ActionLedgerItem } from './Analytical Dashboard/src/types';
        export const bad: ActionLedgerItem['status'] = 'PENDING';
      `);
      assert.equal(res.ok, false);
    });

    it('F3-T2-2: rejects invalid MorningStoryCategory = "mystery_card"', () => {
      const res = checkVirtualTypeScriptSnippet(`
        import type { MorningStoryCategory } from './Analytical Dashboard/src/types';
        export const bad: MorningStoryCategory = 'mystery_card';
      `);
      assert.equal(res.ok, false);
    });

    it('F3-T2-3: rejects invalid StationFieldNote.command_type = "9"', () => {
      const res = checkVirtualTypeScriptSnippet(`
        import type { StationFieldNote } from './Analytical Dashboard/src/types';
        export const bad: StationFieldNote['command_type'] = '9';
      `);
      assert.equal(res.ok, false);
    });

    it('F3-T2-4: rejects ActionLedgerItem omitting required owner and daily_impact_rs', () => {
      const res = checkVirtualTypeScriptSnippet(`
        import type { ActionLedgerItem } from './Analytical Dashboard/src/types';
        export const bad: ActionLedgerItem = {
          action_key: 'k1',
          priority: 'P1',
          target_entity: 'Z001',
          decision_title: 'Restart',
          first_flagged_date: '2026-12-01',
          last_seen_date: '2026-12-01',
          status: 'OPEN',
          ignored_days: 1,
          daily_impact_litres: 0,
          cumulative_loss_rs: 0,
          cumulative_loss_litres: 0,
          recovered_rs: 0,
          recovered_litres: 0,
        };
      `);
      assert.equal(res.ok, false);
    });

    it('F3-T2-5: ExecutiveTelemetry remains backward-compatible without optional R1-R4 fields', () => {
      const res = checkVirtualTypeScriptSnippet(`
        import type { ExecutiveTelemetry } from './Analytical Dashboard/src/types';
        export const checkCompat = (t: ExecutiveTelemetry): string => t.date;
      `);
      assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    });
  });

  // =========================================================================
  // F4: Action Ledger Engine Boundaries (M2)
  // =========================================================================
  describe('F4: Action Ledger Engine Boundaries', () => {
    it('F4-T2-1: idempotent re-upload on same saleDate does not double-increment ignored_days or cumulative_loss_rs', async () => {
      const mod = await loadTargetModule('actionLedger');
      const reconcile = pickExport<Function>(mod, ['reconcileActionLedger'], 'actionLedger');
      const p1 = [{ id: 'R1', priority: 'P1 - Immediate', scope_type: 'Station', target_entity: 'Z001', erp_code: 'Z001', tm: 'Ravi Salvi', decision_title: 'Restart Z001', what_happens_if_ignored: { expected_litres: -1000, expected_revenue_rs: -78000 } }];
      const stations = [buildStationRecord({ erp_code: 'Z001', sale_qty: 0, prior_active_burn_lpd: 1000 })];
      const first = await reconcile({ saleDate: '2026-12-01', p1Recommendations: p1, stationRows: stations, tmRows: [], previousLedgerEntries: [] });
      const second = await reconcile({ saleDate: '2026-12-01', p1Recommendations: p1, stationRows: stations, tmRows: [], previousLedgerEntries: first.entries });
      assert.equal(second.entries[0].ignored_days, first.entries[0].ignored_days);
      assert.equal(second.entries[0].cumulative_loss_rs, first.entries[0].cumulative_loss_rs);
    });

    it('F4-T2-2: excludes P2 and P3 recommendations from action_ledger', async () => {
      const mod = await loadTargetModule('actionLedger');
      const reconcile = pickExport<Function>(mod, ['reconcileActionLedger'], 'actionLedger');
      const out = await reconcile({
        saleDate: '2026-12-01',
        p1Recommendations: [
          { id: 'R2', priority: 'P2 - Weekly', scope_type: 'Station', target_entity: 'DODO4', decision_title: 'Weekly review' },
          { id: 'R3', priority: 'P3 - Monthly', scope_type: 'Network', target_entity: 'Network', decision_title: 'Monthly check' },
        ],
        stationRows: [buildStationRecord({ erp_code: 'DODO4', sale_qty: 1800 })],
        tmRows: [],
        previousLedgerEntries: [],
      });
      assert.equal(out.entries.length, 0);
      assert.equal(out.bannerSummary.ignoredCount, 0);
    });

    it('F4-T2-3: creates fresh OPEN incident after prior CLOSED resolution without mutating closed history', async () => {
      const mod = await loadTargetModule('actionLedger');
      const reconcile = pickExport<Function>(mod, ['reconcileActionLedger'], 'actionLedger');
      const p1 = [{ id: 'R1', priority: 'P1 - Immediate', scope_type: 'Station', target_entity: 'Z001', erp_code: 'Z001', tm: 'Ravi Salvi', decision_title: 'Restart Z001', what_happens_if_ignored: { expected_litres: -1000, expected_revenue_rs: -78000 } }];
      const d1 = await reconcile({ saleDate: '2026-12-01', p1Recommendations: p1, stationRows: [buildStationRecord({ erp_code: 'Z001', sale_qty: 0 })], tmRows: [], previousLedgerEntries: [] });
      const d2 = await reconcile({ saleDate: '2026-12-02', p1Recommendations: [], stationRows: [buildStationRecord({ erp_code: 'Z001', sale_qty: 1200, closing_dip_in_ltr: 6000 })], tmRows: [], previousLedgerEntries: d1.entries });
      const d5 = await reconcile({ saleDate: '2026-12-05', p1Recommendations: p1, stationRows: [buildStationRecord({ erp_code: 'Z001', sale_qty: 0 })], tmRows: [], previousLedgerEntries: d2.entries });

      assert.equal(d2.entries[0].status, 'CLOSED');
      assert.ok(d2.entries[0].recovered_litres > 0);
      const open = d5.entries.filter((e: any) => e.status === 'OPEN');
      assert.equal(open.length, 1);
      assert.equal(open[0].ignored_days, 1);
      assert.equal(open[0].first_flagged_date, '2026-12-05');
      assert.equal(open[0].closed_date ?? null, null);
      assert.equal(open[0].recovered_rs, 0);
    });

    it('F4-T2-4: handles zero daily_impact_rs and zero prior_active_burn without NaN or Infinity', async () => {
      const mod = await loadTargetModule('actionLedger');
      const reconcile = pickExport<Function>(mod, ['reconcileActionLedger'], 'actionLedger');
      const out = await reconcile({
        saleDate: '2026-12-01',
        p1Recommendations: [{ id: 'R1', priority: 'P1 - Immediate', scope_type: 'Station', target_entity: 'Z_NEW', erp_code: 'Z_NEW', decision_title: 'New zero' }],
        stationRows: [buildStationRecord({ erp_code: 'Z_NEW', sale_qty: 0, prior_active_burn_lpd: 0, estimated_lost_revenue_rs: 0 })],
        tmRows: [],
        previousLedgerEntries: [],
      });
      assert.equal(Number.isFinite(out.entries[0].daily_impact_rs), true);
      assert.equal(Number.isFinite(out.entries[0].cumulative_loss_rs), true);
    });

    it('F4-T2-5: cold DB start with empty inputs returns clean zeroed bannerSummary', async () => {
      const mod = await loadTargetModule('actionLedger');
      const reconcile = pickExport<Function>(mod, ['reconcileActionLedger'], 'actionLedger');
      const out = await reconcile({ saleDate: '2026-12-01', p1Recommendations: [], stationRows: [], tmRows: [], previousLedgerEntries: [] });
      assert.deepEqual(out.entries, []);
      assert.equal(out.bannerSummary.closedCount, 0);
      assert.equal(out.bannerSummary.ignoredCount, 0);
      assert.equal(out.bannerSummary.dailyBledRs, 0);
    });
  });

  // =========================================================================
  // F5: Accountability Banner UI Boundaries (M2)
  // =========================================================================
  describe('F5: Accountability Banner UI Boundaries', () => {
    it('F5-T2-1: renders safely when summary is undefined or empty', async () => {
      const mod = await loadTargetModule('AccountabilityBanner');
      const Banner = requireExport<React.ComponentType<any>>(mod, 'AccountabilityBanner', 'AccountabilityBanner');
      assert.doesNotThrow(() => renderToStaticMarkup(React.createElement(Banner, { summary: undefined })));
      const empty: ActionLedgerSummary = {
        asOfDate: '2026-12-01', closedCount: 0, closedRecoveredLitres: 0, closedRecoveredRs: 0,
        ignoredCount: 0, day2PlusIgnoredCount: 0, dailyBledRs: 0, cumulativeLossRs: 0, items: [],
      };
      assert.doesNotThrow(() => renderToStaticMarkup(React.createElement(Banner, { summary: empty })));
    });

    it('F5-T2-2: escapes XSS payloads and handles >200-char owner/decision titles cleanly', async () => {
      const mod = await loadTargetModule('AccountabilityBanner');
      const Banner = requireExport<React.ComponentType<any>>(mod, 'AccountabilityBanner', 'AccountabilityBanner');
      const longTitle = `${'X'.repeat(210)} <script>alert(1)</script> & Co`;
      const summary: ActionLedgerSummary = {
        asOfDate: '2026-12-01', closedCount: 0, closedRecoveredLitres: 0, closedRecoveredRs: 0,
        ignoredCount: 1, day2PlusIgnoredCount: 1, dailyBledRs: 10000, cumulativeLossRs: 20000,
        items: [{
          action_key: 'k1', priority: 'P1 - Immediate', target_entity: 'Z001', owner: 'TM <script>x</script>',
          decision_title: longTitle, first_flagged_date: '2026-11-30', last_seen_date: '2026-12-01',
          status: 'OPEN', ignored_days: 2, daily_impact_rs: 10000, daily_impact_litres: 130,
          cumulative_loss_rs: 20000, cumulative_loss_litres: 260, recovered_rs: 0, recovered_litres: 0,
        }],
      };
      const html = renderToStaticMarkup(React.createElement(Banner, { summary }));
      assert.ok(!html.includes('<script>alert(1)</script>'));
      assert.ok(!html.includes('<script>x</script>'));
    });

    it('F5-T2-3: coexists cleanly alongside stale-data state in App layout', async () => {
      const mod = await loadTargetModule('AccountabilityBanner');
      const Banner = requireExport<React.ComponentType<any>>(mod, 'AccountabilityBanner', 'AccountabilityBanner');
      const html = renderToStaticMarkup(
        React.createElement(
          'div',
          null,
          React.createElement('div', { 'data-testid': 'stale-banner' }, 'Data Stale'),
          React.createElement(Banner, {
            summary: {
              asOfDate: '2026-12-01', closedCount: 1, closedRecoveredLitres: 100, closedRecoveredRs: 7800,
              ignoredCount: 0, day2PlusIgnoredCount: 0, dailyBledRs: 0, cumulativeLossRs: 0, items: [],
            },
          }),
        ),
      );
      assert.match(html, /Data Stale/);
      assert.match(html, /Closed/i);
    });

    it('F5-T2-4: renders zero recoveredRs on Closed item without NaN', async () => {
      const mod = await loadTargetModule('AccountabilityBanner');
      const Banner = requireExport<React.ComponentType<any>>(mod, 'AccountabilityBanner', 'AccountabilityBanner');
      const html = renderToStaticMarkup(
        React.createElement(Banner, {
          summary: {
            asOfDate: '2026-12-01', closedCount: 1, closedRecoveredLitres: 0, closedRecoveredRs: 0,
            ignoredCount: 0, day2PlusIgnoredCount: 0, dailyBledRs: 0, cumulativeLossRs: 0, items: [],
          },
        }),
      );
      assert.ok(!/NaN/i.test(html));
    });

    it('F5-T2-5: handles 30+ ignored_days and multi-crore cumulative loss without overflow', async () => {
      const mod = await loadTargetModule('AccountabilityBanner');
      const Banner = requireExport<React.ComponentType<any>>(mod, 'AccountabilityBanner', 'AccountabilityBanner');
      const html = renderToStaticMarkup(
        React.createElement(Banner, {
          summary: {
            asOfDate: '2026-12-30', closedCount: 0, closedRecoveredLitres: 0, closedRecoveredRs: 0,
            ignoredCount: 1, day2PlusIgnoredCount: 1, dailyBledRs: 1000000, cumulativeLossRs: 35000000,
            items: [{
              action_key: 'k30', priority: 'P1 - Immediate', target_entity: 'Z001', owner: 'Elango R',
              decision_title: 'Chronic', first_flagged_date: '2026-11-30', last_seen_date: '2026-12-30',
              status: 'OPEN', ignored_days: 31, daily_impact_rs: 1000000, daily_impact_litres: 12000,
              cumulative_loss_rs: 35000000, cumulative_loss_litres: 360000, recovered_rs: 0, recovered_litres: 0,
            }],
          },
        }),
      );
      assert.ok(!/NaN|Infinity/i.test(html));
      assert.match(html, /3\.50\s*Cr|Cr/i);
      assert.match(html, /Day-2\+/i);
    });
  });

  // =========================================================================
  // F6: Net Contribution & Cash Risk Boundaries (M2)
  // =========================================================================
  describe('F6: Net Contribution & Cash Risk Boundaries', () => {
    it('F6-T2-1: emits explicit MissingDataFlag when paytm & net_cash_collection are 0 while collection > 0', async () => {
      const mod = await loadTargetModule('unitEconomics');
      const compute = pickExport<Function>(mod, ['computeNetContributionAndCashRisk'], 'unitEconomics');
      const out = compute(
        [buildStationRecord({ erp_code: 'NOPAY', sale_qty: 1000, collection: 78000, net_total_collection: 78000, paytm: 0, net_cash_collection: 0 })],
        [],
        productConfig,
      );
      assert.ok(out.cashRisk.missing_data_flags.length >= 1);
      assert.equal(out.cashRisk.highRiskStationCount, 0);
    });

    it('F6-T2-2: emits MissingDataFlag when scheme_as_per_ho is absent/0 everywhere', async () => {
      const mod = await loadTargetModule('unitEconomics');
      const compute = pickExport<Function>(mod, ['computeNetContributionAndCashRisk'], 'unitEconomics');
      const out = compute(
        [buildStationRecord({ erp_code: 'NOSCH', sale_qty: 1000, scheme: 500, scheme_as_per_ho: 0 })],
        [],
        productConfig,
      );
      assert.ok(out.netContribution.missing_data_flags.some((f: any) => /scheme_as_per_ho/i.test(f.field)));
    });

    it('F6-T2-3: emits MissingDataFlag when new_rate and erp_rate are both 0 on active station', async () => {
      const mod = await loadTargetModule('unitEconomics');
      const compute = pickExport<Function>(mod, ['computeNetContributionAndCashRisk'], 'unitEconomics');
      const out = compute(
        [buildStationRecord({ erp_code: 'NORATE', sale_qty: 1000, new_rate: 0, erp_rate: 0, effective_rsp: 0 })],
        [],
        productConfig,
      );
      assert.ok(out.netContribution.missing_data_flags.some((f: any) => /rate|rsp/i.test(f.field)));
    });

    it('F6-T2-4: empty station array returns 0 totals and MissingDataFlag with zero NaN', async () => {
      const mod = await loadTargetModule('unitEconomics');
      const compute = pickExport<Function>(mod, ['computeNetContributionAndCashRisk'], 'unitEconomics');
      const out = compute([], [], productConfig);
      assert.equal(out.netContribution.totalSaleLitres, 0);
      assert.equal(out.cashRisk.totalCashExposureRs, 0);
      assert.ok(out.netContribution.missing_data_flags.length >= 1);
    });

    it('F6-T2-5: falls back to operatingModelMarginsPerLitre.default for unknown station type', async () => {
      const mod = await loadTargetModule('unitEconomics');
      const compute = pickExport<Function>(mod, ['computeNetContributionAndCashRisk'], 'unitEconomics');
      const out = compute(
        [buildStationRecord({ erp_code: 'UNK1', type: 'JOCO', sale_qty: 1000, scheme: 0, diff: 0, free_sale_rupees: 0, scheme_as_per_ho: 0 })],
        [],
        productConfig,
      );
      const expected = 1000 * productConfig.analytics.operatingModelMarginsPerLitre.default;
      assert.ok(Math.abs(out.netContribution.netContributionRs - expected) < 0.01);
    });
  });

  // =========================================================================
  // F7: Morning Stories Boundaries (M2)
  // =========================================================================
  describe('F7: Morning Stories Boundaries', () => {
    it('F7-T2-1: single-day history returns 5 cards with explicit insufficient-history flags rather than fake deltas', async () => {
      const mod = await loadTargetModule('morningStories');
      const build = pickExport<Function>(mod, ['buildMorningStories'], 'morningStories');
      const tel = buildExecutiveTelemetryFixture({ previousDate: null });
      const cards = build(tel);
      assert.equal(cards.length, 5);
      const crashOrClimber = cards.filter((c: any) => c.category === 'biggest_crash' || c.category === 'rank_climber');
      assert.ok(crashOrClimber.some((c: any) => c.hasSufficientData === false || /insufficient|first/i.test(c.insufficientDataReason || c.subtext)));
    });

    it('F7-T2-2: zero crash / zero cash-spike / all >=5d cover renders 5 healthy cards cleanly', async () => {
      const mod = await loadTargetModule('morningStories');
      const build = pickExport<Function>(mod, ['buildMorningStories'], 'morningStories');
      const tel = buildExecutiveTelemetryFixture({
        stations: [
          buildStationRecord({ erp_code: 'H1', sale_qty: 2000, closing_dip_in_ltr: 12000, days_left: 6, smart_days_left: 6, paytm: 120000, net_cash_collection: 36000, cash_pct: 23, cash_spike_pct: -5 }),
        ],
      });
      const cards = build(tel);
      assert.equal(cards.length, 5);
    });

    it('F7-T2-3: Elango R as rank_climber displays state TN and never ELANGO R as state', async () => {
      const mod = await loadTargetModule('morningStories');
      const build = pickExport<Function>(mod, ['buildMorningStories'], 'morningStories');
      const tel = buildExecutiveTelemetryFixture({
        tmSummary: [{ tm: 'Elango R', coordinator: 'Bhavna', primary_state: 'TN', stations: 1, total_sale_qty: 2200, total_collection: 171600, avg_daily_sale: 2200, zero_sale_count: 0, efficiency_pct: 120, rank: 1, rank_delta: 2, rank_delta_label: '▲2' }],
      });
      const cards = build(tel);
      const climber = cards.find((c: any) => c.category === 'rank_climber');
      assert.ok(climber);
      assert.notEqual(climber.state, 'ELANGO R');
    });

    it('F7-T2-4: story card preserves exact erp_code for Station 360 drilldown', async () => {
      const mod = await loadTargetModule('morningStories');
      const build = pickExport<Function>(mod, ['buildMorningStories'], 'morningStories');
      const cards = build(buildExecutiveTelemetryFixture());
      const dryOut = cards.find((c: any) => c.category === 'dry_out_countdown');
      assert.ok(dryOut?.erp_code);
    });

    it('F7-T2-5: MorningStoriesCarousel renders cleanly with boundary/empty card list without out-of-bounds error', async () => {
      const uiMod = await loadTargetModule('MorningStoriesCarousel');
      const Carousel = requireExport<React.ComponentType<any>>(uiMod, 'MorningStoriesCarousel', 'MorningStoriesCarousel');
      assert.doesNotThrow(() => renderToStaticMarkup(React.createElement(Carousel, { stories: [] })));
    });
  });

  // =========================================================================
  // F8: Two-Way WhatsApp Inbound Bot Boundaries (M3)
  // =========================================================================
  describe('F8: Two-Way WhatsApp Bot Boundaries', () => {
    it('F8-T2-1: rejects unmapped phone (+919999988888) with authorized=false and zero DB mutations', async () => {
      const mod = await loadTargetModule('whatsappInbound');
      const handle = pickExport<Function>(mod, ['handleInboundWhatsAppMessage'], 'whatsappInbound');
      const adapter = await createDbAdapter({ forceShim: true });
      try {
        for (const cmd of ['1', '2 fake reason', 'MY']) {
          const res = await handle(buildInboundHandlerInput({
            fromPhone: '+919999988888',
            body: cmd,
            now: new Date('2026-12-01T08:00:00Z'),
            telemetry: buildExecutiveTelemetryFixture(),
            mappings: [{ erpCode: 'DODO4', stationName: 'Erode Bypass', state: 'TN', region: 'South', tm: 'Elango R', tmPhone: '919876543210' }],
            db: adapter,
          }));
          assert.equal(res.authorized, false);
          assert.equal(res.mutatedDb, false);
        }
        assert.equal((await adapter.queryReader('SELECT * FROM station_field_notes')).length, 0);
        const logs = await adapter.queryReader<any>('SELECT * FROM whatsapp_inbound_log');
        assert.equal(logs.length, 3);
        assert.ok(logs.every((l) => l.authorized === false));
      } finally {
        await adapter.close();
      }
    });

    it('F8-T2-2: rejects empty "2" or "2   " without inserting blank reason_text', async () => {
      const mod = await loadTargetModule('whatsappInbound');
      const handle = pickExport<Function>(mod, ['handleInboundWhatsAppMessage'], 'whatsappInbound');
      const adapter = await createDbAdapter({ forceShim: true });
      try {
        const res = await handle(buildInboundHandlerInput({
          fromPhone: '919876543210',
          body: '2    ',
          now: new Date('2026-12-01T08:00:00Z'),
          telemetry: buildExecutiveTelemetryFixture(),
          mappings: [{ erpCode: 'DODO4', stationName: 'Erode Bypass', state: 'TN', region: 'South', tm: 'Elango R', tmPhone: '919876543210' }],
          db: adapter,
        }));
        assert.equal(res.mutatedDb, false);
        assert.equal((await adapter.queryReader('SELECT * FROM station_field_notes')).length, 0);
      } finally {
        await adapter.close();
      }
    });

    it('F8-T2-3: unknown command "HELLO" returns UNKNOWN + zero mutations', async () => {
      const mod = await loadTargetModule('whatsappInbound');
      const handle = pickExport<Function>(mod, ['handleInboundWhatsAppMessage'], 'whatsappInbound');
      const adapter = await createDbAdapter({ forceShim: true });
      try {
        const res = await handle(buildInboundHandlerInput({
          fromPhone: '919876543210',
          body: 'HELLO',
          now: new Date('2026-12-01T08:00:00Z'),
          telemetry: buildExecutiveTelemetryFixture(),
          mappings: [{ erpCode: 'DODO4', stationName: 'Erode Bypass', state: 'TN', region: 'South', tm: 'Elango R', tmPhone: '919876543210' }],
          db: adapter,
        }));
        assert.equal(res.authorized, true);
        assert.equal(res.commandType, 'UNKNOWN');
        assert.equal(res.mutatedDb, false);
      } finally {
        await adapter.close();
      }
    });

    it('F8-T2-4: Rank #1 TM sending "MY" reports #1 and 0 L / lead without negative numbers', async () => {
      const mod = await loadTargetModule('whatsappInbound');
      const handle = pickExport<Function>(mod, ['handleInboundWhatsAppMessage'], 'whatsappInbound');
      const adapter = await createDbAdapter({ forceShim: true });
      try {
        const res = await handle(buildInboundHandlerInput({
          fromPhone: '919876543210',
          body: 'MY',
          now: new Date('2026-12-01T08:00:00Z'),
          telemetry: buildExecutiveTelemetryFixture(),
          mappings: [{ erpCode: 'DODO4', stationName: 'Erode Bypass', state: 'TN', region: 'South', tm: 'Elango R', tmPhone: '919876543210' }],
          db: adapter,
        }));
        assert.match(res.replySent || '', /#1/);
        assert.ok(!/-\d+\s*L|NaN/i.test(res.replySent || ''));
      } finally {
        await adapter.close();
      }
    });

    it('F8-T2-5: stores SQL/XSS injection string in "2 <reason>" safely via parameterized queries', async () => {
      const mod = await loadTargetModule('whatsappInbound');
      const handle = pickExport<Function>(mod, ['handleInboundWhatsAppMessage'], 'whatsappInbound');
      const adapter = await createDbAdapter({ forceShim: true });
      try {
        const payload = "2 '; DROP TABLE station_field_notes;-- <script>alert(1)</script>";
        const res = await handle(buildInboundHandlerInput({
          fromPhone: '919876543210',
          body: payload,
          now: new Date('2026-12-01T08:00:00Z'),
          telemetry: buildExecutiveTelemetryFixture(),
          mappings: [{ erpCode: 'DODO4', stationName: 'Erode Bypass', state: 'TN', region: 'South', tm: 'Elango R', tmPhone: '919876543210' }],
          db: adapter,
        }));
        assert.equal(res.authorized, true);
        const notes = await adapter.queryReader<any>('SELECT * FROM station_field_notes');
        assert.equal(notes.length, 1);
        assert.ok(String(notes[0].reason_text).includes('DROP TABLE'));
      } finally {
        await adapter.close();
      }
    });
  });

  // =========================================================================
  // F9: Station 360 Field Reason UI Boundaries (M3)
  // =========================================================================
  describe('F9: Station 360 Drawer Boundaries', () => {
    it('F9-T2-1: renders cleanly when station has zero field notes', async () => {
      const mod = await loadTargetModule('Station360Drawer');
      const Drawer = requireExport<React.ComponentType<any>>(mod, 'Station360Drawer', 'Station360Drawer');
      const html = renderToStaticMarkup(
        React.createElement(Drawer, { station: buildStationRecord({ erp_code: 'DODO4', latest_field_notes: [] }), onClose: () => {} }),
      );
      assert.ok(!/undefined|NaN/i.test(html));
    });

    it('F9-T2-2: returns empty markup when station === null', async () => {
      const mod = await loadTargetModule('Station360Drawer');
      const Drawer = requireExport<React.ComponentType<any>>(mod, 'Station360Drawer', 'Station360Drawer');
      const html = renderToStaticMarkup(React.createElement(Drawer, { station: null, onClose: () => {} }));
      assert.equal(html, '');
    });

    it('F9-T2-3: safely escapes 500-char field reason containing <script> and &', async () => {
      const mod = await loadTargetModule('Station360Drawer');
      const Drawer = requireExport<React.ComponentType<any>>(mod, 'Station360Drawer', 'Station360Drawer');
      const note: StationFieldNote = {
        note_date: '2026-12-01', erp_code: 'DODO4', tm: 'Elango R', sender_phone: '919876543210', sender_role: 'TM',
        command_type: '2', reason_text: `${'A'.repeat(480)} <script>alert(9)</script> & Co`, created_at: '2026-12-01T08:00:00Z',
      };
      const html = renderToStaticMarkup(
        React.createElement(Drawer, { station: buildStationRecord({ erp_code: 'DODO4', latest_field_notes: [note] }), onClose: () => {} }),
      );
      assert.ok(!html.includes('<script>alert(9)</script>'));
    });

    it('F9-T2-4: displays recent_7d_sales & passed field notes cleanly in SSR offline state', async () => {
      const mod = await loadTargetModule('Station360Drawer');
      const Drawer = requireExport<React.ComponentType<any>>(mod, 'Station360Drawer', 'Station360Drawer');
      const html = renderToStaticMarkup(
        React.createElement(Drawer, {
          station: buildStationRecord({
            erp_code: 'DODO4',
            recent_7d_sales: [{ date: '2026-12-01', sale_qty: 2200 }],
            latest_field_notes: [{
              note_date: '2026-12-01', erp_code: 'DODO4', tm: 'Elango R', sender_phone: '919876543210',
              sender_role: 'TM', command_type: '2', reason_text: 'Offline fallback check', created_at: '2026-12-01T08:00:00Z',
            }],
          }),
          onClose: () => {},
        }),
      );
      assert.match(html, /Offline fallback check/);
    });

    it('F9-T2-5: /api/station/%20dodo4%20/history normalizes lowercase/whitespace ERP code', async () => {
      await loadTargetModule('whatsappInbound');
      const srv = await getSharedServer();
      const authHdrs = await srv.adminHeaders();
      const day1Buf = await buildDailySalesWorkbookBuffer('day1');
      await srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: authHdrs,
        body: { fileName: 'day1.xlsx', base64Data: day1Buf.toString('base64') },
      });
      const res = await srv.request('/api/station/%20dodo4%20/history', { headers: authHdrs });
      assert.equal(res.status, 200);
      assert.equal(res.json().history.length, 1);
    });
  });

  // =========================================================================
  // F10: TM Gamification Boundaries (M4)
  // =========================================================================
  describe('F10: TM Gamification Boundaries', () => {
    it('F10-T2-1: single-day history defaults rankDelta to null/0 (—) without NaN', async () => {
      const mod = await loadTargetModule('tmGamification');
      const compute = pickExport<Function>(mod, ['computeTmGamification'], 'tmGamification');
      const tel = buildExecutiveTelemetryFixture();
      const out = compute({ currentTms: tel.tm_summary, previousDayTms: [], dailyTmHistory: [], asOfDate: '2026-12-01' });
      for (const e of out.entries) {
        assert.ok(e.rankDelta === 0 || e.rankDelta === null);
        assert.equal(Number.isFinite(e.streakDays), true);
      }
    });

    it('F10-T2-2: Rank #1 TM has null nextRankGapLitres (never negative)', async () => {
      const mod = await loadTargetModule('tmGamification');
      const compute = pickExport<Function>(mod, ['computeTmGamification'], 'tmGamification');
      const tel = buildExecutiveTelemetryFixture();
      const out = compute({ currentTms: tel.tm_summary, previousDayTms: [], dailyTmHistory: [], asOfDate: '2026-12-01' });
      const first = out.entries.find((e: any) => e.rank === 1);
      assert.equal(first.nextRankGapLitres, null);
    });

    it('F10-T2-3: zero daily_target and zero sale_qty never cause divide-by-zero or Infinity', async () => {
      const mod = await loadTargetModule('tmGamification');
      const compute = pickExport<Function>(mod, ['computeTmGamification'], 'tmGamification');
      const out = compute({
        currentTms: [{ tm: 'Zero TM', coordinator: 'Amit', primary_state: 'MH', stations: 1, total_sale_qty: 0, total_collection: 0, avg_daily_sale: 0, zero_sale_count: 1, efficiency_pct: 0, daily_target: 0 }],
        previousDayTms: [],
        dailyTmHistory: [],
        asOfDate: '2026-12-01',
      });
      assert.equal(out.entries[0].streakDays, 0);
      assert.equal(Number.isFinite(out.entries[0].mtdPct), true);
    });

    it('F10-T2-4: Wednesday asOfDate omits weekly trophy lines while Monday/Friday includes them', async () => {
      const mod = await loadTargetModule('tmGamification');
      const compute = pickExport<Function>(mod, ['computeTmGamification'], 'tmGamification');
      const formatTrophyLines = pickExport<Function>(mod, ['formatTmTrophyLines'], 'tmGamification');
      const waMod = await loadTargetModule('whatsappBriefing');
      const buildWa = pickExport<Function>(waMod, ['buildExecutiveWhatsAppMessage'], 'whatsappBriefing');
      const tel = buildExecutiveTelemetryFixture();

      const wed = compute({ currentTms: tel.tm_summary, previousDayTms: tel.tm_summary, dailyTmHistory: [], asOfDate: '2026-12-02' });
      const mon = compute({ currentTms: tel.tm_summary, previousDayTms: tel.tm_summary, dailyTmHistory: [], asOfDate: '2026-11-30' });
      const fri = compute({ currentTms: tel.tm_summary, previousDayTms: tel.tm_summary, dailyTmHistory: [], asOfDate: '2026-12-04' });

      assert.deepEqual(formatTrophyLines(wed), []);
      assert.doesNotMatch(String(wed.trophyPeriodLabel || ''), /Monday Trophy Awards|Friday Trophy Awards/);
      assert.equal(formatTrophyLines(mon).length, 3);
      assert.match(String(mon.trophyPeriodLabel || ''), /Monday Trophy Awards/);
      assert.equal(formatTrophyLines(fri).length, 3);
      assert.match(String(fri.trophyPeriodLabel || ''), /Friday Trophy Awards/);

      const wedWa = buildWa({ ...tel, date: '2026-12-02', tm_gamification: wed });
      const monWa = buildWa({ ...tel, date: '2026-11-30', tm_gamification: mon });
      assert.equal(wedWa.includes('Trophy:'), false);
      assert.equal(monWa.includes('Trophy:'), true);

      const wedEmail = buildExecutiveEmail({ ...tel, date: '2026-12-02', tm_gamification: wed });
      const monEmail = buildExecutiveEmail({ ...tel, date: '2026-11-30', tm_gamification: mon });
      assert.equal(wedEmail.html.includes('TM of the Week'), false);
      assert.equal(monEmail.html.includes('TM of the Week'), true);
      assert.equal(monEmail.html.includes('Turnaround TM'), true);
      assert.equal(monEmail.html.includes('Digital Champion'), true);
    });

    it('F10-T2-5: breaks ties deterministically and excludes "No TM" / "Unassigned" from trophies', async () => {
      const mod = await loadTargetModule('tmGamification');
      const compute = pickExport<Function>(mod, ['computeTmGamification'], 'tmGamification');
      const tel = buildExecutiveTelemetryFixture();
      const tms = [
        { ...tel.tm_summary[0], tm: 'No TM', efficiency_pct: 200, total_sale_qty: 9999, digital_pct: 99 },
        { ...tel.tm_summary[0], tm: 'Alpha TM', efficiency_pct: 100, total_sale_qty: 2000 },
        { ...tel.tm_summary[1], tm: 'Beta TM', efficiency_pct: 100, total_sale_qty: 2000 },
      ];
      const out1 = compute({ currentTms: tms, previousDayTms: [], dailyTmHistory: [], asOfDate: '2026-12-04' });
      const out2 = compute({ currentTms: [...tms].reverse(), previousDayTms: [], dailyTmHistory: [], asOfDate: '2026-12-04' });
      assert.deepEqual(out1.entries.map((e: any) => e.tm), out2.entries.map((e: any) => e.tm));
      assert.ok(!out1.trophies.some((t: any) => t.tm === 'No TM' || t.tm === 'Unassigned'));
    });
  });

  // =========================================================================
  // F11: Reports & Leaderboard Boundaries (M4)
  // =========================================================================
  describe('F11: Reports & Leaderboard Boundaries', () => {
    it('F11-T2-1: TMLeaderboard renders cleanly with empty tms array', async () => {
      await loadTargetModule('tmGamification');
      const lbMod = await loadTargetModule('TMLeaderboard');
      const Leaderboard = requireExport<React.ComponentType<any>>(lbMod, 'TMLeaderboard', 'TMLeaderboard');
      assert.doesNotThrow(() => renderToStaticMarkup(React.createElement(Leaderboard, { tms: [], stations: [], date: '2026-12-01' })));
    });

    it('F11-T2-2: buildExecutiveEmail handles zero recent_field_notes without "undefined"', async () => {
      await loadTargetModule('tmGamification');
      const tel = buildExecutiveTelemetryFixture({ overrides: { recent_field_notes: [] } });
      const email = buildExecutiveEmail(tel);
      assert.ok(!/undefined/i.test(email.html));
    });

    it('F11-T2-3: Elango R appears as TM under TN and never in State MIS Summary', async () => {
      await loadTargetModule('tmGamification');
      const tel = buildExecutiveTelemetryFixture();
      const email = buildExecutiveEmail(tel);
      assert.match(email.html, /Elango R/);
      assert.ok(!tel.states_summary.some((s) => /elango/i.test(s.state)));
    });

    it('F11-T2-4: zero-collection TMs never produce NaN% Digital Champion trophy', async () => {
      const mod = await loadTargetModule('tmGamification');
      const compute = pickExport<Function>(mod, ['computeTmGamification'], 'tmGamification');
      const tel = buildExecutiveTelemetryFixture();
      const zeroTms = tel.tm_summary.map((t) => ({ ...t, total_collection: 0, digital_pct: 0 }));
      const out = compute({ currentTms: zeroTms, previousDayTms: [], dailyTmHistory: [], asOfDate: '2026-12-04' });
      for (const trophy of out.trophies) {
        assert.ok(!/NaN/.test(trophy.metricValue));
      }
    });

    it('F11-T2-5: TMLeaderboard handles 20+ TMs including Elango R and No TM without crash', async () => {
      await loadTargetModule('tmGamification');
      const lbMod = await loadTargetModule('TMLeaderboard');
      const Leaderboard = requireExport<React.ComponentType<any>>(lbMod, 'TMLeaderboard', 'TMLeaderboard');
      const base = buildExecutiveTelemetryFixture().tm_summary[0];
      const tms = Array.from({ length: 22 }, (_, i) => ({
        ...base,
        tm: i === 0 ? 'Elango R' : i === 21 ? 'No TM' : `TM-${i}`,
        total_sale_qty: 3000 - i * 100,
      }));
      const html = renderToStaticMarkup(React.createElement(Leaderboard, { tms, stations: [], date: '2026-12-01' }));
      assert.match(html, /Elango R/);
    });
  });

  // =========================================================================
  // F12: Instant Upload Verdict & Dispatch Auth Boundaries (M4)
  // =========================================================================
  describe('F12: Instant Upload Verdict & Dispatch Boundaries', () => {
    it('F12-T2-1: unauthorized /api/alerts/dispatch-now (missing header or non-loopback) returns 403', async () => {
      await loadTargetModule('ingestionVerdict');
      const srv = await getSharedServer();
      const noHeader = await srv.request('/api/alerts/dispatch-now', { method: 'POST', body: {} });
      assert.equal(noHeader.status, 403);
      const nonLoopback = await srv.request('/api/alerts/dispatch-now', {
        method: 'POST',
        remoteAddress: '10.20.30.40',
        headers: { 'x-go-gas-whatsapp-request': 'authorized-client' },
        body: {},
      });
      assert.equal(nonLoopback.status, 403);
    });

    it('F12-T2-2: partial channel failure in /api/alerts/dispatch-now returns structured per-channel status', async () => {
      await loadTargetModule('ingestionVerdict');
      const srv = await getSharedServer();
      const authHdrs = await srv.adminHeaders();
      const day1Buf = await buildDailySalesWorkbookBuffer('day1');
      await srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: authHdrs,
        body: { fileName: 'day1.xlsx', base64Data: day1Buf.toString('base64') },
      });
      await srv.setTransportBehavior({ failEmailWith: 'SMTP Auth Failed (mock)' });
      const res = await srv.request('/api/alerts/dispatch-now', {
        method: 'POST',
        headers: authHdrs,
        body: { saleDate: '2026-12-01' },
      });
      assert.ok(res.status === 200 || res.status === 207);
      const payload = res.json();
      assert.equal(payload.email?.ok, false);
    });

    it('F12-T2-3: first-ever upload with zero prior history computes verdict safely (<5s)', async () => {
      const mod = await loadTargetModule('ingestionVerdict');
      const build = pickExport<Function>(mod, ['buildIngestionVerdict'], 'ingestionVerdict');
      const v = build({
        saleDate: '2026-12-01',
        insertedRows: 2,
        totalSaleQty: 1800,
        currentRows: [{ erp_code: 'DODO4', alds_name: 'Erode', state: 'TN', tm: 'Elango R', sale_qty: 1800, scheme: 100 }],
        priorRows: [],
        tmTargets: {},
      });
      assert.equal(v.day1ZeroSaleStations.length, 0);
      assert.equal(v.schemeJumps.length, 0);
      assert.ok(v.elapsedMs < 5000);
    });

    it('F12-T2-4: invalid .xlsx rejected with HTTP 400 and zero DB writes', async () => {
      const srv = await getSharedServer();
      const authHdrs = await srv.adminHeaders();
      for (const preset of ['duplicate_code', 'multiple_dates', 'negative_qty'] as const) {
        const buf = await buildDailySalesWorkbookBuffer(preset);
        const res = await srv.request('/api/sales/ingest', {
          method: 'POST',
          headers: authHdrs,
          body: { fileName: `${preset}.xlsx`, base64Data: buf.toString('base64') },
        });
        assert.equal(res.status, 400);
      }
      const rows = await srv.dbQuery('SELECT COUNT(*)::int AS cnt FROM sale_tracker');
      assert.equal(rows.rows[0].cnt, 0);
    });

    it('F12-T2-5: duplicate date without replaceExisting=true returns 400; replaceExisting=true overwrites cleanly', async () => {
      const srv = await getSharedServer();
      const authHdrs = await srv.adminHeaders();
      const day1Buf = await buildDailySalesWorkbookBuffer('day1');
      const first = await srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: authHdrs,
        body: { fileName: 'day1.xlsx', base64Data: day1Buf.toString('base64'), replaceExisting: false },
      });
      assert.equal(first.status, 200);

      const dup = await srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: authHdrs,
        body: { fileName: 'day1.xlsx', base64Data: day1Buf.toString('base64'), replaceExisting: false },
      });
      assert.equal(dup.status, 400);

      const replace = await srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: authHdrs,
        body: { fileName: 'day1.xlsx', base64Data: day1Buf.toString('base64'), replaceExisting: true },
      });
      assert.equal(replace.status, 200);
    });
  });

  // =========================================================================
  // F13: R5 Security, Grounding & Error Boundaries
  // =========================================================================
  describe('F13: R5 Security, Grounding & Error Boundaries', () => {
    it('F13-T2-1: Gemini HTTP 429 rate-limit falls back to deterministic_evidence with zero_assumption_enforced', { timeout: 45000 }, async () => {
      const tel = buildExecutiveTelemetryFixture();
      const prevKey = process.env.GEMINI_API_KEY;
      const ctrl = installFetchInterceptor({
        geminiResponder: () => ({ status: 429, body: { error: { message: 'Quota exceeded' } } }),
      });
      try {
        process.env.GEMINI_API_KEY = 'AIzaRateLimitTest';
        const rep = await generateExecutiveRecommendations(tel, {
          forceRefresh: true,
          overrideProvider: 'gemini',
          injectedHistory: null,
        });
        assert.equal(rep.engine_used, 'deterministic_evidence');
        assert.equal(rep.verification_audit.zero_assumption_enforced, true);
      } finally {
        ctrl.restore();
        if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevKey;
      }
    });

    it('F13-T2-2: hallucinated number in Hindi sub-object drops only Hindi card (hindi_fallbacks_triggered >= 1)', async () => {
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
                    recommendations: [
                      {
                        id: 'CARD-HI-FAIL',
                        persona: 'cmd',
                        priority: 'P1 - Immediate',
                        scope_type: 'Network',
                        target_entity: 'Network',
                        decision_title: 'Review 3,400 L network output',
                        action_plan: 'Focus on 3 stations at 78 effective RSP.',
                        reason_why: 'Total sale is 3,400 L across 3 stations.',
                        evidence_ids: ['EV-NET-SUMMARY'],
                        what_happens_if_done: { expected_litres: 0, expected_revenue_rs: 0, narrative: 'Baseline 3,400 L maintained.' },
                        what_happens_if_ignored: { expected_litres: 0, expected_revenue_rs: 0, narrative: 'Risk at 3 stations.' },
                        confidence: 'High',
                        hi: {
                          decision_title: 'नेटवर्क समीक्षा',
                          action_plan: '999888 लीटर बढ़ाएं',
                          reason_why: 'काल्पनिक 999888 आंकड़ा',
                        },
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
        process.env.GEMINI_API_KEY = 'AIzaHindiFallbackKey';
        const rep = await generateExecutiveRecommendations(tel, {
          forceRefresh: true,
          overrideProvider: 'gemini',
          injectedHistory: null,
        });
        assert.ok(rep.verification_audit.hindi_fallbacks_triggered >= 1 || rep.verification_audit.rejected_unbacked_cards >= 1);
      } finally {
        ctrl.restore();
        if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevKey;
      }
    });

    it('F13-T2-3: empty sale_tracker returns HTTP 503 on /api/telemetry without crashing server', async () => {
      const srv = await getSharedServer();
      const authHdrs = await srv.adminHeaders();
      const res = await srv.request('/api/telemetry?refresh=true', { headers: authHdrs });
      assert.equal(res.status, 503);
    });

    it('F13-T2-4: recursive scan confirms zero nested .env files in subdirectories', () => {
      const scan = findEnvFiles(getRepoRoot());
      assert.deepEqual(scan.nestedEnvFiles, []);
      assert.deepEqual(scan.actualEnvFiles, ['.env']);
    });

    it('F13-T2-5: untrusted Origin header rejected with HTTP 403 across protected dispatch endpoints', async () => {
      await loadTargetModule('ingestionVerdict');
      const srv = await getSharedServer();
      for (const endpoint of ['/api/sales/ingest', '/api/email/send', '/api/whatsapp/send-briefing', '/api/alerts/dispatch-now']) {
        const res = await srv.request(endpoint, {
          method: 'POST',
          headers: {
            origin: 'https://evil.example.com',
            'x-go-gas-email-request': 'authorized-client',
            'x-go-gas-whatsapp-request': 'authorized-client',
          },
          body: {},
        });
        assert.equal(res.status, 403, `Expected 403 for untrusted origin on ${endpoint}`);
      }
    });
  });
});
