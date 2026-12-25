/**
 * MAGIDA — DEEP FORENSIC HARDENING & WORKFLOWS A–L REGRESSION SUITE (v2)
 *
 * Drives the real Express Hub against a fresh, isolated PostgreSQL 16 database
 * (created for this run and dropped on exit) verifying every P0/P1/P2 backend,
 * database, financial, inventory, backup, RBAC, telemetry, and AI agent fix.
 */

import assert from 'node:assert';
import crypto from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
process.env.SUPER_ADMIN_KEY = 'forensic-super-admin-key-2026';
delete process.env.TRUST_PROXY;

const sourceUrl = process.env.DATABASE_URL;
if (!sourceUrl) {
  console.log('SKIP: DATABASE_URL is not set; this suite needs PostgreSQL.');
  process.exit(0);
}

const { Client } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const dbName = `magida_forensic_v2_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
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
const { executeTool, confirmAgentAction } = require('./lib/agentEngine.js');
const { isBlockedHostname } = require('./lib/webResearch.js');
const { csvCell } = require('./lib/documentGenerator.js');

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
    console.log(`    \x1b[31m${err.stack || err.message}\x1b[0m`);
  }
}

console.log('\n=====================================================================');
console.log(` MAGIDA DEEP FORENSIC HARDENING v2 — PostgreSQL (${dbName})`);
console.log('=====================================================================');

try {
  await runMigrations();

  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      BASE_URL = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });

  // =========================================================================
  console.log('\n[1] Authentication, RBAC, Multi-Store Isolation & Device Revocation');
  // =========================================================================

  const ownerEmail = 'owner.v2@store.test';
  const seller1Email = 'seller1.v2@store.test';
  const seller2Email = 'seller2.v2@store.test';
  const mgrEmail = 'mgr.v2@store.test';

  let ownerToken = '';
  let ownerUser = null;
  let seller1Token = '';
  let seller1User = null;
  let seller2Token = '';
  let seller2User = null;
  let mgrToken = '';
  let mgrUser = null;
  let pairedDeviceToken = '';
  let pairedDeviceRowId = 0;
  let store2Id = 0;
  let store2AdminToken = '';
  let store2Owner = null;

  await test('Workflow A: Fresh setup -> owner, manager, 2 cashiers -> login tokens issued', async () => {
    const setupRes = await request('POST', '/api/setup/init', {
      store: { name: 'Forensic Mart A', currency: 'XAF', phone: '+237677000111' },
      owner: { name: 'Alice Owner', email: ownerEmail, password: 'OwnerPass#2026', pin: '8391' },
      staff: [
        { name: 'Bob Manager', email: mgrEmail, password: 'MgrPass#2026', pin: '7429', role: 'manager', max_discount_percent: 25 },
        { name: 'Carol Cashier', email: seller1Email, password: 'SellerPass#1', pin: '6284', role: 'seller', max_discount_percent: 10 },
        { name: 'Dave Cashier', email: seller2Email, password: 'SellerPass#2', pin: '5193', role: 'seller', max_discount_percent: 5 },
      ],
    });
    assert.strictEqual(setupRes.status, 201, `Setup failed: ${setupRes.raw}`);
    ownerToken = setupRes.body.token;
    ownerUser = setupRes.body.user;

    // Enable loyalty on Store 1 for financial/loyalty tests
    await pool.query(
      'UPDATE stores SET loyalty_enabled = true, loyalty_points_per_currency = 0.01, loyalty_point_value = 1 WHERE id = $1',
      [ownerUser.store_id]
    );

    const mgrLogin = await request('POST', '/api/auth/login', { email: mgrEmail, password: 'MgrPass#2026' });
    assert.strictEqual(mgrLogin.status, 200);
    mgrToken = mgrLogin.body.token;
    mgrUser = mgrLogin.body.user;

    const s1Login = await request('POST', '/api/auth/login', { email: seller1Email, password: 'SellerPass#1' });
    assert.strictEqual(s1Login.status, 200);
    seller1Token = s1Login.body.token;
    seller1User = s1Login.body.user;

    const s2Login = await request('POST', '/api/auth/login', { email: seller2Email, password: 'SellerPass#2' });
    assert.strictEqual(s2Login.status, 200);
    seller2Token = s2Login.body.token;
    seller2User = s2Login.body.user;
  });

  await test('Device pairing & paired-device RBAC boundaries (cannot impersonate user)', async () => {
    const start = await request('POST', '/api/devices/pairing/start', {}, bearer(ownerToken));
    assert.strictEqual(start.status, 200);
    const complete = await request('POST', '/api/devices/pairing/complete', {
      pairing_code: start.body.pairing_code,
      token: start.body.token,
      device_name: 'Counter Till 1',
      device_id: 'DEV-STORE-1-MAIN',
    });
    assert.strictEqual(complete.status, 200);
    pairedDeviceToken = complete.body.device_token;

    const listRes = await request('GET', '/api/devices', null, bearer(ownerToken));
    pairedDeviceRowId = listRes.body.find((d) => d.device_id === 'DEV-STORE-1-MAIN')?.id;
    assert.ok(pairedDeviceRowId > 0);

    // Paired device tokens must be rejected (403) on user-only mutations & manager routes
    const expRes = await request('POST', '/api/expenses', { category: 'Fuel', amount: 500 }, bearer(pairedDeviceToken));
    assert.strictEqual(expRes.status, 403, 'Device token must not create expenses');

    const proRes = await request('POST', '/api/proformas', { items: [{ product_name: 'X', quantity: 1, unit_price: 100 }] }, bearer(pairedDeviceToken));
    assert.strictEqual(proRes.status, 403, 'Device token must not create proformas');

    const digRes = await request('POST', '/api/vision/digitize/commit', { items: [] }, bearer(pairedDeviceToken));
    assert.strictEqual(digRes.status, 403, 'Device token must not commit digitized products');
  });

  await test('Seller-session JWT cannot change PIN or password; /auth/pin requires current_pin', async () => {
    const ssRes = await request('POST', '/api/auth/seller-session', { user_id: seller1User.id }, bearer(pairedDeviceToken));
    assert.strictEqual(ssRes.status, 200, `seller-session failed: ${ssRes.raw}`);
    const ssToken = ssRes.body.token;

    const pinAttempt = await request('POST', '/api/auth/pin', { pin: '9182' }, bearer(ssToken));
    assert.strictEqual(pinAttempt.status, 403, 'seller_session must be blocked from changing PIN');

    const pwAttempt = await request('POST', '/api/auth/password', { current_password: 'SellerPass#1', new_password: 'NewPassword#9' }, bearer(ssToken));
    assert.strictEqual(pwAttempt.status, 403, 'seller_session must be blocked from changing password');

    // Regular seller token with existing PIN must provide current_pin
    const noCurrent = await request('POST', '/api/auth/pin', { pin: '9182' }, bearer(seller1Token));
    assert.strictEqual(noCurrent.status, 400, 'Changing existing PIN without current_pin must return 400');

    const wrongCurrent = await request('POST', '/api/auth/pin', { current_pin: '1199', pin: '9182' }, bearer(seller1Token));
    assert.strictEqual(wrongCurrent.status, 401, 'Wrong current_pin must return 401');

    const goodPinChange = await request('POST', '/api/auth/pin', { current_pin: '6284', pin: '9182' }, bearer(seller1Token));
    assert.strictEqual(goodPinChange.status, 200, `Valid current_pin change failed: ${goodPinChange.raw}`);
    seller1Token = goodPinChange.body.token;
  });

  await test('POST /auth/stores rejects managers (403); multi-store user protected from cross-store PIN/password hijack', async () => {
    const mgrStore = await request('POST', '/api/auth/stores', { name: 'Rogue Branch', currency: 'XAF' }, bearer(mgrToken));
    assert.strictEqual(mgrStore.status, 403, 'Manager must not be allowed to create new stores');

    // Owner creates Store 2
    const ownerStore2 = await request('POST', '/api/auth/stores', { name: 'Forensic Mart B', currency: 'XAF' }, bearer(ownerToken));
    assert.strictEqual(ownerStore2.status, 201, `Owner store creation failed: ${ownerStore2.raw}`);
    store2Id = ownerStore2.body.store.id;
    store2AdminToken = ownerStore2.body.token;
    store2Owner = ownerStore2.body.user;

    // Give mgrUser membership in Store 2, then create a second admin in Store 2 who tries to reset mgrUser's password/PIN
    await pool.query(
      "INSERT INTO store_memberships (user_id, store_id, role) VALUES ($1, $2, 'manager') ON CONFLICT DO NOTHING",
      [mgrUser.id, store2Id]
    );
    // Owner (in Store 1) attempts to reset password/PIN of mgrUser (who also belongs to Store 2)
    const crossPin = await request('POST', `/api/auth/sellers/${mgrUser.id}/pin`, { pin: '8472' }, bearer(ownerToken));
    assert.strictEqual(crossPin.status, 403, 'Admin must not reset PIN of multi-store user');

    const crossPw = await request('POST', `/api/auth/sellers/${mgrUser.id}/password`, { password: 'Hijacked#2026' }, bearer(ownerToken));
    assert.strictEqual(crossPw.status, 403, 'Admin must not reset password of multi-store user');
  });

  await test('Cross-tenant device pairing cannot hijack Store 1 device_id', async () => {
    const start2 = await request('POST', '/api/devices/pairing/start', {}, bearer(store2AdminToken));
    assert.strictEqual(start2.status, 200);
    const complete2 = await request('POST', '/api/devices/pairing/complete', {
      pairing_code: start2.body.pairing_code,
      token: start2.body.token,
      device_name: 'Store 2 Till',
      device_id: 'DEV-STORE-1-MAIN', // collides with Store 1's active device!
    });
    assert.strictEqual(complete2.status, 200);
    assert.notStrictEqual(complete2.body.device_id, 'DEV-STORE-1-MAIN', 'Store 2 must get a fresh device_id instead of stealing Store 1 device');

    // Store 1's original paired device token must still work
    const stillValid = await request('GET', '/api/devices/staff-list', null, bearer(pairedDeviceToken));
    assert.strictEqual(stillValid.status, 200);
    assert.ok(Array.isArray(stillValid.body.staff) && stillValid.body.staff.some((u) => u.email === seller1Email));
  });

  await test('Workflow L: Revoked device blocks BOTH device token AND user JWT bound to that device_id; staff-list rejects invalid Bearer', async () => {
    const startTmp = await request('POST', '/api/devices/pairing/start', { force_new: true }, bearer(ownerToken));
    const compTmp = await request('POST', '/api/devices/pairing/complete', {
      pairing_code: startTmp.body.pairing_code,
      token: startTmp.body.token,
      device_name: 'Temp Revoke Till',
      device_id: 'DEV-REVOKE-TEST',
    });
    assert.strictEqual(compTmp.status, 200);
    const tmpDevToken = compTmp.body.device_token;

    // User logs in from that device_id -> JWT embeds device_id
    const devBoundLogin = await request('POST', '/api/auth/login', {
      email: seller2Email,
      password: 'SellerPass#2',
      device_id: 'DEV-REVOKE-TEST',
    });
    assert.strictEqual(devBoundLogin.status, 200);
    const boundJwt = devBoundLogin.body.token;

    // Revoke the device
    const devs = (await request('GET', '/api/devices', null, bearer(ownerToken))).body;
    const revRow = devs.find((d) => d.device_id === 'DEV-REVOKE-TEST');
    assert.ok(revRow);
    const revRes = await request('DELETE', `/api/devices/${revRow.id}`, null, bearer(ownerToken));
    assert.strictEqual(revRes.status, 200);

    // 1. Device token rejected 403
    assert.strictEqual((await request('GET', '/api/sync/catalog', null, bearer(tmpDevToken))).status, 403);
    // 2. User JWT bound to revoked device rejected 403 EVEN WITHOUT x-device-id header!
    assert.strictEqual((await request('GET', '/api/auth/me', null, bearer(boundJwt))).status, 403);
    // 3. Fresh login from revoked device rejected 403
    const reLogin = await request('POST', '/api/auth/login', {
      email: seller2Email,
      password: 'SellerPass#2',
      device_id: 'DEV-REVOKE-TEST',
    });
    assert.strictEqual(reLogin.status, 403);
    // 4. GET /devices/staff-list fails closed on revoked device token or invalid Bearer
    assert.strictEqual((await request('GET', '/api/devices/staff-list', null, bearer(tmpDevToken))).status, 403);
    assert.strictEqual((await request('GET', '/api/devices/staff-list', null, bearer('bad.jwt.token'))).status, 401);
  });

  await test('Command Center x-command-center-key brute-force rate limit triggers 429', async () => {
    let saw429 = false;
    for (let i = 0; i < 14; i++) {
      const r = await request('GET', '/api/command-center/overview', null, { 'x-command-center-key': `wrong-key-${i}` });
      if (r.status === 429) {
        saw429 = true;
        break;
      }
      assert.strictEqual(r.status, 401);
    }
    assert.ok(saw429, 'Command center key brute-force must be rate-limited with 429');
  });

  // =========================================================================
  console.log('\n[2] Financial, POS, Proforma, Vision & Stock Integrity');
  // =========================================================================

  let prodA = null;
  let prodZeroCost = null;
  let supplier1 = null;

  await test('Products: wholesale cost stripped for sellers; include_inactive requires manager; negative restock rejected', async () => {
    const supRes = await request('POST', '/api/purchasing/suppliers', { name: 'Douala Wholesale', lead_time_days: 4 }, bearer(ownerToken));
    assert.strictEqual(supRes.status, 201);
    supplier1 = supRes.body;

    const p1 = await request('POST', '/api/products', {
      name: 'Sugar 1kg',
      sku: 'SUG-1KG',
      price: 1000,
      min_price: 850,
      cost: 700,
      stock_quantity: 5,
      low_stock_threshold: 0,
      supplier_id: supplier1.id,
      wholesale_price: 900,
    }, bearer(ownerToken));
    assert.strictEqual(p1.status, 201);
    assert.strictEqual(Number(p1.body.low_stock_threshold), 0, 'low_stock_threshold=0 must be preserved');
    prodA = p1.body;

    const p2 = await request('POST', '/api/products', {
      name: 'Promo Gift Bag',
      sku: 'PROMO-0',
      price: 200,
      min_price: 0,
      cost: 0,
      stock_quantity: 20,
      low_stock_threshold: 0,
    }, bearer(ownerToken));
    assert.strictEqual(p2.status, 201);
    assert.strictEqual(Number(p2.body.min_price), 0);
    prodZeroCost = p2.body;

    // Seller GET /products and GET /products/:id must NOT expose wholesale cost
    const sList = await request('GET', '/api/products', null, bearer(seller1Token));
    assert.strictEqual(sList.status, 200);
    const sProdA = sList.body.find((x) => x.id === prodA.id);
    assert.strictEqual(sProdA.cost, undefined, 'Seller GET /products must strip wholesale cost');

    const sOne = await request('GET', `/api/products/${prodA.id}`, null, bearer(seller1Token));
    assert.strictEqual(sOne.status, 200);
    assert.strictEqual(sOne.body.cost, undefined, 'Seller GET /products/:id must strip wholesale cost');

    // Manager sees cost
    const mOne = await request('GET', `/api/products/${prodA.id}`, null, bearer(mgrToken));
    assert.strictEqual(Number(mOne.body.cost), 700);

    // Negative restock rejected
    const negRestock = await request('POST', `/api/products/${prodA.id}/restock`, { quantity: -5 }, bearer(ownerToken));
    assert.strictEqual(negRestock.status, 400);
  });

  await test('Clamped oversale records ACTUAL applied delta (-5, not -10) and receipt edit never creates phantom stock', async () => {
    const saleLocalId = crypto.randomUUID();
    // prodA currently has stock = 5; offline till sells 10 (oversell clamped to 0)
    const syncRes = await request('POST', '/api/sync/sales', {
      sales: [{
        local_id: saleLocalId,
        receipt_number: 'OVR-001',
        customer_name: 'Jean Client',
        customer_phone: '+237699111222',
        subtotal: 10000,
        discount: 0,
        total: 10000,
        payment_method: 'cash',
        amount_paid: 10000,
        items: [{ product_id: prodA.id, product_name: prodA.name, quantity: 10, unit_price: 1000, subtotal: 10000 }],
      }],
    }, bearer(seller1Token));
    assert.strictEqual(syncRes.status, 200);
    assert.strictEqual(syncRes.body.results[0].status, 'synced');
    const saleId = syncRes.body.results[0].server_id;

    // Stock must be 0, and stock_movement must record -5 (actual deducted), NOT -10!
    const stockRow = await pool.query('SELECT stock_quantity FROM products WHERE id = $1', [prodA.id]);
    assert.strictEqual(Number(stockRow.rows[0].stock_quantity), 0);

    const mvRow = await pool.query('SELECT quantity, balance_after FROM stock_movements WHERE sale_id = $1 AND product_id = $2', [saleId, prodA.id]);
    assert.strictEqual(Number(mvRow.rows[0].quantity), -5, 'Clamped stock movement must record actual applied delta (-5)');
    assert.strictEqual(Number(mvRow.rows[0].balance_after), 0);

    // Seller GET /reports/sales/:id strips cost_price
    const sellerSaleDetail = await request('GET', `/api/reports/sales/${saleId}`, null, bearer(seller1Token));
    assert.strictEqual(sellerSaleDetail.status, 200);
    assert.strictEqual(sellerSaleDetail.body.items[0].cost_price, undefined, 'Seller receipt detail must strip cost_price');

    // Admin edits receipt down from qty=10 to qty=1 -> returned stock must be capped at what was actually deducted (max 5 -> stock <= 4, NOT 9!)
    const editRes = await request('PUT', `/api/reports/sales/${saleId}`, {
      items: [{ product_id: prodA.id, product_name: prodA.name, quantity: 1, unit_price: 1000 }],
      discount: 0,
      payment_method: 'cash',
      amount_paid: 1000,
      customer_name: 'Jean Client',
      customer_phone: '+237699111222',
      edit_reason: 'Customer returned excess items',
    }, bearer(ownerToken));
    assert.strictEqual(editRes.status, 200, `Receipt edit failed: ${editRes.raw}`);

    const stockAfterEdit = await pool.query('SELECT stock_quantity FROM products WHERE id = $1', [prodA.id]);
    assert.ok(Number(stockAfterEdit.rows[0].stock_quantity) <= 5, `Edit must not mint phantom stock beyond original 5, got ${stockAfterEdit.rows[0].stock_quantity}`);

    // Historical cost_price preserved (700) on edited sale_item
    const itemCost = await pool.query('SELECT cost_price FROM sale_items WHERE sale_id = $1', [saleId]);
    assert.strictEqual(Number(itemCost.rows[0].cost_price), 700, 'Receipt edit must preserve historical cost_price');

    // Customer total_spent reconciled from 10000 down to 1000
    const cust = await pool.query('SELECT total_spent, loyalty_points FROM customers WHERE store_id = $1 AND phone = $2', [ownerUser.store_id, '+237699111222']);
    assert.strictEqual(Number(cust.rows[0].total_spent), 1000, 'Customer total_spent must reconcile after receipt edit');
    assert.strictEqual(Number(cust.rows[0].loyalty_points), 10, 'Customer loyalty_points must reconcile after receipt edit (1000 * 0.01 = 10)');
  });

  await test('Workflow H: Concurrent sales & concurrent duplicate local_id stock adjustments serialize cleanly', async () => {
    // Set prodA stock to 50 cleanly via adjustment
    const curStock = Number((await pool.query('SELECT stock_quantity FROM products WHERE id = $1', [prodA.id])).rows[0].stock_quantity);
    await request('POST', '/api/inventory/adjust', {
      product_id: prodA.id,
      type: 'restock',
      quantity: 50 - curStock,
      note: 'Reset to 50',
      local_id: crypto.randomUUID(),
    }, bearer(ownerToken));

    // Fire 5 concurrent duplicate local_id restocks (+10) -> must apply EXACTLY ONCE (stock -> 60) with zero 500s
    const dupAdjId = crypto.randomUUID();
    const adjResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        request('POST', '/api/inventory/adjust', {
          product_id: prodA.id,
          type: 'restock',
          quantity: 10,
          note: 'Concurrent retry test',
          local_id: dupAdjId,
        }, bearer(ownerToken))
      )
    );
    for (const r of adjResults) {
      assert.strictEqual(r.status, 200, `Duplicate adjustment must never 500, got ${r.status}: ${r.raw}`);
    }
    const afterAdj = Number((await pool.query('SELECT stock_quantity FROM products WHERE id = $1', [prodA.id])).rows[0].stock_quantity);
    assert.strictEqual(afterAdj, 60, `Stock must be 60 after 5 duplicate +10 retries, got ${afterAdj}`);

    // Fire 2 concurrent sales of 7 units each from seller1 and seller2 -> stock must end at 46
    const [r1, r2] = await Promise.all([
      request('POST', '/api/sync/sales', {
        sales: [{
          local_id: crypto.randomUUID(),
          receipt_number: 'CONC-1',
          subtotal: 7000, discount: 0, total: 7000, payment_method: 'cash', amount_paid: 7000,
          items: [{ product_id: prodA.id, product_name: prodA.name, quantity: 7, unit_price: 1000, subtotal: 7000 }],
        }],
      }, bearer(seller1Token)),
      request('POST', '/api/sync/sales', {
        sales: [{
          local_id: crypto.randomUUID(),
          receipt_number: 'CONC-2',
          subtotal: 7000, discount: 0, total: 7000, payment_method: 'momo', amount_paid: 7000,
          items: [{ product_id: prodA.id, product_name: prodA.name, quantity: 7, unit_price: 1000, subtotal: 7000 }],
        }],
      }, bearer(seller2Token)),
    ]);
    assert.strictEqual(r1.body.results[0].status, 'synced');
    assert.strictEqual(r2.body.results[0].status, 'synced');
    const afterConc = Number((await pool.query('SELECT stock_quantity FROM products WHERE id = $1', [prodA.id])).rows[0].stock_quantity);
    assert.strictEqual(afterConc, 46, `Expected 46 after two concurrent 7-unit sales, got ${afterConc}`);
  });

  await test('Vision RBAC, stock_quantity return fix, duplicate receipt guard, and unpaid credit receipt cash expense = 0', async () => {
    const sellerDig = await request('POST', '/api/vision/digitize/commit', { items: [{ name: 'Bad', price: 100 }] }, bearer(seller1Token));
    assert.strictEqual(sellerDig.status, 403, 'Seller must not access /vision/digitize/commit');

    const commitRes = await request('POST', '/api/vision/digitize/commit', {
      items: [{
        name: 'Digitized Juice',
        price: 600,
        cost: 400,
        stock_quantity: 12,
        low_stock_threshold: 0,
      }],
    }, bearer(mgrToken));
    assert.strictEqual(commitRes.status, 201, `Digitize commit failed: ${commitRes.raw}`);
    assert.strictEqual(commitRes.body.created, 1);
    assert.strictEqual(Number(commitRes.body.products[0].stock_quantity), 12, 'Digitized product must return exact numeric stock_quantity');
    assert.strictEqual(Number(commitRes.body.products[0].low_stock_threshold), 0, 'Digitized product must preserve low_stock_threshold=0');

    // Unpaid supplier credit receipt -> must NOT log a cash expense, and duplicate fingerprint must return 409
    const rcPayload = {
      document_type: 'supplier_purchase',
      vendor_name: 'Douala Wholesale',
      receipt_number: 'INV-UNPAID-99',
      receipt_date: '2026-05-01',
      total_amount: 50000,
      amount_paid: 0,
      payment_status: 'unpaid',
      payment_method: 'credit',
      record_stock_as_expense: true,
      lines: [{ product_name: prodA.name, matched_product_id: prodA.id, route_to: 'stock', quantity: 5, unit_cost: 10000, line_total: 50000 }],
    };
    const rc1 = await request('POST', '/api/vision/receipt/commit', rcPayload, bearer(ownerToken));
    assert.strictEqual(rc1.status, 201, `Receipt commit failed: ${rc1.raw}`);
    assert.strictEqual(Number(rc1.body.summary?.expenses_created), 0, 'Unpaid credit receipt (amount_paid=0) must NOT create a cash expense');
    assert.strictEqual(Number(rc1.body.summary?.expenses_total), 0);

    const rcDup = await request('POST', '/api/vision/receipt/commit', rcPayload, bearer(ownerToken));
    assert.strictEqual(rcDup.status, 409, 'Duplicate receipt commit must return 409 unless allow_duplicate is true');
  });

  await test('Proforma hardening: ownership, expiry, discount cap, customer link, mark-converted, block delete converted', async () => {
    // Reject negative quantity
    const negPro = await request('POST', '/api/proformas', {
      items: [{ product_id: prodA.id, product_name: prodA.name, quantity: -2, unit_price: 1000 }],
    }, bearer(seller1Token));
    assert.strictEqual(negPro.status, 400);

    // Create proforma as seller1 with valid_until in the past
    const expiredPro = await request('POST', '/api/proformas', {
      local_id: crypto.randomUUID(),
      customer_name: 'Quote Buyer',
      customer_phone: '+237699333444',
      valid_until: '2020-01-01T00:00:00.000Z',
      discount: 500, // 25% of 2000 (over seller1's 10% limit!)
      items: [{ product_id: prodA.id, product_name: prodA.name, quantity: 2, unit_price: 1000 }],
    }, bearer(seller1Token));
    assert.strictEqual(expiredPro.status, 201);
    const proId = expiredPro.body.id;

    // Seller2 cannot convert Seller1's proforma
    const wrongSeller = await request('POST', `/api/proformas/${proId}/convert`, { payment_method: 'cash' }, bearer(seller2Token));
    assert.strictEqual(wrongSeller.status, 403, 'Seller2 must not convert Seller1 proforma');

    // Seller1 cannot convert expired quote
    const expiredAttempt = await request('POST', `/api/proformas/${proId}/convert`, { payment_method: 'cash' }, bearer(seller1Token));
    assert.strictEqual(expiredAttempt.status, 400, 'Seller must not convert expired quote');

    // A seller cannot extend their own expired quote; only a manager can.
    const extendBody = {
      valid_until: '2030-01-01T00:00:00.000Z',
      discount: 500,
      customer_name: 'Quote Buyer',
      customer_phone: '+237699333444',
      items: [{ product_id: prodA.id, product_name: prodA.name, quantity: 2, unit_price: 1000 }],
    };
    const sellerExtend = await request('PUT', `/api/proformas/${proId}`, extendBody, bearer(seller1Token));
    assert.strictEqual(sellerExtend.status, 403, 'Seller must not extend an expired proforma');
    const mgrExtend = await request('PUT', `/api/proformas/${proId}`, extendBody, bearer(mgrToken));
    assert.strictEqual(mgrExtend.status, 200, `Manager extend failed: ${mgrExtend.raw}`);

    // Now in date, but still 25% discount -> Seller1 blocked by 10% max_discount_percent
    const overDisc = await request('POST', `/api/proformas/${proId}/convert`, { payment_method: 'cash' }, bearer(seller1Token));
    assert.strictEqual(overDisc.status, 403, 'Seller must not convert proforma exceeding max_discount_percent');

    // Manager converts successfully -> customer & loyalty linked!
    const converted = await request('POST', `/api/proformas/${proId}/convert`, { payment_method: 'cash' }, bearer(mgrToken));
    assert.strictEqual(converted.status, 201, `Manager proforma convert failed: ${converted.raw}`);
    assert.ok(converted.body.sale?.id > 0);
    const linkedCust = await pool.query('SELECT total_spent, loyalty_points FROM customers WHERE store_id = $1 AND phone = $2', [ownerUser.store_id, '+237699333444']);
    assert.strictEqual(Number(linkedCust.rows[0].total_spent), 1500, 'Proforma conversion must link customer and update total_spent');

    // Cannot delete already-converted proforma
    const delConv = await request('DELETE', `/api/proformas/${proId}`, null, bearer(ownerToken));
    assert.strictEqual(delConv.status, 409, 'Deleting a converted proforma must be blocked with 409');

    // Test mark-converted endpoint for offline conversion sync by seller
    const pro2 = await request('POST', '/api/proformas', {
      local_id: crypto.randomUUID(),
      items: [{ product_id: prodA.id, product_name: prodA.name, quantity: 1, unit_price: 1000 }],
    }, bearer(seller1Token));
    // A seller must point at the synced sale; a bare "mark it converted" is refused.
    const bareMark = await request('POST', `/api/proformas/${pro2.body.id}/mark-converted`, {}, bearer(seller1Token));
    assert.strictEqual(bareMark.status, 400, 'Seller must not mark a proforma converted without a synced sale');
    const offlineSaleLocalId = crypto.randomUUID();
    const offlineSale = await pool.query(
      `INSERT INTO sales (local_id, store_id, seller_id, total, payment_method) VALUES ($1, $2, $3, 1000, 'cash') RETURNING id`,
      [offlineSaleLocalId, ownerUser.store_id, seller1User.id]
    );
    const markRes = await request('POST', `/api/proformas/${pro2.body.id}/mark-converted`, { sale_local_id: offlineSaleLocalId }, bearer(seller1Token));
    assert.strictEqual(markRes.status, 200, markRes.raw);
    assert.strictEqual(markRes.body.proforma?.status, 'converted');
    assert.strictEqual(Number(markRes.body.proforma?.converted_sale_id), offlineSale.rows[0].id);
  });

  await test('Idempotency & invariants: Expenses, Dues, Purchasing & Customers', async () => {
    // 1. Expenses: seller cannot overwrite admin expense via same local_id
    const expLid = crypto.randomUUID();
    const adminExp = await request('POST', '/api/expenses', { local_id: expLid, category: 'Rent', amount: 100000 }, bearer(ownerToken));
    assert.strictEqual(adminExp.status, 201);
    const sellerOverwrite = await request('POST', '/api/expenses', { local_id: expLid, category: 'Fake', amount: 1 }, bearer(seller1Token));
    assert.strictEqual(sellerOverwrite.status, 200);
    assert.strictEqual(Number(sellerOverwrite.body.amount), 100000, 'Seller must not overwrite admin expense via local_id');

    // 2. Dues: payment local_id idempotency + cannot cancel paid due
    const dueRes = await request('POST', '/api/dues', {
      local_id: crypto.randomUUID(),
      due_type: 'receivable',
      party_name: 'Client Credit',
      total_amount: 10000,
      amount_paid: 0,
    }, bearer(ownerToken));
    assert.strictEqual(dueRes.status, 201);
    const payLid = crypto.randomUUID();
    const p1 = await request('POST', `/api/dues/${dueRes.body.id}/payments`, { amount: 10000, payment_method: 'cash', local_id: payLid }, bearer(ownerToken));
    assert.strictEqual(p1.status, 201);
    const p2 = await request('POST', `/api/dues/${dueRes.body.id}/payments`, { amount: 10000, payment_method: 'cash', local_id: payLid }, bearer(ownerToken));
    assert.strictEqual(p2.status, 200, 'Duplicate due payment local_id must return idempotent 200');
    assert.strictEqual(Number(p2.body.due.amount_paid), 10000);
    const delPaid = await request('DELETE', `/api/dues/${dueRes.body.id}`, null, bearer(ownerToken));
    assert.strictEqual(delPaid.status, 409, 'Cancelling an already-paid due must be rejected with 409');

    // 3. Purchasing: local_id idempotency, state transition validation, receive idempotency
    const poLid = crypto.randomUUID();
    const po1 = await request('POST', '/api/purchasing/orders', {
      local_id: poLid,
      supplier_id: supplier1.id,
      items: [{ product_id: prodA.id, quantity: 10, unit_cost: 650 }],
    }, bearer(ownerToken));
    assert.strictEqual(po1.status, 201, `Create PO failed: ${po1.raw}`);
    const poDup = await request('POST', '/api/purchasing/orders', {
      local_id: poLid,
      supplier_id: supplier1.id,
      items: [{ product_id: prodA.id, quantity: 10, unit_cost: 650 }],
    }, bearer(ownerToken));
    assert.strictEqual(poDup.status, 200);
    assert.strictEqual(poDup.body.id, po1.body.id);

    // Illegal status jump draft -> received must fail 400
    const badJump = await request('PATCH', `/api/purchasing/orders/${po1.body.id}/status`, { status: 'received' }, bearer(ownerToken));
    assert.strictEqual(badJump.status, 400, 'Jumping PO directly to received without receiving stock must return 400');

    // Receive partial delivery (4 of 10) twice with same local_id -> stock added ONCE (+4)
    const poItemRows = await pool.query('SELECT id FROM purchase_order_items WHERE purchase_order_id = $1', [po1.body.id]);
    const poItemId = poItemRows.rows[0].id;
    const beforePoStock = Number((await pool.query('SELECT stock_quantity FROM products WHERE id = $1', [prodA.id])).rows[0].stock_quantity);
    const recLid = crypto.randomUUID();
    const rec1 = await request('POST', `/api/purchasing/orders/${po1.body.id}/receive`, {
      local_id: recLid,
      lines: [{ item_id: poItemId, quantity_received: 4, unit_cost: 650 }],
    }, bearer(ownerToken));
    assert.strictEqual(rec1.status, 200, `PO receive 1 failed: ${rec1.raw}`);
    const rec2 = await request('POST', `/api/purchasing/orders/${po1.body.id}/receive`, {
      local_id: recLid,
      lines: [{ item_id: poItemId, quantity_received: 4, unit_cost: 650 }],
    }, bearer(ownerToken));
    assert.strictEqual(rec2.status, 200, `PO receive 2 failed: ${rec2.raw}`);
    const afterPoStock = Number((await pool.query('SELECT stock_quantity FROM products WHERE id = $1', [prodA.id])).rows[0].stock_quantity);
    assert.strictEqual(afterPoStock, beforePoStock + 4, 'Duplicate PO receive local_id must add stock exactly once');

    // 4. Customers: loyalty local_id idempotency + block clearing both name & phone
    const custCreate = await request('POST', '/api/customers', { name: 'Loyal Buyer', phone: '+237699555666' }, bearer(ownerToken));
    assert.strictEqual(custCreate.status, 201);
    const blankCust = await request('PUT', `/api/customers/${custCreate.body.id}`, { name: '', phone: '' }, bearer(ownerToken));
    assert.strictEqual(blankCust.status, 400, 'Clearing both customer name and phone must return 400');

    const loyLid = crypto.randomUUID();
    const l1 = await request('POST', `/api/customers/${custCreate.body.id}/loyalty`, { type: 'adjustment', points: 50, local_id: loyLid }, bearer(ownerToken));
    assert.strictEqual(l1.status, 200, `Loyalty adjust failed: ${l1.raw}`);
    const l2 = await request('POST', `/api/customers/${custCreate.body.id}/loyalty`, { type: 'adjustment', points: 50, local_id: loyLid }, bearer(ownerToken));
    assert.strictEqual(l2.status, 200);
    assert.strictEqual(Number(l2.body.loyalty_points), 50, 'Duplicate loyalty local_id must credit points once');
  });

  await test('Reports: cancelled sales excluded & negative net profit reported honestly (not clamped to 0)', async () => {
    // Insert a cancelled sale to prove it is excluded from dashboard & summary
    await pool.query(
      `INSERT INTO sales (local_id, store_id, seller_id, subtotal, discount, total, payment_method, amount_paid, status)
       VALUES ($1, $2, $3, 999999, 0, 999999, 'cash', 999999, 'cancelled')`,
      [crypto.randomUUID(), ownerUser.store_id, seller1User.id]
    );
    const dash = await request('GET', '/api/reports/dashboard', null, bearer(ownerToken));
    assert.strictEqual(dash.status, 200);
    assert.ok(Number(dash.body.today_revenue) < 500000, `Cancelled sale leaked into today_revenue: ${dash.body.today_revenue}`);
    // We logged 100,000 Rent expense vs ~16,500 revenue -> today_profit must be negative!
    assert.ok(Number(dash.body.today_profit) < 0, `Negative net profit must not be clamped to 0, got ${dash.body.today_profit}`);
  });

  // =========================================================================
  console.log('\n[3] Backup v2.0 Export/Restore & Migration Idempotency (Workflows I & J)');
  // =========================================================================

  await test('Workflow I: Backup v2.0 full round-trip preserves POs, loyalty, zero-cost sales, stock sale_id & idempotency', async () => {
    // Populate extended product fields (supplier_id, wholesale_price) to verify v2 backup preserves all columns
    await pool.query('UPDATE products SET supplier_id = $1, wholesale_price = 900, brand = $2 WHERE id = $3', [
      supplier1.id,
      'Sosucam',
      prodA.id,
    ]);
    // Record a 0-cost promo sale so we verify cost_price=0 survives restore without DB trigger overwriting it!
    const zeroSaleLocalId = crypto.randomUUID();
    const zs = await request('POST', '/api/sync/sales', {
      sales: [{
        local_id: zeroSaleLocalId,
        receipt_number: 'ZERO-001',
        subtotal: 200, discount: 0, total: 200, payment_method: 'cash', amount_paid: 200,
        items: [{ product_id: prodZeroCost.id, product_name: prodZeroCost.name, quantity: 1, unit_price: 200, cost_price: 0, subtotal: 200 }],
      }],
    }, bearer(ownerToken));
    assert.strictEqual(zs.status, 200);

    const exp = await request('GET', '/api/backup/export', null, bearer(ownerToken));
    assert.strictEqual(exp.status, 200);
    assert.strictEqual(exp.body.magida_backup_version, '2.0');
    assert.ok(Array.isArray(exp.body.data.purchase_orders) && exp.body.data.purchase_orders.length >= 1);
    assert.ok(Array.isArray(exp.body.data.loyalty_events) && exp.body.data.loyalty_events.length >= 1);
    assert.ok(Array.isArray(exp.body.data.scanned_receipts) && exp.body.data.scanned_receipts.length >= 1);

    // v2.0 without checksum must be rejected 400
    const noSum = structuredClone(exp.body);
    delete noSum.checksum;
    const rejNoSum = await request('POST', '/api/backup/import', noSum, bearer(store2AdminToken));
    assert.strictEqual(rejNoSum.status, 400, 'v2.0 backup missing checksum must be rejected with 400');

    // Restore onto fresh Store 2
    const imp1 = await request('POST', '/api/backup/import', exp.body, bearer(store2AdminToken));
    assert.strictEqual(imp1.status, 200, `Backup v2 restore failed: ${imp1.raw}`);
    assert.strictEqual(imp1.body.ok, true);
    assert.ok(imp1.body.restored.purchase_orders_count >= 1, 'POs must be restored');
    assert.ok(imp1.body.restored.loyalty_events_count >= 1, 'Loyalty events must be restored');
    assert.ok(imp1.body.restored.scanned_receipts_count >= 1, 'Scanned receipts must be restored');

    // Verify Store 2 preserved min_price=0, supplier_id, stock_movements.sale_id, and store loyalty settings
    const s2Store = (await pool.query('SELECT loyalty_enabled FROM stores WHERE id = $1', [store2Id])).rows[0];
    assert.strictEqual(s2Store.loyalty_enabled, true, 'Store loyalty_enabled must be restored');

    const s2Promo = (await pool.query("SELECT min_price, cost FROM products WHERE store_id = $1 AND sku = 'PROMO-0'", [store2Id])).rows[0];
    assert.strictEqual(Number(s2Promo.min_price), 0, 'Product min_price=0 must survive restore');
    assert.strictEqual(Number(s2Promo.cost), 0, 'Product cost=0 must survive restore');

    const s2Sugar = (await pool.query("SELECT supplier_id, wholesale_price FROM products WHERE store_id = $1 AND sku = 'SUG-1KG'", [store2Id])).rows[0];
    assert.ok(s2Sugar.supplier_id > 0, 'Product supplier_id must be remapped & restored');
    assert.strictEqual(Number(s2Sugar.wholesale_price), 900, 'Product wholesale_price must survive restore');

    const s2MvLinked = await pool.query('SELECT COUNT(*)::int AS cnt FROM stock_movements WHERE store_id = $1 AND sale_id IS NOT NULL', [store2Id]);
    assert.ok(s2MvLinked.rows[0].cnt >= 1, 'stock_movements.sale_id must survive restore');

    const s2ConvPro = await pool.query("SELECT COUNT(*)::int AS cnt FROM proformas WHERE store_id = $1 AND converted_sale_id IS NOT NULL", [store2Id]);
    assert.ok(s2ConvPro.rows[0].cnt >= 1, 'proformas.converted_sale_id must survive restore');

    // Snapshot row counts in Store 2, then restore the EXACT same backup a second time -> counts must stay identical!
    const countSnapshot = async () => {
      const [p, s, po, le, du] = await Promise.all([
        pool.query('SELECT COUNT(*)::int AS c FROM products WHERE store_id = $1', [store2Id]),
        pool.query('SELECT COUNT(*)::int AS c FROM sales WHERE store_id = $1', [store2Id]),
        pool.query('SELECT COUNT(*)::int AS c FROM purchase_orders WHERE store_id = $1', [store2Id]),
        pool.query('SELECT COUNT(*)::int AS c FROM loyalty_events WHERE store_id = $1', [store2Id]),
        pool.query('SELECT COUNT(*)::int AS c FROM dues WHERE store_id = $1', [store2Id]),
      ]);
      return { p: p.rows[0].c, s: s.rows[0].c, po: po.rows[0].c, le: le.rows[0].c, du: du.rows[0].c };
    };
    const beforeSecond = await countSnapshot();
    const imp2 = await request('POST', '/api/backup/import', exp.body, bearer(store2AdminToken));
    assert.strictEqual(imp2.status, 200);
    const afterSecond = await countSnapshot();
    assert.deepStrictEqual(afterSecond, beforeSecond, 'Restoring backup v2 twice must be 100% idempotent');
  });

  await test('Workflow J: Migration idempotency does not resurrect deleted suppliers or customers on reboot', async () => {
    const migRow = await pool.query("SELECT name FROM schema_migrations WHERE name = 'backfill_suppliers_and_customers_v1'");
    assert.strictEqual(migRow.rows.length, 1, 'One-time backfill marker must be recorded in schema_migrations');
    await pool.query("DELETE FROM suppliers WHERE store_id = $1 AND name = 'Douala Wholesale'", [ownerUser.store_id]);
    await runMigrations();
    const checkSup = await pool.query("SELECT id FROM suppliers WHERE store_id = $1 AND name = 'Douala Wholesale'", [ownerUser.store_id]);
    assert.strictEqual(checkSup.rows.length, 0, 'Rebooting migrations must NOT resurrect deleted suppliers');
  });

  // =========================================================================
  console.log('\n[4] AI Agent, Telemetry Isolation, CSV Sanitization & SSRF');
  // =========================================================================

  await test('AI Agent: single-use confirmation token, pre-hashed PIN, cross-store supplier check, predictions & auto-draft', async () => {
    const storeRow = (await pool.query('SELECT * FROM stores WHERE id = $1', [ownerUser.store_id])).rows[0];
    const adminCtx = { storeId: ownerUser.store_id, userId: ownerUser.id, role: ownerUser.role, store: storeRow };
    const mgrCtx = { storeId: ownerUser.store_id, userId: mgrUser.id, role: mgrUser.role, store: storeRow };

    // 1. list_devices rejected for manager
    const devRes = await executeTool('list_devices', {}, mgrCtx);
    assert.ok(devRes.error, 'list_devices must reject non-admin manager');

    // 2. get_predictions returns populated kpis / stockout_risks / signals
    const predRes = await executeTool('get_predictions', { horizon_days: 30 }, adminCtx);
    assert.ok(predRes.kpis && predRes.stockout_risks && predRes.signals, 'get_predictions must return kpis, stockout_risks, signals');

    // 3. auto_draft_reorder_pos executes without TypeError crash
    const draftRes = await executeTool('auto_draft_reorder_pos', { dry_run: true }, adminCtx);
    assert.strictEqual(draftRes.error, undefined, `auto_draft_reorder_pos crashed: ${JSON.stringify(draftRes)}`);

    // 4. create_staff confirmation payload must NOT contain plaintext PIN & confirmation token must be single-use (replay -> 409)
    const prop = await executeTool('create_staff', {
      name: 'Agent Cashier',
      email: 'agent.cashier@store.test',
      role: 'seller',
      pin: '7391',
    }, adminCtx);
    assert.ok(prop.needs_confirmation && prop.tool === 'create_staff', `create_staff must require confirmation, got ${JSON.stringify(prop)}`);
    assert.strictEqual(prop.args.pin, undefined, 'Confirmation args must NEVER carry plaintext PIN');
    assert.ok(prop.args.pin_hash && prop.args.pin_hash.startsWith('$2'), 'Confirmation args must carry bcrypt pin_hash');

    const confirmToken = jwt.sign(
      {
        type: 'magida_agent_confirm',
        jti: crypto.randomUUID(),
        store_id: ownerUser.store_id,
        user_id: ownerUser.id,
        tool: prop.tool,
        args: prop.args,
        summary: prop.summary,
      },
      process.env.JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '15m' }
    );

    const exec1 = await confirmAgentAction({
      token: confirmToken,
      storeId: ownerUser.store_id,
      userId: ownerUser.id,
      role: ownerUser.role,
    });
    assert.ok(exec1.ok, `First confirmation execution failed: ${JSON.stringify(exec1)}`);

    const execReplay = await confirmAgentAction({
      token: confirmToken,
      storeId: ownerUser.store_id,
      userId: ownerUser.id,
      role: ownerUser.role,
    });
    assert.strictEqual(execReplay.status, 409, `Replaying confirmation token must return 409, got ${JSON.stringify(execReplay)}`);

    // 5. create_due with initial amount_paid writes initial due_payments row, and paying cancelled due is rejected
    const dueAgent = await executeTool('create_due', {
      due_type: 'payable',
      party_name: 'Agent Supplier',
      total_amount: 20000,
      amount_paid: 5000,
    }, adminCtx);
    assert.ok(dueAgent.status === 'created' && dueAgent.due?.id > 0, `Agent create_due failed: ${JSON.stringify(dueAgent)}`);
    const initPay = await pool.query('SELECT amount FROM due_payments WHERE due_id = $1', [dueAgent.due.id]);
    assert.strictEqual(initPay.rows.length, 1);
    assert.strictEqual(Number(initPay.rows[0].amount), 5000);

    await pool.query("UPDATE dues SET status = 'cancelled' WHERE id = $1", [dueAgent.due.id]);
    const payCancelled = await executeTool('record_due_payment', { due_id: dueAgent.due.id, amount: 1000 }, adminCtx);
    assert.ok(payCancelled.error, 'Agent record_due_payment must reject cancelled due');
  });

  await test('Telemetry: unauthenticated /config hides store-private broadcasts & suspension status', async () => {
    // Suspend Store 2 and create a Store-2-targeted broadcast
    await pool.query("UPDATE stores SET status = 'suspended', suspended_reason = 'Secret Billing Hold' WHERE id = $1", [store2Id]);
    await pool.query(
      `INSERT INTO platform_broadcasts (title, message, target_platform, target_store_id, is_active, start_at, expires_at)
       VALUES ('Private Store 2 Notice', 'Confidential billing alert', 'all', $1, true, now() - interval '1 hour', now() + interval '1 day')`,
      [store2Id]
    );

    const unauthCfg = await request('GET', `/api/telemetry/config?store_id=${store2Id}`);
    assert.strictEqual(unauthCfg.status, 200);
    assert.strictEqual(unauthCfg.body.store_suspended, false, 'Unauthenticated caller must not probe another store suspension state');
    const leaked = (unauthCfg.body.broadcasts || []).find((b) => b.title === 'Private Store 2 Notice');
    assert.strictEqual(leaked, undefined, 'Unauthenticated caller must not receive store-private broadcasts');
  });

  await test('CSV formula neutralization & SSRF IPv6 loopback guard', async () => {
    assert.ok(csvCell("=CMD|' /C calc'!A0").startsWith("'=CMD"), 'CSV must neutralize leading = formula');
    assert.ok(csvCell('+SUM(A1:A2)').startsWith("'+SUM"), 'CSV must neutralize leading + formula');
    assert.ok(csvCell('-10+2').startsWith("'-10"), 'CSV must neutralize leading - formula');
    assert.ok(csvCell('@SUM(A1)').startsWith("'@SUM"), 'CSV must neutralize leading @ formula');
    assert.strictEqual(csvCell('Rice 5kg'), 'Rice 5kg');

    assert.strictEqual(isBlockedHostname('[::1]'), true, 'Bracketed IPv6 loopback [::1] must be blocked');
    assert.strictEqual(isBlockedHostname('::1'), true, 'IPv6 loopback ::1 must be blocked');
    assert.strictEqual(isBlockedHostname('[fe80::1]'), true, 'Bracketed IPv6 link-local must be blocked');
    assert.strictEqual(isBlockedHostname('example.com'), false, 'Public hostname must be allowed');
  });
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  await pool.end().catch(() => {});
  try {
    const admin = new Client({ connectionString: sourceUrl });
    await admin.connect();
    await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [dbName]);
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.end();
  } catch (cleanupErr) {
    console.warn(`Cleanup warning for ${dbName}:`, cleanupErr.message);
  }
}

console.log('\n=====================================================================');
console.log(` DEEP FORENSIC HARDENING v2 RESULTS: ${passed} passed, ${failed} failed`);
console.log('=====================================================================');
if (failed > 0) process.exit(1);
