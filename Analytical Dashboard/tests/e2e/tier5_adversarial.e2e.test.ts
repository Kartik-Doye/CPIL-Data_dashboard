import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  getRepoRoot,
  restoreRuntimeArtifacts,
  snapshotWorkspaceIntegrity,
  verifyWorkspaceIntegrity,
  type WorkspaceIntegritySnapshot,
} from './harness/envGuard.js';
import { createDbAdapter } from './harness/dbAdapter.js';
import { startServerHarness, type ServerHarnessHandle } from './harness/serverHarness.js';
import { buildInboundHandlerInput } from './harness/inboundTestHelper.js';
import { buildDailySalesWorkbookBuffer } from './harness/workbookBuilders.js';
import { loadTargetModule, pickExport, requireExport, resolveRepoFile } from './harness/targetLoader.js';
import { buildExecutiveTelemetryFixture, buildStationRecord } from './harness/telemetryFixtures.js';
import { installFetchInterceptor } from './harness/mockTransports.js';

import {
  VALID_INDIAN_STATES,
  normalizeStateCode,
} from '../../src/engine/analyticsViews.js';
import { buildExecutiveEmail } from '../../src/engine/emailReport.js';
import {
  generateExecutiveRecommendations,
  getAiAdvisorConfigStatus,
  verifyAndGroundAiOutput,
} from '../../src/engine/recommendationAdvisor.js';
import { buildRecommendationEvidencePack } from '../../src/engine/recommendationEvidence.js';
import { normalizeIndianPhone } from '../../src/engine/stationContactMapping.js';
import type { StationFieldNote } from '../../src/types.js';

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

