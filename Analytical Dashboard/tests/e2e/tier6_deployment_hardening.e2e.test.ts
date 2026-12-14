import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import {
  getRepoRoot,
  restoreRuntimeArtifacts,
  snapshotWorkspaceIntegrity,
  verifyWorkspaceIntegrity,
  type WorkspaceIntegritySnapshot,
} from './harness/envGuard.js';
import { createDbAdapter } from './harness/dbAdapter.js';
import { startServerHarness, type ServerHarnessHandle } from './harness/serverHarness.js';
import { buildDailySalesWorkbookBuffer } from './harness/workbookBuilders.js';
import { resolveRepoFile } from './harness/targetLoader.js';
import { repairCorruptedSaleTrackerStates } from '../../../Manual Work/db_migrate.js';

let rootSnapshot: WorkspaceIntegritySnapshot;
let sharedServer: ServerHarnessHandle | null = null;

async function getSharedServer(): Promise<ServerHarnessHandle> {
  if (!sharedServer) {
    sharedServer = await startServerHarness({
      usePgShim: true,
      nodeEnv: 'production',
      extraEnv: {
        WHATSAPP_CLOUD_VERIFY_TOKEN: 'e2e-meta-verify-token',
        WHATSAPP_CLOUD_APP_SECRET: 'e2e-meta-app-secret',
        WHATSAPP_CLOUD_PHONE_NUMBER_ID: '123456789012345',
        WHATSAPP_CLOUD_ACCESS_TOKEN: 'e2e-meta-access-token',
      },
    });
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

describe('Tier 6 E2E: Multi-User Hardening, RBAC, Vault, Cloud API, Security & Migrations', () => {
  it('T6-01: Health endpoints stay public with security headers while unauthenticated API GETs return 401 and POSTs return 403', async () => {
    const srv = await getSharedServer();

    const healthRes = await srv.request('/api/health');
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers['x-content-type-options'], 'nosniff');
    assert.equal(healthRes.headers['x-frame-options'], 'DENY');
    assert.match(String(healthRes.headers['content-security-policy']), /frame-ancestors 'none'/);

    const readyRes = await srv.request('/api/readyz');
    assert.equal(readyRes.status, 200);

    for (const getEp of ['/api/telemetry', '/api/recommendations', '/api/export/csv', '/api/admin/users']) {
      const r = await srv.request(getEp);
      assert.equal(r.status, 401, `Expected 401 for unauthenticated GET ${getEp}, got ${r.status}`);
    }

    for (const postEp of ['/api/sales/ingest', '/api/station-actions', '/api/admin/users', '/api/settings/benchmarks']) {
      const r = await srv.request(postEp, { method: 'POST', body: {} });
      assert.equal(r.status, 403, `Expected 403 for unauthenticated POST ${postEp}, got ${r.status}`);
    }
  });

  it('T6-02: Resolves Reverse-Proxy Auth Paradox on both sides (remote LAN IP w/ cookie+CSRF passes; loopback w/o session fails)', async () => {
    const srv = await getSharedServer();
    const adminHdrs = await srv.adminHeaders();
    const day1Buf = await buildDailySalesWorkbookBuffer('day1');

    // Loopback without session -> rejected
    const loopbackNoAuth = await srv.request('/api/sales/ingest', {
      method: 'POST',
      remoteAddress: '127.0.0.1',
      headers: { 'x-go-gas-email-request': 'authorized-client' },
      body: { fileName: 'day1.xlsx', base64Data: day1Buf.toString('base64') },
    });
    assert.equal(loopbackNoAuth.status, 403);

    // Remote IP with valid cookie + CSRF -> succeeds (works behind Nginx/Docker reverse proxy)
    const remoteAuth = await srv.request('/api/sales/ingest', {
      method: 'POST',
      remoteAddress: '10.20.30.40',
      headers: adminHdrs,
      body: { fileName: 'day1.xlsx', base64Data: day1Buf.toString('base64') },
    });
    assert.equal(remoteAuth.status, 200);

    // Remote IP with valid cookie + CSRF on GET /api/telemetry -> succeeds
    const remoteTel = await srv.request('/api/telemetry', {
      remoteAddress: '10.20.30.40',
      headers: adminHdrs,
    });
    assert.equal(remoteTel.status, 200);

    // Valid cookie + foreign Origin -> rejected by CSRF even with valid session
    const badOriginWithSession = await srv.request('/api/settings/benchmarks', {
      method: 'POST',
      headers: { ...adminHdrs, origin: 'https://evil.example.com' },
      body: { tmTargets: { 'Elango R': 2500 } },
    });
    assert.equal(badOriginWithSession.status, 403);
  });

  it('T6-03: Enforces 5-role RBAC scoping across ADMIN, STATE_HEAD, TM, and LOGISTICS accounts', async () => {
    const srv = await getSharedServer();
    const adminHdrs = await srv.adminHeaders();
    const day1Buf = await buildDailySalesWorkbookBuffer('day1');
    const ingestRes = await srv.request('/api/sales/ingest', {
      method: 'POST',
      headers: adminHdrs,
      body: { fileName: 'day1.xlsx', base64Data: day1Buf.toString('base64') },
    });
    assert.equal(ingestRes.status, 200);

    // Admin creates STATE_HEAD (TN), TM (Elango R), and LOGISTICS (TN) users
    const usersToCreate = [
      { username: 'tn.head', displayName: 'TN State Head', password: 'UserPass#2026!', role: 'STATE_HEAD', assignedStates: ['TN'] },
      { username: 'elango.tm', displayName: 'Elango R', password: 'UserPass#2026!', role: 'TM', assignedTm: 'Elango R' },
      { username: 'tn.logistics', displayName: 'TN Dispatch', password: 'UserPass#2026!', role: 'LOGISTICS', assignedStates: ['TN'] },
    ];
    for (const u of usersToCreate) {
      const createRes = await srv.request('/api/admin/users', {
        method: 'POST',
        headers: adminHdrs,
        body: u,
      });
      assert.equal(createRes.status, 201, `Failed creating ${u.username}: ${createRes.text}`);
    }

    // TM role sees only Elango R stations, redacted db_diagnostics, and is blocked from MH stations & admin endpoints
    const tmAuth = await srv.login('elango.tm', 'UserPass#2026!');
    assert.equal(tmAuth.status, 200);
    const tmHdrs = { cookie: tmAuth.cookie, 'x-csrf-token': tmAuth.csrfToken };

    const tmTelRes = await srv.request('/api/telemetry', { headers: tmHdrs });
    assert.equal(tmTelRes.status, 200);
    const tmTel = tmTelRes.json();
    assert.ok(tmTel.all_stations.length >= 1);
    assert.ok(tmTel.all_stations.every((s: any) => s.tm === 'Elango R'));
    assert.equal(tmTel.db_diagnostics?.host, '');

    const tmOutOfScope = await srv.request('/api/station/Z001/history', { headers: tmHdrs });
    assert.equal(tmOutOfScope.status, 403);

    const tmAdminForbidden = await srv.request('/api/admin/users', { headers: tmHdrs });
    assert.equal(tmAdminForbidden.status, 403);

    const tmVerifyForbidden = await srv.request('/api/db-verify', { headers: tmHdrs });
    assert.equal(tmVerifyForbidden.status, 403);

    const tmIngestForbidden = await srv.request('/api/sales/ingest', {
      method: 'POST',
      headers: tmHdrs,
      body: { fileName: 'day1.xlsx', base64Data: day1Buf.toString('base64') },
    });
    assert.equal(tmIngestForbidden.status, 403);

    // LOGISTICS role gets TN stock/volume but zeroed financial collection fields
    const logAuth = await srv.login('tn.logistics', 'UserPass#2026!');
    assert.equal(logAuth.status, 200);
    const logHdrs = { cookie: logAuth.cookie, 'x-csrf-token': logAuth.csrfToken };

    const logTelRes = await srv.request('/api/telemetry', { headers: logHdrs });
    assert.equal(logTelRes.status, 200);
    const logTel = logTelRes.json();
    assert.ok(logTel.all_stations.every((s: any) => s.state === 'TN' && s.collection === 0 && s.paytm === 0));
    assert.equal(logTel.total_collection, 0);
    assert.equal(logTel.net_contribution, undefined);
  });

  it('T6-04: Login locks out after 5 failures (429), password change revokes secondary sessions, and audit logs record events', async () => {
    const srv = await getSharedServer();
    const adminHdrs = await srv.adminHeaders();

    await srv.request('/api/admin/users', {
      method: 'POST',
      headers: adminHdrs,
      body: { username: 'locktest', displayName: 'Lock Test', password: 'GoodPassword#1', role: 'EXECUTIVE' },
    });

    // Establish two active sessions
    const sess1 = await srv.login('locktest', 'GoodPassword#1');
    const sess2 = await srv.login('locktest', 'GoodPassword#1');
    assert.equal(sess1.status, 200);
    assert.equal(sess2.status, 200);

    // Change password using sess1 -> must revoke sess2
    const pwRes = await srv.request('/api/auth/change-password', {
      method: 'POST',
      headers: { cookie: sess1.cookie, 'x-csrf-token': sess1.csrfToken },
      body: { currentPassword: 'GoodPassword#1', newPassword: 'BetterPassword#2' },
    });
    assert.equal(pwRes.status, 200);

    const sess2AfterPw = await srv.request('/api/auth/session', {
      headers: { cookie: sess2.cookie },
    });
    assert.equal(sess2AfterPw.json().authenticated, false);

    // Trigger 5 failed logins -> 5th or 6th must return 429 lockout
    let lockedStatus = 0;
    for (let i = 0; i < 6; i++) {
      const attempt = await srv.login('locktest', 'WrongPassword!99');
      if (attempt.status === 429) {
        lockedStatus = attempt.status;
        break;
      }
    }
    assert.equal(lockedStatus, 429);

    await new Promise((r) => setTimeout(r, 50));
    const auditRes = await srv.request('/api/admin/audit-logs?limit=50', { headers: adminHdrs });
    assert.equal(auditRes.status, 200);
    const actions = (auditRes.json().logs || []).map((l: any) => l.action);
    assert.ok(actions.includes('AUTH_LOGIN_SUCCESS'));
    assert.ok(actions.includes('AUTH_LOGIN_FAILED'));
    assert.ok(actions.includes('PASSWORD_CHANGED'));
  });

  it('T6-05: Concurrent station_actions writes do not clobber each other and stale expectedVersion returns 409', async () => {
    const srv = await getSharedServer();
    const adminHdrs = await srv.adminHeaders();

    const [r1, r2] = await Promise.all([
      srv.request('/api/station-actions', {
        method: 'POST',
        headers: adminHdrs,
        body: { date: '2026-12-01', erp_code: 'DODO4', status: 'Tanker Dispatched', note: 'Tanker 1' },
      }),
      srv.request('/api/station-actions', {
        method: 'POST',
        headers: adminHdrs,
        body: { date: '2026-12-01', erp_code: 'LOW1', status: 'Stock Confirmed', note: 'Tanker 2' },
      }),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r1.json().entry.version, 1);

    const getRes = await srv.request('/api/station-actions?date=2026-12-01', { headers: adminHdrs });
    assert.equal(getRes.status, 200);
    const actions = getRes.json().actions;
    assert.equal(actions.DODO4?.note, 'Tanker 1');
    assert.equal(actions.LOW1?.note, 'Tanker 2');

    // Update DODO4 to v2
    const v2 = await srv.request('/api/station-actions', {
      method: 'POST',
      headers: adminHdrs,
      body: { date: '2026-12-01', erp_code: 'DODO4', status: 'Resolved', note: 'Delivered', expectedVersion: 1 },
    });
    assert.equal(v2.status, 200);
    assert.equal(v2.json().entry.version, 2);

    // Stale expectedVersion=1 must return 409 Conflict
    const staleRes = await srv.request('/api/station-actions', {
      method: 'POST',
      headers: adminHdrs,
      body: { date: '2026-12-01', erp_code: 'DODO4', status: 'Open', note: 'Overwrite', expectedVersion: 1 },
    });
    assert.equal(staleRes.status, 409);
  });

  it('T6-06: Runtime secrets are encrypted in PostgreSQL settings and never written in plaintext to disk or dist bundle', async () => {
    const srv = await getSharedServer();
    const adminHdrs = await srv.adminHeaders();
    const secretGemini = 'AIzaSyTestRuntimeVaultSecret9988';
    const secretSmtp = 'smtp-app-secret-16chars';

    const aiCfgRes = await srv.request('/api/recommendations/config', {
      method: 'POST',
      headers: adminHdrs,
      body: { providerPreference: 'gemini', geminiApiKey: secretGemini },
    });
    assert.equal(aiCfgRes.status, 200);
    assert.equal(JSON.stringify(aiCfgRes.json()).includes(secretGemini), false);

    const emailCfgRes = await srv.request('/api/email/config', {
      method: 'POST',
      headers: adminHdrs,
      body: { senderEmail: 'ops@gogas.in', appPassword: secretSmtp, recipients: ['cmd@gogas.in'] },
    });
    assert.equal(emailCfgRes.status, 200);
    assert.equal(JSON.stringify(emailCfgRes.json()).includes(secretSmtp), false);

    // Check PostgreSQL settings rows store enc:v1: encrypted values without plaintext leak
    const dbRows = await srv.dbQuery<{ key: string; value: any }>(
      "SELECT key, value FROM settings WHERE key IN ('ai_advisor_config', 'email_config')",
      [],
      'bot_reader',
    );
    const byKey = new Map(dbRows.rows.map((r) => [r.key, r.value]));
    const aiVal = byKey.get('ai_advisor_config');
    const emailVal = byKey.get('email_config');
    assert.ok(String(aiVal?.geminiApiKey || '').startsWith('enc:v1:'));
    assert.equal(String(aiVal?.geminiApiKey || '').includes(secretGemini), false);
    assert.ok(String(emailVal?.appPassword || '').startsWith('enc:v1:'));
    assert.equal(String(emailVal?.appPassword || '').includes(secretSmtp), false);

    // Server decrypts its vaulted key seamlessly while masking output over API
    const aiGetRes = await srv.request('/api/recommendations/config', { headers: adminHdrs });
    assert.equal(aiGetRes.status, 200);
    assert.equal(aiGetRes.json().hasGeminiKey, true);
    assert.equal(aiGetRes.json().geminiKeyMasked, 'AIzaSy••••••9988');

    // Check disk .runtime_settings.json never contains secrets
    const runtimePath = path.join(getRepoRoot(), '.runtime_settings.json');
    if (fs.existsSync(runtimePath)) {
      const diskText = fs.readFileSync(runtimePath, 'utf-8');
      assert.equal(diskText.includes(secretGemini), false);
      assert.equal(diskText.includes(secretSmtp), false);
    }

    // Check built frontend assets contain zero static bypass header or DB console credential leak
    const assetsDir = path.join(getRepoRoot(), 'dist', 'assets');
    if (fs.existsSync(assetsDir)) {
      for (const file of fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js'))) {
        const content = fs.readFileSync(path.join(assetsDir, file), 'utf-8');
        assert.equal(content.includes('authorized-client'), false, `Static header leaked in ${file}`);
        assert.equal(
          content.includes('Database Connection Parameters & Credentials'),
          false,
          `Console DB diagnostics leaked in ${file}`,
        );
      }
    }
  });

  it('T6-07: Meta WhatsApp Cloud API webhook verification & HMAC enforcement + rate limiter 429', async () => {
    const srv = await getSharedServer();

    // Challenge verification
    const verifyOk = await srv.request(
      '/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=e2e-meta-verify-token&hub.challenge=challenge_12345',
    );
    assert.equal(verifyOk.status, 200);
    assert.equal(verifyOk.text, 'challenge_12345');

    const verifyBad = await srv.request(
      '/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=challenge_12345',
    );
    assert.equal(verifyBad.status, 403);

    // Invalid HMAC signature rejected
    const payload = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                messages: [{ from: '919876543210', type: 'text', text: { body: '1' } }],
              },
            },
          ],
        },
      ],
    });
    const badSigRes = await srv.request('/api/webhooks/whatsapp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': 'sha256=deadbeef',
      },
      body: payload,
    });
    assert.equal(badSigRes.status, 403);

    // Valid HMAC signature accepted
    const validSig =
      'sha256=' + crypto.createHmac('sha256', 'e2e-meta-app-secret').update(payload, 'utf8').digest('hex');
    const goodSigRes = await srv.request('/api/webhooks/whatsapp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': validSig,
      },
      body: payload,
    });
    assert.equal(goodSigRes.status, 200);
    assert.equal(goodSigRes.json().received, true);

    // Rate limiting check in isolated harness with strict max=2
    const limitedSrv = await startServerHarness({
      usePgShim: true,
      nodeEnv: 'production',
      extraEnv: { RATE_LIMIT_REFRESH_MAX: '2' },
    });
    try {
      const hdrs = await limitedSrv.adminHeaders();
      await limitedSrv.request('/api/recommendations', { headers: hdrs });
      await limitedSrv.request('/api/recommendations', { headers: hdrs });
      const r3 = await limitedSrv.request('/api/recommendations', { headers: hdrs });
      assert.equal(r3.status, 429);
      assert.ok(Number(r3.headers['retry-after']) >= 1);
    } finally {
      await limitedSrv.stop();
    }
  });

  it('T6-08: Executes 05_multiuser_production_hardening.sql and repairs corrupted sale_tracker.state rows idempotently', async () => {
    const adapter = await createDbAdapter({ forceShim: true });
    try {
      const sql5 = fs.readFileSync(resolveRepoFile('Manual Work/05_multiuser_production_hardening.sql'), 'utf-8');
      await adapter.executeScript(sql5, 'admin');
      await adapter.executeScript(sql5, 'admin');

      for (const tbl of ['app_users', 'app_sessions', 'station_actions', 'audit_logs', 'whatsapp_dispatch_logs', 'ai_recommendation_cache']) {
        const reg = await adapter.queryReader<{ ok: boolean }>(`SELECT to_regclass('public.${tbl}') IS NOT NULL AS ok`);
        assert.equal(reg[0]?.ok, true, `Expected table ${tbl} to exist`);
      }

      // Seed corrupted ELANGO R / MS / KAR rows in sale_tracker and verify state repair
      await adapter.queryLoader(
        `INSERT INTO sale_tracker (erp_code, alds_name, state, tm, sale_qty, sale_date)
         VALUES ('DODO4', 'Erode', 'ELANGO R', 'Elango R', 1800, '2026-12-01'),
                ('MH01', 'Pune', 'MS', 'Ravi Salvi', 1500, '2026-12-01'),
                ('KA01', 'Kolar', 'KAR', 'Praveen', 1400, '2026-12-01')`,
      );
      const updated = await repairCorruptedSaleTrackerStates({
        query: async (text, values) => {
          const rows = await adapter.queryLoader(text, values);
          return { rows, rowCount: rows.length };
        },
      });
      assert.equal(updated.updatedRows, 3);
      assert.equal(updated.remainingCorruptedRows, 0);
      const cleanRows = await adapter.queryReader<{ erp_code: string; state: string }>(
        'SELECT erp_code, state FROM sale_tracker ORDER BY erp_code ASC',
      );
      const stateByCode = new Map(cleanRows.map((r) => [r.erp_code, r.state]));
      assert.equal(stateByCode.get('DODO4'), 'TN');
      assert.equal(stateByCode.get('MH01'), 'MH');
      assert.equal(stateByCode.get('KA01'), 'KA');
    } finally {
      await adapter.close();
    }
  });
});
