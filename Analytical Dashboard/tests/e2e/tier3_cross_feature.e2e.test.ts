import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ExcelJS from 'exceljs';

import {
  restoreRuntimeArtifacts,
  snapshotWorkspaceIntegrity,
  verifyWorkspaceIntegrity,
  type WorkspaceIntegritySnapshot,
} from './harness/envGuard.js';
import { createDbAdapter } from './harness/dbAdapter.js';
import { startServerHarness } from './harness/serverHarness.js';
import { buildInboundHandlerInput } from './harness/inboundTestHelper.js';
import {
  buildContactWorkbookBuffer,
  buildDailySalesWorkbookBuffer,
} from './harness/workbookBuilders.js';
import { loadTargetModule, pickExport, requireExport } from './harness/targetLoader.js';
import { buildExecutiveTelemetryFixture, buildStationRecord } from './harness/telemetryFixtures.js';
import { installFetchInterceptor } from './harness/mockTransports.js';

import {
  buildAuthorizedPhoneDirectory,
  parseStationContactMappings,
} from '../../src/engine/stationContactMapping.js';
import { VALID_INDIAN_STATES, normalizeStateCode } from '../../src/engine/analyticsViews.js';
import { buildExecutiveEmail } from '../../src/engine/emailReport.js';
import { generateExecutiveRecommendations } from '../../src/engine/recommendationAdvisor.js';
import { Navigation } from '../../src/components/Navigation.js';
import { MasterDashboard } from '../../src/components/MasterDashboard.js';
import { AIRecommendationsReport } from '../../src/components/AIRecommendationsReport.js';
import productConfig from '../../../product-config.json';

let rootSnapshot: WorkspaceIntegritySnapshot;

before(() => {
  rootSnapshot = snapshotWorkspaceIntegrity();
});

after(() => {
  if (rootSnapshot) {
    restoreRuntimeArtifacts(rootSnapshot);
    verifyWorkspaceIntegrity(rootSnapshot);
  }
});

