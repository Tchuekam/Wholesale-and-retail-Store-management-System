/**
 * PRODUCTION AUDIT VERIFICATION SUITE — AUTHENTICATION, QR PAIRING, DB & SECURITY
 *
 * Drives the real Express application (`backend/server.js`) and executes the
 * actual `backend/schema.sql` migration against PostgreSQL (either a live
 * PostgreSQL server via DATABASE_URL or an isolated PostgreSQL 16 WASM engine
 * via PGLITE_MODULE_PATH when no external Postgres service is running).
 *
 * Zero production files are mocked or modified for testing.
 */

import assert from 'node:assert';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// Deterministic strong JWT secret for this test process (never hardcoded in prod)
process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
process.env.NODE_ENV = 'test';
// The scenarios below stand in for different shop clients by sending distinct
// X-Forwarded-For addresses. That is only meaningful behind a reverse proxy,
// so run the hub the way production runs it (one trusted proxy hop, as the
// Dockerfile sets). Without a trusted proxy the header is ignored, which
// test-security-regressions.mjs verifies.
process.env.TRUST_PROXY = '1';

let pgliteInstance = null;
let engineLabel = 'PostgreSQL (DATABASE_URL)';

/**
 * Optional embedded PostgreSQL 16 (PGlite) adapter for environments without a
 * running external PostgreSQL daemon. Injected exclusively into Node's
 * `require.cache` for `./db.js` inside this test process.
 */
async function installPgliteIfConfigured() {
  const modPath = process.env.PGLITE_MODULE_PATH;
  if (!modPath) return false;

  const { PGlite } = await import(pathToFileURL(modPath).href);
  const pg = new PGlite();
  await pg.waitReady;
  pgliteInstance = pg;
  engineLabel = 'PostgreSQL 16 (PGlite WASM)';

  // Mutex so concurrent transactions via pool.connect() serialize cleanly on
  // PGlite's single connection (equivalent to pg.Pool({ max: 1 })).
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
    const hasParams = Array.isArray(params) && params.length > 0;
    if (!hasParams) {
      const trimmed = String(sql).trim();
      // Multi-statement scripts (e.g. schema.sql) require PGlite.exec()
      const semiCount = (trimmed.match(/;/g) || []).length;
      if (semiCount > 1 || /\bCREATE\s+TABLE\b/i.test(trimmed)) {
        const results = await pg.exec(trimmed);
        const last = results[results.length - 1] || { rows: [], affectedRows: 0 };
        return { rows: last.rows || [], rowCount: last.affectedRows ?? (last.rows ? last.rows.length : 0) };
      }
    }
    const res = await pg.query(sql, params || []);
    return { rows: res.rows || [], rowCount: res.affectedRows ?? (res.rows ? res.rows.length : 0) };
  }

  const adapterPool = {
    async query(sql, params) {
      const unlock = await acquireLock();
      try {
        return await execQuery(sql, params);
      } finally {
        unlock();
      }
    },
    async connect() {
      const unlock = await acquireLock();
      let released = false;
      return {
        async query(sql, params) {
          return execQuery(sql, params);
        },
        release() {
          if (!released) {
            released = true;
            unlock();
          }
        },
      };
    },
    on() {},
    async end() {
      await pg.close();
    },
  };

  const dbPath = require.resolve('./db.js');
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: adapterPool,
  };
  return true;
}

await installPgliteIfConfigured();

const pool = require('./db.js');
const { runMigrations } = require('./lib/migrate.js');
const { app } = require('./server.js');
const { assertProductionSecrets, signUserToken } = require('./middleware/auth.js');

let server;
let BASE_URL = '';

function request(method, reqPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(reqPath, BASE_URL);
    const payload = body !== null && body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
    const reqHeaders = {
      ...(payload !== null ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    };
    const req = http.request(url, { method, headers: reqHeaders }, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        let parsed;
        try {
          parsed = JSON.parse(data);
        } catch {
          parsed = data;
        }
        resolve({ status: res.statusCode, headers: res.headers, body: parsed });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failed++;
    failures.push({ name, err });
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`    \x1b[31m${err.message}\x1b[0m`);
  }
}

console.log('\n===============================================================');
console.log(` MAGIDA PRODUCTION AUDIT SUITE — ${engineLabel}`);
console.log('===============================================================\n');

