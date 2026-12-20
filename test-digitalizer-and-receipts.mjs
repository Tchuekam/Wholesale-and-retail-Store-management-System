/**
 * MAGIDA v1.8.0 — Mobile POS Fix, Product Digitalizer, Smart Receipt Scanner & Dues Suite
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'));

const { AIFallbackPool } = require('./backend/lib/aiFallbackPool.js');
const visionRouter = require('./backend/routes/vision.js');
const duesRouter = require('./backend/routes/dues.js');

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

console.log('\n====================================================================');
console.log(' MAGIDA v1.8.0 — DIGITALIZER, SMART RECEIPT SCANNER & DUES SUITE');
console.log('====================================================================\n');

// 1. Mobile POS responsiveness fix verification
await test('Mobile POS floating cart bar uses valid CSS utilities and anchored positioning', () => {
  const css = fs.readFileSync(path.join(ROOT, 'frontend/src/index.css'), 'utf8');
  const pos = fs.readFileSync(path.join(ROOT, 'frontend/src/pages/pos/POS.tsx'), 'utf8');
  const syncInd = fs.readFileSync(path.join(ROOT, 'frontend/src/components/SyncIndicator.tsx'), 'utf8');

  assert.ok(css.includes('.glass-royal'), 'index.css must define .glass-royal');
  assert.ok(css.includes('.bottom-safe'), 'index.css must define .bottom-safe');
  assert.ok(css.includes('.ticket-edge'), 'index.css must define .ticket-edge');
  assert.ok(css.includes('.link-action'), 'index.css must define .link-action');
  assert.ok(pos.includes('className="flex flex-col md:flex-row h-full min-h-0"'), 'POS root must size to h-full min-h-0');
  assert.ok(pos.includes('md:hidden fixed bottom-safe left-3 right-3 z-30 glass-royal'), 'Floating cart bar must anchor cleanly above bottom nav using defined bottom-safe & glass-royal');
  assert.ok(!syncInd.includes('hidden xs:inline'), 'SyncIndicator should collapse label below sm to avoid mobile header squeeze');
});

// 2. Database schema verification
await test('PostgreSQL schema includes dues, due_payments, scanned_receipts, and enriched product columns', () => {
  const schema = fs.readFileSync(path.join(ROOT, 'backend/schema.sql'), 'utf8');
  for (const snippet of [
    'ADD COLUMN IF NOT EXISTS brand TEXT',
    'ADD COLUMN IF NOT EXISTS size_label TEXT',
    'ADD COLUMN IF NOT EXISTS wholesale_price NUMERIC',
    'ADD COLUMN IF NOT EXISTS units_per_pack INTEGER',
    'CREATE TABLE IF NOT EXISTS dues',
    'CREATE TABLE IF NOT EXISTS due_payments',
    'CREATE TABLE IF NOT EXISTS scanned_receipts',
    "CHECK (due_type IN ('payable', 'receivable'))",
    "CHECK (document_type IN ('supplier_purchase', 'operational_expense', 'mixed', 'customer_credit'))",
  ]) {
    assert.ok(schema.includes(snippet), `Missing schema snippet: ${snippet}`);
  }
});

// 3. AI Fallback Pool — Product Digitalizer & Receipt Scanner graceful degradation + mocked Gemini JSON parsing
await test('AIFallbackPool aiDigitizeProductImage & aiScanReceiptImage parse multimodal responses and degrade cleanly', async () => {
  const poolNoKeys = new AIFallbackPool();
  poolNoKeys.geminiState = [];
  poolNoKeys.groqState = [];

  const emptyDig = await poolNoKeys.aiDigitizeProductImage({ imageBase64: 'AAAA', catalog: [], categories: [] });
  const emptyRec = await poolNoKeys.aiScanReceiptImage({ imageBase64: 'AAAA', catalog: [], categories: [], suppliers: [], customers: [] });
  assert.strictEqual(emptyDig, null);
  assert.strictEqual(emptyRec, null);

  // Mock Gemini response for Product Digitalizer
  const poolMock = new AIFallbackPool();
  poolMock.geminiState = [{ key: 'TEST_KEY', provider: 'gemini', index: 1, masked: 'TEST...KEY', failures: 0, cooldownUntil: 0, lastUsed: 0 }];
  poolMock.groqState = [];

  poolMock._callGeminiVision = async () =>
    JSON.stringify({
      name: 'Mayonnaise Délice 500g',
      brand: 'Délice',
      size_label: '500g',
      unit: 'jar',
      packaging_type: 'retail_unit',
      units_per_pack: 1,
      category_name: 'Mayonnaise',
      barcode: '6194001234567',
      sku_suggestion: 'DEL-MAY-500G',
      visible_price_tag: 1200,
      detected_count: 3,
      confidence: 0.95,
      bbox: { x: 0.2, y: 0.1, w: 0.6, h: 0.8 },
    });

  const dig = await poolMock.aiDigitizeProductImage({
    imageBase64: 'AAAA',
    catalog: [],
    categories: ['Mayonnaise'],
    language: 'fr',
  });
  assert.ok(dig && dig.product, 'Expected parsed digitized product');
  assert.strictEqual(dig.product.name, 'Mayonnaise Délice 500g');
  assert.strictEqual(dig.product.visible_price_tag, 1200);
  assert.strictEqual(dig.product.detected_count, 3);

  // Mock Gemini response for Smart Receipt Scanner (mixed stock + transport expense + partial supplier due)
  poolMock._callGeminiVision = async () =>
    JSON.stringify({
      document_type: 'mixed',
      confidence: 0.93,
      summary: 'Achat grossiste avec frais de transport et solde à crédit',
      vendor_name: 'Ets Kamga Distribution',
      receipt_number: 'FAC-2026-099',
      receipt_date: '2026-12-20',
      total_amount: 52500,
      amount_paid: 35000,
      balance_due: 17500,
      payment_status: 'partial',
      payment_method: 'cash',
      lines: [
        { route_to: 'stock', product_name: 'Mayonnaise Délice 500g', category_name: 'Mayonnaise', quantity: 50, unit: 'jar', unit_cost: 1000, line_total: 50000, suggested_retail_price: 1200 },
        { route_to: 'expense', product_name: 'Transport livraison', category_name: 'Transport', quantity: 1, unit: 'pcs', unit_cost: 2500, line_total: 2500 },
      ],
    });

  const rec = await poolMock.aiScanReceiptImage({
    imageBase64: 'AAAA',
    catalog: [],
    categories: ['Mayonnaise'],
    suppliers: [],
    customers: [],
    language: 'fr',
  });
  assert.ok(rec && rec.receipt, 'Expected parsed receipt');
  assert.strictEqual(rec.receipt.document_type, 'mixed');
  assert.strictEqual(rec.receipt.balance_due, 17500);
  assert.strictEqual(rec.receipt.lines.length, 2);
  assert.strictEqual(rec.receipt.lines[0].route_to, 'stock');
  assert.strictEqual(rec.receipt.lines[1].route_to, 'expense');
});

// 4. Express Router route registration & server mount verification
await test('Vision and Dues Express routers expose all new endpoints and server.js mounts /api/dues', () => {
  const visionPaths = visionRouter.stack
    .filter((l) => l.route)
    .map((l) => `${Object.keys(l.route.methods).join(',').toUpperCase()} ${l.route.path}`);
  const duesPaths = duesRouter.stack
    .filter((l) => l.route)
    .map((l) => `${Object.keys(l.route.methods).join(',').toUpperCase()} ${l.route.path}`);

  for (const r of ['POST /digitize', 'POST /digitize/commit', 'POST /receipt/scan', 'POST /receipt/commit', 'GET /receipts']) {
    assert.ok(visionPaths.includes(r), `Missing vision route ${r}`);
  }
  for (const r of ['GET /', 'POST /', 'GET /:id', 'POST /:id/payments', 'DELETE /:id']) {
    assert.ok(duesPaths.includes(r), `Missing dues route ${r}`);
  }

  const serverSrc = fs.readFileSync(path.join(ROOT, 'backend/server.js'), 'utf8');
  assert.ok(serverSrc.includes("app.use('/api/dues', duesRoutes)"), 'server.js must mount /api/dues');

  const reportsSrc = fs.readFileSync(path.join(ROOT, 'backend/routes/reports.js'), 'utf8');
  assert.ok(reportsSrc.includes('dues_summary'), 'reports.js dashboard must return dues_summary');
});

// 5. Frontend integration & wiring verification
await test('Frontend wires ProductDigitalizer, ReceiptScanner, and Dues across POS, VisualCounter, Products, Purchasing & Dashboard', () => {
  const appSrc = fs.readFileSync(path.join(ROOT, 'frontend/src/App.tsx'), 'utf8');
  const navSrc = fs.readFileSync(path.join(ROOT, 'frontend/src/pages/admin/AdminLayout.tsx'), 'utf8');
  const vcSrc = fs.readFileSync(path.join(ROOT, 'frontend/src/pages/admin/VisualCounter.tsx'), 'utf8');
  const posSrc = fs.readFileSync(path.join(ROOT, 'frontend/src/pages/pos/POS.tsx'), 'utf8');
  const prodSrc = fs.readFileSync(path.join(ROOT, 'frontend/src/pages/admin/Products.tsx'), 'utf8');
  const purchSrc = fs.readFileSync(path.join(ROOT, 'frontend/src/pages/admin/Purchasing.tsx'), 'utf8');
  const dashSrc = fs.readFileSync(path.join(ROOT, 'frontend/src/pages/admin/Dashboard.tsx'), 'utf8');

  assert.ok(appSrc.includes('path="dues"'), 'App.tsx must route /admin/dues');
  assert.ok(navSrc.includes("to: '/admin/dues'"), 'AdminLayout.tsx must link /admin/dues');
  assert.ok(vcSrc.includes('<ProductDigitalizer') && vcSrc.includes('<ReceiptScanner'), 'VisualCounter must embed Digitalizer & ReceiptScanner');
  assert.ok(posSrc.includes('<ProductDigitalizer') && posSrc.includes('fromPos'), 'POS must expose quick ProductDigitalizer with fromPos');
  assert.ok(prodSrc.includes('<ProductDigitalizer'), 'Products page must expose ProductDigitalizer');
  assert.ok(purchSrc.includes('<ReceiptScanner'), 'Purchasing page must expose ReceiptScanner');
  assert.ok(dashSrc.includes('/admin/dues') && dashSrc.includes('/admin/vision?mode=digitize') && dashSrc.includes('/admin/vision?mode=receipt'), 'Dashboard must link quick vision & dues actions');
});

console.log('\n====================================================================');
if (failed === 0) {
  console.log(` ALL ${passed} DIGITALIZER, RECEIPT & DUES CHECKS PASSED (100%)`);
  console.log('====================================================================\n');
  process.exit(0);
} else {
  console.log(` FAILED: ${failed} of ${passed + failed} checks failed`);
  console.log('====================================================================\n');
  process.exit(1);
}
