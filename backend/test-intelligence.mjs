/**
 * Tests for the three intelligence systems:
 *   - Business intelligence / copilot   (lib/copilot.js)
 *   - Inventory & procurement           (lib/forecast.js, /api/purchasing)
 *   - Customers & retention             (lib/forecast.js, /api/customers)
 *
 * Unit sections are pure and always run. Integration sections need the Hub on
 * PORT (default 4000) and skip cleanly if it is not up, so this file is safe to
 * run on a machine with no database.
 *
 *   node test-intelligence.mjs
 */
import { createRequire } from 'module';
import assert from 'assert';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
require('dotenv').config({ path: path.join(__dirname, '.env') });
const jwt = require('jsonwebtoken');
const forecast = require('./lib/forecast.js');
const { parseQuestion } = require('./lib/copilot.js');

const API = `http://localhost:${process.env.PORT || 4000}/api`;
const SECRET = process.env.JWT_SECRET || 'change-this-secret-in-production';
const token = (over = {}) =>
  jwt.sign({ id: 1, store_id: 1, role: 'admin', name: 'Test Admin', ...over }, SECRET, { expiresIn: '10m' });

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    failures.push(name);
    console.error(`  ✗ ${name}\n      ${err.message}`);
  }
}

async function testAsync(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    failures.push(name);
    console.error(`  ✗ ${name}\n      ${err.message}`);
  }
}

