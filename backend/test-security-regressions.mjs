/**
 * SECURITY & DATA-INTEGRITY REGRESSION SUITE
 *
 * Drives the real Express app against a real PostgreSQL database, created fresh
 * for this run and dropped afterwards, so the results never depend on what
 * other suites left behind. Requires DATABASE_URL pointing at a server where
 * the user may CREATE DATABASE (the CI service user can).
 *
 * Each section pins down a defect that was fixed:
 *   1. Built-in accounts with published credentials are retired once a store
 *      has a real owner, and are no longer restored on boot.
 *   2. /setup/init is scoped to its own store: no cross-store takeover, no
 *      overwriting another store's accounts by email.
 *   3. /auth/guest-session cannot move another store's account into this one.
 *   4. Guest sessions minted before setup stop working once the store is claimed.
 *   5. Synced sales are never silently lost when customer linking fails.
 *   6. Discounts are recorded as given and flagged, not rewritten.
 *   7. Cashiers do not receive, and cannot dictate, wholesale cost.
 *   8. Seller attribution on shared tills.
 *   9. Backups carry no API keys, and restores keep seller attribution, the
 *      credit ledger and exact due dates.
 *  10. Command Center is off when no credentials are configured.
 *  11. Rate limits cannot be bypassed with a spoofed X-Forwarded-For, with or
 *      without a trusted proxy in front.
 *  12. Tokens issued before token versioning are still revocable.
 */

import assert from 'node:assert';
import crypto from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
delete process.env.TRUST_PROXY;
delete process.env.SUPER_ADMIN_PASSWORD;
delete process.env.SUPER_ADMIN_KEY;
delete process.env.SUPER_ADMIN_ALLOW_STORE_ADMIN;

const sourceUrl = process.env.DATABASE_URL;
if (!sourceUrl) {
  console.log('SKIP: DATABASE_URL is not set; this suite needs a PostgreSQL server.');
  process.exit(0);
}

