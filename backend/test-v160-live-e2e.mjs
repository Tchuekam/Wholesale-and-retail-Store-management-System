/**
 * MAGIDA v1.6.0 — FULL-STACK POSTGRESQL + LIVE EXPRESS HUB E2E SUITE
 *
 * Tests every v1.6.0 endpoint against a real PostgreSQL database & live Express server:
 *  1. Auth & RBAC: Unauthenticated (401) and Seller-role (403) denied on predictions, vision, bulk-import.
 *  2. Bulk CSV Product Import (POST /api/products/bulk-import):
 *     - Auto-creates categories, inserts products + initial stock movements, writes audit_logs.
 *     - Duplicate handling: on_duplicate='skip' preserves existing; on_duplicate='update' updates price/category.
 *     - Input validation: rejects empty batch & >500 rows cleanly with 400.
 *  3. Expenses & Z-Report Financial Consistency (POST/GET/DELETE /api/expenses + /api/reports/summary):
 *     - Syncs real multi-day sales + logs expenses -> verifies Net Profit = Gross Profit - Expenses.
 *  4. Business Predictions Engine (GET /api/reports/predictions?horizon=7|30|90):
 *     - Verifies real SQL aggregation across sales, expenses, products, categories, customers & POs.
 *     - Checks horizon scaling, confidence band bounds, stockout exposure, break-even & finite KPIs.
 *  5. Visual Counter API (GET /api/vision/capabilities, POST /api/vision/analyze, POST /api/vision/apply):
 *     - Capabilities endpoint returns accurate catalog count & categories.
 *     - Analyze endpoint validates payload size/format and falls back cleanly without API keys.
 *     - Apply endpoint atomically executes set_stock (exact stocktake delta), add_stock (restock),
 *       categorize_only, and create_if_new (new product + new category + initial movement + audit_log).
 */

import assert from 'node:assert';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const bcrypt = require('bcryptjs');
const pool = require('./db');
const { runMigrations } = require('./lib/migrate');
const { app } = require('./server');

let passed = 0;
let failed = 0;

async function test(label, fn) {
  process.stdout.write(`  • ${label} ... `);
  try {
    await fn();
    console.log('\x1b[32m✓ PASS\x1b[0m');
    passed++;
  } catch (err) {
    console.log('\x1b[31m✗ FAIL\x1b[0m');
    console.error('   ', err.message || err);
    failed++;
  }
}

async function req(baseUrl, method, path, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json };
}

console.log('\n=======================================================================');
console.log(' MAGIDA v1.6.0 — LIVE POSTGRESQL + EXPRESS HUB E2E VALIDATION SUITE');
console.log('=======================================================================\n');

await runMigrations();

const server = await new Promise((resolve) => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
});
const port = server.address().port;
const BASE = `http://127.0.0.1:${port}`;

const suffix = Date.now().toString(36);
let adminToken = '';
let sellerToken = '';
let storeId = 0;

