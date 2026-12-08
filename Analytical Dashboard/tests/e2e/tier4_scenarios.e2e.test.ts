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
import { startServerHarness } from './harness/serverHarness.js';
import { buildInboundHandlerInput } from './harness/inboundTestHelper.js';
import {
  buildContactWorkbookBuffer,
  buildDailySalesWorkbookBuffer,
} from './harness/workbookBuilders.js';
import { loadTargetModule, pickExport, requireExport } from './harness/targetLoader.js';
import { buildExecutiveTelemetryFixture, buildStationRecord } from './harness/telemetryFixtures.js';
import { installFetchInterceptor } from './harness/mockTransports.js';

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

describe('Tier 4 E2E: Real-World Application Scenarios (8 scenarios)', () => {
  it('T4-01: Multi-Day Sequential Rollout (Day 1 -> Day 2 -> Day 3 sale.xlsx Lifecycle)', async () => {
    const ledgerMod = await loadTargetModule('actionLedger');
    const bannerMod = await loadTargetModule('AccountabilityBanner');
    const gamMod = await loadTargetModule('tmGamification');
    await loadTargetModule('ingestionVerdict');

    const reconcile = pickExport<Function>(ledgerMod, ['reconcileActionLedger'], 'actionLedger');
    const Banner = requireExport<React.ComponentType<any>>(bannerMod, 'AccountabilityBanner', 'AccountabilityBanner');
    const computeGam = pickExport<Function>(gamMod, ['computeTmGamification'], 'tmGamification');

    const srv = await startServerHarness({ usePgShim: true, nodeEnv: 'production' });
    try {
      for (const preset of ['day1', 'day2', 'day3'] as const) {
        const buf = await buildDailySalesWorkbookBuffer(preset);
        const res = await srv.request('/api/sales/ingest', {
          method: 'POST',
          headers: { 'x-go-gas-email-request': 'authorized-client' },
          body: { fileName: `${preset}.xlsx`, base64Data: buf.toString('base64') },
        });
        assert.equal(res.status, 200);
        assert.ok(res.json().verdict.elapsedMs < 5000);
      }

      const telRes = await srv.request('/api/telemetry?refresh=true');
      assert.equal(telRes.status, 200);
      const tel = telRes.json();
      assert.equal(tel.date, '2026-12-03');
      assert.ok(tel.action_ledger, 'Telemetry must expose action_ledger across multi-day rollout');
      assert.ok(
        tel.action_ledger.closedCount >= 1,
        `Expected closedCount >= 1 after Day-3 Z001 recovery, got ${tel.action_ledger.closedCount}`,
      );
      assert.ok(
        tel.action_ledger.closedRecoveredLitres >= 1100,
        `Expected closedRecoveredLitres >= 1100, got ${tel.action_ledger.closedRecoveredLitres}`,
      );
      const z001Closed = (tel.action_ledger.items || []).find(
        (item: any) => item.erp_code === 'Z001' && item.status === 'CLOSED',
      );
      assert.ok(z001Closed, 'Expected Z001 P1 incident to transition to CLOSED on Day 3');
      assert.ok(
        z001Closed.recovered_litres >= 1100,
        `Expected Z001 recovered_litres >= 1100, got ${z001Closed.recovered_litres}`,
      );

      const bannerHtml = renderToStaticMarkup(React.createElement(Banner, { summary: tel.action_ledger }));
      const formattedTotalLitres = Math.round(tel.action_ledger.closedRecoveredLitres).toLocaleString('en-IN');
      assert.ok(
        bannerHtml.includes(formattedTotalLitres),
        `Expected banner HTML to display total recovered litres (${formattedTotalLitres}), got: ${bannerHtml.slice(0, 400)}`,
      );
      assert.match(bannerHtml, /Closed/i);
      assert.match(bannerHtml, /Ignored/i);
      assert.ok(typeof reconcile === 'function');
      assert.ok(typeof computeGam === 'function');
    } finally {
      await srv.stop();
    }
  });

  it('T4-02: Full Morning Briefing + Two-Way WhatsApp Reply Loop (1, 2 <reason>, MY, unmapped)', async () => {
    const waMod = await loadTargetModule('whatsappInbound');
    const drawerMod = await loadTargetModule('Station360Drawer');
    await loadTargetModule('tmGamification');
    const handle = pickExport<Function>(waMod, ['handleInboundWhatsAppMessage'], 'whatsappInbound');
    const Drawer = requireExport<React.ComponentType<any>>(drawerMod, 'Station360Drawer', 'Station360Drawer');

    const adapter = await createDbAdapter({ forceShim: true });
    try {
      const tel = buildExecutiveTelemetryFixture();
      const mappings = [
        { erpCode: 'DODO4', stationName: 'Erode Bypass ALDS', state: 'TN', region: 'South', tm: 'Elango R', tmPhone: '919876543210', coordinator: 'Bhavna', coordinatorPhone: '919811122233' },
        { erpCode: 'LOW1', stationName: 'Mysore Ring ALDS', state: 'KA', region: 'South', tm: 'Suresh Nair', tmPhone: '919845012345' },
      ];

      const r1 = await handle(buildInboundHandlerInput({ fromPhone: '919876543210', body: '1', now: new Date('2026-12-01T08:00:00Z'), telemetry: tel, mappings, db: adapter }));
      const r2 = await handle(buildInboundHandlerInput({ fromPhone: '919811122233', body: '2 Highway blockade delayed tanker', now: new Date('2026-12-01T08:10:00Z'), telemetry: tel, mappings, db: adapter }));
      const rMy = await handle(buildInboundHandlerInput({ fromPhone: '919845012345', body: 'MY', now: new Date('2026-12-01T08:15:00Z'), telemetry: tel, mappings, db: adapter }));
      const rBad = await handle(buildInboundHandlerInput({ fromPhone: '919999988888', body: '1', now: new Date('2026-12-01T08:20:00Z'), telemetry: tel, mappings, db: adapter }));

      assert.equal(r1.authorized, true);
      assert.equal(r2.authorized, true);
      assert.equal(rMy.authorized, true);
      assert.equal(rBad.authorized, false);

      const notes = await adapter.queryReader<any>('SELECT * FROM station_field_notes ORDER BY id ASC');
      const drawerHtml = renderToStaticMarkup(
        React.createElement(Drawer, {
          station: buildStationRecord({ erp_code: 'DODO4', tm: 'Elango R', latest_field_notes: notes }),
          onClose: () => {},
        }),
      );
      assert.match(drawerHtml, /Tanker Dispatched/);
      assert.match(drawerHtml, /Highway blockade delayed tanker/);

      const email = buildExecutiveEmail(buildExecutiveTelemetryFixture({ overrides: { recent_field_notes: notes as any } }));
      assert.match(email.html, /Highway blockade delayed tanker/);
    } finally {
      await adapter.close();
    }
  });

  it('T4-03: SalesUploadModal <5s Instant Verdict -> "Dispatch Alerts Now" E2E Flow', async () => {
    await loadTargetModule('ingestionVerdict');
    const modalMod = await loadTargetModule('SalesUploadModal');
    const Modal = requireExport<React.ComponentType<any>>(modalMod, 'SalesUploadModal', 'SalesUploadModal');

    const srv = await startServerHarness({ usePgShim: true, nodeEnv: 'production' });
    try {
      const d1Buf = await buildDailySalesWorkbookBuffer('day1');
      await srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: { 'x-go-gas-email-request': 'authorized-client' },
        body: { fileName: 'day1.xlsx', base64Data: d1Buf.toString('base64') },
      });

      const d2Buf = await buildDailySalesWorkbookBuffer('day2');
      const prevRes = await srv.request('/api/sales/preview', {
        method: 'POST',
        headers: { 'x-go-gas-email-request': 'authorized-client' },
        body: { fileName: 'day2.xlsx', base64Data: d2Buf.toString('base64') },
      });
      assert.equal(prevRes.status, 200);

      const t0 = Date.now();
      const ingRes = await srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: { 'x-go-gas-email-request': 'authorized-client' },
        body: { fileName: 'day2.xlsx', base64Data: d2Buf.toString('base64') },
      });
      assert.equal(ingRes.status, 200);
      assert.ok(Date.now() - t0 < 5000);
      const verdict = ingRes.json().verdict;
      assert.ok(verdict && verdict.elapsedMs < 5000);

      const modalHtml = renderToStaticMarkup(
        React.createElement(Modal, {
          isOpen: true,
          onClose: () => {},
          onUploadSuccess: () => {},
        }),
      );
      assert.match(modalHtml, /In-App Daily Sales Workbook Uploader/i);
      assert.match(modalHtml, /Commit to PostgreSQL/i);

      const dispatchRes = await srv.request('/api/alerts/dispatch-now', {
        method: 'POST',
        headers: { 'x-go-gas-whatsapp-request': 'authorized-client' },
        body: { saleDate: '2026-12-02', verdict },
      });
      assert.equal(dispatchRes.status, 200);
      const dispatchPayload = dispatchRes.json();
      assert.equal(dispatchPayload.whatsapp?.ok, true, `Expected whatsapp.ok === true, got: ${JSON.stringify(dispatchPayload.whatsapp)}`);
      assert.equal(dispatchPayload.email?.ok, true, `Expected email.ok === true, got: ${JSON.stringify(dispatchPayload.email)}`);
      const transports = await srv.getCapturedTransports();
      assert.ok(transports.whatsapp.length >= 1, 'Expected >= 1 WhatsApp gateway call');
      assert.match(transports.whatsapp[0].message, /INSTANT UPLOAD VERDICT/i);
      assert.ok(transports.emails.length >= 1, 'Expected >= 1 captured email');
    } finally {
      await srv.stop();
    }
  });

  it('T4-04: 60-Second Morning Stories + Net Contribution ₹ + Cash Risk + Missing-Data Transparency', async () => {
    const econMod = await loadTargetModule('unitEconomics');
    const storyMod = await loadTargetModule('morningStories');
    const carouselMod = await loadTargetModule('MorningStoriesCarousel');
    const computeEcon = pickExport<Function>(econMod, ['computeNetContributionAndCashRisk'], 'unitEconomics');
    const buildStories = pickExport<Function>(storyMod, ['buildMorningStories'], 'morningStories');
    const Carousel = requireExport<React.ComponentType<any>>(carouselMod, 'MorningStoriesCarousel', 'MorningStoriesCarousel');

    const stations = [
      buildStationRecord({ erp_code: 'REC1', sale_qty: 4800, prev_day_sale_qty: 2400, dod_delta_qty: 2400, dod_delta_pct: 100, scheme_as_per_ho: 0 }),
      buildStationRecord({ erp_code: 'CRASH1', sale_qty: 700, prev_day_sale_qty: 2000, dod_delta_qty: -1300, dod_delta_pct: -65, scheme_as_per_ho: 0 }),
      buildStationRecord({ erp_code: 'CASH1', sale_qty: 1500, collection: 100000, net_total_collection: 100000, paytm: 10000, net_cash_collection: 90000, prior_7d_digital_pct: 55, cash_pct: 90, cash_spike_pct: 45, scheme_as_per_ho: 0 }),
      buildStationRecord({ erp_code: 'LOW1', sale_qty: 1200, closing_dip_in_ltr: 800, days_left: 0.7, smart_days_left: 0.7, scheme_as_per_ho: 0 }),
    ];
    const tel = buildExecutiveTelemetryFixture({ date: '2026-12-02', stations });
    const econ = computeEcon(stations, [], productConfig);
    assert.ok(econ.netContribution.missing_data_flags.some((f: any) => /purchase_cost/i.test(f.field)));
    assert.ok(econ.netContribution.missing_data_flags.some((f: any) => /scheme_as_per_ho/i.test(f.field)));

    const cards = buildStories({ ...tel, net_contribution: econ.netContribution, cash_risk: econ.cashRisk }, econ);
    assert.equal(cards.length, 5);
    const html = renderToStaticMarkup(
      React.createElement(
        'div',
        null,
        React.createElement(Navigation, { activeTab: 'master', onChangeTab: () => {} }),
        React.createElement(Carousel, { stories: cards }),
        React.createElement(MasterDashboard, { data: tel, filteredStations: tel.all_stations, onNavigateToTab: () => {} }),
      ),
    );
    assert.equal((html.match(/<button\b/g) || []).length >= 19, true);
    assert.match(html, /REC1|4,800/);
  });

  it('T4-05: Monday/Friday Executive Gamification & Elango R -> TN Integrity Flow', async () => {
    const gamMod = await loadTargetModule('tmGamification');
    const lbMod = await loadTargetModule('TMLeaderboard');
    const computeGam = pickExport<Function>(gamMod, ['computeTmGamification'], 'tmGamification');
    const Leaderboard = requireExport<React.ComponentType<any>>(lbMod, 'TMLeaderboard', 'TMLeaderboard');

    assert.equal(normalizeStateCode('ELANGO R'), 'TN');
    assert.equal(VALID_INDIAN_STATES.has('ELANGO R' as any), false);
    const tel = buildExecutiveTelemetryFixture({ date: '2026-12-04' });
    const gam = computeGam({
      currentTms: [{ ...tel.tm_summary[0], primary_state: 'ELANGO R' }, tel.tm_summary[1], tel.tm_summary[2]],
      previousDayTms: tel.tm_summary,
      dailyTmHistory: [],
      asOfDate: '2026-12-04',
    });
    const elango = gam.entries.find((e: any) => e.tm === 'Elango R');
    assert.equal(elango.primaryState, 'TN');
    assert.ok(gam.trophies.length >= 2);
    const lbHtml = renderToStaticMarkup(React.createElement(Leaderboard, { tms: tel.tm_summary, stations: tel.all_stations, date: '2026-12-04', tmGamification: gam }));
    assert.match(lbHtml, /TM of the Week/);
    const email = buildExecutiveEmail(buildExecutiveTelemetryFixture({ date: '2026-12-04', overrides: { tm_gamification: gam } }));
    assert.match(email.html, /TM of the Week/);
  });

  it('T4-06: Gemini AQ. & AIza Proof-Grounded AI Advisor Lifecycle', async () => {
    const tel = buildExecutiveTelemetryFixture();
    const prevKey = process.env.GEMINI_API_KEY;
    const ctrl = installFetchInterceptor({
      geminiResponder: (_call, idx) => {
        if (idx === 1) {
          return {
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
                          id: 'BAD-INVENTED',
                          persona: 'cmd',
                          priority: 'P1 - Immediate',
                          scope_type: 'Network',
                          target_entity: 'Network',
                          decision_title: 'Invented 18% hike',
                          action_plan: 'Raise prices 18%',
                          reason_why: 'Unbacked 18% assumption',
                          evidence_ids: ['EV-NET-1'],
                          what_happens_if_done: { expected_litres: 18000, expected_revenue_rs: 99999, narrative: '18% gain' },
                          what_happens_if_ignored: { expected_litres: 0, expected_revenue_rs: 0, narrative: 'None' },
                          confidence: 'High',
                        },
                      ],
                    }),
                  }],
                },
              }],
            },
          };
        }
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
      },
    });
    try {
      process.env.GEMINI_API_KEY = 'AQ.T4VertexKey';
      const r1 = await generateExecutiveRecommendations(tel, { forceRefresh: true, overrideProvider: 'gemini', injectedHistory: null });
      assert.equal(r1.verification_audit.zero_assumption_enforced, true);
      assert.ok(r1.verification_audit.rejected_unbacked_cards >= 1);

      process.env.GEMINI_API_KEY = 'AIzaT4StudioKey';
      const r2 = await generateExecutiveRecommendations(tel, { forceRefresh: true, overrideProvider: 'gemini', injectedHistory: null });
      assert.equal(r2.engine_used, 'gemini');

      const uiHtml = renderToStaticMarkup(React.createElement(AIRecommendationsReport, { telemetry: tel }));
      assert.match(uiHtml, /AI/i);
    } finally {
      ctrl.restore();
      if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevKey;
    }
  });

  it('T4-07: Production dist/ + Express API + 19-Tab UI/DOM Smoke Suite', async () => {
    await loadTargetModule('AccountabilityBanner');
    await loadTargetModule('MorningStoriesCarousel');
    await loadTargetModule('Station360Drawer');
    await loadTargetModule('TMLeaderboard');
    await loadTargetModule('SalesUploadModal');

    const distIndex = path.join(getRepoRoot(), 'dist/index.html');
    assert.ok(fs.existsSync(distIndex), 'dist/index.html must exist');

    const srv = await startServerHarness({ usePgShim: true, nodeEnv: 'production' });
    try {
      const d1Buf = await buildDailySalesWorkbookBuffer('day1');
      await srv.request('/api/sales/ingest', {
        method: 'POST',
        headers: { 'x-go-gas-email-request': 'authorized-client' },
        body: { fileName: 'day1.xlsx', base64Data: d1Buf.toString('base64') },
      });

      const rootRes = await srv.request('/');
      assert.equal(rootRes.status, 200);
      assert.match(rootRes.text, /<div id="root"/i);

      const telRes = await srv.request('/api/telemetry');
      assert.equal(telRes.status, 200);

      const csvRes = await srv.request('/api/export/csv');
      assert.equal(csvRes.status, 200);

      const xlsxRes = await srv.request('/api/export/xlsx');
      assert.equal(xlsxRes.status, 200);

      const navHtml = renderToStaticMarkup(React.createElement(Navigation, { activeTab: 'master', onChangeTab: () => {} }));
      assert.equal((navHtml.match(/<button\b/g) || []).length, 19);
    } finally {
      await srv.stop();
    }
  });

  it('T4-08: R5 Production Workspace Safety & Security Boundary Audit', async () => {
    await loadTargetModule('ingestionVerdict');
    verifyWorkspaceIntegrity(rootSnapshot);
    assert.equal(VALID_INDIAN_STATES.has('ELANGO R' as any), false);
    assert.equal(normalizeStateCode('ELANGO R'), 'TN');

    const srv = await startServerHarness({ usePgShim: true, nodeEnv: 'production' });
    try {
      for (const endpoint of ['/api/sales/ingest', '/api/email/send', '/api/whatsapp/send-briefing', '/api/alerts/dispatch-now']) {
        const noHeader = await srv.request(endpoint, { method: 'POST', body: {} });
        assert.equal(noHeader.status, 403);
        const badOrigin = await srv.request(endpoint, {
          method: 'POST',
          headers: { origin: 'https://evil.example.com', 'x-go-gas-email-request': 'authorized-client', 'x-go-gas-whatsapp-request': 'authorized-client' },
          body: {},
        });
        assert.equal(badOrigin.status, 403);
      }
      const contactBuf = await buildContactWorkbookBuffer();
      assert.ok(contactBuf.length > 0);
    } finally {
      await srv.stop();
    }
    verifyWorkspaceIntegrity(rootSnapshot);
  });
});