try {
  // ---------------------------------------------------------------------------
  // 1. DATABASE SCHEMA & IDEMPOTENCY
  // ---------------------------------------------------------------------------
  console.log('[1] Database schema & migration integrity');

  await test('schema.sql executes cleanly on fresh PostgreSQL database', async () => {
    const ok = await runMigrations(1, 50);
    assert.strictEqual(ok, true, 'First migration run must succeed');
  });

  await test('schema.sql is 100% idempotent on repeated execution', async () => {
    const ok = await runMigrations(1, 50);
    assert.strictEqual(ok, true, 'Second migration run must succeed without error');
    const cols = await pool.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'users' AND column_name IN ('token_version', 'pin_set_at', 'is_passwordless')`
    );
    assert.strictEqual(cols.rows.length, 3, 'Expected all hardened user columns to exist');
    const revTable = await pool.query(`SELECT to_regclass('public.revoked_tokens') AS tbl`);
    assert.ok(revTable.rows[0]?.tbl, 'revoked_tokens table must exist');
    const pairCols = await pool.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'pairing_sessions' AND column_name IN ('token_hash', 'token_encrypted', 'revoked_at')`
    );
    assert.strictEqual(pairCols.rows.length, 3, 'Expected all hardened pairing_sessions columns to exist');
  });

  // Start HTTP server
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      BASE_URL = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });

  // ---------------------------------------------------------------------------
  // 2. SECURITY HEADERS, PRODUCTION SECRET GUARD & ERROR HANDLING
  // ---------------------------------------------------------------------------
  console.log('\n[2] Security posture, headers, & input sanitization');

  await test('assertProductionSecrets refuses weak/default secret in production', () => {
    const origEnv = process.env.NODE_ENV;
    const origSecret = process.env.JWT_SECRET;
    try {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = 'short';
      assert.throws(() => assertProductionSecrets(), /JWT_SECRET/i);
      delete process.env.JWT_SECRET;
      assert.throws(() => assertProductionSecrets(), /JWT_SECRET/i);
    } finally {
      process.env.NODE_ENV = origEnv;
      process.env.JWT_SECRET = origSecret;
    }
  });

  await test('HTTP responses include security headers and hide x-powered-by', async () => {
    const res = await request('GET', '/api/health');
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.ok, true);
    assert.strictEqual(res.body.database?.status, 'connected');
    assert.strictEqual(res.headers['x-powered-by'], undefined, 'x-powered-by must be disabled');
    assert.strictEqual(res.headers['x-content-type-options'], 'nosniff');
    assert.strictEqual(res.headers['x-frame-options'], 'SAMEORIGIN');
    assert.ok(res.headers['referrer-policy']);
  });

  await test('Malformed JSON returns 400 without leaking stack traces', async () => {
    const res = await request('POST', '/api/auth/login', '{bad json!!!', { 'Content-Type': 'application/json' });
    assert.strictEqual(res.status, 400);
    assert.ok(!JSON.stringify(res.body).includes('SyntaxError'), 'Must not leak raw stack/internal class names');
  });

  // ---------------------------------------------------------------------------
  // 3. DEEP AUTHENTICATION LIFECYCLE
  // ---------------------------------------------------------------------------
  console.log('\n[3] Deep authentication lifecycle & revocation');

  let guestToken = null;
  let adminToken = null;
  let adminUser = null;
  let sellerToken = null;
  let sellerUser = null;
  const adminEmail = `owner_${Date.now()}@shop.cm`;

  await test('Guest session works on fresh unclaimed store', async () => {
    const res = await request('POST', '/api/auth/guest-session', {});
    assert.strictEqual(res.status, 200);
    assert.ok(res.body.token);
    assert.strictEqual(res.body.user.role, 'admin');
    assert.strictEqual(res.body.user.is_guest, true);
    guestToken = res.body.token;
  });

  await test('Claiming admin preserves security, marks store claimed, and rotates token', async () => {
    const res = await request(
      'POST',
      '/api/auth/claim-admin',
      { name: 'Rostand Boss', email: adminEmail, password: 'StrongPassword#2026', pin: '8317' },
      { Authorization: `Bearer ${guestToken}` }
    );
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.ok, true);
    assert.ok(res.body.token);
    assert.strictEqual(res.body.user.is_guest, false);
    assert.strictEqual(res.body.user.has_password, true);
    assert.strictEqual(res.body.user.has_pin, true);
    adminToken = res.body.token;
    adminUser = res.body.user;

    // Prior guest token must be invalidated by token_version bump
    const oldGuestCheck = await request('GET', '/api/auth/me', null, { Authorization: `Bearer ${guestToken}` });
    assert.strictEqual(oldGuestCheck.status, 401, 'Old guest token must be rejected after claim-admin');
  });

  await test('CRITICAL: Unauthenticated POST /api/auth/guest-session is BLOCKED (403) once store is claimed', async () => {
    const res = await request('POST', '/api/auth/guest-session', {});
    assert.strictEqual(res.status, 403, `Expected 403 after store claimed, got ${res.status}`);
  });

  await test('Unauthenticated POST /api/setup/init is BLOCKED (403) while authenticated admin reconfig succeeds', async () => {
    const unauth = await request('POST', '/api/setup/init', {
      store: { name: 'Hijack Store' },
      owner: { name: 'Attacker', email: 'evil@test.cm' },
    });
    assert.strictEqual(unauth.status, 403, `Unauthenticated setup re-init must return 403, got ${unauth.status}`);

    const authReconfig = await request(
      'POST',
      '/api/setup/init',
      {
        store: { name: 'Magida Flagship', currency: 'XAF' },
        owner: { name: 'Rostand Boss', email: adminEmail },
        staff: [],
      },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(authReconfig.status, 201, `Authenticated admin reconfig expected 201, got ${authReconfig.status}`);
    assert.strictEqual(authReconfig.body.user.has_password, true, 'Reconfig without password must preserve existing password');
    adminToken = authReconfig.body.token;
  });

  await test('Re-claiming admin without password does NOT wipe existing password', async () => {
    const res = await request(
      'POST',
      '/api/auth/claim-admin',
      { name: 'Rostand Boss Updated' },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.user.has_password, true, 'Existing password must NOT be wiped');
    adminToken = res.body.token;

    // Verify original password still works for login
    const loginRes = await request(
      'POST',
      '/api/auth/login',
      { email: adminEmail, password: 'StrongPassword#2026' },
      { 'x-forwarded-for': '10.10.0.10' }
    );
    assert.strictEqual(loginRes.status, 200, 'Original password must still authenticate');
    adminToken = loginRes.body.token;
  });

  await test('Invalid login returns generic 401 and does not leak user existence', async () => {
    const bad1 = await request('POST', '/api/auth/login', { email: adminEmail, password: 'WrongPassword!' }, { 'x-forwarded-for': '10.10.0.11' });
    const bad2 = await request('POST', '/api/auth/login', { email: 'nobody@nonexistent.cm', password: 'WrongPassword!' }, { 'x-forwarded-for': '10.10.0.11' });
    assert.strictEqual(bad1.status, 401);
    assert.strictEqual(bad2.status, 401);
    assert.strictEqual(bad1.body.error, bad2.body.error, 'Error message must not enumerate accounts');
  });

  await test('POST /api/auth/logout immediately revokes token server-side', async () => {
    const loginRes = await request(
      'POST',
      '/api/auth/login',
      { email: adminEmail, password: 'StrongPassword#2026' },
      { 'x-forwarded-for': '10.10.0.12' }
    );
    const disposableToken = loginRes.body.token;

    const before = await request('GET', '/api/auth/me', null, { Authorization: `Bearer ${disposableToken}` });
    assert.strictEqual(before.status, 200);

    const logoutRes = await request('POST', '/api/auth/logout', {}, { Authorization: `Bearer ${disposableToken}` });
    assert.strictEqual(logoutRes.status, 200);

    const after = await request('GET', '/api/auth/me', null, { Authorization: `Bearer ${disposableToken}` });
    assert.strictEqual(after.status, 401, 'Logged-out token must be rejected with 401');

    // Original adminToken (different jti) must still work!
    const otherSession = await request('GET', '/api/auth/me', null, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(otherSession.status, 200, 'Single-session logout must not kill unrelated session');
  });

  await test('POST /api/auth/refresh rotates token and revokes prior jti', async () => {
    const loginRes = await request(
      'POST',
      '/api/auth/login',
      { email: adminEmail, password: 'StrongPassword#2026' },
      { 'x-forwarded-for': '10.10.0.13' }
    );
    const tok1 = loginRes.body.token;
    const refreshRes = await request('POST', '/api/auth/refresh', {}, { Authorization: `Bearer ${tok1}` });
    assert.strictEqual(refreshRes.status, 200);
    assert.ok(refreshRes.body.token && refreshRes.body.token !== tok1);

    const oldUse = await request('GET', '/api/auth/me', null, { Authorization: `Bearer ${tok1}` });
    assert.strictEqual(oldUse.status, 401, 'Old token must be revoked after rotation');

    const newUse = await request('GET', '/api/auth/me', null, { Authorization: `Bearer ${refreshRes.body.token}` });
    assert.strictEqual(newUse.status, 200);
  });

  await test('POST /api/auth/logout-all revokes EVERY session via token_version bump', async () => {
    const s1 = (
      await request('POST', '/api/auth/login', { email: adminEmail, password: 'StrongPassword#2026' }, { 'x-forwarded-for': '10.10.0.14' })
    ).body.token;
    const s2 = (
      await request('POST', '/api/auth/login', { email: adminEmail, password: 'StrongPassword#2026' }, { 'x-forwarded-for': '10.10.0.15' })
    ).body.token;

    const res = await request('POST', '/api/auth/logout-all', {}, { Authorization: `Bearer ${s1}` });
    assert.strictEqual(res.status, 200);

    assert.strictEqual((await request('GET', '/api/auth/me', null, { Authorization: `Bearer ${s1}` })).status, 401);
    assert.strictEqual((await request('GET', '/api/auth/me', null, { Authorization: `Bearer ${s2}` })).status, 401);
    assert.strictEqual((await request('GET', '/api/auth/me', null, { Authorization: `Bearer ${adminToken}` })).status, 401);

    // Sign back in cleanly
    adminToken = (
      await request('POST', '/api/auth/login', { email: adminEmail, password: 'StrongPassword#2026' }, { 'x-forwarded-for': '10.10.0.16' })
    ).body.token;
  });

  await test('Password change rotates token and invalidates prior sessions; wrong current password returns 401', async () => {
    const staleTok = (
      await request('POST', '/api/auth/login', { email: adminEmail, password: 'StrongPassword#2026' }, { 'x-forwarded-for': '10.10.0.17' })
    ).body.token;

    const wrong = await request(
      'POST',
      '/api/auth/password',
      { current_password: 'wrong', new_password: 'NewPassword#2026' },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(wrong.status, 401);

    const ok = await request(
      'POST',
      '/api/auth/password',
      { current_password: 'StrongPassword#2026', new_password: 'NewPassword#2026' },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(ok.status, 200);
    assert.ok(ok.body.token);

    assert.strictEqual((await request('GET', '/api/auth/me', null, { Authorization: `Bearer ${staleTok}` })).status, 401);
    adminToken = ok.body.token;
  });

  await test('PIN login works and locks out after 5 consecutive wrong attempts', async () => {
    const ipHeader = { 'x-forwarded-for': '10.10.0.21' };
    const goodPin = await request('POST', '/api/auth/pin-login', { user_id: adminUser.id, pin: '8317' }, ipHeader);
    assert.strictEqual(goodPin.status, 200);

    // Create a seller with PIN so we don't lock out our admin account during remaining tests
    const createRes = await request(
      'POST',
      '/api/auth/sellers',
      {
        name: 'Awa Cashier',
        email: `awa_${Date.now()}@shop.cm`,
        password: 'SellerPass#1',
        pin: '7492',
        role: 'seller',
        max_discount_percent: 5,
      },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(createRes.status, 201);
    sellerUser = createRes.body;

    // 5 wrong attempts trigger per-account DB PIN lockout (using distinct IP so we test DB lockout, not IP limiter)
    for (let i = 1; i <= 4; i++) {
      const r = await request('POST', '/api/auth/pin-login', { user_id: sellerUser.id, pin: '0000' }, { 'x-forwarded-for': '10.10.0.22' });
      assert.strictEqual(r.status, 401, `Attempt ${i} should be 401`);
    }
    const fifth = await request('POST', '/api/auth/pin-login', { user_id: sellerUser.id, pin: '0000' }, { 'x-forwarded-for': '10.10.0.22' });
    assert.strictEqual(fifth.status, 429, '5th wrong PIN must lock out with 429');

    // Even the correct PIN is rejected while locked
    const lockedGood = await request('POST', '/api/auth/pin-login', { user_id: sellerUser.id, pin: '7492' }, { 'x-forwarded-for': '10.10.0.22' });
    assert.strictEqual(lockedGood.status, 429, 'Correct PIN must be blocked during lockout');

    // Reset seller PIN via admin -> clears lockout and allows login
    const resetRes = await request(
      'POST',
      `/api/auth/sellers/${sellerUser.id}/pin`,
      { pin: '7493' },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(resetRes.status, 200);

    const loginSeller = await request(
      'POST',
      '/api/auth/login',
      { email: sellerUser.email, password: 'SellerPass#1' },
      { 'x-forwarded-for': '10.10.0.23' }
    );
    assert.strictEqual(loginSeller.status, 200);
    sellerToken = loginSeller.body.token;
  });

  await test('RBAC & live DB role enforcement: seller cannot access admin routes, deactivation kills token immediately', async () => {
    const forbidden = await request('GET', '/api/auth/sellers', null, { Authorization: `Bearer ${sellerToken}` });
    assert.strictEqual(forbidden.status, 403, 'Seller must not access admin /sellers route');

    // Create a temporary manager, get their token, then downgrade/deactivate them and verify immediate enforcement
    const mgrCreate = await request(
      'POST',
      '/api/auth/sellers',
      { name: 'Temp Manager', email: `mgr_${Date.now()}@shop.cm`, password: 'MgrPassword#1', role: 'manager' },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(mgrCreate.status, 201);
    const mgrLogin = await request(
      'POST',
      '/api/auth/login',
      { email: mgrCreate.body.email, password: 'MgrPassword#1' },
      { 'x-forwarded-for': '10.10.0.24' }
    );
    assert.strictEqual(mgrLogin.status, 200);
    const mgrToken = mgrLogin.body.token;
    assert.strictEqual((await request('GET', '/api/reports/summary', null, { Authorization: `Bearer ${mgrToken}` })).status, 200);

    // Admin downgrades manager to seller -> token_version increments AND live role drops
    const downgrade = await request(
      'PATCH',
      `/api/auth/sellers/${mgrCreate.body.id}`,
      { role: 'seller' },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(downgrade.status, 200);
    const afterDowngrade = await request('GET', '/api/reports/summary', null, { Authorization: `Bearer ${mgrToken}` });
    assert.strictEqual(afterDowngrade.status, 401, 'Old manager token must be rejected after role change');

    // Admin deactivates user -> cannot log in or use existing token
    const deactivate = await request(
      'PATCH',
      `/api/auth/sellers/${mgrCreate.body.id}`,
      { active: false },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(deactivate.status, 200);
    const deadLogin = await request(
      'POST',
      '/api/auth/login',
      { email: mgrCreate.body.email, password: 'MgrPassword#1' },
      { 'x-forwarded-for': '10.10.0.25' }
    );
    assert.strictEqual(deadLogin.status, 401, 'Deactivated user must not be able to log in');
  });

  await test('IP rate limiter blocks brute-force login attempts with 429', async () => {
    const bruteIp = { 'x-forwarded-for': '10.99.99.99' };
    let blockedRes = null;
    for (let i = 0; i < 18; i++) {
      const r = await request('POST', '/api/auth/login', { email: adminEmail, password: 'wrong' }, bruteIp);
      if (r.status === 429) {
        blockedRes = r;
        break;
      }
    }
    assert.ok(blockedRes, 'Login rate limiter must return 429 after exceeding 15 attempts');
    assert.ok(blockedRes.headers['retry-after'], '429 response must include Retry-After header');
  });

  await test('Seller cannot spoof admin seller_id in /api/sync/sales to bypass max_discount_percent', async () => {
    // Create a product
    const prodRes = await request(
      'POST',
      '/api/products',
      { name: 'Rice 50kg', sku: `RICE-${Date.now()}`, price: 20000, cost: 16000, stock_quantity: 10 },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(prodRes.status, 201);

    // Seller (max_discount_percent = 5%) attempts 50% discount by spoofing admin's seller_id
    const spoofLocalId = crypto.randomUUID();
    const spoofSale = await request(
      'POST',
      '/api/sync/sales',
      {
        sales: [
          {
            local_id: spoofLocalId,
            receipt_number: `SPOOF-${Date.now()}`,
            seller_id: adminUser.id,
            subtotal: 20000,
            discount: 10000,
            total: 10000,
            payment_method: 'cash',
            amount_paid: 10000,
            items: [{ product_id: prodRes.body.id, product_name: 'Rice 50kg', quantity: 1, unit_price: 20000, subtotal: 20000 }],
          },
        ],
      },
      { Authorization: `Bearer ${sellerToken}` }
    );
    assert.strictEqual(spoofSale.status, 200);
    assert.strictEqual(spoofSale.body.results[0].status, 'synced');

    // The spoofed admin seller_id is ignored, so the sale is judged against the
    // seller's own 5% limit. The customer already paid 10000; the server records
    // that and flags the sale for the owner instead of booking money that was
    // never collected.
    const saved = await pool.query(
      'SELECT seller_id, discount, total, discount_over_limit FROM sales WHERE local_id = $1',
      [spoofLocalId]
    );
    assert.strictEqual(saved.rows[0].seller_id, sellerUser.id, 'Spoofed admin seller_id must be ignored');
    assert.strictEqual(Number(saved.rows[0].discount), 10000, 'Discount is recorded as given');
    assert.strictEqual(Number(saved.rows[0].total), 10000, 'Total matches the money collected');
    assert.strictEqual(saved.rows[0].discount_over_limit, true, 'Over-limit discount against the seller limit is flagged');
  });

  // ---------------------------------------------------------------------------
  // 4. COMPLETE QR PAIRING SUBSYSTEM LIFECYCLE
  // ---------------------------------------------------------------------------
  console.log('\n[4] QR code pairing persistence, deduplication, revocation & atomic race safety');

  let firstSession = null;
  let secondSession = null;
  let pairedDeviceToken = null;
  let pairedDeviceId = null;

  await test('POST /api/devices/pairing/start generates compact high-entropy QR payload', async () => {
    const res = await request(
      'POST',
      '/api/devices/pairing/start',
      {},
      {
        Authorization: `Bearer ${adminToken}`,
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'shop.magida.app',
      }
    );
    assert.strictEqual(res.status, 200);
    assert.match(res.body.pairing_code, /^\d{6}$/, 'Pairing code must be 6 digits');
    assert.ok(res.body.token.length >= 24 && res.body.token.length <= 48, `Expected compact opaque token, got length ${res.body.token.length}`);
    assert.ok(res.body.qr_payload && res.body.qr_payload.length < 300, `QR payload must stay compact (<300B), got ${res.body.qr_payload?.length}`);
    const parsedQr = JSON.parse(res.body.qr_payload);
    assert.strictEqual(parsedQr.v, 2);
    assert.strictEqual(parsedQr.pairing_code, res.body.pairing_code);
    assert.strictEqual(parsedQr.token, res.body.token);
    assert.strictEqual(parsedQr.hub_urls[0], 'https://shop.magida.app', 'Must respect HTTPS reverse proxy headers without :4000');
    firstSession = res.body;
  });

  await test('Duplicate POST /pairing/start returns same active session without creating duplicate DB rows', async () => {
    const dup = await request('POST', '/api/devices/pairing/start', {}, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(dup.status, 200, 'Reused active session returns 200');
    assert.strictEqual(dup.body.session_id, firstSession.session_id);
    assert.strictEqual(dup.body.pairing_code, firstSession.pairing_code);
    assert.strictEqual(dup.body.token, firstSession.token);
    const countRes = await pool.query(
      'SELECT COUNT(*)::int AS cnt FROM pairing_sessions WHERE store_id = $1 AND claimed_at IS NULL AND revoked_at IS NULL',
      [adminUser.store_id]
    );
    assert.strictEqual(countRes.rows[0].cnt, 1, 'Duplicate pairing/start must not create duplicate active rows');
  });

  await test('GET /api/devices/pairing/active survives browser refresh with identical QR payload', async () => {
    const active = await request('GET', '/api/devices/pairing/active', null, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(active.status, 200);
    assert.strictEqual(active.body.active, true);
    assert.strictEqual(active.body.session.session_id, firstSession.session_id);
    assert.strictEqual(active.body.session.pairing_code, firstSession.pairing_code);
    assert.strictEqual(active.body.session.token, firstSession.token);
  });

  await test('Pairing token CANNOT be used as an API auth bearer token', async () => {
    const misuse = await request('GET', '/api/auth/me', null, { Authorization: `Bearer ${firstSession.token}` });
    assert.strictEqual(misuse.status, 401);
  });

  await test('force_new regeneration revokes ONLY previous unclaimed session, keeping existing devices safe', async () => {
    const regen = await request(
      'POST',
      '/api/devices/pairing/start',
      { force_new: true },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(regen.status, 200);
    assert.notStrictEqual(regen.body.session_id, firstSession.session_id);
    assert.notStrictEqual(regen.body.token, firstSession.token);
    secondSession = regen.body;

    // First session must now be rejected
    const staleClaim = await request('POST', '/api/devices/pairing/complete', {
      pairing_code: firstSession.pairing_code,
      token: firstSession.token,
      device_name: 'Stale Phone',
      device_id: 'stale-fp-1',
    });
    assert.strictEqual(staleClaim.status, 401, 'Superseded pairing session must be rejected');
  });

  await test('Tampered token with valid pairing_code fails closed (no silent fallback bypass)', async () => {
    const tampered = await request('POST', '/api/devices/pairing/complete', {
      pairing_code: secondSession.pairing_code,
      token: 'forged_token_value_1234567890',
      device_name: 'Attacker Device',
      device_id: 'attacker-fp-1',
    });
    assert.strictEqual(tampered.status, 401, 'Tampered token must fail closed even when pairing_code is valid');
  });

  await test('CONCURRENCY: 10 simultaneous /pairing/complete claims allow EXACTLY ONE winner (no TOCTOU double-claim)', async () => {
    const attempts = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        request(
          'POST',
          '/api/devices/pairing/complete',
          {
            pairing_code: secondSession.pairing_code,
            token: secondSession.token,
            device_name: `Till-${idx}`,
            device_id: `fp-concurrent-${idx}`,
          },
          { 'x-forwarded-for': `10.20.0.${idx + 1}` }
        )
      )
    );
    const winners = attempts.filter((r) => r.status === 200);
    const losers = attempts.filter((r) => r.status === 401);
    assert.strictEqual(winners.length, 1, `Exactly 1 claim must succeed, got ${winners.length}`);
    assert.strictEqual(losers.length, 9, `Remaining 9 claims must get 401, got ${losers.length}`);

    pairedDeviceToken = winners[0].body.device_token;
    assert.ok(pairedDeviceToken, 'Winning claim must return a device_token');
    assert.ok(winners[0].body.device_id, 'Winning claim must return device_id');

    // Look up the persisted device row ID via admin endpoint
    const listRes = await request('GET', '/api/devices', null, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(listRes.status, 200);
    const matching = listRes.body.find((d) => d.device_id === winners[0].body.device_id);
    assert.ok(matching, 'Paired device must be persisted in devices table');
    pairedDeviceId = matching.id;
  });

  await test('Paired device token works for staff-list & catalog, fails after revocation', async () => {
    const staffRes = await request('GET', '/api/devices/staff-list', null, {
      Authorization: `Bearer ${pairedDeviceToken}`,
    });
    assert.strictEqual(staffRes.status, 200);
    assert.ok(Array.isArray(staffRes.body.staff) && staffRes.body.staff.length > 0);

    const catRes = await request('GET', '/api/sync/catalog', null, {
      Authorization: `Bearer ${pairedDeviceToken}`,
    });
    assert.strictEqual(catRes.status, 200);

    // Revoke device via admin
    const revRes = await request('DELETE', `/api/devices/${pairedDeviceId}`, null, {
      Authorization: `Bearer ${adminToken}`,
    });
    assert.strictEqual(revRes.status, 200);

    // Revoked device token must be rejected everywhere
    const afterStaff = await request('GET', '/api/devices/staff-list', null, {
      Authorization: `Bearer ${pairedDeviceToken}`,
    });
    assert.strictEqual(afterStaff.status, 403, 'Revoked device must be blocked from staff-list');

    const afterCat = await request('GET', '/api/sync/catalog', null, {
      Authorization: `Bearer ${pairedDeviceToken}`,
    });
    assert.strictEqual(afterCat.status, 403, 'Revoked device must be blocked from catalog sync');
  });

  await test('DELETE /api/devices/pairing/:session_id revokes an active session cleanly', async () => {
    const start = await request('POST', '/api/devices/pairing/start', {}, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(start.status, 200);

    const del = await request('DELETE', `/api/devices/pairing/${start.body.session_id}`, null, {
      Authorization: `Bearer ${adminToken}`,
    });
    assert.strictEqual(del.status, 200);

    const active = await request('GET', '/api/devices/pairing/active', null, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(active.status, 200);
    assert.strictEqual(active.body.active, false);
  });

  // ---------------------------------------------------------------------------
  // 5. FULL-STACK SECURITY, STABILITY & DATA INTEGRITY FIXES
  // ---------------------------------------------------------------------------
  console.log('\n[5] API stability, XSS protection, telemetry, backup & downloads');

  await test('Invalid integer IDs return 400 and invalid dates degrade safely without 500/crash', async () => {
    const idChecks = [
      request('GET', '/api/products/not-a-number', null, { Authorization: `Bearer ${adminToken}` }),
      request('GET', '/api/reports/sales/not-an-id', null, { Authorization: `Bearer ${adminToken}` }),
      request('PATCH', '/api/auth/sellers/bad-id', { active: false }, { Authorization: `Bearer ${adminToken}` }),
      request('DELETE', '/api/devices/abc', null, { Authorization: `Bearer ${adminToken}` }),
    ];
    for (const r of await Promise.all(idChecks)) {
      assert.strictEqual(r.status, 400, `Expected 400 for malformed ID, got ${r.status}: ${JSON.stringify(r.body)}`);
    }
    // Invalid date query safely falls back to valid ISO date range (never throws 500)
    const badDate = await request('GET', '/api/reports/summary?from=invalid-date', null, {
      Authorization: `Bearer ${adminToken}`,
    });
    assert.strictEqual(badDate.status, 200);
    assert.match(badDate.body.from, /^\d{4}-\d{2}-\d{2}$/);
  });

  await test('XSS protection: image/svg+xml data URI is rejected on avatar, store logo, and product image', async () => {
    const svgXss = 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+';
    const r1 = await request('POST', '/api/auth/avatar', { avatar_url: svgXss }, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(r1.status, 400, 'SVG avatar must be rejected');

    const r2 = await request('PUT', '/api/auth/store', { logo_url: svgXss }, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(r2.status, 400, 'SVG store logo must be rejected');

    const r3 = await request(
      'POST',
      '/api/products',
      { name: 'XSS Test', price: 100, image_url: svgXss },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(r3.status, 400, 'SVG product image must be rejected');

    // Valid PNG data URI succeeds
    const validPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const okAvatar = await request('POST', '/api/auth/avatar', { avatar_url: validPng }, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(okAvatar.status, 200);
  });

  await test('GET /api/telemetry/fleet succeeds (fixed paired_at column) and is store-scoped', async () => {
    const res = await request('GET', '/api/telemetry/fleet', null, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(res.status, 200, `Expected 200 from /telemetry/fleet, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.ok(Array.isArray(res.body.fleet), 'Expected fleet array');
    assert.ok(res.body.fleet.length >= 1, 'Paired device should appear in store fleet');
  });

  await test('Backup export strips pin_hash and backup import rejects tampered checksum', async () => {
    const exp = await request('GET', '/api/backup/export', null, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(exp.status, 200);
    assert.ok(exp.body.checksum, 'Export must include SHA-256 checksum');
    assert.ok(Array.isArray(exp.body.data.staff) && exp.body.data.staff.length > 0);
    for (const u of exp.body.data.staff) {
      assert.strictEqual(u.pin_hash, undefined, 'Backup export must NEVER expose pin_hash');
      assert.strictEqual(u.password_hash, undefined, 'Backup export must NEVER expose password_hash');
    }

    // Tamper with payload without updating checksum -> rejected 400
    const tampered = structuredClone(exp.body);
    tampered.data.store.name = 'Tampered Store Name';
    const imp = await request('POST', '/api/backup/import', tampered, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(imp.status, 400, 'Tampered backup checksum must be rejected');
  });

  await test('Downloads channel parameter rejects path traversal / arbitrary channels safely', async () => {
    const res = await request('GET', '/api/downloads/stats?days=7', null, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(res.status, 200);

    const apk = await request('GET', '/api/downloads/magida.apk?channel=../../etc/passwd&version=../../evil');
    if (apk.status === 200) {
      assert.strictEqual(
        apk.headers['content-type'],
        'application/vnd.android.package-archive',
        'Local APK download must serve Android package MIME type'
      );
      assert.match(
        String(apk.headers['content-disposition'] || ''),
        /filename="MAGIDA-latest\.apk"/,
        'Path traversal in version must be neutralized to MAGIDA-latest.apk'
      );
    } else {
      assert.strictEqual(apk.status, 302, `Expected 200 or 302 from /magida.apk, got ${apk.status}`);
      assert.match(
        String(apk.headers.location || ''),
        /\/MAGIDA-latest\.apk$/,
        'Path traversal in channel/version must be neutralized to production/latest'
      );
    }
  });
} finally {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  if (pgliteInstance) {
    await pgliteInstance.close();
  } else {
    await pool.end().catch(() => {});
  }
}

console.log('\n===============================================================');
if (failed === 0) {
  console.log(`\x1b[32m ALL ${passed} PRODUCTION AUDIT CHECKS PASSED\x1b[0m`);
  console.log('===============================================================\n');
  process.exit(0);
} else {
  console.log(`\x1b[31m ${failed} FAILED\x1b[0m / ${passed + failed} checks`);
  console.log('===============================================================');
  for (const { name, err } of failures) {
    console.log(`\n\x1b[31m✗ ${name}\x1b[0m\n  ${err.stack || err.message}`);
  }
  process.exit(1);
}