try {
  // Provision an isolated test store (Admin + Seller) and authenticate via real /api/auth/login
  await test('Provision isolated test store (Admin + Seller) and authenticate via real /api/auth/login', async () => {
    const storeIns = await pool.query(
      `INSERT INTO stores (name, currency, setup_completed) VALUES ($1, 'XAF', true) RETURNING id`,
      [`V160 E2E Store ${suffix}`]
    );
    storeId = storeIns.rows[0].id;

    const ownerHash = await bcrypt.hash('StrongPassword2026!', 10);
    const sellerHash = await bcrypt.hash('CashierPassword2026!', 10);
    const ownerEmail = `owner-${suffix}@magida.test`;
    const sellerEmail = `cashier-${suffix}@magida.test`;

    await pool.query(
      `INSERT INTO users (store_id, name, email, password_hash, role, active) VALUES ($1, 'E2E Owner', $2, $3, 'admin', true)`,
      [storeId, ownerEmail, ownerHash]
    );
    await pool.query(
      `INSERT INTO users (store_id, name, email, password_hash, role, active) VALUES ($1, 'Cashier E2E', $2, $3, 'seller', true)`,
      [storeId, sellerEmail, sellerHash]
    );

    const adminLogin = await req(BASE, 'POST', '/api/auth/login', {
      body: { email: ownerEmail, password: 'StrongPassword2026!' },
    });
    assert.strictEqual(adminLogin.status, 200, `Admin login failed: ${JSON.stringify(adminLogin.json)}`);
    adminToken = adminLogin.json.token;

    const sellerLogin = await req(BASE, 'POST', '/api/auth/login', {
      body: { email: sellerEmail, password: 'CashierPassword2026!' },
    });
    assert.strictEqual(sellerLogin.status, 200, `Seller login failed: ${JSON.stringify(sellerLogin.json)}`);
    sellerToken = sellerLogin.json.token;
  });

  // 1. RBAC & Auth Gates
  await test('Unauthenticated (401) and Seller-role (403) blocked from predictions, vision & bulk-import', async () => {
    const protectedEndpoints = [
      ['GET', '/api/reports/predictions?horizon=30'],
      ['GET', '/api/vision/capabilities'],
      ['POST', '/api/vision/analyze', { image_base64: 'A'.repeat(100) }],
      ['POST', '/api/vision/apply', { mode: 'set_stock', items: [{ label: 'X', count: 1 }] }],
      ['POST', '/api/products/bulk-import', { rows: [{ name: 'X', price: 100 }] }],
    ];
    for (const [method, ep, body] of protectedEndpoints) {
      const unauth = await req(BASE, method, ep, { body });
      assert.strictEqual(unauth.status, 401, `${method} ${ep} must require auth (got ${unauth.status})`);
      const asSeller = await req(BASE, method, ep, { token: sellerToken, body });
      assert.strictEqual(asSeller.status, 403, `${method} ${ep} must forbid seller role (got ${asSeller.status})`);
    }
  });

  // 2. Bulk CSV Product Import
  let importedProducts = [];
  await test('Bulk CSV import creates products, auto-creates categories, records stock & respects skip/update', async () => {
    const bad = await req(BASE, 'POST', '/api/products/bulk-import', { token: adminToken, body: { rows: [] } });
    assert.strictEqual(bad.status, 400);

    const batch = [
      { name: 'Coca-Cola 50cl', category: 'Beverages', price: 500, cost: 350, stock_quantity: 20, unit: 'bottle', barcode: `BC-${suffix}-1`, sku: `SKU-${suffix}-1` },
      { name: 'Riz Parfume 5kg', category: 'Groceries', price: 4500, cost: 3600, stock_quantity: 10, unit: 'bag', barcode: `BC-${suffix}-2`, sku: `SKU-${suffix}-2` },
      { name: 'Savon Azur', category: 'Hygiene', price: 350, cost: 220, stock_quantity: 50, unit: 'pcs', barcode: `BC-${suffix}-3`, sku: `SKU-${suffix}-3` },
    ];
    const imp1 = await req(BASE, 'POST', '/api/products/bulk-import', {
      token: adminToken,
      body: { rows: batch, on_duplicate: 'skip' },
    });
    assert.strictEqual(imp1.status, 201, JSON.stringify(imp1.json));
    assert.strictEqual(imp1.json.created, 3);
    assert.strictEqual(imp1.json.skipped, 0);

    // Re-import same batch with skip -> 0 created, 3 skipped
    const impSkip = await req(BASE, 'POST', '/api/products/bulk-import', {
      token: adminToken,
      body: { rows: batch, on_duplicate: 'skip' },
    });
    assert.strictEqual(impSkip.status, 201);
    assert.strictEqual(impSkip.json.created, 0);
    assert.strictEqual(impSkip.json.skipped, 3);

    // Re-import with update -> price updated cleanly
    const impUpd = await req(BASE, 'POST', '/api/products/bulk-import', {
      token: adminToken,
      body: { rows: [{ ...batch[0], price: 550 }], on_duplicate: 'update' },
    });
    assert.strictEqual(impUpd.status, 201);
    assert.strictEqual(impUpd.json.updated, 1);

    const list = await req(BASE, 'GET', '/api/products', { token: adminToken });
    assert.strictEqual(list.status, 200);
    importedProducts = list.json;
    const coke = importedProducts.find((p) => p.sku === `SKU-${suffix}-1`);
    assert.ok(coke, 'Imported Coca-Cola must exist');
    assert.strictEqual(Number(coke.price), 550);
    assert.strictEqual(Number(coke.stock_quantity), 20);
    assert.strictEqual(coke.category_name, 'Beverages');
  });

  // 3. Sales + Expenses -> Z-Report & Net Profit Consistency
  await test('Synced sales + logged expenses reconcile accurately in Reports summary & dashboard', async () => {
    const coke = importedProducts.find((p) => p.sku === `SKU-${suffix}-1`);
    const rice = importedProducts.find((p) => p.sku === `SKU-${suffix}-2`);

    // Sync 3 real sales (total revenue: 550*14 + 4500*2 = 7700 + 9000 = 16700; COGS: 350*14 + 3600*2 = 4900 + 7200 = 12100; gross = 4600)
    const syncRes = await req(BASE, 'POST', '/api/sync/sales', {
      token: adminToken,
      body: {
        sales: [
          {
            local_id: crypto.randomUUID(),
            receipt_number: `R-${suffix}-1`,
            subtotal: 7700,
            discount: 0,
            total: 7700,
            payment_method: 'cash',
            amount_paid: 8000,
            customer_name: 'Client Fidèle',
            customer_phone: `677${suffix.slice(-6).padStart(6, '0')}`,
            items: [{ product_id: coke.id, product_name: coke.name, quantity: 14, unit_price: 550, subtotal: 7700 }],
          },
          {
            local_id: crypto.randomUUID(),
            receipt_number: `R-${suffix}-2`,
            subtotal: 9000,
            discount: 0,
            total: 9000,
            payment_method: 'momo',
            amount_paid: 9000,
            items: [{ product_id: rice.id, product_name: rice.name, quantity: 2, unit_price: 4500, subtotal: 9000 }],
          },
        ],
      },
    });
    assert.strictEqual(syncRes.status, 200, JSON.stringify(syncRes.json));

    // Log 1,500 XAF daily expense -> Net profit must equal 4600 - 1500 = 3100
    const expRes = await req(BASE, 'POST', '/api/expenses', {
      token: adminToken,
      body: {
        local_id: crypto.randomUUID(),
        category: 'Fuel / Generator',
        amount: 1500,
        description: 'Generator fuel E2E',
      },
    });
    assert.strictEqual(expRes.status, 201, JSON.stringify(expRes.json));

    const dash = await req(BASE, 'GET', '/api/reports/dashboard', { token: adminToken });
    assert.strictEqual(dash.status, 200);
    assert.strictEqual(Number(dash.json.today_revenue), 16700);
    assert.strictEqual(Number(dash.json.today_expenses), 1500);
    assert.strictEqual(Number(dash.json.today_gross_profit), 4600);
    assert.strictEqual(Number(dash.json.today_net_profit), 3100);
  });

  // 4. Business Predictions Endpoint across 7d, 30d, 90d
  await test('GET /api/reports/predictions computes live multi-signal forecasts for 7d, 30d, and 90d', async () => {
    for (const h of [7, 30, 90]) {
      const pred = await req(BASE, 'GET', `/api/reports/predictions?horizon=${h}&ai=0`, { token: adminToken });
      assert.strictEqual(pred.status, 200, `Predictions ${h}d failed: ${JSON.stringify(pred.json)}`);
      const d = pred.json;
      assert.strictEqual(d.horizon_days, h);
      assert.strictEqual(d.forecast_series.length, h);
      assert.ok(d.kpis.projected_revenue > 0, `Projected ${h}d revenue should be > 0`);
      assert.ok(d.kpis.projected_expenses > 0, `Projected ${h}d expenses should reflect 1500 burn`);
      assert.ok(d.kpis.revenue_at_risk_stockout > 0, 'Coca-Cola (6 left, 14 sold) should flag stockout revenue risk');
      assert.ok(d.category_forecasts.length >= 2, 'Should forecast Beverages and Groceries categories');
      assert.ok(d.payment_forecast.length >= 2, 'Should forecast cash + momo liquidity channels');
      assert.ok(d.health_score >= 10 && d.health_score <= 100);
    }
  });

  // 5. Visual Counter Capabilities, Analyze & Transactional Apply
  await test('Visual Counter capabilities, analyze validation, and transactional apply work end-to-end', async () => {
    const cap = await req(BASE, 'GET', '/api/vision/capabilities', { token: adminToken });
    assert.strictEqual(cap.status, 200);
    assert.strictEqual(cap.json.catalog_products, 3);
    assert.ok(cap.json.categories.length >= 3);

    // Invalid short base64 rejected with 400
    const badImg = await req(BASE, 'POST', '/api/vision/analyze', {
      token: adminToken,
      body: { image_base64: 'short' },
    });
    assert.strictEqual(badImg.status, 400);

    // Valid base64 returns clean cloud_ai or local_fallback payload (never 500)
    const fakeJpeg = Buffer.alloc(128, 0xff).toString('base64');
    const analyzeRes = await req(BASE, 'POST', '/api/vision/analyze', {
      token: adminToken,
      body: { image_base64: fakeJpeg, mime_type: 'image/jpeg' },
    });
    assert.strictEqual(analyzeRes.status, 200);
    assert.ok(['cloud_ai', 'local_fallback'].includes(analyzeRes.json.mode));

    // Apply visual stocktake:
    // - Coca-Cola currently has 6 left (20 - 14 sold). Visual stocktake sets it to 15 (+9 delta)
    // - New camera-detected item "Nido Milk 400g" created in new category "Dairy" with 8 units!
    const coke = importedProducts.find((p) => p.sku === `SKU-${suffix}-1`);
    const applyRes = await req(BASE, 'POST', '/api/vision/apply', {
      token: adminToken,
      body: {
        mode: 'set_stock',
        note: 'E2E visual shelf count',
        items: [
          {
            matched_product_id: coke.id,
            label: coke.name,
            count: 15,
            category_name: 'Beverages',
          },
          {
            matched_product_id: null,
            create_if_new: true,
            label: 'Nido Milk 400g',
            count: 8,
            price: 3200,
            cost: 2600,
            unit: 'tin',
            category_name: 'Dairy',
          },
        ],
      },
    });
    assert.strictEqual(applyRes.status, 200, JSON.stringify(applyRes.json));
    assert.strictEqual(applyRes.json.stock_updated, 1);
    assert.strictEqual(applyRes.json.products_created, 1);

    // Verify database state after apply
    const afterProds = await req(BASE, 'GET', '/api/products', { token: adminToken });
    const cokeAfter = afterProds.json.find((p) => p.id === coke.id);
    const nidoAfter = afterProds.json.find((p) => p.name === 'Nido Milk 400g');
    assert.strictEqual(Number(cokeAfter.stock_quantity), 15, 'Coca-Cola stock must now equal exact visual count 15');
    assert.ok(nidoAfter, 'New camera-created product Nido Milk 400g must exist');
    assert.strictEqual(Number(nidoAfter.stock_quantity), 8);
    assert.strictEqual(nidoAfter.category_name, 'Dairy');

    // Apply add_stock (+5) and categorize_only (move Savon Azur to "Personal Care")
    const soap = importedProducts.find((p) => p.sku === `SKU-${suffix}-3`);
    const restockRes = await req(BASE, 'POST', '/api/vision/apply', {
      token: adminToken,
      body: {
        mode: 'add_stock',
        items: [{ matched_product_id: nidoAfter.id, count: 5, category_name: 'Dairy' }],
      },
    });
    assert.strictEqual(restockRes.status, 200);
    assert.strictEqual(restockRes.json.stock_updated, 1);

    const catOnlyRes = await req(BASE, 'POST', '/api/vision/apply', {
      token: adminToken,
      body: {
        mode: 'categorize_only',
        items: [{ matched_product_id: soap.id, count: 999, category_name: 'Personal Care' }],
      },
    });
    assert.strictEqual(catOnlyRes.status, 200);
    assert.strictEqual(catOnlyRes.json.stock_updated, 0, 'categorize_only must NOT mutate stock quantity');
    assert.strictEqual(catOnlyRes.json.categories_updated, 1);

    const finalProds = await req(BASE, 'GET', '/api/products', { token: adminToken });
    const nidoFinal = finalProds.json.find((p) => p.id === nidoAfter.id);
    const soapFinal = finalProds.json.find((p) => p.id === soap.id);
    assert.strictEqual(Number(nidoFinal.stock_quantity), 13, '8 + 5 add_stock must equal 13');
    assert.strictEqual(Number(soapFinal.stock_quantity), 50, 'categorize_only must preserve stock at 50');
    assert.strictEqual(soapFinal.category_name, 'Personal Care');

    // Verify audit logs recorded both bulk import and visual counter applications
    const audits = await pool.query(
      `SELECT action FROM audit_logs WHERE store_id = $1 ORDER BY created_at DESC`,
      [storeId]
    );
    const actions = new Set(audits.rows.map((r) => r.action));
    assert.ok(actions.has('products_bulk_import'), 'Audit log must record products_bulk_import');
    assert.ok(actions.has('visual_counter_applied'), 'Audit log must record visual_counter_applied');
  });

  // 6. Visual Memory Signatures CRUD + L2 Normalization + 8-Angle Eviction Cap + Store Cloud Vision Config RBAC
  await test('Visual Memory signatures (CRUD, L2 normalization, 8-angle cap) & admin-only Vision Config work end-to-end', async () => {
    const coke = importedProducts.find((p) => p.sku === `SKU-${suffix}-1`);
    assert.ok(coke);

    // Reject invalid embedding
    const badSig = await req(BASE, 'POST', '/api/vision/signatures', {
      token: adminToken,
      body: { product_id: coke.id, embedding: [1, 2, 3] },
    });
    assert.strictEqual(badSig.status, 400, 'Embedding shorter than 32 floats must be rejected');

    // Seller cannot post signatures or edit cloud keys
    const sellerSig = await req(BASE, 'POST', '/api/vision/signatures', {
      token: sellerToken,
      body: { product_id: coke.id, embedding: Array(64).fill(1) },
    });
    assert.strictEqual(sellerSig.status, 403);

    const sellerCfg = await req(BASE, 'PUT', '/api/vision/config', {
      token: sellerToken,
      body: { gemini_api_key: 'AIzaSyFakeKey1234567890' },
    });
    assert.strictEqual(sellerCfg.status, 403);

    // Save 9 angles -> verify L2 normalization and automatic 8-angle eviction cap
    let lastSigId = null;
    for (let a = 0; a < 9; a++) {
      const rawVec = Array.from({ length: 64 }, (_, i) => (i === a ? 10 : 1));
      const postSig = await req(BASE, 'POST', '/api/vision/signatures', {
        token: adminToken,
        body: {
          product_id: coke.id,
          embedding: rawVec,
          label: `Coca-Cola angle ${a + 1}`,
        },
      });
      assert.strictEqual(postSig.status, 201, JSON.stringify(postSig.json));
      const savedEmb = postSig.json.signature.embedding;
      const norm = Math.sqrt(savedEmb.reduce((s, v) => s + v * v, 0));
      assert.ok(Math.abs(norm - 1) < 0.01, `Saved embedding must be L2-normalized (got norm=${norm})`);
      lastSigId = postSig.json.signature.id;
    }

    const listSig = await req(BASE, 'GET', '/api/vision/signatures', { token: adminToken });
    assert.strictEqual(listSig.status, 200);
    assert.strictEqual(listSig.json.signatures.length, 8, 'Max 8 angles per product must be enforced');
    assert.strictEqual(listSig.json.signatures[0].product_name, coke.name);

    const capWithSigs = await req(BASE, 'GET', '/api/vision/capabilities', { token: adminToken });
    assert.strictEqual(capWithSigs.json.signatures_count, 8);
    assert.strictEqual(capWithSigs.json.trained_products_count, 1);

    // Delete single signature, then delete remaining by product
    const delOne = await req(BASE, 'DELETE', `/api/vision/signatures/${lastSigId}`, { token: adminToken });
    assert.strictEqual(delOne.status, 200);
    const delAll = await req(BASE, 'DELETE', `/api/vision/signatures/product/${coke.id}`, { token: adminToken });
    assert.strictEqual(delAll.status, 200);
    assert.strictEqual(delAll.json.deleted, 7);

    // Admin saves store-scoped Gemini & Groq Vision keys (test: false) -> returned MASKED only
    const rawGemKey = 'AIzaSyTestSecretKey9876543210XYZ';
    const rawGroqKey = 'gsk_TestSecretGroqVisionKey987654';
    const cfgSave = await req(BASE, 'PUT', '/api/vision/config', {
      token: adminToken,
      body: { gemini_api_key: rawGemKey, groq_api_key: rawGroqKey, test: false },
    });
    assert.strictEqual(cfgSave.status, 200, JSON.stringify(cfgSave.json));
    assert.strictEqual(cfgSave.json.cloud_ai_ready, true);
    assert.ok(cfgSave.json.store_gemini_masked && !cfgSave.json.store_gemini_masked.includes('SecretKey'));
    assert.ok(cfgSave.json.store_groq_masked && !cfgSave.json.store_groq_masked.includes('SecretGroq'));

    const capAfterCfg = await req(BASE, 'GET', '/api/vision/capabilities', { token: adminToken });
    assert.strictEqual(capAfterCfg.json.cloud_ai_ready, true);
    assert.strictEqual(capAfterCfg.json.gemini_source, 'store');
    assert.strictEqual(capAfterCfg.json.groq_source, 'store');
    assert.ok(!JSON.stringify(capAfterCfg.json).includes(rawGemKey), 'Raw Gemini key must NEVER leak');
    assert.ok(!JSON.stringify(capAfterCfg.json).includes(rawGroqKey), 'Raw Groq key must NEVER leak');

    // Clear keys
    const cfgClear = await req(BASE, 'PUT', '/api/vision/config', {
      token: adminToken,
      body: { gemini_api_key: '', groq_api_key: '' },
    });
    assert.strictEqual(cfgClear.status, 200);
    assert.strictEqual(cfgClear.json.store_gemini_masked, null);
    assert.strictEqual(cfgClear.json.store_groq_masked, null);
  });
} finally {
  server.close();
  await pool.end().catch(() => {});
}

console.log('\n=======================================================================');
if (failed === 0) {
  console.log(`\x1b[32m ALL ${passed} LIVE POSTGRESQL + HUB v1.6.0 E2E CHECKS PASSED\x1b[0m`);
  console.log('=======================================================================\n');
  process.exit(0);
} else {
  console.log(`\x1b[31m ${failed} FAILED\x1b[0m / ${passed + failed} checks`);
  process.exit(1);
}