describe('Tier 3 E2E: Pairwise Cross-Feature Integration (15 scenarios)', () => {
  it('T3-01 (F4 + F12): Day-2 upload resolves Day-1 P1 to CLOSED and emits <5s verdict without false Day-1 Zero Sale', async () => {
    const ledgerMod = await loadTargetModule('actionLedger');
    const verdictMod = await loadTargetModule('ingestionVerdict');
    const reconcile = pickExport<Function>(ledgerMod, ['reconcileActionLedger'], 'actionLedger');
    const buildVerdict = pickExport<Function>(verdictMod, ['buildIngestionVerdict'], 'ingestionVerdict');

    const d1 = await reconcile({
      saleDate: '2026-12-01',
      p1Recommendations: [{
        id: 'R-Z1', priority: 'P1 - Immediate', scope_type: 'Station', target_entity: 'Z001',
        erp_code: 'Z001', tm: 'Ravi Salvi', decision_title: 'Restart Z001',
        what_happens_if_ignored: { expected_litres: -1000, expected_revenue_rs: -78000 },
      }],
      stationRows: [buildStationRecord({ erp_code: 'Z001', sale_qty: 0 })],
      tmRows: [],
      previousLedgerEntries: [],
    });

    const d2Stations = [buildStationRecord({ erp_code: 'Z001', sale_qty: 1100, collection: 85800, closing_dip_in_ltr: 6500 })];
    const d2Ledger = await reconcile({
      saleDate: '2026-12-02',
      p1Recommendations: [],
      stationRows: d2Stations,
      tmRows: [],
      previousLedgerEntries: d1.entries,
    });
    const verdict = buildVerdict({
      saleDate: '2026-12-02',
      insertedRows: 1,
      totalSaleQty: 1100,
      currentRows: d2Stations,
      priorRows: [{ erp_code: 'Z001', sale_qty: 0, scheme: 0 }],
      tmTargets: {},
    });

    assert.equal(d2Ledger.entries[0].status, 'CLOSED');
    assert.ok(d2Ledger.entries[0].recovered_litres > 0);
    assert.equal(verdict.day1ZeroSaleStations.length, 0);
    assert.ok(verdict.elapsedMs < 5000);
  });

  it('T3-02 (F8 + F9): WhatsApp "1" dispatch logs Tanker Dispatched -> rendered in Station360Drawer', async () => {
    const waMod = await loadTargetModule('whatsappInbound');
    const drawerMod = await loadTargetModule('Station360Drawer');
    const handle = pickExport<Function>(waMod, ['handleInboundWhatsAppMessage'], 'whatsappInbound');
    const Drawer = requireExport<React.ComponentType<any>>(drawerMod, 'Station360Drawer', 'Station360Drawer');
    const adapter = await createDbAdapter({ forceShim: true });
    try {
      await handle(buildInboundHandlerInput({
        fromPhone: '919876543210',
        body: '1',
        now: new Date('2026-12-01T08:00:00Z'),
        telemetry: buildExecutiveTelemetryFixture(),
        mappings: [{ erpCode: 'DODO4', stationName: 'Erode Bypass ALDS', state: 'TN', region: 'South', tm: 'Elango R', tmPhone: '919876543210' }],
        db: adapter,
      }));
      const notes = await adapter.queryReader<any>("SELECT * FROM station_field_notes WHERE erp_code = 'DODO4'");
      const html = renderToStaticMarkup(
        React.createElement(Drawer, {
          station: buildStationRecord({ erp_code: 'DODO4', tm: 'Elango R', latest_field_notes: notes }),
          onClose: () => {},
        }),
      );
      assert.match(html, /Tanker Dispatched/i);
      assert.match(html, /Elango R/);
    } finally {
      await adapter.close();
    }
  });

  it('T3-03 (F8 + F9 + F11): WhatsApp "2 <reason>" appears in Station360Drawer AND next CMD email', async () => {
    const waMod = await loadTargetModule('whatsappInbound');
    const drawerMod = await loadTargetModule('Station360Drawer');
    await loadTargetModule('tmGamification');
    const handle = pickExport<Function>(waMod, ['handleInboundWhatsAppMessage'], 'whatsappInbound');
    const Drawer = requireExport<React.ComponentType<any>>(drawerMod, 'Station360Drawer', 'Station360Drawer');
    const adapter = await createDbAdapter({ forceShim: true });
    try {
      const reason = 'Dispenser nozzle calibration pending';
      await handle(buildInboundHandlerInput({
        fromPhone: '919811122233',
        body: `2 ${reason}`,
        now: new Date('2026-12-01T09:00:00Z'),
        telemetry: buildExecutiveTelemetryFixture(),
        mappings: [{ erpCode: 'DODO4', stationName: 'Erode Bypass ALDS', state: 'TN', region: 'South', tm: 'Elango R', coordinator: 'Bhavna', coordinatorPhone: '919811122233' }],
        db: adapter,
      }));
      const notes = await adapter.queryReader<any>('SELECT * FROM station_field_notes');
      const drawerHtml = renderToStaticMarkup(
        React.createElement(Drawer, {
          station: buildStationRecord({ erp_code: 'DODO4', latest_field_notes: notes }),
          onClose: () => {},
        }),
      );
      assert.match(drawerHtml, /Dispenser nozzle calibration pending/);

      const email = buildExecutiveEmail(buildExecutiveTelemetryFixture({ overrides: { recent_field_notes: notes as any } }));
      assert.match(email.html, /Dispenser nozzle calibration pending/);
    } finally {
      await adapter.close();
    }
  });

  it('T3-04 (F8 + F10): WhatsApp "MY" rank and litres-to-#1 align with tmGamification leaderboard', async () => {
    const waMod = await loadTargetModule('whatsappInbound');
    const gamMod = await loadTargetModule('tmGamification');
    const handle = pickExport<Function>(waMod, ['handleInboundWhatsAppMessage'], 'whatsappInbound');
    const computeGam = pickExport<Function>(gamMod, ['computeTmGamification'], 'tmGamification');
    const adapter = await createDbAdapter({ forceShim: true });
    try {
      const tel = buildExecutiveTelemetryFixture();
      const gam = computeGam({ currentTms: tel.tm_summary, previousDayTms: [], dailyTmHistory: [], asOfDate: tel.date });
      const sureshGam = gam.entries.find((e: any) => e.tm === 'Suresh Nair');
      const waRes = await handle(buildInboundHandlerInput({
        fromPhone: '919845012345',
        body: 'MY',
        now: new Date('2026-12-01T09:00:00Z'),
        telemetry: { ...tel, tm_gamification: gam },
        mappings: [{ erpCode: 'LOW1', stationName: 'Mysore Ring', state: 'KA', region: 'South', tm: 'Suresh Nair', tmPhone: '919845012345' }],
        db: adapter,
      }));
      assert.ok(waRes.replySent.includes(String(sureshGam.rank)));
    } finally {
      await adapter.close();
    }
  });

  it('T3-05 (F6 + F7): Cash-in-Hand Risk from unitEconomics populates Morning Stories cash_red_flag card', async () => {
    const econMod = await loadTargetModule('unitEconomics');
    const storyMod = await loadTargetModule('morningStories');
    const computeEcon = pickExport<Function>(econMod, ['computeNetContributionAndCashRisk'], 'unitEconomics');
    const buildStories = pickExport<Function>(storyMod, ['buildMorningStories'], 'morningStories');

    const cashStation = buildStationRecord({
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
    });
    const tel = buildExecutiveTelemetryFixture({ stations: [cashStation] });
    const econ = computeEcon(tel.all_stations, [], productConfig);
    const cards = buildStories({ ...tel, net_contribution: econ.netContribution, cash_risk: econ.cashRisk }, econ);
    const cashCard = cards.find((c: any) => c.category === 'cash_red_flag');
    assert.equal(cashCard.erp_code, 'CASH1');
  });

  it('T3-06 (F6 + F13): Missing purchase_cost flags MissingDataFlag while Gemini grounding never fabricates margin', async () => {
    const econMod = await loadTargetModule('unitEconomics');
    const computeEcon = pickExport<Function>(econMod, ['computeNetContributionAndCashRisk'], 'unitEconomics');
    const tel = buildExecutiveTelemetryFixture();
    const econ = computeEcon(tel.all_stations, [], productConfig);
    assert.equal(econ.netContribution.purchaseCostAvailable, false);
    assert.ok(econ.netContribution.missing_data_flags.some((f: any) => /purchase_cost/i.test(f.field)));

    const rep = await generateExecutiveRecommendations(
      { ...tel, net_contribution: econ.netContribution, cash_risk: econ.cashRisk },
      { forceRefresh: true, overrideProvider: 'deterministic', injectedHistory: null },
    );
    assert.equal(rep.verification_audit.zero_assumption_enforced, true);
  });

  it('T3-07 (F4 + F5 + F11): Ignored Day-3 P1 renders in AccountabilityBanner AND surfaces in CMD email', async () => {
    const ledgerMod = await loadTargetModule('actionLedger');
    const bannerMod = await loadTargetModule('AccountabilityBanner');
    const reconcile = pickExport<Function>(ledgerMod, ['reconcileActionLedger'], 'actionLedger');
    const Banner = requireExport<React.ComponentType<any>>(bannerMod, 'AccountabilityBanner', 'AccountabilityBanner');

    const p1 = [{ id: 'R1', priority: 'P1 - Immediate', scope_type: 'Station', target_entity: 'Z001', erp_code: 'Z001', tm: 'Ravi Salvi', coordinator: 'Bhavna', owner: 'Ravi Salvi / Bhavna', decision_title: 'Restart Z001', what_happens_if_ignored: { expected_litres: -1000, expected_revenue_rs: -78000 } }];
    const zeroSt = [buildStationRecord({ erp_code: 'Z001', sale_qty: 0 })];
    const d1 = await reconcile({ saleDate: '2026-12-01', p1Recommendations: p1, stationRows: zeroSt, tmRows: [], previousLedgerEntries: [] });
    const d2 = await reconcile({ saleDate: '2026-12-02', p1Recommendations: p1, stationRows: zeroSt, tmRows: [], previousLedgerEntries: d1.entries });
    const d3 = await reconcile({ saleDate: '2026-12-03', p1Recommendations: p1, stationRows: zeroSt, tmRows: [], previousLedgerEntries: d2.entries });

    assert.match(String(d3.entries[0].counter_label || ''), /3\s*days?/i);
    const bannerHtml = renderToStaticMarkup(React.createElement(Banner, { summary: d3.bannerSummary }));
    assert.match(bannerHtml, /Day-2\+/i);
    assert.match(bannerHtml, /Ravi Salvi/);

    const email = buildExecutiveEmail(buildExecutiveTelemetryFixture({ overrides: { action_ledger: d3.bannerSummary } }));
    assert.match(email.html, /Restart Z001|Ignored for 3 days/i);
  });

  it('T3-08 (F10 + F11 + F13): Elango R normalized to TN across analyticsViews, TMLeaderboard, and CMD email', async () => {
    const gamMod = await loadTargetModule('tmGamification');
    const lbMod = await loadTargetModule('TMLeaderboard');
    const computeGam = pickExport<Function>(gamMod, ['computeTmGamification'], 'tmGamification');
    const Leaderboard = requireExport<React.ComponentType<any>>(lbMod, 'TMLeaderboard', 'TMLeaderboard');

    assert.equal(normalizeStateCode('ELANGO R'), 'TN');
    assert.equal(VALID_INDIAN_STATES.has('ELANGO R' as any), false);
    const tel = buildExecutiveTelemetryFixture();
    const gam = computeGam({ currentTms: tel.tm_summary, previousDayTms: [], dailyTmHistory: [], asOfDate: '2026-12-01' });
    const html = renderToStaticMarkup(React.createElement(Leaderboard, { tms: tel.tm_summary, stations: tel.all_stations, date: '2026-12-01', tmGamification: gam }));
    assert.match(html, /Elango R/);
    const email = buildExecutiveEmail(buildExecutiveTelemetryFixture({ date: tel.date, overrides: { tm_gamification: gam } }));
    assert.match(email.html, /Elango R/);
    assert.ok(!tel.states_summary.some((s) => /elango/i.test(s.state)));
  });

  it('T3-09 (F12 + F8/F11): Upload Verdict -> POST /api/alerts/dispatch-now delivers to both WhatsApp & Gmail stubs', async () => {
    await loadTargetModule('ingestionVerdict');
    const srv = await startServerHarness({ usePgShim: true, nodeEnv: 'production' });
    try {
      const d1Buf = await buildDailySalesWorkbookBuffer('day1');
      await srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: { 'x-go-gas-email-request': 'authorized-client' },
        body: { fileName: 'day1.xlsx', base64Data: d1Buf.toString('base64') },
      });
      const d2Buf = await buildDailySalesWorkbookBuffer('day2');
      const ingest2 = await srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: { 'x-go-gas-email-request': 'authorized-client' },
        body: { fileName: 'day2.xlsx', base64Data: d2Buf.toString('base64') },
      });
      assert.equal(ingest2.status, 200);
      const verdict = ingest2.json().verdict;
      assert.ok(verdict);

      const dispatchRes = await srv.request('/api/alerts/dispatch-now', {
        method: 'POST',
        headers: { 'x-go-gas-whatsapp-request': 'authorized-client' },
        body: { saleDate: '2026-12-02', verdict },
      });
      assert.equal(dispatchRes.status, 200);
      const payload = dispatchRes.json();
      assert.equal(payload.whatsapp?.ok, true, `Expected whatsapp.ok === true, got: ${JSON.stringify(payload.whatsapp)}`);
      assert.equal(payload.email?.ok, true, `Expected email.ok === true, got: ${JSON.stringify(payload.email)}`);
      const transports = await srv.getCapturedTransports();
      assert.ok(transports.whatsapp.length >= 1, 'Expected >= 1 WhatsApp gateway call');
      assert.ok(transports.emails.length >= 1, 'Expected >= 1 captured email');
    } finally {
      await srv.stop();
    }
  });

  it('T3-10 (F7 + F13): AccountabilityBanner + MorningStoriesCarousel + MasterDashboard + 19 Navigation tabs coexist cleanly', async () => {
    const bannerMod = await loadTargetModule('AccountabilityBanner');
    const storyMod = await loadTargetModule('morningStories');
    const carouselMod = await loadTargetModule('MorningStoriesCarousel');
    const Banner = requireExport<React.ComponentType<any>>(bannerMod, 'AccountabilityBanner', 'AccountabilityBanner');
    const buildStories = pickExport<Function>(storyMod, ['buildMorningStories'], 'morningStories');
    const Carousel = requireExport<React.ComponentType<any>>(carouselMod, 'MorningStoriesCarousel', 'MorningStoriesCarousel');

    const tel = buildExecutiveTelemetryFixture();
    const cards = buildStories(tel);
    const fullHtml = renderToStaticMarkup(
      React.createElement(
        'div',
        null,
        React.createElement(Navigation, { activeTab: 'master', onChangeTab: () => {} }),
        React.createElement(Banner, {
          summary: {
            asOfDate: tel.date, closedCount: 1, closedRecoveredLitres: 1000, closedRecoveredRs: 78000,
            ignoredCount: 1, day2PlusIgnoredCount: 1, dailyBledRs: 50000, cumulativeLossRs: 100000, items: [],
          },
        }),
        React.createElement(Carousel, { stories: cards }),
        React.createElement(MasterDashboard, { data: tel, filteredStations: tel.all_stations, onNavigateToTab: () => {} }),
      ),
    );
    assert.equal((fullHtml.match(/<button\b/g) || []).length >= 19, true);
    assert.match(fullHtml, /Daily Sales Volume/);
  });

  it('T3-11 (F2 + F8): Contact.xlsx extended mappings immediately authorize TM/Coordinator phones in whatsappInbound', async () => {
    const waMod = await loadTargetModule('whatsappInbound');
    const handle = pickExport<Function>(waMod, ['handleInboundWhatsAppMessage'], 'whatsappInbound');
    const buf = await buildContactWorkbookBuffer();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as any);
    const parsed = parseStationContactMappings(wb);
    const dir = buildAuthorizedPhoneDirectory(parsed.mappings);
    assert.ok(dir.has('919876543210'));

    const adapter = await createDbAdapter({ forceShim: true });
    try {
      const okRes = await handle(buildInboundHandlerInput({
        fromPhone: '919876543210',
        body: 'MY',
        now: new Date('2026-12-01T08:00:00Z'),
        telemetry: buildExecutiveTelemetryFixture(),
        mappings: parsed.mappings,
        db: adapter,
      }));
      const blockedRes = await handle(buildInboundHandlerInput({
        fromPhone: '919999900000',
        body: '1',
        now: new Date('2026-12-01T08:01:00Z'),
        telemetry: buildExecutiveTelemetryFixture(),
        mappings: parsed.mappings,
        db: adapter,
      }));
      assert.equal(okRes.authorized, true);
      assert.equal(blockedRes.authorized, false);
    } finally {
      await adapter.close();
    }
  });

  it('T3-12 (F10 + F11): Friday/Monday trophies flow from tmGamification into TMLeaderboard and reports', async () => {
    const gamMod = await loadTargetModule('tmGamification');
    const lbMod = await loadTargetModule('TMLeaderboard');
    const computeGam = pickExport<Function>(gamMod, ['computeTmGamification'], 'tmGamification');
    const Leaderboard = requireExport<React.ComponentType<any>>(lbMod, 'TMLeaderboard', 'TMLeaderboard');

    const tel = buildExecutiveTelemetryFixture({ date: '2026-12-04' });
    const gam = computeGam({ currentTms: tel.tm_summary, previousDayTms: tel.tm_summary, dailyTmHistory: [], asOfDate: '2026-12-04' });
    assert.ok(gam.trophies.length >= 2);
    const lbHtml = renderToStaticMarkup(React.createElement(Leaderboard, { tms: tel.tm_summary, stations: tel.all_stations, date: '2026-12-04', tmGamification: gam }));
    assert.match(lbHtml, /TM of the Week/);
    const email = buildExecutiveEmail(buildExecutiveTelemetryFixture({ date: tel.date, overrides: { tm_gamification: gam } }));
    assert.match(email.html, /TM of the Week/);
  });

  it('T3-13 (F12 + F6): Scheme jump on upload triggers <5s verdict AND reduces Net Contribution ₹', async () => {
    const econMod = await loadTargetModule('unitEconomics');
    const verdictMod = await loadTargetModule('ingestionVerdict');
    const computeEcon = pickExport<Function>(econMod, ['computeNetContributionAndCashRisk'], 'unitEconomics');
    const buildVerdict = pickExport<Function>(verdictMod, ['buildIngestionVerdict'], 'ingestionVerdict');

    const day1Row = buildStationRecord({ erp_code: 'JUMP1', type: 'COCO', sale_qty: 2000, scheme: 100 });
    const day2Row = buildStationRecord({ erp_code: 'JUMP1', type: 'COCO', sale_qty: 2000, scheme: 2500 });

    const econ1 = computeEcon([day1Row], [], productConfig);
    const econ2 = computeEcon([day2Row], [], productConfig);
    const verdict = buildVerdict({
      saleDate: '2026-12-02',
      insertedRows: 1,
      totalSaleQty: 2000,
      currentRows: [day2Row],
      priorRows: [day1Row],
      tmTargets: {},
    });

    assert.ok(verdict.schemeJumps.some((j: any) => j.erp_code === 'JUMP1'));
    assert.equal(
      Number((econ1.netContribution.netContributionRs - econ2.netContribution.netContributionRs).toFixed(2)),
      2400,
    );
  });

  it('T3-14 (F8 + F13): Unmapped WhatsApp rejection logs authorized=false while ledger/notes/.wwebjs_auth stay intact', async () => {
    const waMod = await loadTargetModule('whatsappInbound');
    const handle = pickExport<Function>(waMod, ['handleInboundWhatsAppMessage'], 'whatsappInbound');
    const adapter = await createDbAdapter({ forceShim: true });
    try {
      const res = await handle(buildInboundHandlerInput({
        fromPhone: '919111122222',
        body: '2 spoofed note',
        now: new Date('2026-12-01T08:00:00Z'),
        telemetry: buildExecutiveTelemetryFixture(),
        mappings: [{ erpCode: 'DODO4', stationName: 'Erode Bypass', state: 'TN', region: 'South', tm: 'Elango R', tmPhone: '919876543210' }],
        db: adapter,
      }));
      assert.equal(res.authorized, false);
      assert.equal((await adapter.queryReader('SELECT * FROM station_field_notes')).length, 0);
      const logs = await adapter.queryReader<any>('SELECT * FROM whatsapp_inbound_log');
      assert.equal(logs[0].authorized, false);
      verifyWorkspaceIntegrity(rootSnapshot);
    } finally {
      await adapter.close();
    }
  });

  it('T3-15 (F13 + F11): Gemini AQ./AIza Hindi fallback renders cleanly in AIRecommendationsReport & buildExecutiveEmail', async () => {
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
      process.env.GEMINI_API_KEY = 'AQ.VertexT3TestKey';
      const rep = await generateExecutiveRecommendations(tel, {
        forceRefresh: true,
        overrideProvider: 'gemini',
        injectedHistory: null,
      });
      const uiHtml = renderToStaticMarkup(React.createElement(AIRecommendationsReport, { telemetry: tel }));
      assert.match(uiHtml, /AI/i);
      const email = buildExecutiveEmail(tel, rep);
      assert.match(email.html, /AI Strategic Recommendations/i);
    } finally {
      ctrl.restore();
      if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevKey;
    }
  });
});
