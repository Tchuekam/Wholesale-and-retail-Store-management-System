/**
 * MAGIDA — Super-Admin Command Center Verification Suite
 *
 * Verifies:
 *   1. Schema DDL completeness & idempotency markers in backend/schema.sql
 *   2. Super-Admin JWT signing, credential verification, and production fail-closed behavior
 *   3. Express route mounting & RBAC isolation (rejects unauthenticated & regular store admins)
 *   4. Static Command Center serving at /command-center when built
 *   5. Live HTTP end-to-end tests when DATABASE_URL or PGLITE_MODULE_PATH is provided
 */

import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
process.env.NODE_ENV = 'test';
process.env.SUPER_ADMIN_EMAIL = 'owner@magida.app';
process.env.SUPER_ADMIN_PASSWORD = 'test-owner-password-123';
process.env.SUPER_ADMIN_KEY = 'test-master-key-xyz';

async function installPgliteIfConfigured() {
  const modPath = process.env.PGLITE_MODULE_PATH;
  if (!modPath) return null;

  const { PGlite } = await import(pathToFileURL(modPath).href);
  const pg = new PGlite();
  await pg.waitReady;

  let lockChain = Promise.resolve();
  function acquireLock() {
    let releaseFn;
    const next = new Promise((resolve) => {
      releaseFn = resolve;
    });
    const prev = lockChain;
    lockChain = prev.then(() => next);
    return prev.then(() => releaseFn);
  }

  async function execQuery(sql, params) {
    const release = await acquireLock();
    try {
      const hasParams = Array.isArray(params) && params.length > 0;
      if (!hasParams) {
        const trimmed = String(sql).trim();
        if (trimmed.includes(';') && !/^(SELECT|INSERT|UPDATE|DELETE|WITH)\b/i.test(trimmed)) {
          await pg.exec(trimmed);
          return { rows: [], rowCount: 0 };
        }
      }
      const res = await pg.query(sql, params);
      return { rows: res.rows || [], rowCount: res.affectedRows ?? (res.rows ? res.rows.length : 0) };
    } finally {
      release();
    }
  }

  const shimPool = {
    query: (sql, params) => execQuery(sql, params),
    connect: async () => ({
      query: (sql, params) => execQuery(sql, params),
      release: () => {},
    }),
    on: () => {},
    end: async () => pg.close(),
  };

  const dbPath = require.resolve('./db.js');
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: shimPool,
  };

  return shimPool;
}