const { Client } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const dbName = `magida_secreg_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
{
  const admin = new Client({ connectionString: sourceUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
}
const isolatedUrl = new URL(sourceUrl);
isolatedUrl.pathname = `/${dbName}`;
process.env.DATABASE_URL = isolatedUrl.toString();

const pool = require('./db.js');
const { runMigrations } = require('./lib/migrate.js');
const { app } = require('./server.js');
const { signUserToken } = require('./middleware/auth.js');
const { RETIRED_PASSWORD_HASH, findStoresWithActivePresets } = require('./lib/presetAccounts.js');
const { resolveTrustProxy } = require('./lib/trustProxy.js');

let server;
let BASE_URL = '';

function request(method, reqPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(reqPath, BASE_URL);
    const payload = body === null || body === undefined ? null : JSON.stringify(body);
    const req = http.request(
      url,
      { method, headers: { ...(payload !== null ? { 'Content-Type': 'application/json' } : {}), ...headers } },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          let parsed;
          try {
            parsed = JSON.parse(data);
          } catch {
            parsed = data;
          }
          resolve({ status: res.statusCode, headers: res.headers, body: parsed, raw: data });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

const bearer = (token) => ({ Authorization: `Bearer ${token}` });

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failed++;
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`    \x1b[31m${err.stack || err.message}\x1b[0m`);
  }
}

// The hashes earlier releases seeded, exactly as an upgraded database has them.
const LEGACY_PRESETS = [
  ['Admin Store', 'admin@store.com', 'admin', 100, '$2a$10$K/gAFa46jrhI0bQV5iwwU.HYeUBhct/5FRl5AfLThDJ0Q5/K.497y', '$2a$10$W9VhgbWsYMfboqbxvZz.9.0wLfyA4jJ4TFNAv0M.IukWA9dhEqaS6'],
  ['Manager 1', 'manager1@store.com', 'manager', 20, '$2a$10$VmycC9mrsVyRbDxE6JEAx.Qud.WCOSLPNP0Ndoxyyv48zoXH4PYvy', '$2a$10$r2c7kiRZTT1oW0A9eS08T.qvrLtwiMVQgUh6w6DaPdaQ2jMyj6QNm'],
  ['Manager 2', 'manager2@store.com', 'manager', 20, '$2a$10$VmycC9mrsVyRbDxE6JEAx.Qud.WCOSLPNP0Ndoxyyv48zoXH4PYvy', '$2a$10$LHzRw9PqFoYbKm3LAw6cf.ZB83oyMSYRPAIJgB64yMxifh6wGwzs6'],
  ['Vendeur 1', 'vender1@store.com', 'seller', 10, '$2a$10$APKsi.EgUZe2T9CuvSlK..CJSi5NOQ/Uk.vpUkU.OhVPH7QqJRgXG', '$2a$10$8Ld0WpedJW4SuMYv6d2tRuFp9NzbjQIy5r2o56MC1bVerKLA8lcNC'],
  ['Vendeur 2', 'vender2@store.com', 'seller', 10, '$2a$10$APKsi.EgUZe2T9CuvSlK..CJSi5NOQ/Uk.vpUkU.OhVPH7QqJRgXG', '$2a$10$P/enpvlqhsWF1Q2HKX2TeusJMSEqscmjMucKZMutmWrbUEGEzU8Ii'],
];

async function userByEmail(email) {
  const { rows } = await pool.query('SELECT * FROM users WHERE lower(email) = lower($1)', [email]);
  return rows[0] || null;
}

function tokenFor(user, expiresIn = '1h') {
  return signUserToken(
    {
      id: user.id,
      store_id: user.store_id,
      role: user.role,
      name: user.name,
      email: user.email,
      max_discount_percent: Number(user.max_discount_percent || 0),
    },
    { tokenVersion: user.token_version, expiresIn }
  );
}

function saleBody(overrides = {}) {
  return {
    local_id: crypto.randomUUID(),
    receipt_number: `R-${crypto.randomBytes(3).toString('hex')}`,
    device_id: 'till-1',
    payment_method: 'cash',
    created_at: new Date().toISOString(),
    items: [],
    ...overrides,
  };
}

console.log('\n===============================================================');
console.log(` MAGIDA SECURITY & DATA-INTEGRITY REGRESSIONS — database ${dbName}`);
console.log('===============================================================\n');

try {
  const ok = await runMigrations(1, 50);
  assert.strictEqual(ok, true, 'migrations must run on a fresh database');

  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      BASE_URL = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });

  // ---------------------------------------------------------------------------
  console.log('[1] A fresh install ships no shared credentials');
  // ---------------------------------------------------------------------------
  await test('No built-in accounts exist on a fresh database', async () => {
    const { rows } = await pool.query(
      `SELECT email FROM users WHERE email IN ('admin@store.com','manager1@store.com','vender1@store.com')`
    );
    assert.deepStrictEqual(rows, [], 'the schema must not seed preset accounts');
  });

  await test('admin@store.com / admin123 does not sign in on a fresh install', async () => {
    const res = await request('POST', '/api/auth/login', { email: 'admin@store.com', password: 'admin123' });
    assert.strictEqual(res.status, 401);
  });

  // Simulate an upgraded database that still has the old preset rows.
  for (const [name, email, role, discount, passwordHash, pinHash] of LEGACY_PRESETS) {
    await pool.query(
      `INSERT INTO users (store_id, name, email, password_hash, pin_hash, role, max_discount_percent, is_preset)
       VALUES (1, $1, $2, $3, $4, $5, $6, false)`,
      [name, email, passwordHash, pinHash, role, discount]
    );
  }

  await test('Upgrading marks the legacy rows as presets but keeps them while the store is unclaimed', async () => {
    assert.strictEqual(await runMigrations(1, 50), true);
    const { rows } = await pool.query('SELECT email, is_preset, active FROM users WHERE is_preset ORDER BY email');
    assert.strictEqual(rows.length, LEGACY_PRESETS.length, 'every legacy row is recognised by its published hash');
    assert.ok(rows.every((r) => r.active), 'an unclaimed store keeps them: retiring its only admin would lock it out');
    const remaining = await findStoresWithActivePresets(pool);
    assert.deepStrictEqual(remaining, [{ store_id: 1, count: LEGACY_PRESETS.length }], 'and boot reports them');
  });

  // ---------------------------------------------------------------------------
  console.log('\n[2] guest-session never adopts another store\'s account');
  // ---------------------------------------------------------------------------
  const otherStore = await pool.query(
    "INSERT INTO stores (name, currency, setup_completed) VALUES ('Second Shop', 'XAF', true) RETURNING id"
  );
  const store2Id = otherStore.rows[0].id;
  const store2AdminPassword = 'second-shop-owner-pass';
  const store2Admin = (
    await pool.query(
      `INSERT INTO users (store_id, name, email, password_hash, pin_hash, role, max_discount_percent)
       VALUES ($1, 'Second Owner', 'admin@store.local', $2, $3, 'admin', 100) RETURNING *`,
      [store2Id, await bcrypt.hash(store2AdminPassword, 10), await bcrypt.hash('7314', 10)]
    )
  ).rows[0];

  await test('An address held by another store is refused, not moved into this store', async () => {
    const res = await request('POST', '/api/auth/guest-session', {});
    assert.strictEqual(res.status, 409, `expected 409, got ${res.status}: ${res.raw}`);
    const after = await userByEmail('admin@store.local');
    assert.strictEqual(after.store_id, store2Id, 'the other store keeps its owner');
    assert.strictEqual(after.token_version, store2Admin.token_version, 'and the owner keeps their sessions');
  });

  await pool.query("UPDATE users SET email = 'owner@second.test' WHERE id = $1", [store2Admin.id]);
  const victimPassword = 'second-shop-cashier';
  const victim = (
    await pool.query(
      `INSERT INTO users (store_id, name, email, password_hash, role, max_discount_percent)
       VALUES ($1, 'Second Cashier', 'cashier@second.test', $2, 'seller', 10) RETURNING *`,
      [store2Id, await bcrypt.hash(victimPassword, 10)]
    )
  ).rows[0];

  // ---------------------------------------------------------------------------
  console.log('\n[3] Claiming the store retires the presets and ends guest sessions');
  // ---------------------------------------------------------------------------
  let guestToken = null;
  await test('Guest mode works while the store is unclaimed', async () => {
    const res = await request('POST', '/api/auth/guest-session', {});
    assert.strictEqual(res.status, 200, res.raw);
    guestToken = res.body.token;
    const me = await request('GET', '/api/auth/me', null, bearer(guestToken));
    assert.strictEqual(me.status, 200);
  });

  await test('While unclaimed, setup refuses a staff email that belongs to another store', async () => {
    const res = await request('POST', '/api/setup/init', {
      store: { name: 'Boutique Awa' },
      owner: { name: 'Mireille', email: 'mireille@boutique.test', pin: '4821' },
      staff: [{ name: 'Intruder', role: 'manager', email: 'cashier@second.test', password: 'attacker-pass' }],
    });
    assert.strictEqual(res.status, 409, `expected 409, got ${res.status}: ${res.raw}`);
    const after = await userByEmail('cashier@second.test');
    assert.strictEqual(after.store_id, store2Id, 'still in its own store');
    assert.strictEqual(after.role, 'seller', 'not promoted');
    assert.ok(await bcrypt.compare(victimPassword, after.password_hash), 'password not overwritten');
    const store1 = await pool.query('SELECT setup_completed FROM stores WHERE id = 1');
    assert.strictEqual(store1.rows[0].setup_completed, false, 'and the failed setup changed nothing');
  });

  let ownerToken = null;
  await test('First setup creates the owner and the staff it was given', async () => {
    const res = await request('POST', '/api/setup/init', {
      store: { name: 'Boutique Awa', currency: 'XAF' },
      owner: { name: 'Mireille', email: 'mireille@boutique.test', pin: '4821' },
      staff: [
        { name: 'Awa', role: 'seller' },
        { name: 'Paul', role: 'seller' },
      ],
    });
    assert.strictEqual(res.status, 201, res.raw);
    ownerToken = res.body.token;
    const staff = await pool.query(
      "SELECT name FROM users WHERE store_id = 1 AND role = 'seller' AND NOT is_preset ORDER BY name"
    );
    assert.deepStrictEqual(
      staff.rows.map((r) => r.name),
      ['Awa', 'Paul']
    );
  });

  await test('The guest session opened before setup no longer works', async () => {
    const me = await request('GET', '/api/auth/me', null, bearer(guestToken));
    assert.strictEqual(me.status, 401, `a pre-claim guest token must be dead, got ${me.status}`);
    const fresh = await request('GET', '/api/auth/me', null, bearer(ownerToken));
    assert.strictEqual(fresh.status, 200, 'while the owner token from setup works');
  });

  await test('Every built-in account is retired: inactive, credentials invalid, rows kept', async () => {
    const { rows } = await pool.query(
      'SELECT active, password_hash, pin_hash, is_passwordless FROM users WHERE is_preset'
    );
    assert.strictEqual(rows.length, LEGACY_PRESETS.length, 'the rows are kept');
    for (const row of rows) {
      assert.strictEqual(row.active, false);
      assert.strictEqual(row.password_hash, RETIRED_PASSWORD_HASH);
      assert.strictEqual(row.pin_hash, null);
      assert.strictEqual(row.is_passwordless, true);
    }
    const audit = await pool.query("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'preset_account_retired'");
    assert.strictEqual(audit.rows[0].n, LEGACY_PRESETS.length, 'one audit row per retired account');
  });

  await test('The published passwords and PINs are refused', async () => {
    const pass = await request('POST', '/api/auth/login', { email: 'admin@store.com', password: 'admin123' });
    assert.strictEqual(pass.status, 401);
    const pin = await request('POST', '/api/auth/pin-login', { email: 'manager1@store.com', pin: '2221' });
    assert.strictEqual(pin.status, 401);
    const sellerPin = await request('POST', '/api/auth/pin-login', { email: 'vender1@store.com', pin: '3211' });
    assert.strictEqual(sellerPin.status, 401);
  });

  await test('A reboot does not bring them back', async () => {
    assert.strictEqual(await runMigrations(1, 50), true);
    const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM users WHERE is_preset AND active');
    assert.strictEqual(rows[0].n, 0, 'no self-healing reactivation');
    const audit = await pool.query("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'preset_account_retired'");
    assert.strictEqual(audit.rows[0].n, LEGACY_PRESETS.length, 'and retirement is idempotent');
    assert.deepStrictEqual(await findStoresWithActivePresets(pool), []);
  });

  await test('The owner can bring a former preset back as an ordinary account', async () => {
    const vendeur = await userByEmail('vender2@store.com');
    const res = await request(
      'PATCH',
      `/api/auth/sellers/${vendeur.id}`,
      { active: true, pin: '5926' },
      bearer(ownerToken)
    );
    assert.strictEqual(res.status, 200, res.raw);
    const after = await userByEmail('vender2@store.com');
    assert.strictEqual(after.is_preset, false, 'it is no longer a preset');
    const login = await request('POST', '/api/auth/pin-login', { user_id: vendeur.id, pin: '5926' });
    assert.strictEqual(login.status, 200, 'and signs in with its new PIN');
    const list = await request('GET', '/api/devices/staff-list');
    assert.ok(
      list.body.staff.some((s) => s.id === vendeur.id),
      'and appears in the staff picker'
    );
  });

  // ---------------------------------------------------------------------------
  console.log('\n[4] /setup/init stays inside its own store');
  // ---------------------------------------------------------------------------
  await test('Once claimed, setup without credentials is refused', async () => {
    const res = await request('POST', '/api/setup/init', {
      store: { name: 'Taken Over' },
      owner: { name: 'Mallory', email: 'mallory@evil.test', pin: '1357' },
    });
    assert.strictEqual(res.status, 403);
  });

  await test('An administrator of another store cannot reconfigure this one', async () => {
    const admin2 = await userByEmail('owner@second.test');
    const res = await request(
      'POST',
      '/api/setup/init',
      { store: { name: 'Hijacked' }, owner: { name: 'Second Owner', email: 'owner@second.test' } },
      bearer(tokenFor(admin2))
    );
    assert.strictEqual(res.status, 403, `expected 403, got ${res.status}: ${res.raw}`);
    const store1 = await pool.query('SELECT name FROM stores WHERE id = 1');
    assert.strictEqual(store1.rows[0].name, 'Boutique Awa', 'store untouched');
    const after = await userByEmail('owner@second.test');
    assert.strictEqual(after.store_id, store2Id, 'and the admin was not moved into it');
  });

  await test('The owner re-running setup cannot overwrite another store\'s account', async () => {
    const res = await request(
      'POST',
      '/api/setup/init',
      {
        store: { name: 'Boutique Awa' },
        owner: { name: 'Mireille', email: 'mireille@boutique.test' },
        staff: [{ name: 'Second Cashier', role: 'seller', email: 'cashier@second.test', password: 'overwrite-it' }],
      },
      bearer(ownerToken)
    );
    assert.strictEqual(res.status, 409, `expected 409, got ${res.status}: ${res.raw}`);
    const after = await userByEmail('cashier@second.test');
    assert.ok(await bcrypt.compare(victimPassword, after.password_hash), 'password intact');
    assert.strictEqual(after.store_id, store2Id);
  });

  await test('Re-running setup with the same cashiers does not duplicate them', async () => {
    const res = await request(
      'POST',
      '/api/setup/init',
      {
        store: { name: 'Boutique Awa' },
        owner: { name: 'Mireille', email: 'mireille@boutique.test' },
        staff: [{ name: 'Awa', role: 'seller' }],
      },
      bearer(ownerToken)
    );
    assert.strictEqual(res.status, 201, res.raw);
    ownerToken = res.body.token;
    const { rows } = await pool.query("SELECT COUNT(*)::int AS n FROM users WHERE store_id = 1 AND name = 'Awa'");
    assert.strictEqual(rows[0].n, 1);
  });

  // ---------------------------------------------------------------------------
  console.log('\n[4b] PINs anyone would try first are refused wherever a PIN is set');
  // ---------------------------------------------------------------------------
  await test('Setup refuses a guessable manager PIN and saves nothing', async () => {
    const res = await request(
      'POST',
      '/api/setup/init',
      {
        store: { name: 'Boutique Awa' },
        owner: { name: 'Mireille', email: 'mireille@boutique.test' },
        staff: [{ name: 'Brice', role: 'manager', pin: '1234' }],
      },
      bearer(ownerToken)
    );
    assert.strictEqual(res.status, 400, `expected 400, got ${res.status}: ${res.raw}`);
    assert.match(res.body.error, /Brice/);
    const { rows } = await pool.query("SELECT COUNT(*)::int AS n FROM users WHERE store_id = 1 AND name = 'Brice'");
    assert.strictEqual(rows[0].n, 0, 'no half-created manager');
  });

  await test('Setting, creating, editing or resetting a PIN refuses 0000, 1111 and runs like 4321', async () => {
    const own = await request('POST', '/api/auth/pin', { pin: '0000' }, bearer(ownerToken));
    assert.strictEqual(own.status, 400, own.raw);
    const created = await request(
      'POST',
      '/api/auth/sellers',
      { name: 'Paul', email: 'paul@boutique.test', password: 'paul-pass-2026', role: 'manager', pin: '1111' },
      bearer(ownerToken)
    );
    assert.strictEqual(created.status, 400, created.raw);
    assert.strictEqual(await userByEmail('paul@boutique.test'), null, 'no account was created');
    const awa = (await pool.query("SELECT id FROM users WHERE store_id = 1 AND name = 'Awa' LIMIT 1")).rows[0];
    const reset = await request('POST', `/api/auth/sellers/${awa.id}/pin`, { pin: '4321' }, bearer(ownerToken));
    assert.strictEqual(reset.status, 400, reset.raw);
    const edited = await request('PATCH', `/api/auth/sellers/${awa.id}`, { pin: '9876' }, bearer(ownerToken));
    assert.strictEqual(edited.status, 400, edited.raw);
    const accepted = await request('POST', `/api/auth/sellers/${awa.id}/pin`, { pin: '5926' }, bearer(ownerToken));
    assert.strictEqual(accepted.status, 200, accepted.raw);
  });

  await test('A PIN set before the rule existed still signs its owner in', async () => {
    const { rows } = await pool.query(
      `INSERT INTO users (store_id, name, email, password_hash, pin_hash, role, max_discount_percent, is_passwordless)
       VALUES (1, 'Legacy Manager', 'legacy-manager@boutique.test', '!test-fixture', $1, 'manager', 20, true)
       RETURNING id`,
      [await bcrypt.hash('1234', 10)]
    );
    const res = await request('POST', '/api/auth/pin-login', { user_id: rows[0].id, pin: '1234' });
    assert.strictEqual(res.status, 200, res.raw);
  });

  // ---------------------------------------------------------------------------
  console.log('\n[5-8] Synced sales: no silent loss, honest discounts, cost, attribution');
  // ---------------------------------------------------------------------------
  const product = (
    await pool.query(
      `INSERT INTO products (store_id, name, price, cost, stock_quantity, min_price)
       VALUES (1, 'Riz 5kg', 1000, 600, 50, 0) RETURNING *`
    )
  ).rows[0];
  const awa = await userByEmail((await pool.query("SELECT email FROM users WHERE name = 'Awa'")).rows[0].email);
  const paul = await userByEmail((await pool.query("SELECT email FROM users WHERE name = 'Paul'")).rows[0].email);
  const owner = await userByEmail('mireille@boutique.test');
  const awaToken = tokenFor(awa);
  const line = (qty = 1, extra = {}) => ({
    product_id: product.id,
    product_name: product.name,
    quantity: qty,
    unit_price: 1000,
    cost_price: 1,
    subtotal: 1000 * qty,
    ...extra,
  });

  await test('A sale whose customer cannot be linked is still recorded (no silent loss)', async () => {
    // Without the unique index, the customer upsert's ON CONFLICT fails. That
    // used to abort the sale's transaction while the till was told "synced".
    await pool.query('DROP INDEX IF EXISTS idx_customers_store_phone');
    try {
      const sale = saleBody({ items: [line(2)], customer_name: 'Jean', customer_phone: '677000111' });
      const res = await request('POST', '/api/sync/sales', { sales: [sale] }, bearer(awaToken));
      assert.strictEqual(res.status, 200, res.raw);
      assert.strictEqual(res.body.results[0].status, 'synced');
      const stored = await pool.query('SELECT total, customer_id FROM sales WHERE local_id = $1', [sale.local_id]);
      assert.strictEqual(stored.rows.length, 1, 'the sale must exist when the server said synced');
      assert.strictEqual(Number(stored.rows[0].total), 2000);
      assert.strictEqual(stored.rows[0].customer_id, null, 'only the customer link was skipped');
      const stock = await pool.query('SELECT stock_quantity FROM products WHERE id = $1', [product.id]);
      assert.strictEqual(Number(stock.rows[0].stock_quantity), 48, 'and stock moved with it');
    } finally {
      await pool.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_store_phone ON customers(store_id, phone)
         WHERE phone IS NOT NULL AND phone <> ''`
      );
    }
  });

  await test('With the index back, the same flow links the customer', async () => {
    const sale = saleBody({ items: [line(1)], customer_name: 'Jean', customer_phone: '677000111' });
    const res = await request('POST', '/api/sync/sales', { sales: [sale] }, bearer(awaToken));
    assert.strictEqual(res.body.results[0].status, 'synced');
    const stored = await pool.query('SELECT customer_id FROM sales WHERE local_id = $1', [sale.local_id]);
    assert.ok(stored.rows[0].customer_id, 'customer linked');
  });

  await test('A discount above the seller\'s limit is recorded as given and flagged', async () => {
    const sale = saleBody({ items: [line(2)], discount: 500 }); // 25% against a 10% limit
    const res = await request('POST', '/api/sync/sales', { sales: [sale] }, bearer(awaToken));
    assert.strictEqual(res.body.results[0].status, 'synced', res.raw);
    const stored = await pool.query(
      'SELECT subtotal, discount, total, discount_over_limit FROM sales WHERE local_id = $1',
      [sale.local_id]
    );
    const row = stored.rows[0];
    assert.strictEqual(Number(row.discount), 500, 'the discount the customer actually got');
    assert.strictEqual(Number(row.total), 1500, 'and the money actually collected');
    assert.strictEqual(row.discount_over_limit, true, 'flagged for the owner');
    const audit = await pool.query(
      "SELECT details FROM audit_logs WHERE action = 'sale_discount_over_limit' ORDER BY id DESC LIMIT 1"
    );
    assert.strictEqual(Number(audit.rows[0].details.allowed), 200);
    const list = await request('GET', '/api/reports/sales/list?flagged=discount', null, bearer(ownerToken));
    assert.strictEqual(list.status, 200, list.raw);
    assert.ok(list.body.sales.some((s) => s.discount_over_limit && Number(s.total) === 1500), 'visible in history');
  });

  await test('A discount within the limit is not flagged', async () => {
    const sale = saleBody({ items: [line(2)], discount: 100 });
    await request('POST', '/api/sync/sales', { sales: [sale] }, bearer(awaToken));
    const stored = await pool.query('SELECT total, discount_over_limit FROM sales WHERE local_id = $1', [sale.local_id]);
    assert.strictEqual(Number(stored.rows[0].total), 1900);
    assert.strictEqual(stored.rows[0].discount_over_limit, false);
  });

  await test('A cashier\'s claimed cost is ignored; the catalog cost is recorded', async () => {
    const sale = saleBody({ items: [line(1, { cost_price: 1 })] });
    await request('POST', '/api/sync/sales', { sales: [sale] }, bearer(awaToken));
    const stored = await pool.query(
      'SELECT si.cost_price FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE s.local_id = $1',
      [sale.local_id]
    );
    assert.strictEqual(Number(stored.rows[0].cost_price), 600);
  });

  await test('Cashier catalogs carry no wholesale cost; the owner\'s do', async () => {
    const asSeller = await request('GET', '/api/sync/catalog', null, bearer(awaToken));
    assert.strictEqual(asSeller.status, 200);
    assert.ok(asSeller.body.products.length > 0);
    assert.ok(asSeller.body.products.every((p) => !('cost' in p)), 'no cost for cashiers');
    const asOwner = await request('GET', '/api/sync/catalog', null, bearer(ownerToken));
    assert.ok(asOwner.body.products.every((p) => 'cost' in p), 'cost for the owner');
  });

  await test('A cashier syncing a colleague\'s queued sale credits the colleague', async () => {
    const sale = saleBody({ items: [line(1)], seller_id: paul.id });
    await request('POST', '/api/sync/sales', { sales: [sale] }, bearer(awaToken));
    const stored = await pool.query('SELECT seller_id, synced_by FROM sales WHERE local_id = $1', [sale.local_id]);
    assert.strictEqual(stored.rows[0].seller_id, paul.id);
    assert.strictEqual(stored.rows[0].synced_by, awa.id, 'and records who pushed it');
  });

  await test('A cashier cannot credit a sale to the owner to borrow their discount limit', async () => {
    const sale = saleBody({ items: [line(2)], seller_id: owner.id, discount: 1000 });
    await request('POST', '/api/sync/sales', { sales: [sale] }, bearer(awaToken));
    const stored = await pool.query('SELECT seller_id, discount_over_limit FROM sales WHERE local_id = $1', [
      sale.local_id,
    ]);
    assert.strictEqual(stored.rows[0].seller_id, awa.id, 'stays with the cashier');
    assert.strictEqual(stored.rows[0].discount_over_limit, true, 'and is flagged against the cashier\'s limit');
  });

  await test('Oversized identifiers are bounded', async () => {
    const sale = saleBody({ items: [line(1)], receipt_number: 'R'.repeat(5000), device_id: 'D'.repeat(5000) });
    const res = await request('POST', '/api/sync/sales', { sales: [sale] }, bearer(awaToken));
    assert.strictEqual(res.body.results[0].status, 'synced');
    const stored = await pool.query(
      'SELECT length(receipt_number) AS r, length(device_id) AS d FROM sales WHERE local_id = $1',
      [sale.local_id]
    );
    assert.ok(stored.rows[0].r <= 64 && stored.rows[0].d <= 128);
    const tooLong = await request(
      'POST',
      '/api/sync/sales',
      { sales: [saleBody({ local_id: 'x'.repeat(500), items: [line(1)] })] },
      bearer(awaToken)
    );
    assert.strictEqual(tooLong.body.results[0].status, 'error');
    assert.strictEqual(tooLong.body.results[0].permanent, true);
  });

  await test('The catalog version changes whenever the shelf does, and only then', async () => {
    const pull = (token, version) =>
      request('GET', `/api/sync/catalog${version ? `?since_version=${encodeURIComponent(version)}` : ''}`, null, bearer(token));
    const first = await pull(awaToken);
    const v1 = first.body.catalog_version;
    assert.ok(v1 && Array.isArray(first.body.products), 'a full pull carries its version');
    const again = await pull(awaToken, v1);
    assert.deepStrictEqual(Object.keys(again.body).sort(), ['catalog_version', 'synced_at', 'unchanged']);
    assert.strictEqual(again.body.catalog_version, v1);

    // A sale synced from another till moves stock: the till must get the new shelf.
    await request('POST', '/api/sync/sales', { sales: [saleBody({ items: [line(1)] })] }, bearer(tokenFor(paul)));
    const afterSale = await pull(awaToken, v1);
    assert.notStrictEqual(afterSale.body.unchanged, true, 'stock moved, so the catalog is not unchanged');
    assert.ok(Array.isArray(afterSale.body.products));

    // Even a change that does not touch updated_at is seen.
    const v2 = afterSale.body.catalog_version;
    await pool.query('UPDATE products SET price = price + 50 WHERE id = $1', [product.id]);
    const afterPrice = await pull(awaToken, v2);
    assert.notStrictEqual(afterPrice.body.unchanged, true, 'a price change produces a new version');
    assert.strictEqual(
      Number(afterPrice.body.products.find((p) => p.id === product.id).price),
      Number(product.price) + 50
    );

    // A cashier's version describes a catalog without cost; it never stands in
    // for the owner's.
    const asOwner = await pull(ownerToken, afterPrice.body.catalog_version);
    assert.notStrictEqual(asOwner.body.unchanged, true);
    assert.ok(asOwner.body.products.every((p) => 'cost' in p));
    await pool.query('UPDATE products SET price = price - 50 WHERE id = $1', [product.id]);
  });

  await test('A token without a version claim is revoked by logout-all like any other', async () => {
    const legacy = jwt.sign(
      { id: paul.id, store_id: 1, role: 'seller', name: paul.name, email: paul.email },
      process.env.JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '1h' }
    );
    assert.strictEqual((await request('GET', '/api/auth/me', null, bearer(legacy))).status, 200);
    const out = await request('POST', '/api/auth/logout-all', {}, bearer(tokenFor(paul)));
    assert.strictEqual(out.status, 200, out.raw);
    const after = await request('GET', '/api/auth/me', null, bearer(legacy));
    assert.strictEqual(after.status, 401, 'a token issued before token versioning must not outlive logout-all');
  });

  // ---------------------------------------------------------------------------
  console.log('\n[9] Backups');
  // ---------------------------------------------------------------------------
  await pool.query(
    "UPDATE stores SET vision_gemini_key = 'gem-secret-key', vision_groq_key = 'groq-secret-key', notes = 'operator-only note' WHERE id = 1"
  );
  let exported = null;
  await test('A backup contains no third-party API keys or operator notes', async () => {
    const res = await request('GET', '/api/backup/export', null, bearer(ownerToken));
    assert.strictEqual(res.status, 200, res.raw.slice(0, 300));
    exported = res.body;
    assert.ok(!res.raw.includes('gem-secret-key') && !res.raw.includes('groq-secret-key'), 'no API keys');
    assert.ok(!res.raw.includes('operator-only note'), 'no operator notes');
    assert.strictEqual(exported.data.store.name, 'Boutique Awa', 'the store itself is still there');
  });

  await test('Restoring keeps each sale credited to the cashier who made it', async () => {
    const data = JSON.parse(JSON.stringify(exported.data));
    const awaSales = data.sales.filter((s) => s.seller_id === awa.id);
    assert.ok(awaSales.length > 0);
    for (const s of data.sales) s.local_id = crypto.randomUUID();
    const res = await request(
      'POST',
      '/api/backup/import',
      { snapshot: { magida_backup_version: '1.0', data } },
      bearer(ownerToken)
    );
    assert.strictEqual(res.status, 200, res.raw.slice(0, 300));
    const restored = await pool.query('SELECT seller_id FROM sales WHERE local_id = ANY($1::text[])', [
      awaSales.map((s) => data.sales.find((x) => x.id === s.id).local_id),
    ]);
    assert.strictEqual(restored.rows.length, awaSales.length);
    assert.ok(restored.rows.every((r) => r.seller_id === awa.id), 'not reassigned to the admin running the restore');
  });

  await test('A due date comes back as the day it was saved, even on a hub set to Cameroon time', async () => {
    const created = await request(
      'POST',
      '/api/dues',
      { due_type: 'payable', party_name: 'Grossiste Mboppi', total_amount: 150000, amount_paid: 50000, due_date: '2027-03-15' },
      bearer(ownerToken)
    );
    assert.strictEqual(created.status, 201, created.raw.slice(0, 300));
    const previousTz = process.env.TZ;
    process.env.TZ = 'Africa/Douala';
    try {
      const list = await request('GET', '/api/dues?type=payable&status=all', null, bearer(ownerToken));
      assert.strictEqual(list.status, 200, list.raw.slice(0, 300));
      const due = list.body.dues.find((d) => d.party_name === 'Grossiste Mboppi');
      assert.strictEqual(due.due_date, '2027-03-15', 'not midnight in the hub zone, which is the 14th in UTC');
    } finally {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
    }
    const paid = await request('POST', `/api/dues/${created.body.id}/payments`, { amount: 25000, payment_method: 'momo' }, bearer(ownerToken));
    assert.strictEqual(paid.status, 201, paid.raw.slice(0, 300));
  });

  await test('Backups carry what the store owes and is owed, and restoring twice adds it once', async () => {
    const credit = await request(
      'POST',
      '/api/dues',
      { due_type: 'receivable', party_name: 'Maman Rose', party_phone: '677000111', total_amount: 12000, reference: 'CR-7' },
      bearer(ownerToken)
    );
    assert.strictEqual(credit.status, 201, credit.raw.slice(0, 300));

    const res = await request('GET', '/api/backup/export', null, bearer(ownerToken));
    assert.strictEqual(res.status, 200, res.raw.slice(0, 300));
    const { dues, due_payments } = res.body.data;
    const supplierDue = dues.find((d) => d.party_name === 'Grossiste Mboppi');
    assert.ok(supplierDue, 'the supplier debt is in the file');
    assert.strictEqual(supplierDue.due_date, '2027-03-15');
    assert.ok(dues.some((d) => d.party_name === 'Maman Rose'), 'and so is the customer credit');
    assert.strictEqual(due_payments.filter((p) => p.due_id === supplierDue.id).length, 2, 'the first payment and the later one');

    // A new hub: the ledger is gone until the backup is restored.
    await pool.query('DELETE FROM dues WHERE store_id = 1');
    const restore = () =>
      request('POST', '/api/backup/import', { snapshot: { magida_backup_version: '1.0', data: res.body.data } }, bearer(ownerToken));
    const first = await restore();
    assert.strictEqual(first.status, 200, first.raw.slice(0, 300));
    assert.strictEqual(first.body.restored.dues_count, dues.length);

    const back = await pool.query(
      `SELECT d.id, d.total_amount, d.amount_paid, d.balance_due, d.status, d.due_date::text AS due_date,
              (SELECT COUNT(*)::int FROM due_payments p WHERE p.due_id = d.id) AS payments
       FROM dues d WHERE d.store_id = 1 AND d.party_name = 'Grossiste Mboppi'`
    );
    assert.strictEqual(back.rows.length, 1);
    assert.deepStrictEqual(
      { ...back.rows[0], id: undefined },
      { id: undefined, total_amount: '150000.00', amount_paid: '75000.00', balance_due: '75000.00', status: 'partial', due_date: '2027-03-15', payments: 2 }
    );

    const second = await restore();
    assert.strictEqual(second.status, 200, second.raw.slice(0, 300));
    assert.strictEqual(second.body.restored.dues_count, 0, 'nothing new the second time');
    const count = await pool.query('SELECT COUNT(*)::int AS n FROM dues WHERE store_id = 1');
    assert.strictEqual(count.rows[0].n, dues.length);
  });

  await test('A stock alert level of 0 survives a restore instead of becoming 5', async () => {
    const { rows } = await pool.query('SELECT id FROM products WHERE store_id = 1 ORDER BY id LIMIT 1');
    assert.ok(rows[0], 'the suite has a product to work with');
    await pool.query('UPDATE products SET low_stock_threshold = 0 WHERE id = $1', [rows[0].id]);
    const res = await request('GET', '/api/backup/export', null, bearer(ownerToken));
    assert.strictEqual(res.status, 200, res.raw.slice(0, 300));
    await pool.query('UPDATE products SET low_stock_threshold = 9 WHERE id = $1', [rows[0].id]);
    const imported = await request(
      'POST',
      '/api/backup/import',
      { snapshot: { magida_backup_version: '1.0', data: res.body.data } },
      bearer(ownerToken)
    );
    assert.strictEqual(imported.status, 200, imported.raw.slice(0, 300));
    const after = await pool.query('SELECT low_stock_threshold FROM products WHERE id = $1', [rows[0].id]);
    assert.strictEqual(Number(after.rows[0].low_stock_threshold), 0);
  });

  // ---------------------------------------------------------------------------
  console.log('\n[10] Command Center');
  // ---------------------------------------------------------------------------
  await test('With no credentials configured, the old built-in password is refused (503)', async () => {
    const res = await request('POST', '/api/command-center/auth/login', {
      email: 'owner@magida.app',
      password: 'magida-owner-2026',
    });
    assert.strictEqual(res.status, 503, `expected 503, got ${res.status}: ${res.raw}`);
  });

  // ---------------------------------------------------------------------------
  console.log('\n[11] Rate limits (runs last: it exhausts the sign-in limit for this process)');
  // ---------------------------------------------------------------------------
  await test('A different X-Forwarded-For on every attempt does not reset the sign-in limit', async () => {
    let limitedAt = null;
    for (let i = 1; i <= 16; i++) {
      const res = await request(
        'POST',
        '/api/auth/login',
        { email: 'nobody@example.test', password: 'wrong-password' },
        { 'X-Forwarded-For': `203.0.113.${i}` }
      );
      if (res.status === 429) {
        limitedAt = i;
        break;
      }
      assert.strictEqual(res.status, 401);
    }
    assert.ok(limitedAt !== null, 'spoofed addresses must not earn fresh attempts');
  });

  await test('Without TRUST_PROXY, production trusts only a proxy on the same machine', async () => {
    // A hub that phones reach directly over the shop wifi has no proxy; if it
    // trusted one hop, any phone could choose its own rate-limit key.
    assert.strictEqual(resolveTrustProxy({ NODE_ENV: 'production' }), 'loopback');
    assert.strictEqual(resolveTrustProxy({}), false, 'nothing is trusted outside production');
    assert.strictEqual(resolveTrustProxy({ NODE_ENV: 'production', TRUST_PROXY: '1' }), 1, 'explicit hop count wins');
    assert.strictEqual(resolveTrustProxy({ NODE_ENV: 'production', TRUST_PROXY: 'false' }), false);
    const probe = require('express')();
    probe.set('trust proxy', resolveTrustProxy({ NODE_ENV: 'production' }));
    const trusts = probe.get('trust proxy fn');
    assert.strictEqual(trusts('127.0.0.1', 0), true, 'nginx on the hub machine');
    assert.strictEqual(trusts('::1', 0), true);
    assert.strictEqual(trusts('192.168.1.23', 0), false, 'a phone on the shop wifi');
    assert.strictEqual(trusts('10.0.0.8', 0), false);
  });

  await test('Behind one trusted proxy, only the address the proxy appended counts', async () => {
    // Production (Dockerfile) runs with TRUST_PROXY=1. A client can still put
    // anything at the front of X-Forwarded-For; the proxy appends the real
    // address last, and only that one may key the limiter.
    app.set('trust proxy', 1);
    try {
      let limitedAt = null;
      for (let i = 1; i <= 20; i++) {
        const res = await request(
          'POST',
          '/api/auth/login',
          { email: 'nobody@example.test', password: 'wrong-password' },
          { 'X-Forwarded-For': `198.51.100.${i}, 192.0.2.77` }
        );
        if (res.status === 429) {
          limitedAt = i;
          break;
        }
        assert.strictEqual(res.status, 401);
      }
      assert.strictEqual(limitedAt, 16, 'the 16th attempt from one real client is refused, whatever it prepends');
    } finally {
      app.set('trust proxy', false);
    }
  });
} catch (err) {
  failed++;
  console.error('\nSuite aborted:', err);
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  await pool.end().catch(() => {});
  const admin = new Client({ connectionString: sourceUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`).catch((e) => console.warn('drop failed:', e.message));
  await admin.end();
}

console.log('\n===============================================================');
console.log(` ${passed} passed, ${failed} failed`);
console.log('===============================================================');
process.exit(failed > 0 ? 1 : 0);
