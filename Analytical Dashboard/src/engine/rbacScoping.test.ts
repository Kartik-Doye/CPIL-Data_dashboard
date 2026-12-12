import assert from 'node:assert/strict';
import test from 'node:test';
import type { AuthenticatedUser } from './authService.js';
import {
  canUserAccessStation,
  scopeRecommendationsForUser,
  scopeTelemetryForUser,
} from './rbacScoping.js';
import { buildExecutiveTelemetryFixture, buildStationRecord } from '../../tests/e2e/harness/telemetryFixtures.js';
import type { ExecutiveRecommendationReport } from './recommendationAdvisor.js';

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

test('rbacScoping: scopeRecommendationsForUser isolates cards by TM and LOGISTICS role', () => {
  const report: ExecutiveRecommendationReport = {
    generated_at: '2026-12-01T00:00:00Z',
    data_date: '2026-12-01',
    engine_used: 'deterministic_evidence',
    model_used: null,
    cache_hit: false,
    warning: null,
    executive_board_memo: 'Memo',
    methodology: {
      peer_grouping_rule: '',
      potential_formula: '',
      lost_sales_formula: '',
      tank_cap_rule: '',
      backtest_mape_pct: 5,
      stations_with_benchmark: 2,
      evidence_record_count: 2,
      fresh_data_points: 2,
    },
    verification_audit: {
      zero_assumption_enforced: true,
      total_ai_cards_proposed: 0,
      verified_ai_cards_accepted: 0,
      rejected_unbacked_cards: 0,
      rejection_reasons: [],
      hindi_fallbacks_triggered: 0,
    },
    evidence_pack: {
      data_date: '2026-12-01',
      totals: {
        stations_total: 2,
        active_stations: 2,
        zero_sale_stations: 0,
        total_sale_litres: 3000,
        total_collection_rs: 234000,
        total_potential_upside_litres: 0,
        total_potential_upside_rs: 0,
        chronic_zero_lost_litres_per_day: 0,
        chronic_zero_lost_rs_per_day: 0,
        stockout_risk_count: 0,
      },
      methodology: {
        peer_grouping_rule: '',
        potential_formula: '',
        lost_sales_formula: '',
        tank_cap_rule: '',
        backtest_mape_pct: 5,
        stations_with_benchmark: 2,
        evidence_record_count: 2,
        fresh_data_points: 2,
      },
      evidence_ledger: [],
      station_potentials: [],
      tm_potentials: [],
      state_potentials: [],
      logistics_opportunities: [],
    },
    recommendations: [
      { id: '1', persona: 'sales', priority: 'P1 - Immediate', scope_type: 'Station', target_entity: 'TN01', erp_code: 'TN01', state: 'TN', tm: 'Elango R', decision_title: 'TN', action_plan: 'a', reason_why: 'b', evidence_ids: [], expected_impact_summary: '', expected_upside_litres_range: [0, 0], expected_upside_rs_range: [0, 0], confidence: 'High', owner: 'Elango R', source: 'deterministic' },
      { id: '2', persona: 'logistics', priority: 'P1 - Immediate', scope_type: 'Supply Chain', target_entity: 'MH01', erp_code: 'MH01', state: 'MH', tm: 'Ravi Salvi', decision_title: 'MH Refill', action_plan: 'a', reason_why: 'b', evidence_ids: [], expected_impact_summary: '', expected_upside_litres_range: [0, 0], expected_upside_rs_range: [0, 0], confidence: 'High', owner: 'Logistics', source: 'deterministic' },
    ],
    state_potentials: [],
    tm_potentials: [],
    station_potentials: [],
    logistics_opportunities: [],
  };

  const tmScoped = scopeRecommendationsForUser(report, makeUser({ role: 'TM', assignedTm: 'Elango R' }));
  assert.deepEqual(tmScoped.recommendations.map((r) => r.id), ['1']);

  const logScoped = scopeRecommendationsForUser(report, makeUser({ role: 'LOGISTICS', assignedStates: ['MH'] }));
  assert.deepEqual(logScoped.recommendations.map((r) => r.id), ['2']);
});