async function runTests() {
  console.log('--- MAGIDA Command Center Verification Suite ---');

  // 1. Verify schema.sql contains required tables & columns
  const schemaSql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  for (const marker of [
    'ALTER TABLE stores ADD COLUMN IF NOT EXISTS status',
    'ALTER TABLE stores ADD COLUMN IF NOT EXISTS suspended_reason',
    'ALTER TABLE stores ADD COLUMN IF NOT EXISTS plan',
    'ALTER TABLE stores ADD COLUMN IF NOT EXISTS notes',
    'CREATE TABLE IF NOT EXISTS client_sessions',
    'CREATE TABLE IF NOT EXISTS platform_config',
    'CREATE TABLE IF NOT EXISTS platform_broadcasts',
    'CREATE TABLE IF NOT EXISTS platform_audit_logs',
  ]) {
    assert(schemaSql.includes(marker), `schema.sql missing expected DDL: ${marker}`);
  }
  console.log('  [PASS] schema.sql DDL & idempotency checks');

  // Optional PGlite injection
  const pglitePool = await installPgliteIfConfigured();

  // 2. Verify superAdmin middleware credentials & production fail-closed behavior
  const superAdmin = require('./middleware/superAdmin');
  const { signUserToken } = require('./middleware/auth');

  const validCreds = await superAdmin.verifySuperAdminCredentials({
    email: 'owner@magida.app',
    password: 'test-owner-password-123',
  });
  assert.strictEqual(validCreds.ok, true, 'Valid super-admin password should succeed');

  const validKey = await superAdmin.verifySuperAdminCredentials({
    access_key: 'test-master-key-xyz',
  });
  assert.strictEqual(validKey.ok, true, 'Valid super-admin master key should succeed');

  const invalidCreds = await superAdmin.verifySuperAdminCredentials({
    email: 'owner@magida.app',
    password: 'wrong-password',
  });
  assert.strictEqual(invalidCreds.ok, false, 'Wrong password must fail');

  // Production fail-closed check when secrets are cleared
  const prevNodeEnv = process.env.NODE_ENV;
  const prevPass = process.env.SUPER_ADMIN_PASSWORD;
  const prevKey = process.env.SUPER_ADMIN_KEY;
  process.env.NODE_ENV = 'production';
  delete process.env.SUPER_ADMIN_PASSWORD;
  delete process.env.SUPER_ADMIN_KEY;
  const prodUnconfigured = await superAdmin.verifySuperAdminCredentials({
    email: 'owner@magida.app',
    password: 'anything',
  });
  assert.strictEqual(prodUnconfigured.ok, false);
  assert.strictEqual(prodUnconfigured.status, 503, 'Production without credentials must fail closed with 503');
  process.env.NODE_ENV = prevNodeEnv;

  // A LAN Hub started without NODE_ENV used to accept a built-in password
  // published in this repository. With nothing configured it must be off.
  delete process.env.NODE_ENV;
  const lanUnconfigured = await superAdmin.verifySuperAdminCredentials({
    email: 'owner@magida.app',
    password: 'magida-owner-2026',
  });
  assert.strictEqual(lanUnconfigured.ok, false, 'The old built-in password must not work');
  assert.strictEqual(lanUnconfigured.status, 503, 'An unconfigured Command Center is disabled, not open');
  process.env.NODE_ENV = prevNodeEnv;
  process.env.SUPER_ADMIN_PASSWORD = prevPass;
  process.env.SUPER_ADMIN_KEY = prevKey;
  console.log('  [PASS] superAdmin credential & fail-closed security checks');

  // 3. Spin up real Express app on ephemeral port
  const { app } = require('./server');
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 3a. Unauthenticated requests to /api/command-center/* must return 401
    const unauthRes = await fetch(`${baseUrl}/api/command-center/overview`);
    assert.strictEqual(unauthRes.status, 401, 'Unauthenticated overview must return 401');

    // 3b. Regular store admin JWT must be rejected (403)
    const storeAdminToken = signUserToken({ id: 1, store_id: 1, role: 'admin', email: 'admin@store.com' });
    const storeAdminRes = await fetch(`${baseUrl}/api/command-center/overview`, {
      headers: { Authorization: `Bearer ${storeAdminToken}` },
    });
    assert.strictEqual(storeAdminRes.status, 403, 'Store admin JWT must be rejected with 403');

    // 3c. Command Center static UI check (if dist exists)
    const ccDistHtml = path.resolve(__dirname, '../private-command-center/dist/index.html');
    if (fs.existsSync(ccDistHtml)) {
      const uiRes = await fetch(`${baseUrl}/command-center/`);
      assert.strictEqual(uiRes.status, 200, '/command-center/ should serve built HTML');
      const html = await uiRes.text();
      assert(html.includes('MAGIDA'), 'Served HTML should be the Magida Command Center');
      console.log('  [PASS] /command-center static serving check');
    }

    console.log('  [PASS] Express RBAC isolation & route mounting checks');

    // 4. Full Live DB integration suite if PGlite or DATABASE_URL is configured
    const hasLiveDb = Boolean(pglitePool || process.env.DATABASE_URL);
    if (hasLiveDb) {
      const { runMigrations } = require('./lib/migrate');
      const migrated = await runMigrations(2, 300);
      assert.strictEqual(migrated, true, 'Schema migration must succeed');

      // Login
      const loginRes = await fetch(`${baseUrl}/api/command-center/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'owner@magida.app', password: 'test-owner-password-123' }),
      });
      assert.strictEqual(loginRes.status, 200);
      const loginData = await loginRes.json();
      assert(loginData.token, 'Login must return super-admin JWT');
      const authHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${loginData.token}`,
      };

      // Overview
      const ovRes = await fetch(`${baseUrl}/api/command-center/overview?days=30`, { headers: authHeaders });
      assert.strictEqual(ovRes.status, 200);
      const ov = await ovRes.json();
      assert(ov.stores.total_stores >= 1);

      // Create new store. The owner email is unique per run so the suite can be
      // re-run against the same database.
      const runTag = `${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const aliceEmail = `alice_${runTag}@testshop.cm`;
      const installId = `inst_test_mobile_${runTag}`;
      const createStoreRes = await fetch(`${baseUrl}/api/command-center/stores`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          name: 'Command Center Test Shop',
          currency: 'XAF',
          plan: 'pro',
          owner: { name: 'Alice Owner', email: aliceEmail, password: 'password123', pin: '4826' },
        }),
      });
      assert.strictEqual(createStoreRes.status, 201);
      const created = await createStoreRes.json();
      const newStoreId = created.store.id;

      // Heartbeat from a mobile client
      const hbRes = await fetch(`${baseUrl}/api/telemetry/heartbeat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          install_id: installId,
          store_id: newStoreId,
          user_id: created.owner.id,
          user_name: 'Alice Owner',
          user_role: 'admin',
          platform: 'android_native',
          app_version: '1.6.0',
          screen: '/admin',
          health_score: 98,
        }),
      });
      assert.strictEqual(hbRes.status, 200);
      const hb = await hbRes.json();
      assert.strictEqual(hb.control.blocked, false);
      assert.strictEqual(hb.control.store_suspended, false);

      // Block that mobile client and verify heartbeat reflects it
      const blkRes = await fetch(`${baseUrl}/api/command-center/clients/${installId}`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ blocked: true, blocked_reason: 'Lost phone' }),
      });
      assert.strictEqual(blkRes.status, 200);

      const hbAfterBlock = await fetch(`${baseUrl}/api/telemetry/heartbeat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ install_id: installId, platform: 'android_native' }),
      }).then((r) => r.json());
      assert.strictEqual(hbAfterBlock.control.blocked, true);
      assert.strictEqual(hbAfterBlock.control.blocked_reason, 'Lost phone');

      // Suspend store and verify store login/me is rejected with 403
      const susRes = await fetch(`${baseUrl}/api/command-center/stores/${newStoreId}`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ status: 'suspended', suspended_reason: 'Invoice unpaid' }),
      });
      assert.strictEqual(susRes.status, 200);

      const ownerToken = signUserToken({
        id: created.owner.id,
        store_id: newStoreId,
        role: 'admin',
        email: aliceEmail,
      });
      const meRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert.strictEqual(meRes.status, 403, 'Suspended store token must be rejected with 403');

      // Broadcast creation + delivery
      const bcRes = await fetch(`${baseUrl}/api/command-center/broadcasts`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          title: 'System Upgrade',
          message: 'New features live!',
          target_platform: 'all',
        }),
      });
      assert.strictEqual(bcRes.status, 201);

      const cfgRes = await fetch(`${baseUrl}/api/telemetry/config?platform=desktop_web`).then((r) => r.json());
      assert(cfgRes.broadcasts.some((b) => b.title === 'System Upgrade'));

      // A broadcast button may open a web page or an app screen, never a script.
      for (const [ctaUrl, expected] of [
        ['javascript:alert(document.cookie)', 400],
        ['  JavaScript:alert(1)', 400],
        ['data:text/html,<script>alert(1)</script>', 400],
        ['//evil.example/phish', 400],
        ['https://example.com/offer', 201],
        ['/admin/settings', 201],
      ]) {
        const linkRes = await fetch(`${baseUrl}/api/command-center/broadcasts`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ title: 'Link check', message: 'Link check', cta_label: 'Open', cta_url: ctaUrl }),
        });
        assert.strictEqual(linkRes.status, expected, `cta_url ${JSON.stringify(ctaUrl)} must give ${expected}`);
      }

      // Store Data Explorer & Export
      const storeUsersRes = await fetch(
        `${baseUrl}/api/command-center/stores/${newStoreId}/data?section=users`,
        { headers: authHeaders }
      );
      assert.strictEqual(storeUsersRes.status, 200);
      const su = await storeUsersRes.json();
      assert(su.items.length >= 1);
      assert.strictEqual(su.items[0].password_hash, undefined, 'password_hash must never be leaked');

      console.log('  [PASS] Full Live DB HTTP integration round-trips');
    } else {
      console.log('  [SKIP] Live DB round-trips (no DATABASE_URL or PGLITE_MODULE_PATH set)');
    }

    console.log('\nAll Command Center verification checks passed!');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (pglitePool) await pglitePool.end();
  }
}

runTests().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
