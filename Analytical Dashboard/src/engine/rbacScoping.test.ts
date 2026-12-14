import assert from 'node:assert/strict';
import test from 'node:test';
import type { AuthenticatedUser } from './authService.js';
import {
  canUserAccessStation,
  scopeRecommendationsForUser,
  scopeTelemetryForUser,
} from './rbacScoping.js';
import { generateExecutiveRecommendations } from './recommendationAdvisor.js';
import { buildExecutiveTelemetryFixture, buildStationRecord } from '../../tests/e2e/harness/telemetryFixtures.js';

function makeUser(overrides: Partial<AuthenticatedUser>): AuthenticatedUser {
  return {
    id: 1,
    username: 'user',
    displayName: 'User',
    email: null,
    role: 'ADMIN',
    assignedStates: [],
    assignedTm: null,
    mustChangePassword: false,
    ...overrides,
  };
}

test('rbacScoping: ADMIN keeps diagnostics, EXECUTIVE/STATE_HEAD/TM scope rows & redact DB credentials', () => {
  const stations = [
    buildStationRecord({ erp_code: 'TN01', state: 'TN', tm: 'Elango R', sale_qty: 2000, collection: 156000, net_total_collection: 156000 }),
    buildStationRecord({ erp_code: 'MH01', state: 'MH', tm: 'Ravi Salvi', sale_qty: 1000, collection: 78000, net_total_collection: 78000 }),
    buildStationRecord({ erp_code: 'KA01', state: 'KA', tm: 'Suresh Nair', sale_qty: 1500, collection: 117000, net_total_collection: 117000 }),
  ];
  const baseTel = buildExecutiveTelemetryFixture({ stations });
  baseTel.db_diagnostics = {
    connected: true,
    engine: 'external',
    connection_string: 'postgresql://bot_reader@localhost:5432/sale_alds',
    host: 'localhost',
    port: 5432,
    database: 'sale_alds',
    user: 'bot_reader',
    active_source: 'PostgreSQL',
    server_timestamp: new Date().toISOString(),
  };

  const adminTel = scopeTelemetryForUser(baseTel, makeUser({ role: 'ADMIN' }));
  assert.equal(adminTel.stations_total, 3);
  assert.equal(adminTel.db_diagnostics?.host, 'localhost');
  assert.equal(adminTel.db_diagnostics?.user, 'bot_reader');

  const execTel = scopeTelemetryForUser(baseTel, makeUser({ role: 'EXECUTIVE' }));
  assert.equal(execTel.stations_total, 3);
  assert.equal(execTel.db_diagnostics?.host, '');
  assert.equal(execTel.db_diagnostics?.user, '');
  assert.equal(execTel.db_diagnostics?.connection_string, '');

  const tnHead = makeUser({ role: 'STATE_HEAD', assignedStates: ['TN'] });
  const tnTel = scopeTelemetryForUser(baseTel, tnHead);
  assert.equal(tnTel.stations_total, 1);
  assert.equal(tnTel.all_stations[0].erp_code, 'TN01');
  assert.equal(tnTel.total_sale_qty, 2000);
  assert.equal(canUserAccessStation(tnHead, { state: 'ELANGO R', tm: 'Elango R' }), true);
  assert.equal(canUserAccessStation(tnHead, { state: 'MH', tm: 'Ravi Salvi' }), false);

  const tmElango = makeUser({ role: 'TM', assignedTm: 'Elango R' });
  const tmTel = scopeTelemetryForUser(baseTel, tmElango);
  assert.equal(tmTel.stations_total, 1);
  assert.equal(tmTel.all_stations[0].erp_code, 'TN01');
  assert.equal(canUserAccessStation(tmElango, { state: 'MH', tm: 'Ravi Salvi' }), false);
  assert.equal(canUserAccessStation(tmElango, { state: 'TN', tm: 'Elango R' }), true);
});

test('rbacScoping: LOGISTICS role redacts financial collection/margin fields completely', () => {
  const stations = [
    buildStationRecord({
      erp_code: 'TN01',
      state: 'TN',
      tm: 'Elango R',
      sale_qty: 2000,
      collection: 156000,
      net_total_collection: 156000,
      paytm: 56000,
      net_cash_collection: 100000,
      free_sale_rupees: 400,
      scheme: 250,
    }),
  ];
  const baseTel = buildExecutiveTelemetryFixture({ stations });
  const logTel = scopeTelemetryForUser(baseTel, makeUser({ role: 'LOGISTICS', assignedStates: ['TN'] }));

  assert.equal(logTel.stations_total, 1);
  assert.equal(logTel.total_sale_qty, 2000);
  assert.equal(logTel.total_collection, 0);
  assert.equal(logTel.total_paytm_collection, 0);
  assert.equal(logTel.total_cash_collection, 0);
  assert.equal(logTel.average_rsp, 0);
  assert.equal(logTel.net_contribution, undefined);
  assert.equal(logTel.cash_risk, undefined);
  assert.equal(logTel.all_stations[0].collection, 0);
  assert.equal(logTel.all_stations[0].paytm, 0);
  assert.equal(logTel.all_stations[0].net_cash_collection, 0);
});

test('rbacScoping: scopeRecommendationsForUser isolates cards by TM and LOGISTICS role', async () => {
  const stations = [
    buildStationRecord({ erp_code: 'TN01', state: 'TN', tm: 'Elango R', sale_qty: 0, closing_dip_in_ltr: 400, prior_active_burn_lpd: 1500 }),
    buildStationRecord({ erp_code: 'MH01', state: 'MH', tm: 'Ravi Salvi', sale_qty: 800, closing_dip_in_ltr: 500, days_left: 0.5, smart_days_left: 0.5 }),
  ];
  const tel = buildExecutiveTelemetryFixture({ stations });
  const baseReport = await generateExecutiveRecommendations(tel, {
    overrideProvider: 'deterministic',
    forceRefresh: true,
    injectedHistory: null,
  });

  // Ensure deterministic synthetic recommendation cards across personas for exact scope assertion
  const seededReport = {
    ...baseReport,
    recommendations: [
      { ...baseReport.recommendations[0], id: 'REC-TM-TN', persona: 'sales' as const, scope_type: 'Station' as const, erp_code: 'TN01', state: 'TN', tm: 'Elango R' },
      { ...baseReport.recommendations[0], id: 'REC-LOG-MH', persona: 'logistics' as const, scope_type: 'Supply Chain' as const, erp_code: 'MH01', state: 'MH', tm: 'Ravi Salvi' },
    ],
  };

  const tmUser = makeUser({ role: 'TM', assignedTm: 'Elango R' });
  const tmScopedTel = scopeTelemetryForUser(tel, tmUser);
  const tmScoped = scopeRecommendationsForUser(seededReport, tmUser, tmScopedTel);
  assert.deepEqual(tmScoped.recommendations.map((r) => r.id), ['REC-TM-TN']);

  const logUser = makeUser({ role: 'LOGISTICS', assignedStates: ['MH'] });
  const logScopedTel = scopeTelemetryForUser(tel, logUser);
  const logScoped = scopeRecommendationsForUser(seededReport, logUser, logScopedTel);
  assert.deepEqual(logScoped.recommendations.map((r) => r.id), ['REC-LOG-MH']);
});