describe('Tier 5 E2E: Adversarial White-Box Hardening (T5-01..T5-16)', () => {
  it('T5-01 (R1): Weekend/holiday gap increments ignored_days and merges duplicate action_key without collapsing Supply Chain', async () => {
    const mod = await loadTargetModule('actionLedger');
    const reconcile = pickExport<Function>(mod, ['reconcileActionLedger'], 'actionLedger');

    const fri = await reconcile({
      saleDate: '2026-12-04',
      p1Recommendations: [
        {
          id: 'R-CMD-1',
          persona: 'cmd',
          priority: 'P1 - Immediate',
          scope_type: 'Station',
          target_entity: 'Z001',
          erp_code: 'Z001',
          tm: 'Ravi Salvi',
          decision_title: 'Reopen Z001 zero sale',
          evidence_ids: ['EV-A'],
          what_happens_if_done: { conservative_litres_30d: 15000, conservative_rs_30d: 1170000 },
        },
        {
          id: 'R-SALES-1',
          persona: 'sales',
          priority: 'P1 - Immediate',
          scope_type: 'Station',
          target_entity: 'Z001',
          erp_code: 'Z001',
          tm: 'Ravi Salvi',
          decision_title: 'Audit Z001 zero sale',
          evidence_ids: ['EV-B'],
          what_happens_if_done: { conservative_litres_30d: 60000, conservative_rs_30d: 4680000 },
        },
        {
          id: 'R-LOG-1',
          persona: 'logistics',
          priority: 'P1 - Immediate',
          scope_type: 'Supply Chain',
          target_entity: 'Z001',
          erp_code: 'Z001',
          tm: 'Ravi Salvi',
          decision_title: 'Dispatch tanker to Z001',
          evidence_ids: ['EV-C'],
        },
      ],
      stationRows: [
        buildStationRecord({
          erp_code: 'Z001',
          sale_qty: 0,
          prior_active_burn_lpd: 1000,
          effective_rsp: 78,
          sale_date: '2026-12-04',
        }),
      ],
      tmRows: [],
      previousLedgerEntries: [],
    });

    assert.equal(fri.entries.length, 2);
    const stationEntryFri = fri.entries.find((e: any) => e.action_key === 'P1:STATION:Z001');
    const scEntryFri = fri.entries.find((e: any) => e.action_key === 'P1:SUPPLY_CHAIN:Z001');
    assert.ok(stationEntryFri, 'Expected merged P1:STATION:Z001 entry');
    assert.ok(scEntryFri, 'Expected distinct P1:SUPPLY_CHAIN:Z001 entry');
    assert.deepEqual(stationEntryFri.evidence_ids.sort(), ['EV-A', 'EV-B']);
    assert.equal(stationEntryFri.daily_impact_rs, 78000);

    const mon = await reconcile({
      saleDate: '2026-12-07',
      p1Recommendations: [
        {
          id: 'R-CMD-2',
          persona: 'cmd',
          priority: 'P1 - Immediate',
          scope_type: 'Station',
          target_entity: 'Z001',
          erp_code: 'Z001',
          tm: 'Ravi Salvi',
          decision_title: 'Reopen Z001 zero sale',
          evidence_ids: ['EV-A'],
        },
      ],
      stationRows: [
        buildStationRecord({
          erp_code: 'Z001',
          sale_qty: 0,
          prior_active_burn_lpd: 1000,
          effective_rsp: 78,
          days_left: 1.0,
          smart_days_left: 1.0,
          sale_date: '2026-12-07',
        }),
      ],
      tmRows: [],
      previousLedgerEntries: fri.entries,
    });

    const stationEntryMon = mon.entries.find((e: any) => e.action_key === 'P1:STATION:Z001');
    assert.ok(stationEntryMon);
    assert.equal(stationEntryMon.ignored_days, 2);
    assert.equal(stationEntryMon.cumulative_loss_rs, 156000);
    assert.match(stationEntryMon.counter_label, /Ignored for 2 days.*since Friday/);
  });

  it('T5-02 (R1/B7): PG action_ledger preserves immutable CLOSED history on re-open and refuses closing NaN supply_chain cover', async () => {
    const mod = await loadTargetModule('actionLedger');
    const reconcile = pickExport<Function>(mod, ['reconcileActionLedger'], 'actionLedger');
    const createPgStore = pickExport<Function>(mod, ['createPgActionLedgerStore'], 'actionLedger');

    const adapter = await createDbAdapter({ forceShim: true });
    try {
      const sql1 = fs.readFileSync(resolveRepoFile('Manual Work/01_create_table.sql'), 'utf-8');
      const sql3 = fs.readFileSync(resolveRepoFile('Manual Work/03_station_contact_mapping.sql'), 'utf-8');
      const sql4 = fs.readFileSync(resolveRepoFile('Manual Work/04_action_ledger_and_bot.sql'), 'utf-8');
      await adapter.executeScript(`${sql1}\n${sql3}\n${sql4}`, 'admin');

      const pgStore = createPgStore({
        query: adapter.queryReader,
        queryLoader: adapter.queryLoader,
        withLoaderTransaction: adapter.withLoaderTransaction,
        isLoaderConfigured: () => true,
      });

      const p1Zero = [
        {
          id: 'R-Z001',
          persona: 'cmd',
          priority: 'P1 - Immediate',
          scope_type: 'Station',
          target_entity: 'Z001',
          erp_code: 'Z001',
          tm: 'Ravi Salvi',
          decision_title: 'Reopen Z001 zero sale',
          evidence_ids: ['EV-1'],
        },
      ];

      // Day 1 open
      const d1 = await reconcile({
        saleDate: '2026-12-01',
        p1Recommendations: p1Zero,
        stationRows: [buildStationRecord({ erp_code: 'Z001', sale_qty: 0, prior_active_burn_lpd: 1200, sale_date: '2026-12-01' })],
        tmRows: [],
        previousLedgerEntries: await pgStore.loadEntries(),
        store: pgStore,
      });
      assert.equal(d1.entries.length, 1);

      // Day 2 close
      await reconcile({
        saleDate: '2026-12-02',
        p1Recommendations: [],
        stationRows: [buildStationRecord({ erp_code: 'Z001', sale_qty: 1200, sale_date: '2026-12-02' })],
        tmRows: [],
        previousLedgerEntries: await pgStore.loadEntries(),
        store: pgStore,
      });

      const afterCloseRows = await adapter.queryReader<any>(
        `SELECT action_key, status, to_char(closed_date, 'YYYY-MM-DD') AS closed_date, recovered_litres::float AS recovered_litres FROM action_ledger ORDER BY id ASC`,
      );
      assert.equal(afterCloseRows.length, 1);
      assert.equal(afterCloseRows[0].status, 'CLOSED');
      assert.equal(afterCloseRows[0].closed_date, '2026-12-02');
      assert.equal(afterCloseRows[0].recovered_litres, 1200);

      // Day 5 re-open in PG
      await reconcile({
        saleDate: '2026-12-05',
        p1Recommendations: p1Zero,
        stationRows: [buildStationRecord({ erp_code: 'Z001', sale_qty: 0, prior_active_burn_lpd: 1200, sale_date: '2026-12-05' })],
        tmRows: [],
        previousLedgerEntries: await pgStore.loadEntries(),
        store: pgStore,
      });

      const afterReopenRows = await adapter.queryReader<any>(
        `SELECT action_key, status, to_char(first_flagged_date, 'YYYY-MM-DD') AS first_flagged_date, to_char(closed_date, 'YYYY-MM-DD') AS closed_date, recovered_litres::float AS recovered_litres, ignored_days FROM action_ledger ORDER BY id ASC`,
      );
      assert.equal(afterReopenRows.length, 2, 'Re-opening Z001 must preserve historical CLOSED row alongside new OPEN episode');
      const closedRow = afterReopenRows.find((r) => r.status === 'CLOSED');
      const openRow = afterReopenRows.find((r) => r.status === 'OPEN');
      assert.ok(closedRow);
      assert.equal(closedRow.closed_date, '2026-12-02');
      assert.equal(closedRow.recovered_litres, 1200);
      assert.ok(openRow);
      assert.equal(openRow.first_flagged_date, '2026-12-05');
      assert.equal(openRow.closed_date, null);
      assert.equal(openRow.recovered_litres, 0);
      assert.equal(openRow.ignored_days, 1);

      // Day 6 continues incrementing the reopened OPEN episode without touching CLOSED row
      await reconcile({
        saleDate: '2026-12-06',
        p1Recommendations: p1Zero,
        stationRows: [buildStationRecord({ erp_code: 'Z001', sale_qty: 0, prior_active_burn_lpd: 1200, sale_date: '2026-12-06' })],
        tmRows: [],
        previousLedgerEntries: await pgStore.loadEntries(),
        store: pgStore,
      });
      const day6Rows = await adapter.queryReader<any>(
        `SELECT status, ignored_days, to_char(closed_date, 'YYYY-MM-DD') AS closed_date FROM action_ledger ORDER BY id ASC`,
      );
      assert.equal(day6Rows.find((r) => r.status === 'CLOSED')?.closed_date, '2026-12-02');
      assert.equal(day6Rows.find((r) => r.status === 'OPEN')?.ignored_days, 2);

      // NaN supply_chain cover must stay OPEN rather than falsely closing as "Tank cover restored"
      const scDay1 = await reconcile({
        saleDate: '2026-12-01',
        p1Recommendations: [
          {
            id: 'R-SC-NAN',
            persona: 'logistics',
            priority: 'P1 - Immediate',
            scope_type: 'Supply Chain',
            target_entity: 'SC_NAN',
            erp_code: 'SC_NAN',
            tm: 'Ravi Salvi',
            decision_title: 'Urgent stock cover SC_NAN',
            evidence_ids: ['EV-SC'],
          },
        ],
        stationRows: [buildStationRecord({ erp_code: 'SC_NAN', sale_qty: 900, days_left: 1.1, smart_days_left: 1.1 })],
        tmRows: [],
        previousLedgerEntries: [],
      });
      const scDay2 = await reconcile({
        saleDate: '2026-12-02',
        p1Recommendations: [],
        stationRows: [
          buildStationRecord({
            erp_code: 'SC_NAN',
            sale_qty: 900,
            days_left: Number.NaN,
            smart_days_left: undefined,
          }),
        ],
        tmRows: [],
        previousLedgerEntries: scDay1.entries,
      });
      assert.equal(scDay2.entries[0].status, 'OPEN');
      assert.notEqual(scDay2.entries[0].closed_reason, 'Tank cover restored');
    } finally {
      await adapter.close();
    }
  });

  it('T5-03 (R2/B5): Unit economics sanitizes Infinity/negative collections and flags partial paytm & scheme_as_per_ho gaps', async () => {
    const mod = await loadTargetModule('unitEconomics');
    const compute = pickExport<Function>(mod, ['computeNetContributionAndCashRisk'], 'unitEconomics');

    const res = compute([
      buildStationRecord({
        erp_code: 'INF1',
        sale_qty: Number.POSITIVE_INFINITY,
        net_total_collection: -500,
        collection: 78000,
        paytm: 40000,
        net_cash_collection: 38000,
        scheme: 1000,
        scheme_as_per_ho: 500,
      }),
      buildStationRecord({
        erp_code: 'PARTIAL1',
        sale_qty: 1000,
        net_total_collection: 50000,
        collection: 50000,
        paytm: 0,
        net_cash_collection: 5000,
        scheme: 1000,
        scheme_as_per_ho: 0,
      }),
    ]);

    assert.equal(Number.isFinite(res.netContribution.totalSaleLitres), true);
    assert.equal(res.netContribution.totalSaleLitres, 1000);
    assert.equal(res.cashRisk.totalCollectionRs, 128000);
    assert.ok(
      res.netContribution.missing_data_flags.some(
        (f: any) => f.field === 'sale_qty' && f.erp_code === 'INF1',
      ),
    );
    assert.ok(
      res.cashRisk.missing_data_flags.some(
        (f: any) => f.field === 'paytm' && f.erp_code === 'PARTIAL1',
      ),
      'Must emit station-level paytm MissingDataFlag when paytm=0, cash>0, and netTotal>cash+1',
    );
    assert.ok(
      res.netContribution.missing_data_flags.some(
        (f: any) => f.field === 'scheme_as_per_ho' && f.erp_code === 'PARTIAL1',
      ),
      'Must emit per-station scheme_as_per_ho flag when scheme>0 && !(scheme_as_per_ho>0)',
    );
    const partialItem = res.netContribution.topMarginDragStations.find((i: any) => i.erp_code === 'PARTIAL1');
    assert.equal(partialItem?.scheme_ho_variance_rs ?? null, null);
  });

  it('T5-04 (R2/B6): Morning Stories handles all-zero network and Infinity sale_qty without +Infin,ity L', async () => {
    const mod = await loadTargetModule('morningStories');
    const buildStories = pickExport<Function>(mod, ['buildMorningStories'], 'morningStories');

    const zeroStn = buildStationRecord({
      erp_code: 'Z1',
      sale_qty: 0,
      collection: 0,
      net_total_collection: 0,
      paytm: 0,
      net_cash_collection: 0,
    });
    const zeroTel = buildExecutiveTelemetryFixture({
      stations: [zeroStn],
      overrides: { top_performing_stations: [zeroStn] },
    });
    const zeroCards = buildStories(zeroTel);
    const zeroRb = zeroCards.find((c: any) => c.category === 'record_breaker');
    assert.equal(zeroRb.hasSufficientData, false);
    assert.equal(zeroRb.headline, 'No active station sales recorded');

    const infStn = buildStationRecord({
      erp_code: 'INF_S1',
      sale_qty: Number.POSITIVE_INFINITY,
      prev_day_sale_qty: 1000,
    });
    const infTel = buildExecutiveTelemetryFixture({
      stations: [infStn],
      overrides: { top_performing_stations: [infStn] },
    });
    const infCards = buildStories(infTel);
    for (const card of infCards) {
      const joined = `${card.headline} ${card.metricValue} ${card.subtext}`;
      assert.equal(/Infin/i.test(joined), false, `Found non-finite output in card ${card.category}: ${joined}`);
    }
  });

  it('T5-05 (R2): Morning Stories deterministic tie-breaking and sparse history insufficient-data surfacing', async () => {
    const mod = await loadTargetModule('morningStories');
    const buildStories = pickExport<Function>(mod, ['buildMorningStories'], 'morningStories');

    const sA = buildStationRecord({
      erp_code: 'A1',
      alds_name: 'Alpha Hub',
      sale_qty: 2000,
      dod_delta_qty: 500,
      paytm: 0,
      net_cash_collection: 0,
    });
    const sB = buildStationRecord({
      erp_code: 'B1',
      alds_name: 'Beta Hub',
      sale_qty: 1800,
      dod_delta_qty: 500,
      paytm: 0,
      net_cash_collection: 0,
    });

    const tel = buildExecutiveTelemetryFixture({
      stations: [sA, sB],
      overrides: {
        top_declining_stations: [],
        stockout_risk_stations: [],
        cash_risk: {
          asOfDate: '2026-12-01',
          totalCollectionRs: 0,
          totalDigitalRs: 0,
          totalCashExposureRs: 0,
          networkCashPct: 0,
          networkDigitalPct: 0,
          highRiskStationCount: 0,
          digitalToCashShiftCount: 0,
          collectionMismatchCount: 0,
          flaggedStations: [],
          missing_data_flags: [],
        },
        tm_gamification: {
          asOfDate: '2026-12-01',
          previousDate: '2026-11-30',
          trophyPeriodLabel: '2026-12-01',
          entries: [
            {
              tm: 'TM One',
              primaryState: 'MH',
              rank: 1,
              previousRank: 3,
              rankDelta: 2,
              rankDeltaLabel: '▲2',
              streakDays: 2,
              streakLabel: '🔥2d',
              nextRankTm: null,
              nextRankGapLitres: null,
              nextRankGapStations: null,
              nextRankGapLabel: null,
              mtdPct: 105,
              digitalPct: 60,
              totalSaleQty: 5000,
              dailyTarget: 4500,
            },
            {
              tm: 'TM Two',
              primaryState: 'KA',
              rank: 2,
              previousRank: 4,
              rankDelta: 2,
              rankDeltaLabel: '▲2',
              streakDays: 0,
              streakLabel: '',
              nextRankTm: 'TM One',
              nextRankGapLitres: 200,
              nextRankGapStations: 1,
              nextRankGapLabel: '1 Station Away',
              mtdPct: 99,
              digitalPct: 55,
              totalSaleQty: 4000,
              dailyTarget: 4100,
            },
          ],
          trophies: [],
        },
      },
    });

    const cards1 = buildStories(tel);
    const cards2 = buildStories(tel);
    assert.deepEqual(cards1, cards2);
    assert.deepEqual(
      cards1.map((c: any) => c.category),
      ['record_breaker', 'biggest_crash', 'rank_climber', 'cash_red_flag', 'dry_out_countdown'],
    );
    const cashCard = cards1.find((c: any) => c.category === 'cash_red_flag');
    assert.equal(cashCard.hasSufficientData, false);
    assert.ok(cashCard.insufficientDataReason);
  });

  it('T5-06 (R3): Phone normalization accepts Indian formats/JID suffixes and blocks international/group/@lid spoofing', async () => {
    const inboundMod = await loadTargetModule('whatsappInbound');
    const handleInbound = pickExport<Function>(inboundMod, ['handleInboundWhatsAppMessage'], 'whatsappInbound');

    assert.equal(normalizeIndianPhone('+91 98765-43210'), '919876543210');
    assert.equal(normalizeIndianPhone('09876543210'), '919876543210');
    assert.equal(normalizeIndianPhone('0091 98765 43210'), '919876543210');
    assert.equal(normalizeIndianPhone('919876543210:2@c.us'), '919876543210');
    assert.equal(normalizeIndianPhone('+1 9876543210'), null);
    assert.equal(normalizeIndianPhone('+44 9876543210'), null);
    assert.equal(normalizeIndianPhone('919876543210@lid'), null);
    assert.equal(normalizeIndianPhone('919876543210@g.us'), null);
    assert.equal(normalizeIndianPhone('5876543210'), null);

    const adapter = await createDbAdapter({ forceShim: true });
    try {
      const sql1 = fs.readFileSync(resolveRepoFile('Manual Work/01_create_table.sql'), 'utf-8');
      const sql3 = fs.readFileSync(resolveRepoFile('Manual Work/03_station_contact_mapping.sql'), 'utf-8');
      const sql4 = fs.readFileSync(resolveRepoFile('Manual Work/04_action_ledger_and_bot.sql'), 'utf-8');
      await adapter.executeScript(`${sql1}\n${sql3}\n${sql4}`, 'admin');

      const tel = buildExecutiveTelemetryFixture();
      const mappings = [
        { erpCode: 'DODO4', stationName: 'Erode Bypass ALDS', state: 'TN', region: 'South', tm: 'Elango R', tmPhone: '9876543210' },
      ];

      for (const spoofed of ['+1 9876543210', '919876543210@lid']) {
        const res = await handleInbound(
          buildInboundHandlerInput({
            fromPhone: spoofed,
            body: '1 DODO4',
            telemetry: tel,
            mappings,
            db: adapter,
          }),
        );
        assert.equal(res.authorized, false);
        assert.equal(res.mutatedDb, false);
      }
      const notes = await adapter.queryReader('SELECT * FROM station_field_notes');
      assert.equal(notes.length, 0);
    } finally {
      await adapter.close();
    }
  });

  it('T5-07 (R3/B8): Command 2 strips NUL control bytes before PG write, escapes XSS, and preserves 9-bullet email invariant', async () => {
    const inboundMod = await loadTargetModule('whatsappInbound');
    const drawerMod = await loadTargetModule('Station360Drawer');
    const handleInbound = pickExport<Function>(inboundMod, ['handleInboundWhatsAppMessage'], 'whatsappInbound');
    const Drawer = requireExport<React.ComponentType<any>>(drawerMod, 'Station360Drawer', 'Station360Drawer');

    const adapter = await createDbAdapter({ forceShim: true });
    try {
      const sql1 = fs.readFileSync(resolveRepoFile('Manual Work/01_create_table.sql'), 'utf-8');
      const sql3 = fs.readFileSync(resolveRepoFile('Manual Work/03_station_contact_mapping.sql'), 'utf-8');
      const sql4 = fs.readFileSync(resolveRepoFile('Manual Work/04_action_ledger_and_bot.sql'), 'utf-8');
      await adapter.executeScript(`${sql1}\n${sql3}\n${sql4}`, 'admin');

      const tel = buildExecutiveTelemetryFixture();
      const mappings = [
        { erpCode: 'DODO4', stationName: 'Erode Bypass ALDS', state: 'TN', region: 'South', tm: 'Elango R', tmPhone: '9876543210' },
      ];
      const malicious = "2 • Tanker\u0000delayed '; DROP TABLE station_field_notes;-- <script>alert(9)</script>";
      const res = await handleInbound(
        buildInboundHandlerInput({
          fromPhone: '919876543210@c.us',
          body: malicious,
          telemetry: tel,
          mappings,
          db: adapter,
        }),
      );
      assert.equal(res.authorized, true);
      assert.equal(res.commandType, '2');
      assert.equal(res.mutatedDb, true);

      const notes = await adapter.queryReader<StationFieldNote>('SELECT * FROM station_field_notes');
      assert.equal(notes.length, 1);
      assert.equal((notes[0].reason_text || '').includes('\u0000'), false, 'NUL byte must be stripped before DB write');
      const inboundLogs = await adapter.queryReader<any>('SELECT * FROM whatsapp_inbound_log');
      assert.equal(inboundLogs.length, 1);
      assert.equal(String(inboundLogs[0].raw_body || '').includes('\u0000'), false, 'NUL byte must be stripped from raw_body');

      const drawerHtml = renderToStaticMarkup(
        React.createElement(Drawer, {
          station: buildStationRecord({ erp_code: 'DODO4', latest_field_notes: notes }),
          onClose: () => {},
        }),
      );
      assert.equal(/<script>/i.test(drawerHtml), false);

      const baseEmail = buildExecutiveEmail(tel);
      const baseBullets = (baseEmail.text.match(/•/g) || []).length;
      assert.equal(baseBullets, 9);
      const emailWithNotes = buildExecutiveEmail({
        ...tel,
        recent_field_notes: notes,
      });
      assert.equal(/<script>/i.test(emailWithNotes.html), false);
      const xssBullets = (emailWithNotes.text.match(/•/g) || []).length;
      assert.equal(xssBullets, baseBullets);
    } finally {
      await adapter.close();
    }
  });

  it('T5-08 (R3): MY command handles 0-station TM, tied #1 tiebreaker, coordinator portfolio, and blocks cross-TM command 1', async () => {
    const inboundMod = await loadTargetModule('whatsappInbound');
    const handleInbound = pickExport<Function>(inboundMod, ['handleInboundWhatsAppMessage'], 'whatsappInbound');

    const adapter = await createDbAdapter({ forceShim: true });
    try {
      const sql1 = fs.readFileSync(resolveRepoFile('Manual Work/01_create_table.sql'), 'utf-8');
      const sql3 = fs.readFileSync(resolveRepoFile('Manual Work/03_station_contact_mapping.sql'), 'utf-8');
      const sql4 = fs.readFileSync(resolveRepoFile('Manual Work/04_action_ledger_and_bot.sql'), 'utf-8');
      await adapter.executeScript(`${sql1}\n${sql3}\n${sql4}`, 'admin');

      const tel = buildExecutiveTelemetryFixture({
        stations: [
          buildStationRecord({
            erp_code: 'DODO4',
            alds_name: 'Erode Bypass ALDS',
            state: 'TN',
            tm: 'Elango R',
            coordinator: 'Bhavna',
            sale_qty: 2200,
            daily_target: 2000,
          }),
          buildStationRecord({
            erp_code: 'LOW1',
            alds_name: 'Mysore Ring ALDS',
            state: 'KA',
            tm: 'Tied TM',
            coordinator: 'Bhavna',
            sale_qty: 2200,
            daily_target: 2000,
          }),
        ],
        tmSummary: [
          {
            tm: 'Elango R',
            coordinator: 'Bhavna',
            stations: 1,
            total_sale_qty: 2200,
            total_collection: 171600,
            avg_daily_sale: 2200,
            zero_sale_count: 0,
            efficiency_pct: 110,
            daily_target: 2000,
            mtd_achievement_pct: 108,
            primary_state: 'TN',
          },
          {
            tm: 'Tied TM',
            coordinator: 'Bhavna',
            stations: 1,
            total_sale_qty: 2200,
            total_collection: 171600,
            avg_daily_sale: 2200,
            zero_sale_count: 0,
            efficiency_pct: 110,
            daily_target: 2000,
            mtd_achievement_pct: 104,
            primary_state: 'MH',
          },
          {
            tm: 'ZeroStn TM',
            coordinator: 'OtherCoord',
            stations: 0,
            total_sale_qty: 0,
            total_collection: 0,
            avg_daily_sale: 0,
            zero_sale_count: 0,
            efficiency_pct: 0,
            daily_target: 300,
            mtd_achievement_pct: 0,
            primary_state: 'KA',
          },
        ],
      });

      const mappings = [
        { erpCode: 'DODO4', stationName: 'Erode Bypass ALDS', state: 'TN', region: 'South', tm: 'Elango R', tmPhone: '9876543210', coordinator: 'Bhavna', coordinatorPhone: '9811122233' },
        { erpCode: 'LOW1', stationName: 'Mysore Ring ALDS', state: 'KA', region: 'South', tm: 'Tied TM', tmPhone: '9822233344', coordinator: 'Bhavna', coordinatorPhone: '9811122233' },
        { erpCode: 'EMPTY1', stationName: 'Zero Snapshot', state: 'KA', region: 'South', tm: 'ZeroStn TM', tmPhone: '9833344455' },
      ];

      const zeroRes = await handleInbound(
        buildInboundHandlerInput({
          fromPhone: '919833344455@c.us',
          body: 'MY',
          telemetry: tel,
          mappings,
          db: adapter,
        }),
      );
      assert.equal(zeroRes.authorized, true);
      assert.equal(/NaN|Infinity/i.test(zeroRes.replySent || ''), false);

      const tiedRes = await handleInbound(
        buildInboundHandlerInput({
          fromPhone: '919822233344@c.us',
          body: 'MY',
          telemetry: tel,
          mappings,
          db: adapter,
        }),
      );
      assert.match(tiedRes.replySent || '', /\+1 L/);

      const coordRes = await handleInbound(
        buildInboundHandlerInput({
          fromPhone: '919811122233@c.us',
          body: 'MY',
          telemetry: tel,
          mappings,
          db: adapter,
        }),
      );
      assert.match(coordRes.replySent || '', /Elango R/);
      assert.match(coordRes.replySent || '', /Tied TM/);

      const crossTm = await handleInbound(
        buildInboundHandlerInput({
          fromPhone: '919822233344@c.us',
          body: '1 DODO4',
          telemetry: tel,
          mappings,
          db: adapter,
        }),
      );
      assert.equal(crossTm.mutatedDb, false);
      assert.match(crossTm.errorMessage || '', /not mapped/i);
    } finally {
      await adapter.close();
    }
  });

  it('T5-09 (R4/B9): Normalizes Elango R variants strictly to TN and preserves Nov->Dec month-rollover streaks', async () => {
    const gamMod = await loadTargetModule('tmGamification');
    const computeGam = pickExport<Function>(gamMod, ['computeTmGamification'], 'tmGamification');

    assert.equal(normalizeStateCode('Elango R'), 'TN');
    assert.equal(normalizeStateCode('Elango'), 'TN');
    assert.equal(normalizeStateCode('ELANGO  R'), 'TN');
    assert.equal(VALID_INDIAN_STATES.has('ELANGO R'), false);
    assert.equal(VALID_INDIAN_STATES.has('ELANGO'), false);

    const tel = buildExecutiveTelemetryFixture({ date: '2026-12-01' });
    const gam = computeGam({
      currentTms: tel.tm_summary,
      previousDayTms: tel.tm_summary,
      dailyTmHistory: [
        { date: '2026-11-29', tm: 'Elango R', total_sale_qty: 2100, daily_target: 2000, efficiency_pct: 105 },
        { date: '2026-11-30', tm: 'Elango R', total_sale_qty: 2150, daily_target: 2000, efficiency_pct: 107.5 },
        { date: '2026-12-01', tm: 'Elango R', total_sale_qty: 2200, daily_target: 2000, efficiency_pct: 110 },
      ],
      asOfDate: '2026-12-01',
    });

    const elango = gam.entries.find((e: any) => e.tm === 'Elango R');
    assert.ok(elango);
    assert.equal(elango.primaryState, 'TN');
    assert.equal(elango.streakDays, 3);
  });

  it('T5-10 (R4): SalesUploadModal SSR renders Dispatch Alerts Now, elapsedMs, litres, and alerts with initialVerdict', async () => {
    const modalMod = await loadTargetModule('SalesUploadModal');
    const Modal = requireExport<React.ComponentType<any>>(modalMod, 'SalesUploadModal', 'SalesUploadModal');

    const srv = await getSharedServer();
    const d1Buf = await buildDailySalesWorkbookBuffer('day1');
    const d2Buf = await buildDailySalesWorkbookBuffer('day2');
    await srv.request('/api/sales/ingest', {
      method: 'POST',
      headers: { 'x-go-gas-email-request': 'authorized-client' },
      body: { fileName: 'day1.xlsx', base64Data: d1Buf.toString('base64') },
    });
    const d2Res = await srv.request('/api/sales/ingest', {
      method: 'POST',
      headers: { 'x-go-gas-email-request': 'authorized-client' },
      body: { fileName: 'day2.xlsx', base64Data: d2Buf.toString('base64') },
    });
    assert.equal(d2Res.status, 200);
    const verdict = d2Res.json().verdict;
    assert.ok(verdict && verdict.alerts.length > 0);

    const html = renderToStaticMarkup(
      React.createElement(Modal, {
        isOpen: true,
        onClose: () => {},
        onUploadSuccess: () => {},
        initialVerdict: verdict,
      }),
    );
    assert.match(html, /Dispatch Alerts Now/i);
    assert.ok(html.includes(`${verdict.elapsedMs}ms`));
    const formattedLitres = Math.round(verdict.totalLitres).toLocaleString('en-IN');
    assert.ok(html.includes(formattedLitres), `Expected ${formattedLitres} in modal HTML`);
    assert.ok(html.includes(verdict.alerts[0].title), `Expected alert title "${verdict.alerts[0].title}" in modal HTML`);
  });

  it('T5-11 (R4/B4): POST /api/alerts/dispatch-now survives reverse WA failure and rejects malformed verdict with HTTP 400', async () => {
    const verdictMod = await loadTargetModule('ingestionVerdict');
    const fmtWa = pickExport<Function>(verdictMod, ['formatIngestionVerdictWhatsApp'], 'ingestionVerdict');
    assert.doesNotThrow(() => fmtWa({} as any));

    const srv = await getSharedServer();
    const d1Buf = await buildDailySalesWorkbookBuffer('day1');
    await srv.request('/api/sales/ingest', {
      method: 'POST',
      headers: { 'x-go-gas-email-request': 'authorized-client' },
      body: { fileName: 'day1.xlsx', base64Data: d1Buf.toString('base64') },
    });

    await srv.setTransportBehavior({ failWhatsAppWith: 'Mock 502 Bad Gateway' });
    const partialRes = await srv.request('/api/alerts/dispatch-now', {
      method: 'POST',
      headers: { 'x-go-gas-whatsapp-request': 'authorized-client' },
      body: { saleDate: '2026-12-01' },
    });
    assert.equal(partialRes.status, 200);
    assert.equal(partialRes.json().whatsapp.ok, false);
    assert.equal(partialRes.json().email.ok, true);

    await srv.setTransportBehavior({});
    for (const badVerdict of [{}, [], 'bad-verdict']) {
      const badRes = await srv.request('/api/alerts/dispatch-now', {
        method: 'POST',
        headers: { 'x-go-gas-whatsapp-request': 'authorized-client' },
        body: { saleDate: '2026-12-01', verdict: badVerdict },
      });
      assert.equal(badRes.status, 400, `Expected HTTP 400 for malformed verdict: ${JSON.stringify(badVerdict)}`);
    }

    const disabledSrv = await startServerHarness({
      usePgShim: true,
      nodeEnv: 'production',
      extraEnv: { WHATSAPP_ENABLED: 'false' },
    });
    try {
      await disabledSrv.request('/api/sales/ingest', {
        method: 'POST',
        headers: { 'x-go-gas-email-request': 'authorized-client' },
        body: { fileName: 'day1.xlsx', base64Data: d1Buf.toString('base64') },
      });
      const resDisabled = await disabledSrv.request('/api/alerts/dispatch-now', {
        method: 'POST',
        headers: { 'x-go-gas-whatsapp-request': 'authorized-client' },
        body: { saleDate: '2026-12-01' },
      });
      assert.equal(resDisabled.status, 200);
      assert.equal(resDisabled.json().whatsapp.ok, false);
      assert.equal(resDisabled.json().whatsapp.status, 'disabled');
      assert.equal(resDisabled.json().email.ok, true);
    } finally {
      await disabledSrv.stop();
    }
  });

  it('T5-12 (R5/B3): verifyAndGroundAiOutput rejects ungrounded SOP/ignored numbers and sanitizes spoofed state/erp_code', () => {
    const tel = buildExecutiveTelemetryFixture();
    const pack = buildRecommendationEvidencePack(tel);
    const stnEv = pack.evidence_ledger.find((e) => Boolean(e.erp_code)) ?? pack.evidence_ledger[0];
    const validNum = Math.round(
      Object.values(stnEv.metrics).find((v) => Number.isFinite(v) && v > 0) ?? 100,
    );

    const out = verifyAndGroundAiOutput(
      {
        recommendations: [
          {
            persona: 'cmd',
            priority: 'P1 - Immediate',
            scope_type: 'Station',
            target_entity: stnEv.subject,
            erp_code: 'FAKE999',
            state: 'Ravi Salvi',
            decision_title: `Review ${stnEv.subject}`,
            action_plan: `Verify metric ${validNum} immediately.`,
            reason_why: `Observed metric ${validNum}.`,
            proof_summary: `Metric ${validNum} recorded.`,
            standard_operating_practice: 'Freeze station for 14 days and collect Rs 50,000 penalty.',
            evidence_ids: [stnEv.id],
          },
          {
            persona: 'sales',
            priority: 'P1 - Immediate',
            scope_type: 'Station',
            target_entity: stnEv.subject,
            decision_title: `Audit ${stnEv.subject}`,
            action_plan: `Inspect metric ${validNum}.`,
            reason_why: `Observed metric ${validNum}.`,
            proof_summary: `Metric ${validNum} recorded.`,
            what_happens_if_ignored: 'Guaranteed loss of 88,888 L next week.',
            evidence_ids: [stnEv.id],
          },
          {
            persona: 'logistics',
            priority: 'P1 - Immediate',
            scope_type: 'Station',
            target_entity: stnEv.subject,
            erp_code: 'FAKE999',
            state: 'Ravi Salvi',
            decision_title: `Monitor ${stnEv.subject}`,
            action_plan: `Check metric ${validNum}.`,
            reason_why: `Observed metric ${validNum}.`,
            proof_summary: `Metric ${validNum} recorded.`,
            evidence_ids: [stnEv.id],
          },
        ],
      },
      pack,
    );

    assert.equal(out.audit.zero_assumption_enforced, true);
    assert.equal(out.audit.rejected_unbacked_cards, 2);
    assert.equal(out.audit.verified_ai_cards_accepted, 1);
    const acceptedLog = out.recommendations.find((r) => r.id.startsWith('AI-'));
    assert.ok(acceptedLog);
    assert.notEqual(acceptedLog.erp_code, 'FAKE999');
    assert.equal(acceptedLog.erp_code, stnEv.erp_code);
    assert.notEqual(acceptedLog.state, 'Ravi Salvi');
    if (acceptedLog.state) {
      assert.equal(VALID_INDIAN_STATES.has(acceptedLog.state), true);
    }
  });

  it('T5-13 (R5): Gemini AQ. vs AIza routing, key masking, and non-leakage on 401/403 fallback', async () => {
    const tel = buildExecutiveTelemetryFixture();
    const prevKey = process.env.GEMINI_API_KEY;
    const secretVertex = 'AQ.SecretVertexKey9999';
    const secretStudio = 'AIzaSecretStudioKey8888';

    const ctrl = installFetchInterceptor({
      geminiResponder: (_call, attemptIndex) => {
        if (attemptIndex === 1 || attemptIndex === 2) {
          return {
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
          };
        }
        return {
          status: 401,
          body: { error: { message: 'API key invalid' } },
        };
      },
    });

    try {
      process.env.GEMINI_API_KEY = secretVertex;
      const stVertex = getAiAdvisorConfigStatus();
      assert.equal(stVertex.geminiEndpointType, 'vertex_express');
      assert.equal(stVertex.geminiKeyMasked.includes(secretVertex), false);
      await generateExecutiveRecommendations(tel, { forceRefresh: true, overrideProvider: 'gemini', injectedHistory: null });
      assert.match(ctrl.geminiCalls[0].url, /aiplatform\.googleapis\.com/);

      process.env.GEMINI_API_KEY = secretStudio;
      const stStudio = getAiAdvisorConfigStatus();
      assert.equal(stStudio.geminiEndpointType, 'ai_studio');
      assert.equal(stStudio.geminiKeyMasked.includes(secretStudio), false);
      await generateExecutiveRecommendations(tel, { forceRefresh: true, overrideProvider: 'gemini', injectedHistory: null });
      assert.match(ctrl.geminiCalls[1].url, /generativelanguage\.googleapis\.com/);

      const fallbackRep = await generateExecutiveRecommendations(tel, {
        forceRefresh: true,
        overrideProvider: 'gemini',
        injectedHistory: null,
      });
      const serialized = JSON.stringify(fallbackRep);
      assert.equal(serialized.includes(secretStudio), false, 'Raw Gemini API key must never leak into report on 401/403');
      assert.equal(serialized.includes(secretVertex), false);
    } finally {
      ctrl.restore();
      if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevKey;
    }
  });

  it('T5-14 (R5/B1/B2): Server auth blocks unauthenticated /api/settings/benchmarks and Origin-only localhost:9999 bypasses', async () => {
    const srv = await getSharedServer();

    const remoteBench = await srv.request('/api/settings/benchmarks', {
      method: 'POST',
      remoteAddress: '203.0.113.99',
      headers: { origin: 'https://evil.example.com' },
      body: { tmTargets: { 'Elango R': 999999 } },
    });
    assert.equal(remoteBench.status, 403);

    const noHeaderBench = await srv.request('/api/settings/benchmarks', {
      method: 'POST',
      body: { tmTargets: { 'Elango R': 999999 } },
    });
    assert.equal(noHeaderBench.status, 403);

    for (const ep of ['/api/settings/benchmarks', '/api/telemetry/invalidate', '/api/sales/ingest', '/api/alerts/dispatch-now']) {
      const originOnlyBypass = await srv.request(ep, {
        method: 'POST',
        headers: { origin: 'http://localhost:9999' },
        body: {},
      });
      assert.equal(originOnlyBypass.status, 403, `Expected 403 for Origin-only bypass on ${ep}`);

      const crossPortWithHeader = await srv.request(ep, {
        method: 'POST',
        headers: {
          origin: 'http://localhost:9999',
          'x-go-gas-email-request': 'authorized-client',
          'x-go-gas-whatsapp-request': 'authorized-client',
        },
        body: {},
      });
      assert.equal(crossPortWithHeader.status, 403, `Expected 403 for cross-port Origin on ${ep}`);
    }

    const authorizedBench = await srv.request('/api/settings/benchmarks', {
      method: 'POST',
      headers: { 'x-go-gas-email-request': 'authorized-client' },
      body: { tmTargets: { 'Elango R': 2500 }, stationTargets: { DODO4: 2500 } },
    });
    assert.equal(authorizedBench.status, 200);
    assert.equal(authorizedBench.json().success, true);
  });

  it('T5-15 (R5): Rejects malformed upload payloads with 400 and serializes concurrent ingest & telemetry safely', async () => {
    const srv = await getSharedServer();

    const malformedPayloads = [
      { fileName: 'corrupt.xlsx', base64Data: Buffer.from('not-a-zip-archive').toString('base64') },
      { fileName: 'empty.xlsx', base64Data: 'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,' },
      { fileName: 'nonstring.xlsx', base64Data: 12345 },
      { fileName: '../../.env', base64Data: Buffer.from('not-xlsx').toString('base64') },
    ];
    for (const payload of malformedPayloads) {
      const res = await srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: { 'x-go-gas-email-request': 'authorized-client' },
        body: payload,
      });
      assert.equal(res.status, 400, `Expected 400 for malformed payload ${JSON.stringify(payload.fileName)}`);
    }

    const d1Buf = await buildDailySalesWorkbookBuffer('day1');
    const reqBody = { fileName: 'day1.xlsx', base64Data: d1Buf.toString('base64'), replaceExisting: false };
    const [r1, r2] = await Promise.all([
      srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: { 'x-go-gas-email-request': 'authorized-client' },
        body: reqBody,
      }),
      srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: { 'x-go-gas-email-request': 'authorized-client' },
        body: reqBody,
      }),
    ]);
    assert.deepEqual([r1.status, r2.status].sort((a, b) => a - b), [200, 400]);

    const rowsRes = await srv.dbQuery<{ cnt: number }>('SELECT COUNT(*)::int AS cnt FROM sale_tracker');
    assert.equal(Number(rowsRes.rows[0]?.cnt), 7);

    const [t1, t2, t3] = await Promise.all([
      srv.request('/api/telemetry?refresh=true'),
      srv.request('/api/telemetry?refresh=true'),
      srv.request('/api/telemetry?refresh=true'),
    ]);
    assert.deepEqual([t1.status, t2.status, t3.status], [200, 200, 200]);
    assert.equal(t1.json().date, t2.json().date);
    assert.equal(t2.json().date, t3.json().date);
  });

  it('T5-16 (R5): E2E Tiers 1-5 invoke restoreRuntimeArtifacts before verifyWorkspaceIntegrity in top-level after() hooks', () => {
    const repoRoot = getRepoRoot();
    const tierFiles = [
      'Analytical Dashboard/tests/e2e/tier1_features.e2e.test.ts',
      'Analytical Dashboard/tests/e2e/tier2_boundaries.e2e.test.ts',
      'Analytical Dashboard/tests/e2e/tier3_cross_feature.e2e.test.ts',
      'Analytical Dashboard/tests/e2e/tier4_scenarios.e2e.test.ts',
      'Analytical Dashboard/tests/e2e/tier5_adversarial.e2e.test.ts',
    ];
    for (const rel of tierFiles) {
      const src = fs.readFileSync(path.join(repoRoot, rel), 'utf-8');
      const restoreIdx = src.indexOf('restoreRuntimeArtifacts(rootSnapshot)');
      const verifyIdx = src.indexOf('verifyWorkspaceIntegrity(rootSnapshot)');
      assert.ok(restoreIdx !== -1, `${rel} must call restoreRuntimeArtifacts(rootSnapshot) in after()`);
      assert.ok(verifyIdx !== -1, `${rel} must call verifyWorkspaceIntegrity(rootSnapshot) in after()`);
      assert.ok(restoreIdx < verifyIdx, `${rel} must call restoreRuntimeArtifacts before verifyWorkspaceIntegrity`);
    }

    const runtimePath = path.join(repoRoot, '.runtime_settings.json');
    const cachePath = path.join(repoRoot, '.ai_recommendations_cache.json');

    restoreRuntimeArtifacts(rootSnapshot);

    const afterRuntime = fs.existsSync(runtimePath) ? fs.readFileSync(runtimePath) : null;
    const afterCache = fs.existsSync(cachePath) ? fs.readFileSync(cachePath) : null;
    assert.deepEqual(afterRuntime, rootSnapshot.runtimeSettingsContent);
    assert.deepEqual(afterCache, rootSnapshot.aiCacheContent);
  });
});
