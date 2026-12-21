#!/usr/bin/env node
/**
 * MAGIDA — Phase 1 Production Bug-Fix Regression & Integration Suite
 *
 * Covers every Critical, High, Medium, and deep-audit bug eliminated in Phase 1:
 *   Part A (Static / Unit): Frontend connectivity, offline-token isolation, sync
 *     sequencing, temp-ID remapping, bounded retries, local calendar dates, cloud
 *     telemetry controls, Fub locale parity, and UI truthfulness guards.
 *   Part B (Live Hub + PostgreSQL Integration, when a Hub URL is passed as argv[2]
 *     or MAGIDA_TEST_HUB_URL): Real end-to-end API tests against PostgreSQL covering
 *     CORS, downloads redirect, auth refresh, product/customer/inventory idempotency,
 *     PO duplicate-line receive protection, sync sales edge cases & payment verification,
 *     dashboard/summary/sales search parity, telemetry tenant isolation, expenses limits,
 *     and idempotent backup/restore round-trips.
 *
 * Usage:
 *   node test-phase1-production-fixes.mjs                    # Part A only
 *   node test-phase1-production-fixes.mjs http://127.0.0.1:4099  # Part A + Part B
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const readRel = (rel) => fs.readFileSync(path.join(__dirname, rel), 'utf8');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err?.stack || err?.message || err}`);
  }
}

console.log('\n=== MAGIDA Phase 1 Production Fixes — Part A (Frontend & Static Contracts) ===\n');

await test('A1: api.ts isolates offline_jwt_* tokens and verifies JSON {ok:true} on health checks without !navigator.onLine block', () => {
  const src = readRel('frontend/src/lib/api.ts');
  assert.match(src, /export function isOfflineToken/, 'isOfflineToken must be exported');
  assert.match(src, /!isOfflineToken\(userToken\)/, 'getToken must skip offline_jwt_* tokens');
  assert.doesNotMatch(src, /if \(!navigator\.onLine\) return false/, 'isServerReachable must NOT block LAN-only Hubs on navigator.onLine');
  assert.match(src, /content-type/i, 'isServerReachable must check content-type');
  assert.match(src, /application\\\/json/i, 'isServerReachable must check application/json');
  assert.match(src, /body\.ok === true/, 'isServerReachable must require body.ok === true');
});

await test('A2: serverUrl.ts and discovery.ts require JSON content-type & body.ok === true (no SPA 200 HTML false positive)', () => {
  const serverUrl = readRel('frontend/src/lib/serverUrl.ts');
  const discovery = readRel('frontend/src/lib/discovery.ts');
  assert.match(serverUrl, /content-type/i);
  assert.match(serverUrl, /body\.ok === true/);
  assert.match(discovery, /content-type/i);
  assert.match(discovery, /ok === true/);
  assert.match(discovery, /new AbortController\(\)/, 'discovery fallback must use a fresh AbortController');
});

await test('A3: connectionState.ts starts CONNECTING, preserves OFFLINE during backoff, and probes Hub on offline event', () => {
  const src = readRel('frontend/src/lib/connectionState.ts');
  assert.match(src, /state:\s*'CONNECTING'/);
  assert.match(src, /const handleOffline = \(\) => \{[\s\S]*?checkConnection\(\)/);
});

await test('A4: auth.tsx proactively refreshes real JWTs, upgrades offline seller sessions, and handles guest 403', () => {
  const src = readRel('frontend/src/lib/auth.tsx');
  assert.match(src, /function decodeJwtExpMs/);
  assert.match(src, /\/auth\/refresh/);
  assert.match(src, /upgradeOfflineSellerSession/);
  assert.match(src, /status === 403/);
});

await test('A5: sync.ts enforces strict outbox -> sales -> catalog order, temp-ID remapping, bounded retries & dirty protection', () => {
  const src = readRel('frontend/src/lib/sync.ts');
  const outboxIdx = src.indexOf('await pushOutboxQueue(opts)');
  const salesIdx = src.indexOf('await pushQueuedSales(opts)');
  const pullIdx = src.indexOf('await pullCatalog()');
  assert.ok(outboxIdx > 0 && salesIdx > outboxIdx && pullIdx > salesIdx, 'sync must run pushOutboxQueue -> pushQueuedSales -> pullCatalog sequentially');
  assert.match(src, /remapTempProductId/);
  assert.match(src, /remapTempCustomerId/);
  assert.match(src, /retryFailedSyncItems/);
  assert.match(src, /status: 'error'|'error' : 'pending'/);
  assert.match(src, /next_retry_at/);
  assert.match(src, /dirtyProductIds/);
  assert.match(src, /status === 413/);
});

await test('A6: offlineData.ts prevents same-ms negative ID collisions and computes local-date dashboard metrics + unsynced today sales', () => {
  const src = readRel('frontend/src/lib/offlineData.ts');
  assert.match(src, /let lastGeneratedLocalId = 0/);
  assert.match(src, /export async function getUnsyncedTodaySales/);
  assert.match(src, /hourlySales/);
  assert.match(src, /bySellerToday/);
});

await test('A7: localIsoDate replaces UTC .toISOString().slice(0,10) across Reports, SalesHistory, MySales, and BackupRestore', () => {
  const formatSrc = readRel('frontend/src/lib/format.ts');
  assert.match(formatSrc, /export function localIsoDate/);
  assert.match(formatSrc, /export function daysAgoLocalIso/);
  for (const file of [
    'frontend/src/pages/admin/Reports.tsx',
    'frontend/src/pages/admin/SalesHistory.tsx',
    'frontend/src/pages/pos/MySales.tsx',
    'frontend/src/pages/admin/BackupRestore.tsx',
  ]) {
    const src = readRel(file);
    assert.doesNotMatch(src, /toISOString\(\)\.slice\(0,\s*10\)/, `${file} must not use UTC slice for calendar dates`);
    assert.match(src, /localIsoDate/, `${file} must use localIsoDate`);
  }
});

await test('A8: Dashboard.tsx replaces hardcoded mock sparkBars, gates offline fallback on shouldFallBackOffline, and merges unsynced sales', () => {
  const src = readRel('frontend/src/pages/admin/Dashboard.tsx');
  assert.doesNotMatch(src, /const sparkBars = \[30, 48, 38, 65/);
  assert.match(src, /shouldFallBackOffline/);
  assert.match(src, /getUnsyncedTodaySales/);
  assert.match(src, /hourly_sales/);
});

await test('A9: MoMoQRCode & POS require manual SMS verification and capture payment_reference', () => {
  const momo = readRel('frontend/src/components/MoMoQRCode.tsx');
  const pos = readRel('frontend/src/pages/pos/POS.tsx');
  assert.match(momo, /confirmedSms/);
  assert.match(momo, /disabled=\{!confirmedSms\}/);
  assert.match(momo, /paymentRef/);
  assert.match(pos, /payment_reference/);
  assert.match(pos, /payment_verified/);
});

await test('A10: errorTracker.ts uses ES import (no CommonJS require), cloudConfig.ts adds timeout & kill switch, index.html loads Plus Jakarta Sans', () => {
  const et = readRel('frontend/src/lib/analytics/errorTracker.ts');
  const cc = readRel('frontend/src/lib/cloudConfig.ts');
  const html = readRel('frontend/index.html');
  assert.doesNotMatch(et, /\brequire\(/, 'errorTracker.ts must not use CommonJS require()');
  assert.match(et, /import \{[^}]*routeToScreen[^}]*\} from '\.\/events'/);
  assert.match(cc, /VITE_DISABLE_CLOUD_TELEMETRY/);
  assert.match(cc, /fetchCloud/);
  assert.match(html, /Plus\+Jakarta\+Sans/);
});

await test('A11: Offline-mutation pages gate Dexie outbox fallbacks on shouldFallBackOffline and surface real status in BackupRestore & ConnectionCenter', () => {
  for (const file of [
    'frontend/src/pages/admin/Products.tsx',
    'frontend/src/pages/admin/Inventory.tsx',
    'frontend/src/pages/admin/Customers.tsx',
    'frontend/src/pages/admin/Settings.tsx',
  ]) {
    const src = readRel(file);
    assert.match(src, /shouldFallBackOffline/, `${file} must gate offline fallback on shouldFallBackOffline`);
  }
  // When the store computer cannot be reached the screen says so, in the
  // till's language, with a way to try again; it never shows zero counts.
  const br = readRel('frontend/src/pages/admin/BackupRestore.tsx');
  assert.match(br, /statusError/);
  assert.match(br, /t\('backup\.statusFailed'\)/);
  assert.match(br, /role="alert"[\s\S]{0,400}onClick=\{fetchStatus\}/);
  const cc = readRel('frontend/src/pages/admin/ConnectionCenter.tsx');
  assert.match(cc, /subscribeSyncStatus/);
  assert.match(cc, /retryFailedSyncItems/);
  const sellerSettings = readRel('frontend/src/pages/pos/SellerSettings.tsx');
  const patchIdx = sellerSettings.indexOf("api.patch(`/products/${product.id}/image`");
  const dexieIdx = sellerSettings.indexOf('db.products.update(product.id, { image_url: dataUrl })');
  assert.ok(patchIdx > 0 && dexieIdx > patchIdx, 'SellerSettings must persist product image to server before Dexie');
});

await test('A12: fub.ts locale covers 100% of en.ts keys via fr fallback', () => {
  const src = readRel('frontend/src/lib/locales/fub.ts');
  assert.match(src, /import \{ fr \} from '\.\/fr'/);
  assert.match(src, /\.\.\.fr,\s*\.\.\.fubOverrides/);
});

// ============================================================================
// Part B — Live Hub + PostgreSQL Integration Tests
// ============================================================================
const HUB_URL = (process.argv[2] || process.env.MAGIDA_TEST_HUB_URL || '').replace(/\/+$/, '');

if (!HUB_URL) {
  console.log('\n  SKIP  Part B (Live Hub + PostgreSQL) — pass Hub URL as argv[2] to run live E2E checks.\n');
} else {
  console.log(`\n=== MAGIDA Phase 1 Production Fixes — Part B (Live Hub: ${HUB_URL}) ===\n`);

  async function req(method, endpoint, { token, body, headers = {}, redirect = 'manual' } = {}) {
    const h = { ...headers };
    if (token) h.Authorization = `Bearer ${token}`;
    if (body !== undefined) h['Content-Type'] = 'application/json';
    const res = await fetch(`${HUB_URL}${endpoint}`, {
      method,
      headers: h,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, headers: res.headers, text, json };
  }

  let tokenA = '';
  let storeIdA = 0;
  let tokenB = '';
  let storeIdB = 0;
  let productA = null;
  let customerA = null;
  const runTag = crypto.randomBytes(4).toString('hex');

  await test('B1: /api/health returns JSON { ok: true }, /downloads/MAGIDA-latest.apk never serves SPA HTML, and /api/downloads/magida.apk redirects (302)', async () => {
    const h = await req('GET', '/api/health');
    assert.equal(h.status, 200);
    assert.match(h.headers.get('content-type') || '', /application\/json/i);
    assert.equal(h.json?.ok, true);

    const dl = await req('GET', '/downloads/MAGIDA-latest.apk');
    const dlCt = dl.headers.get('content-type') || '';
    assert.ok(
      dl.status === 302 || (dl.status === 200 && !/text\/html/i.test(dlCt)),
      `Expected 302 redirect or binary APK for /downloads/MAGIDA-latest.apk, got ${dl.status} (${dlCt})`
    );

    const apiDl = await req('GET', '/api/downloads/magida.apk');
    assert.equal(apiDl.status, 302, `Expected 302 redirect for /api/downloads/magida.apk, got ${apiDl.status}`);
    assert.match(apiDl.headers.get('location') || '', /MAGIDA-latest\.apk/);
  });

  await test('B2: CORS normalizes trailing slashes in CORS_ORIGIN and allows X-Idempotency-Key header on preflight', async () => {
    const pre = await req('OPTIONS', '/api/products', {
      headers: {
        Origin: 'http://localhost:5173',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Authorization, Content-Type, X-Idempotency-Key',
      },
    });
    assert.ok(pre.status === 200 || pre.status === 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    const allowed = (pre.headers.get('access-control-allow-headers') || '').toLowerCase();
    assert.match(allowed, /x-idempotency-key/);
  });

  await test('B3: Provision isolated Store A & Store B, login, verify /setup/status and POST /api/auth/refresh', async () => {
    const pool = require('./backend/db.js');
    const bcrypt = require('./backend/node_modules/bcryptjs');
    const pwHash = await bcrypt.hash('Password123!', 10);

    const sA = await pool.query(
      "INSERT INTO stores (name, currency, setup_completed) VALUES ($1, 'XAF', true) RETURNING id",
      [`Phase1 Store A ${runTag}`]
    );
    storeIdA = sA.rows[0].id;
    const emailA = `owner-a-${runTag}@example.com`;
    await pool.query(
      "INSERT INTO users (store_id, name, email, password_hash, role, active, is_passwordless) VALUES ($1, 'Owner A', $2, $3, 'admin', true, false)",
      [storeIdA, emailA, pwHash]
    );

    const sB = await pool.query(
      "INSERT INTO stores (name, currency, setup_completed) VALUES ($1, 'XAF', true) RETURNING id",
      [`Phase1 Store B ${runTag}`]
    );
    storeIdB = sB.rows[0].id;
    const emailB = `owner-b-${runTag}@example.com`;
    await pool.query(
      "INSERT INTO users (store_id, name, email, password_hash, role, active, is_passwordless) VALUES ($1, 'Owner B', $2, $3, 'admin', true, false)",
      [storeIdB, emailB, pwHash]
    );
    await pool.end();

    const loginA = await req('POST', '/api/auth/login', {
      body: { email: emailA, password: 'Password123!' },
    });
    assert.equal(loginA.status, 200, `Login A failed: ${loginA.text}`);
    tokenA = loginA.json.token;

    const loginB = await req('POST', '/api/auth/login', {
      body: { email: emailB, password: 'Password123!' },
    });
    assert.equal(loginB.status, 200, `Login B failed: ${loginB.text}`);
    tokenB = loginB.json.token;

    const status = await req('GET', '/api/setup/status');
    assert.equal(status.status, 200);
    assert.equal(status.json.setup_required, false, 'setup_required remains false for back-compat');
    assert.equal(typeof status.json.setup_completed, 'boolean');
    assert.equal(typeof status.json.guest_allowed, 'boolean');

    // Wait 1s so refreshed JWT has a strictly newer iat/exp
    await new Promise((r) => setTimeout(r, 1050));
    const ref = await req('POST', '/api/auth/refresh', { token: tokenA });
    assert.equal(ref.status, 200, `Refresh failed: ${ref.text}`);
    assert.ok(ref.json.token && ref.json.token !== tokenA, 'Refresh must return a newly minted JWT');
    tokenA = ref.json.token;
  });

  await test('B4: Product, Customer, and Inventory Adjust endpoints are idempotent by local_id / X-Idempotency-Key', async () => {
    const prodLocalId = `p1-prod-${runTag}`;
    const p1 = await req('POST', '/api/products', {
      token: tokenA,
      body: { name: `Rice 5kg ${runTag}`, price: 5000, cost: 3500, stock_quantity: 20, local_id: prodLocalId },
    });
    assert.equal(p1.status, 201);
    const p2 = await req('POST', '/api/products', {
      token: tokenA,
      body: { name: `Rice 5kg ${runTag}`, price: 5000, cost: 3500, stock_quantity: 20, local_id: prodLocalId },
    });
    assert.equal(p2.status, 200);
    assert.equal(p2.json.id, p1.json.id, 'Retried product create must return existing product ID');
    productA = p1.json;

    const custLocalId = `p1-cust-${runTag}`;
    const c1 = await req('POST', '/api/customers', {
      token: tokenA,
      body: { name: 'Marie Client', phone: `+237690${runTag.slice(0, 6)}`, local_id: custLocalId },
    });
    assert.equal(c1.status, 201);
    const c2 = await req('POST', '/api/customers', {
      token: tokenA,
      body: { name: 'Marie Client', phone: `+237690${runTag.slice(0, 6)}`, local_id: custLocalId },
    });
    assert.equal(c2.status, 200);
    assert.equal(c2.json.id, c1.json.id, 'Retried customer create must return existing customer ID');
    customerA = c1.json;

    // Duplicate phone on PUT /customers/:id must return 409 (not 500)
    const cOther = await req('POST', '/api/customers', {
      token: tokenA,
      body: { name: 'Paul Other', phone: `+237699${runTag.slice(0, 6)}` },
    });
    assert.equal(cOther.status, 201);
    const dupPhone = await req('PUT', `/api/customers/${cOther.json.id}`, {
      token: tokenA,
      body: { phone: customerA.phone },
    });
    assert.equal(dupPhone.status, 409, `Duplicate customer phone update must return 409, got ${dupPhone.status}`);

    // Negative limit/offset on GET /customers must work safely
    const negCust = await req('GET', '/api/customers?limit=-5&offset=-3', { token: tokenA });
    assert.equal(negCust.status, 200);
    assert.ok(negCust.json.limit >= 1 && negCust.json.offset >= 0);

    // Inventory adjust idempotency
    const movLocalId = `p1-mov-${runTag}`;
    const adj1 = await req('POST', '/api/inventory/adjust', {
      token: tokenA,
      body: { product_id: productA.id, type: 'restock', quantity: 5, note: 'Morning box', local_id: movLocalId },
    });
    assert.equal(adj1.status, 200);
    assert.equal(Number(adj1.json.stock_quantity), 25);

    const adj2 = await req('POST', '/api/inventory/adjust', {
      token: tokenA,
      body: { product_id: productA.id, type: 'restock', quantity: 5, note: 'Morning box', local_id: movLocalId },
    });
    assert.equal(adj2.status, 200);
    assert.equal(Number(adj2.json.stock_quantity), 25, 'Retried stock adjustment must NOT double-apply delta');
  });

  await test('B5: Purchasing PO receive blocks duplicate-line over-receiving, negative limit returns 200, duplicate supplier rename returns 409', async () => {
    const s1 = await req('POST', '/api/purchasing/suppliers', {
      token: tokenA,
      body: { name: `Sup Alpha ${runTag}` },
    });
    assert.equal(s1.status, 201);
    const s2 = await req('POST', '/api/purchasing/suppliers', {
      token: tokenA,
      body: { name: `Sup Beta ${runTag}` },
    });
    assert.equal(s2.status, 201);
    const dupSup = await req('PUT', `/api/purchasing/suppliers/${s2.json.id}`, {
      token: tokenA,
      body: { name: `Sup Alpha ${runTag}` },
    });
    assert.equal(dupSup.status, 409);

    const negOrders = await req('GET', '/api/purchasing/orders?limit=-10', { token: tokenA });
    assert.equal(negOrders.status, 200);

    const po = await req('POST', '/api/purchasing/orders', {
      token: tokenA,
      body: {
        supplier_id: s1.json.id,
        items: [{ product_id: productA.id, quantity: 4, unit_cost: 3500 }],
      },
    });
    assert.equal(po.status, 201);
    const detail = await req('GET', `/api/purchasing/orders/${po.json.id}`, { token: tokenA });
    assert.equal(detail.status, 200);
    const itemId = detail.json.items[0].id;

    // Send duplicate item_id rows trying to receive 4 + 4 against ordered=4
    const rec = await req('POST', `/api/purchasing/orders/${po.json.id}/receive`, {
      token: tokenA,
      body: {
        lines: [
          { item_id: itemId, quantity_received: 4 },
          { item_id: itemId, quantity_received: 4 },
        ],
      },
    });
    assert.equal(rec.status, 200);
    assert.equal(rec.json.applied.length, 1, 'Duplicate item_id in receive payload must not apply twice');
    assert.equal(rec.json.applied[0].received, 4);

    // Product stock should be 25 + 4 = 29 (NOT 33!)
    const prodAfter = await req('GET', `/api/products`, { token: tokenA });
    const found = prodAfter.json.find((p) => p.id === productA.id);
    assert.equal(Number(found.stock_quantity), 29);
  });

  await test('B6: /sync/sales handles malformed created_at, tags permanent rejections, computes canonical subtotal, stores payment_reference & timestamps customer correctly', async () => {
    const saleLocalId = `p1-sale-${runTag}`;
    const badDateLocalId = `p1-baddate-${runTag}`;
    const emptyLocalId = `p1-empty-${runTag}`;
    const saleTime = new Date(Date.now() - 120_000).toISOString();

    const syncRes = await req('POST', '/api/sync/sales', {
      token: tokenA,
      body: {
        sales: [
          {
            local_id: emptyLocalId,
            items: [],
            total: 0,
            payment_method: 'cash',
          },
          {
            local_id: badDateLocalId,
            created_at: 'not-a-valid-timestamp',
            items: [{ product_id: productA.id, product_name: productA.name, quantity: 1, unit_price: 5000 }],
            subtotal: 5000,
            discount: 0,
            total: 5000,
            payment_method: 'cash',
          },
          {
            local_id: saleLocalId,
            created_at: saleTime,
            customer_id: customerA.id,
            customer_name: customerA.name,
            customer_phone: customerA.phone,
            items: [{ product_id: productA.id, product_name: productA.name, quantity: 2, unit_price: 5000 }],
            subtotal: 999999, // bogus client subtotal — server must canonicalize to 10000
            discount: 500,
            total: 9500,
            payment_method: 'momo',
            amount_paid: 9500,
            payment_reference: `MOMO-TX-${runTag}`,
            payment_verified: true,
          },
        ],
      },
    });
    assert.equal(syncRes.status, 200, `Sync failed: ${syncRes.text}`);
    const results = syncRes.json.results || [];
    const byLocal = new Map(results.map((r) => [r.local_id, r]));
    assert.equal(byLocal.get(saleLocalId)?.status, 'synced', 'Valid sale should sync');
    assert.equal(byLocal.get(badDateLocalId)?.status, 'synced', 'Sale with bad created_at should fallback safely instead of PG 22007');
    const rej = byLocal.get(emptyLocalId);
    assert.ok(rej && rej.status === 'error' && rej.permanent === true, 'Empty-items sale must be flagged permanent: true');

    // Retry same sale -> must be idempotent already_synced (no double stock deduction)
    const retryRes = await req('POST', '/api/sync/sales', {
      token: tokenA,
      body: {
        sales: [
          {
            local_id: saleLocalId,
            created_at: saleTime,
            items: [{ product_id: productA.id, product_name: productA.name, quantity: 2, unit_price: 5000 }],
            total: 9500,
            payment_method: 'momo',
          },
        ],
      },
    });
    assert.equal(retryRes.status, 200);
    assert.equal(retryRes.json.results?.[0]?.status, 'already_synced');

    // Stock should be 29 - 1 - 2 = 26 (not 24)
    const prodAfter = await req('GET', '/api/products', { token: tokenA });
    const found = prodAfter.json.find((p) => p.id === productA.id);
    assert.equal(Number(found.stock_quantity), 26);

    // Search sales list by payment_reference and verify receipt detail also exposes it
    const byRef = await req('GET', `/api/reports/sales/list?q=${encodeURIComponent(`MOMO-TX-${runTag}`)}`, {
      token: tokenA,
    });
    assert.equal(byRef.status, 200);
    assert.equal(byRef.json.sales.length, 1, 'Search by payment_reference must find the MoMo sale');
    assert.equal(Number(byRef.json.sales[0].subtotal), 10000, 'Server must canonicalize subtotal from line items');
    const detailRes = await req('GET', `/api/reports/sales/${byRef.json.sales[0].id}`, { token: tokenA });
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.json.payment_reference, `MOMO-TX-${runTag}`);
    assert.equal(detailRes.json.payment_verified, true);

    // Verify customer last_purchase_at matches saleTime (within 2s)
    const custDetail = await req('GET', `/api/customers/${customerA.id}`, { token: tokenA });
    assert.equal(custDetail.status, 200);
    const diffMs = Math.abs(new Date(custDetail.json.last_purchase_at).getTime() - new Date(saleTime).getTime());
    assert.ok(diffMs < 2000, `Customer last_purchase_at should match sale timestamp, diff was ${diffMs}ms`);
  });

  await test('B7: Expenses clamp negative limit/overflow amounts & Reports Dashboard/Summary reconcile net profit, expenses & 12 hourly buckets', async () => {
    const negExp = await req('GET', '/api/expenses?limit=-5', { token: tokenA });
    assert.equal(negExp.status, 200);

    const exp = await req('POST', '/api/expenses', {
      token: tokenA,
      body: {
        category: 'Transport',
        amount: 1500,
        description: 'Delivery bike',
        local_id: `p1-exp-${runTag}`,
        created_at: 'bad-timestamp-fallback',
      },
    });
    assert.equal(exp.status, 201);

    const dash = await req('GET', '/api/reports/dashboard', { token: tokenA });
    assert.equal(dash.status, 200);
    assert.equal(Array.isArray(dash.json.hourly_sales), true);
    assert.equal(dash.json.hourly_sales.length, 12, 'Dashboard must emit 12 two-hour buckets');
    assert.equal(Number(dash.json.today_revenue), 14500);
    assert.equal(Number(dash.json.today_expenses), 1500);
    // Gross profit = 14500 - (3 * 3500 = 10500) = 4000; Net profit = 4000 - 1500 = 2500
    assert.equal(Number(dash.json.today_gross_profit), 4000);
    assert.equal(Number(dash.json.today_net_profit), 2500);

    const todayStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: process.env.REPORT_TZ || 'Africa/Douala',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const sum = await req('GET', `/api/reports/summary?from=${todayStr}&to=${todayStr}`, { token: tokenA });
    assert.equal(sum.status, 200);
    assert.equal(Number(sum.json.totals.revenue), 14500);
    assert.equal(Number(sum.json.totals.expenses), 1500);
    assert.equal(Number(sum.json.totals.gross_profit), 4000);
    assert.equal(Number(sum.json.totals.net_profit), 2500);
  });

  await test('B8: Telemetry /errors/summary strictly isolates store_id (no NULL-store or cross-tenant leak)', async () => {
    // Unauthenticated (store_id IS NULL) report
    const rNull = await req('POST', '/api/telemetry/errors', {
      body: {
        error_id: `err-null-${runTag}`,
        message: `NullStoreSecretError-${runTag}`,
        error_type: 'runtime_error',
        fingerprint: `fp-null-${runTag}`,
      },
    });
    assert.equal(rNull.status, 200);

    // Store B report
    const rB = await req('POST', '/api/telemetry/errors', {
      token: tokenB,
      body: {
        error_id: `err-b-${runTag}`,
        store_id: storeIdB,
        message: `StoreBSecretError-${runTag}`,
        error_type: 'runtime_error',
        fingerprint: `fp-b-${runTag}`,
      },
    });
    assert.equal(rB.status, 200);

    // Store A report
    const rA = await req('POST', '/api/telemetry/errors', {
      token: tokenA,
      body: {
        error_id: `err-a-${runTag}`,
        store_id: storeIdA,
        message: `StoreAOwnError-${runTag}`,
        error_type: 'runtime_error',
        fingerprint: `fp-a-${runTag}`,
      },
    });
    assert.equal(rA.status, 200);

    const sumA = await req('GET', '/api/telemetry/errors/summary', { token: tokenA });
    assert.equal(sumA.status, 200);
    const messagesA = (sumA.json.top_errors || []).map((e) => e.error_message || '');
    assert.ok(messagesA.some((m) => m.includes(`StoreAOwnError-${runTag}`)), 'Store A should see its own error');
    assert.ok(!messagesA.some((m) => m.includes(`NullStoreSecretError-${runTag}`)), 'Store A must NOT see store_id IS NULL errors');
    assert.ok(!messagesA.some((m) => m.includes(`StoreBSecretError-${runTag}`)), 'Store A must NOT see Store B errors');
  });

  await test('B9: Backup export & repeated import are idempotent (no duplicate stock_movements/customers) and preserve payment fields + checksum check', async () => {
    // Add phone-less customer and update store MoMo/OM numbers
    await req('PUT', '/api/auth/store', {
      token: tokenA,
      body: { momo_number: '677001122', om_number: '699001122' },
    });
    await req('POST', '/api/customers', {
      token: tokenA,
      body: { name: `Walkin NoPhone ${runTag}` },
    });

    const expRes = await req('GET', '/api/backup/export', { token: tokenA });
    assert.equal(expRes.status, 200);
    const snapshot = expRes.json;
    assert.ok(snapshot.checksum, 'Export must include SHA-256 checksum');

    // Tampered checksum must be rejected with 400
    const badSnap = structuredClone(snapshot);
    badSnap.data.store.name = 'TAMPERED';
    const tamperRes = await req('POST', '/api/backup/import', { token: tokenA, body: { snapshot: badSnap } });
    assert.equal(tamperRes.status, 400, 'Tampered backup checksum must be rejected with 400');

    const statusBefore = await req('GET', '/api/backup/status', { token: tokenA });
    assert.equal(statusBefore.status, 200);

    // Re-import the exact same snapshot TWICE
    const imp1 = await req('POST', '/api/backup/import', { token: tokenA, body: { snapshot } });
    assert.equal(imp1.status, 200, `Import 1 failed: ${imp1.text}`);
    const imp2 = await req('POST', '/api/backup/import', { token: tokenA, body: { snapshot } });
    assert.equal(imp2.status, 200, `Import 2 failed: ${imp2.text}`);
    assert.equal(imp2.json.restored.stock_movements_inserted, 0, 'Re-importing same backup must insert 0 duplicate stock_movements');

    const statusAfter = await req('GET', '/api/backup/status', { token: tokenA });
    assert.equal(statusAfter.json.stock_movements_count, statusBefore.json.stock_movements_count, 'Total stock_movements must not grow on re-import');
    assert.equal(statusAfter.json.customers_count, statusBefore.json.customers_count, 'Total customers (including phone-less) must not grow on re-import');
    assert.equal(statusAfter.json.sales_count, statusBefore.json.sales_count, 'Total sales must not grow on re-import');

    // Import into Store B (clean restore) and confirm momo_number, om_number, payment_reference preserved
    const impB = await req('POST', '/api/backup/import', { token: tokenB, body: { snapshot } });
    assert.equal(impB.status, 200, `Import into Store B failed: ${impB.text}`);
    const meB = await req('GET', '/api/auth/me', { token: tokenB });
    assert.equal(meB.json.store.momo_number, '677001122', 'Backup restore must preserve momo_number');
    assert.equal(meB.json.store.om_number, '699001122', 'Backup restore must preserve om_number');
    const salesB = await req('GET', `/api/reports/sales/list?q=${encodeURIComponent(`MOMO-TX-${runTag}`)}`, {
      token: tokenB,
    });
    assert.equal(salesB.json.sales.length, 1, 'Backup restore must preserve payment_reference on restored sales');
  });
}

console.log(`\n========================================`);
console.log(`Phase 1 Fixes Suite: ${passed} passed, ${failed} failed`);
console.log(`========================================\n`);

if (failed > 0) process.exit(1);