const call = async (path, opts = {}) => {
  const res = await fetch(`${API}${path}`, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${opts.auth || token()}`,
      ...(opts.headers || {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {}
  return { status: res.status, body: json };
};

// ===========================================================================
console.log('\n── FORECAST ENGINE (procurement maths) ──');
// ===========================================================================

test('velocity is units over the measurement window', () => {
  assert.strictEqual(forecast.dailyVelocity(28, 14), 2);
  assert.strictEqual(forecast.dailyVelocity(0, 14), 0);
});

test('reorder point covers the lead time with a buffer', () => {
  // 2/day over a 5-day lead, ×1.5 buffer = 15.
  assert.strictEqual(forecast.reorderPoint(2, 5), 15);
});

test('reorder point is 0 for a product that never sells', () => {
  assert.strictEqual(forecast.reorderPoint(0, 5), 0);
});

test('a fast mover about to run dry is CRITICAL with a real order quantity', () => {
  const a = forecast.analyseProduct({
    id: 1, name: 'Coca-Cola 50cl', unit: 'pcs', stock_quantity: 4,
    cost: 300, units_sold_window: 98, lead_time_days: 3, // 7/day
  });
  assert.strictEqual(a.status, 'critical');
  assert.ok(Math.abs(a.days_to_stockout - 0.6) < 0.05, `days ${a.days_to_stockout}`);
  // 7/day × (14 cover + 3 lead) = 119, minus 4 on hand = 115.
  assert.strictEqual(a.suggested_quantity, 115);
  assert.strictEqual(a.estimated_cost, 34500);
});

test('a well-stocked product is healthy and suggests nothing', () => {
  const a = forecast.analyseProduct({
    id: 2, name: 'Rice 5kg', unit: 'bag', stock_quantity: 400, cost: 100, units_sold_window: 14,
  });
  assert.strictEqual(a.status, 'healthy');
});

test('stock that has not moved in the dead window is DEAD, valued at cost', () => {
  const a = forecast.analyseProduct({
    id: 3, name: 'Old Calendar', unit: 'pcs', stock_quantity: 20,
    cost: 500, units_sold_window: 0, days_since_last_sale: 90,
  });
  assert.strictEqual(a.status, 'dead');
  assert.strictEqual(a.idle_value, 10000);
});

test('a hand-typed reorder quantity overrides the forecast', () => {
  const a = forecast.analyseProduct({
    id: 4, name: 'Sugar', unit: 'kg', stock_quantity: 1,
    cost: 100, units_sold_window: 70, reorder_quantity: 12,
  });
  assert.strictEqual(a.suggested_quantity, 12, 'the shopkeeper knows something the data does not');
});

test('reorder list is ordered by urgency, out-of-stock first', () => {
  const list = forecast.reorderList([
    { id: 1, name: 'Soon', unit: 'pcs', stock_quantity: 10, cost: 10, units_sold_window: 14 },
    { id: 2, name: 'Empty', unit: 'pcs', stock_quantity: 0, cost: 10, units_sold_window: 14 },
  ]);
  assert.strictEqual(list[0].name, 'Empty');
  assert.strictEqual(list[0].status, 'out_of_stock');
});

test('reorder lines group into placeable orders per supplier', () => {
  const groups = forecast.groupBySupplier([
    { supplier_id: 7, supplier_name: 'ABC', estimated_cost: 1000, name: 'a' },
    { supplier_id: 7, supplier_name: 'ABC', estimated_cost: 500, name: 'b' },
    { supplier_id: null, supplier_name: null, estimated_cost: 200, name: 'c' },
  ]);
  const abc = groups.find((g) => g.supplier_id === 7);
  assert.strictEqual(abc.lines.length, 2);
  assert.strictEqual(abc.estimated_total, 1500);
  assert.ok(groups.some((g) => g.supplier_id === null), 'unassigned products still surface');
});

// ===========================================================================
console.log('\n── CUSTOMER SEGMENTATION & LOYALTY ──');
// ===========================================================================

test('a customer silent past the inactive window is AT RISK', () => {
  const c = forecast.segmentCustomer(
    { id: 1, total_spent: 50000, visit_count: 6, days_since_last_purchase: 45 }, 40000);
  assert.strictEqual(c.segment, 'at_risk');
  assert.strictEqual(c.is_vip, true, 'spend at/above the threshold is VIP');
});

test('silent for three windows counts as LOST, not merely at risk', () => {
  const c = forecast.segmentCustomer({ id: 2, total_spent: 100, visit_count: 2, days_since_last_purchase: 120 }, 0);
  assert.strictEqual(c.segment, 'lost');
});

test('a frequent recent buyer is LOYAL and has an average basket', () => {
  const c = forecast.segmentCustomer({ id: 3, total_spent: 10000, visit_count: 8, days_since_last_purchase: 2 }, 0);
  assert.strictEqual(c.segment, 'loyal');
  assert.strictEqual(c.average_basket, 1250);
});

test('one visit is NEW, no visits is a prospect', () => {
  assert.strictEqual(
    forecast.segmentCustomer({ total_spent: 500, visit_count: 1, days_since_last_purchase: 1 }, 0).segment, 'new');
  assert.strictEqual(
    forecast.segmentCustomer({ total_spent: 0, visit_count: 0, days_since_last_purchase: null }, 0).segment, 'prospect');
});

test('nobody is VIP until there is enough history to compare', () => {
  assert.strictEqual(forecast.vipThresholdFor([100, 200, 300]), 0, 'under 5 customers => no threshold');
  assert.ok(forecast.vipThresholdFor([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]) > 0);
});

test('loyalty points follow the store rate, and are 0 when disabled', () => {
  assert.strictEqual(forecast.pointsForSale(5000, { loyalty_enabled: true, loyalty_points_per_currency: 0.01 }), 50);
  assert.strictEqual(forecast.pointsForSale(5000, { loyalty_enabled: false, loyalty_points_per_currency: 0.01 }), 0);
  assert.strictEqual(forecast.pointsForSale(5000, null), 0);
});

// ===========================================================================
console.log('\n── COPILOT QUESTION UNDERSTANDING ──');
// ===========================================================================

const INTENT_CASES = [
  ['What sold the most today?', 'top_products', 'today'],
  ['best sellers this month', 'top_products', 'month'],
  ['What should I reorder?', 'reorder', 'today'],
  ['Which products are slow-moving?', 'slow_moving', 'today'],
  ['what is running out', 'low_stock', 'today'],
  ['Why did sales fall this week?', 'sales_drop', 'week'],
  ['Which customers have stopped buying?', 'inactive_customers', 'today'],
  ['who are my best customers', 'top_customers', 'today'],
  ['What should I do today?', 'daily_briefing', 'today'],
  ['what makes me the most money', 'margin', 'today'],
  // French — the majority language on a Cameroonian shop floor.
  ['Quels sont mes meilleurs clients ?', 'top_customers', 'today'],
  ['Combien j ai gagne ce mois ?', 'revenue', 'month'],
  ['Qu est-ce qui rapporte le plus ?', 'margin', 'today'],
  ['Pourquoi les ventes ont baisse ?', 'sales_drop', 'today'],
  ['quoi commander', 'reorder', 'today'],
];

for (const [question, intent, period] of INTENT_CASES) {
  test(`"${question}" → ${intent}/${period}`, () => {
    const r = parseQuestion(question);
    assert.strictEqual(r.intent, intent);
    assert.strictEqual(r.period.id, period);
  });
}

test('a named staff question is routed to seller performance with the name', () => {
  const r = parseQuestion('How much did Marie sell this week?');
  assert.strictEqual(r.intent, 'seller_performance');
  assert.strictEqual(r.subject, 'marie');
  assert.strictEqual(r.period.id, 'week');
});

test('short French words do not match inside longer ones', () => {
  // "an" (year) must not match inside "demain"; the period stays the default.
  assert.strictEqual(parseQuestion('quoi commander demain').period.id, 'today');
});

test('gibberish falls back to the briefing at zero confidence', () => {
  const r = parseQuestion('asdf qwerty zzz');
  assert.strictEqual(r.intent, 'daily_briefing');
  assert.strictEqual(r.confidence, 0);
});

test('an empty question does not throw', () => {
  assert.strictEqual(parseQuestion('').intent, 'daily_briefing');
  assert.strictEqual(parseQuestion(null).intent, 'daily_briefing');
});

// ===========================================================================
// Integration — needs the Hub running.
// ===========================================================================
const up = await fetch(`${API}/health`, { signal: AbortSignal.timeout(3000) })
  .then((r) => r.ok)
  .catch(() => false);

if (!up) {
  console.log('\n── INTEGRATION: skipped (Hub not reachable on ' + API + ') ──');
} else {
  // Provision real DB-backed test seller & second-store admin so live DB auth
  // verification tests true RBAC (403) and true cross-tenant isolation (404).
  const intPool = require('./db');
  const intStamp = Date.now();
  const sellerRow = await intPool.query(
    `INSERT INTO users (store_id, name, email, password_hash, role, active)
     VALUES (1, 'Int Test Seller', $1, 'test-hash', 'seller', true)
     RETURNING id`,
    [`int-seller-${intStamp}@test.local`]
  );
  const intSellerId = sellerRow.rows[0].id;
  const otherStoreRow = await intPool.query(
    `INSERT INTO stores (name, currency, setup_completed) VALUES ($1, 'XAF', true) RETURNING id`,
    [`Int Other Store ${intStamp}`]
  );
  const intOtherStoreId = otherStoreRow.rows[0].id;
  const otherAdminRow = await intPool.query(
    `INSERT INTO users (store_id, name, email, password_hash, role, active)
     VALUES ($1, 'Other Store Admin', $2, 'test-hash', 'admin', true)
     RETURNING id`,
    [intOtherStoreId, `int-other-admin-${intStamp}@test.local`]
  );
  const intOtherAdminId = otherAdminRow.rows[0].id;

  console.log('\n── INTEGRATION: AUTHORIZATION ──');

  await testAsync('a seller cannot reach the copilot', async () => {
    const r = await call('/copilot/ask', { method: 'POST', body: { question: 'revenue today' }, auth: token({ role: 'seller', id: intSellerId }) });
    assert.strictEqual(r.status, 403);
  });

  await testAsync('a seller cannot read purchasing suggestions', async () => {
    const r = await call('/purchasing/suggestions', { auth: token({ role: 'seller', id: intSellerId }) });
    assert.strictEqual(r.status, 403);
  });

  await testAsync('a seller cannot list customers', async () => {
    const r = await call('/customers', { auth: token({ role: 'seller', id: intSellerId }) });
    assert.strictEqual(r.status, 403);
  });

  await testAsync('no token is rejected everywhere', async () => {
    // Each entry uses the verb the route actually exposes — a GET against a
    // POST-only route would 404 on routing and prove nothing about auth.
    const endpoints = [
      ['POST', '/copilot/ask'],
      ['GET', '/copilot/suggestions'],
      ['GET', '/purchasing/suggestions'],
      ['GET', '/purchasing/orders'],
      ['POST', '/purchasing/suppliers'],
      ['GET', '/customers'],
      ['GET', '/customers/summary'],
      ['POST', '/customers/campaigns'],
    ];
    for (const [method, path] of endpoints) {
      const res = await fetch(`${API}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'POST' ? '{}' : undefined,
      });
      assert.strictEqual(res.status, 401, `${method} ${path} returned ${res.status}`);
    }
  });

  console.log('\n── INTEGRATION: COPILOT ──');

  await testAsync('copilot answers a revenue question with grounded figures', async () => {
    const r = await call('/copilot/ask', { method: 'POST', body: { question: 'How much did I make today?' } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.intent, 'revenue');
    assert.ok(r.body.headline?.code, 'carries a translation key, not a finished sentence');
    assert.ok(Array.isArray(r.body.stats));
  });

  await testAsync('copilot never sends a pre-translated sentence', async () => {
    const r = await call('/copilot/ask', { method: 'POST', body: { question: 'what should I reorder' } });
    assert.ok(r.body.headline.code.startsWith('copilot.'), 'i18n key');
    assert.strictEqual(typeof r.body.headline.vars, 'object');
  });

  await testAsync('an unrecognised question still returns the briefing', async () => {
    const r = await call('/copilot/ask', { method: 'POST', body: { question: 'zzz nonsense qqq' } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.intent, 'daily_briefing');
    assert.ok(Array.isArray(r.body.insights));
  });

  await testAsync('an empty question is rejected, not guessed at', async () => {
    const r = await call('/copilot/ask', { method: 'POST', body: { question: '   ' } });
    assert.strictEqual(r.status, 400);
  });

  await testAsync('a very long question is truncated rather than crashing', async () => {
    const r = await call('/copilot/ask', { method: 'POST', body: { question: 'revenue '.repeat(500) } });
    assert.strictEqual(r.status, 200);
  });

  console.log('\n── INTEGRATION: PROCUREMENT LIFECYCLE ──');

  const stamp = Date.now();
  let supplierId = null;
  let poId = null;
  let itemId = null;
  let productId = null;
  let stockBefore = 0;

  await testAsync('a supplier can be created with a lead time', async () => {
    const r = await call('/purchasing/suppliers', {
      method: 'POST',
      body: { name: `Test Supplier ${stamp}`, phone: '+237600000000', lead_time_days: 5 },
    });
    assert.strictEqual(r.status, 201);
    assert.strictEqual(Number(r.body.lead_time_days), 5);
    supplierId = r.body.id;
  });

  await testAsync('duplicate supplier names are refused', async () => {
    const r = await call('/purchasing/suppliers', { method: 'POST', body: { name: `Test Supplier ${stamp}` } });
    assert.strictEqual(r.status, 409);
  });

  await testAsync('suggestions group into orders and carry costs', async () => {
    const r = await call('/purchasing/suggestions');
    assert.strictEqual(r.status, 200);
    assert.ok(Array.isArray(r.body.groups));
    assert.ok(typeof r.body.estimated_total === 'number');
  });

  await testAsync('a purchase order does NOT move stock', async () => {
    const analysis = await call('/purchasing/analysis');
    const target = analysis.body.products.find((p) => p.stock > 0);
    assert.ok(target, 'need a product with stock');
    productId = target.product_id;
    stockBefore = target.stock;

    const r = await call('/purchasing/orders', {
      method: 'POST',
      body: { supplier_id: supplierId, note: `TEST-${stamp}`, items: [{ product_id: productId, quantity: 10, unit_cost: 100 }] },
    });
    assert.strictEqual(r.status, 201);
    poId = r.body.id;

    const after = await call('/purchasing/analysis');
    const now = after.body.products.find((p) => p.product_id === productId);
    assert.strictEqual(now.stock, stockBefore, 'ordered goods are not received goods');
  });

  await testAsync('an order with no valid lines is refused', async () => {
    const r = await call('/purchasing/orders', { method: 'POST', body: { items: [{ product_id: 999999, quantity: 5 }] } });
    assert.strictEqual(r.status, 400);
  });

  await testAsync('receiving adds stock and writes the ledger', async () => {
    const detail = await call(`/purchasing/orders/${poId}`);
    itemId = detail.body.items[0].id;
    const r = await call(`/purchasing/orders/${poId}/receive`, {
      method: 'POST', body: { lines: [{ item_id: itemId, quantity_received: 4 }] },
    });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.status, 'partial', 'four of ten is a partial delivery');

    const after = await call('/purchasing/analysis');
    const now = after.body.products.find((p) => p.product_id === productId);
    assert.strictEqual(now.stock, stockBefore + 4);
  });

  await testAsync('receiving more than ordered is clamped, never inflated', async () => {
    const r = await call(`/purchasing/orders/${poId}/receive`, {
      method: 'POST', body: { lines: [{ item_id: itemId, quantity_received: 9999 }] },
    });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.status, 'received');
    const after = await call('/purchasing/analysis');
    const now = after.body.products.find((p) => p.product_id === productId);
    assert.strictEqual(now.stock, stockBefore + 10, 'exactly what was ordered, not 9999');
  });

  await testAsync('a closed order cannot be received again', async () => {
    const r = await call(`/purchasing/orders/${poId}/receive`, {
      method: 'POST', body: { lines: [{ item_id: itemId, quantity_received: 5 }] },
    });
    assert.strictEqual(r.status, 409);
  });

  await testAsync('another store cannot see this store\'s purchase order', async () => {
    const r = await call(`/purchasing/orders/${poId}`, { auth: token({ id: intOtherAdminId, store_id: intOtherStoreId }) });
    assert.strictEqual(r.status, 404);
  });

  console.log('\n── INTEGRATION: CUSTOMERS & RETENTION ──');

  let customerId = null;

  await testAsync('a customer can be created and appears in the segment counts', async () => {
    const r = await call('/customers', {
      method: 'POST', body: { name: `Test Customer ${stamp}`, phone: `+23769${String(stamp).slice(-7)}` },
    });
    assert.strictEqual(r.status, 201);
    customerId = r.body.id;

    const list = await call('/customers');
    assert.strictEqual(list.status, 200);
    assert.ok(list.body.counts.all > 0);
  });

  await testAsync('a customer with no name and no phone is refused', async () => {
    const r = await call('/customers', { method: 'POST', body: { notes: 'nothing to identify them by' } });
    assert.strictEqual(r.status, 400);
  });

  await testAsync('the retention summary reports the segments', async () => {
    const r = await call('/customers/summary');
    assert.strictEqual(r.status, 200);
    for (const key of ['total', 'active', 'at_risk', 'lost', 'vip', 'lifetime_value']) {
      assert.ok(key in r.body, `missing ${key}`);
    }
  });

  await testAsync('points cannot be redeemed below zero', async () => {
    const r = await call(`/customers/${customerId}/loyalty`, {
      method: 'POST', body: { type: 'redeem', points: 500 },
    });
    assert.strictEqual(r.status, 400, 'a new customer has no points to spend');
  });

  await testAsync('an adjustment credits points and leaves a ledger row', async () => {
    const r = await call(`/customers/${customerId}/loyalty`, {
      method: 'POST', body: { type: 'adjustment', points: 100, note: 'test credit' },
    });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(Number(r.body.loyalty_points), 100);

    const detail = await call(`/customers/${customerId}`);
    assert.ok(detail.body.loyalty_events.length >= 1);
    assert.strictEqual(detail.body.loyalty_events[0].type, 'adjustment');
  });

  await testAsync('redeeming within balance succeeds and debits', async () => {
    const r = await call(`/customers/${customerId}/loyalty`, { method: 'POST', body: { type: 'redeem', points: 40 } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(Number(r.body.loyalty_points), 60);
  });

  await testAsync('a campaign returns WhatsApp-ready recipients', async () => {
    const r = await call('/customers/campaigns', {
      method: 'POST', body: { name: `Test campaign ${stamp}`, segment: 'all', message: 'Hello {name}, come back!' },
    });
    assert.strictEqual(r.status, 201);
    assert.ok(Array.isArray(r.body.recipients));
    const mine = r.body.recipients.find((c) => c.id === customerId);
    assert.ok(mine, 'our test customer has a phone, so should be a recipient');
    assert.ok(mine.wa_link.startsWith('https://wa.me/'), 'deep link');
    assert.ok(mine.message.includes(`Test Customer ${stamp}`), '{name} is personalised');
    assert.ok(!mine.wa_link.includes(' '), 'link is encoded');
  });

  await testAsync('a campaign with no message is refused', async () => {
    const r = await call('/customers/campaigns', { method: 'POST', body: { segment: 'all' } });
    assert.strictEqual(r.status, 400);
  });

  await testAsync('another store cannot read this customer', async () => {
    const r = await call(`/customers/${customerId}`, { auth: token({ id: intOtherAdminId, store_id: intOtherStoreId }) });
    assert.strictEqual(r.status, 404);
  });

  console.log('\n── CLEANUP ──');
  await testAsync('test rows removed', async () => {
    const c = await intPool.connect();
    try {
      await c.query('BEGIN');
      await c.query('DELETE FROM loyalty_events WHERE customer_id = $1', [customerId]);
      await c.query('DELETE FROM customers WHERE id = $1', [customerId]);
      await c.query('DELETE FROM customer_campaigns WHERE name = $1', [`Test campaign ${stamp}`]);
      await c.query('DELETE FROM stock_movements WHERE product_id = $1 AND type = $2 AND note LIKE $3',
        [productId, 'restock', 'PO %']);
      await c.query('UPDATE products SET stock_quantity = $1 WHERE id = $2', [stockBefore, productId]);
      await c.query('DELETE FROM purchase_order_items WHERE purchase_order_id = $1', [poId]);
      await c.query('DELETE FROM purchase_orders WHERE id = $1', [poId]);
      await c.query('DELETE FROM suppliers WHERE id = $1', [supplierId]);
      await c.query('DELETE FROM users WHERE id IN ($1, $2)', [intSellerId, intOtherAdminId]);
      await c.query('DELETE FROM stores WHERE id = $1', [intOtherStoreId]);
      await c.query('COMMIT');
    } catch (err) {
      await c.query('ROLLBACK');
      throw err;
    } finally {
      c.release();
      await intPool.end();
    }
  });
}

console.log(`\n${'='.repeat(56)}`);
console.log(` RESULTS: ${passed} PASSED, ${failed} FAILED`);
if (failed) console.log(` Failed: ${failures.join(', ')}`);
console.log('='.repeat(56));
process.exit(failed ? 1 : 0);
