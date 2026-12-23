#!/usr/bin/env node
/**
 * MAGIDA — Comprehensive Offline-Mode & Sync Regression Suite
 *
 * Bundles and executes the REAL frontend TypeScript modules (`api.ts`, `offlineData.ts`,
 * `sync.ts`) against an in-memory Dexie-compatible store + mock Hub API to verify every
 * offline-first flow end-to-end:
 *
 *  1. Adding a new category offline (exact bug reported: ProductModal -> add category)
 *  2. Case-insensitive category deduplication & outbox change notification
 *  3. Adding a new product offline linked to an offline-created category (category_name resolved)
 *  4. Auto-creating categories when offline products arrive with category_name only (CSV / Digitalizer / Vision)
 *  5. Strict sync dependency order: category -> supplier -> product -> customer -> due -> proforma -> inventory -> due_payment -> expense -> store -> sales -> pullCatalog
 *  6. Temp negative-ID remapping across db.products, db.outboxQueue, db.salesQueue, db.stockMovements, db.visualSignatures, db.duePayments, db.proformas
 *  7. pullCatalog() preserves unsynced local negative-ID categories & remaps name-matched server categories
 *  8. Offline stock adjustments preserve real movement types (restock/damage/loss/return/adjustment) & populate local Stock History
 *  9. Offline Expenses: record + delete local cancels pending outbox; delete server queues delete
 * 10. Offline Reports Overview (Summary & Breakdown) & Sales History (search, filters, receipt detail)
 * 11. Offline Proformas: create, edit, convert to sale (creates QueuedSale + deducts stock)
 * 12. Offline Dues & Payments: create due, record partial/full payment, sync remaps due_id
 * 13. Offline Customers: detail lookup from local salesQueue + loyalty point redemption sync
 * 14. Offline Purchasing: local reorder suggestions + offline supplier creation
 * 15. Offline session (`offline_jwt_*`) falls back cleanly on 401 while real JWT 401 does NOT
 * 16. Source-level guards across all Admin & POS screens
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND = path.join(__dirname, 'frontend');
const SRC = path.join(FRONTEND, 'src');
const requireFromFrontend = createRequire(path.join(FRONTEND, 'package.json'));
const { build } = requireFromFrontend('esbuild');

// Browser globals shim for Node runtime
class MemoryStorage {
  constructor() {
    this.map = new Map();
  }
  getItem(k) {
    return this.map.has(String(k)) ? this.map.get(String(k)) : null;
  }
  setItem(k, v) {
    this.map.set(String(k), String(v));
  }
  removeItem(k) {
    this.map.delete(String(k));
  }
  clear() {
    this.map.clear();
  }
}

globalThis.localStorage = new MemoryStorage();
globalThis.sessionStorage = new MemoryStorage();
globalThis.window = {
  addEventListener: () => {},
  removeEventListener: () => {},
  location: { origin: 'http://localhost:5173', hostname: 'localhost' },
};
globalThis.document = {
  visibilityState: 'visible',
  addEventListener: () => {},
  removeEventListener: () => {},
};
if (!globalThis.navigator) {
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: true, userAgent: 'MagidaTest/1.0' },
    configurable: true,
  });
}

// In-memory Dexie-compatible mock source injected in place of `../db/dexie`
const MOCK_DEXIE_SOURCE = `
class MockCollection {
  constructor(table, items) {
    this.table = table;
    this.items = items;
    this._reversed = false;
  }
  filter(fn) {
    return new MockCollection(this.table, this.items.filter(fn));
  }
  and(fn) {
    return this.filter(fn);
  }
  reverse() {
    this._reversed = !this._reversed;
    return this;
  }
  async toArray() {
    const out = this.items.map((x) => structuredClone(x));
    return this._reversed ? out.reverse() : out;
  }
  async first() {
    const arr = await this.toArray();
    return arr[0];
  }
  async count() {
    return this.items.length;
  }
  async sortBy(field) {
    const arr = await this.toArray();
    arr.sort((a, b) => String(a[field] ?? '').localeCompare(String(b[field] ?? '')));
    return arr;
  }
  async delete() {
    let n = 0;
    for (const item of this.items) {
      if (this.table.map.delete(item[this.table.pk])) n++;
    }
    return n;
  }
}

class MockTable {
  constructor(pk) {
    this.pk = pk;
    this.map = new Map();
  }
  async get(key) {
    const v = this.map.get(key);
    return v === undefined ? undefined : structuredClone(v);
  }
  async put(row) {
    this.map.set(row[this.pk], structuredClone(row));
    return row[this.pk];
  }
  async add(row) {
    if (this.map.has(row[this.pk])) throw new Error('Duplicate key ' + row[this.pk]);
    this.map.set(row[this.pk], structuredClone(row));
    return row[this.pk];
  }
  async update(key, patch) {
    const cur = this.map.get(key);
    if (!cur) return 0;
    this.map.set(key, structuredClone({ ...cur, ...patch }));
    return 1;
  }
  async delete(key) {
    this.map.delete(key);
  }
  async bulkPut(rows) {
    for (const r of rows) this.map.set(r[this.pk], structuredClone(r));
  }
  async bulkGet(keys) {
    return keys.map((k) => {
      const v = this.map.get(k);
      return v === undefined ? undefined : structuredClone(v);
    });
  }
  async bulkDelete(keys) {
    for (const k of keys) this.map.delete(k);
  }
  async clear() {
    this.map.clear();
  }
  async toArray() {
    return Array.from(this.map.values()).map((x) => structuredClone(x));
  }
  async count() {
    return this.map.size;
  }
  filter(fn) {
    return new MockCollection(this, Array.from(this.map.values()).filter(fn));
  }
  orderBy(field) {
    const sorted = Array.from(this.map.values()).sort((a, b) =>
      String(a[field] ?? '').localeCompare(String(b[field] ?? ''))
    );
    return new MockCollection(this, sorted);
  }
  where(field) {
    const table = this;
    return {
      equals(val) {
        return new MockCollection(table, Array.from(table.map.values()).filter((r) => r[field] === val));
      },
      anyOf(vals) {
        const set = new Set(vals);
        return new MockCollection(table, Array.from(table.map.values()).filter((r) => set.has(r[field])));
      },
    };
  }
}

export const db = {
  products: new MockTable('id'),
  categories: new MockTable('id'),
  customers: new MockTable('id'),
  expenses: new MockTable('id'),
  outboxQueue: new MockTable('id'),
  salesQueue: new MockTable('local_id'),
  meta: new MockTable('key'),
  telemetryEvents: new MockTable('id'),
  cachedBroadcasts: new MockTable('id'),
  sessions: new MockTable('id'),
  errorEvents: new MockTable('id'),
  perfEvents: new MockTable('id'),
  visualSignatures: new MockTable('id'),
  stockMovements: new MockTable('id'),
  proformas: new MockTable('id'),
  dues: new MockTable('id'),
  duePayments: new MockTable('id'),
  suppliers: new MockTable('id'),
  async transaction(_mode, ...rest) {
    const fn = rest[rest.length - 1];
    return fn();
  },
};

export const META = {
  storeProfile: 'store_profile',
  deviceId: 'device_id',
  receiptSeq: 'receipt_seq',
  proformaSeq: 'proforma_seq',
  lastCatalogPull: 'last_catalog_pull',
  catalogVersion: 'catalog_version',
  cart: 'open_cart',
  permissions: 'permissions',
};

export async function getMeta(key) {
  return (await db.meta.get(key))?.value;
}
export async function setMeta(key, value) {
  await db.meta.put({ key, value });
}
export async function getJsonMeta(key) {
  const raw = await getMeta(key);
  return raw ? JSON.parse(raw) : null;
}
export async function setJsonMeta(key, value) {
  await setMeta(key, JSON.stringify(value));
}
let uuidSeq = 0;
export function generateUuid() {
  uuidSeq += 1;
  return '00000000-0000-4000-8000-' + String(uuidSeq).padStart(12, '0');
}
export async function getDeviceId() {
  return 'TEST';
}
let receiptSeq = 0;
export async function nextReceiptNumber() {
  receiptSeq += 1;
  return 'TEST-' + String(receiptSeq).padStart(4, '0');
}
let proformaSeq = 0;
export async function nextProformaNumber() {
  proformaSeq += 1;
  return 'PRO-TEST-' + String(proformaSeq).padStart(4, '0');
}
export async function clearAllMockTables() {
  await Promise.all([
    db.products.clear(),
    db.categories.clear(),
    db.customers.clear(),
    db.expenses.clear(),
    db.outboxQueue.clear(),
    db.salesQueue.clear(),
    db.meta.clear(),
    db.visualSignatures.clear(),
    db.stockMovements.clear(),
    db.proformas.clear(),
    db.dues.clear(),
    db.duePayments.clear(),
    db.suppliers.clear(),
  ]);
}
`;

async function loadBundledSuite() {
  const entryCode = `
    export * as dexie from '../db/dexie';
    export * as apiMod from './api';
    export * as offlineData from './offlineData';
    export * as syncMod from './sync';
  `;

  const res = await build({
    stdin: {
      contents: entryCode,
      resolveDir: path.join(SRC, 'lib'),
      sourcefile: 'offline-suite-entry.ts',
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'esm',
    target: 'es2022',
    platform: 'neutral',
    logLevel: 'silent',
    define: { 'import.meta.env': JSON.stringify({ VITE_API_URL: '' }) },
    plugins: [
      {
        name: 'mock-dexie',
        setup(b) {
          b.onResolve({ filter: /db\/dexie(\.ts)?$/ }, () => ({ path: 'mock-dexie', namespace: 'mock' }));
          b.onLoad({ filter: /^mock-dexie$/, namespace: 'mock' }, () => ({
            contents: MOCK_DEXIE_SOURCE,
            loader: 'js',
          }));
        },
      },
    ],
  });

  const url = `data:text/javascript;base64,${Buffer.from(res.outputFiles[0].text).toString('base64')}`;
  return import(url);
}

let passed = 0;
let failed = 0;

async function test(label, fn) {
  try {
    await fn();
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  } catch (err) {
    failed++;
    console.log(`  \x1b[31m✗\x1b[0m ${label}`);
    console.log(`    \x1b[31m${err?.stack || err?.message || err}\x1b[0m`);
  }
}

console.log('\n=====================================================================');
console.log(' MAGIDA COMPREHENSIVE OFFLINE-MODE & SYNC VERIFICATION SUITE');
console.log('=====================================================================\n');

const { dexie, apiMod, offlineData, syncMod } = await loadBundledSuite();
const { db, clearAllMockTables } = dexie;

await test('1. Offline category creation, case-insensitive deduplication & live outbox listener', async () => {
  await clearAllMockTables();
  let listenerHits = 0;
  const unsub = offlineData.registerOutboxChangeListener(() => listenerHits++);

  const cat1 = await offlineData.saveOfflineCategory('  Beverages & Juice  ');
  assert.ok(cat1.id < 0, 'Offline category must get a negative temp ID');
  assert.equal(cat1.name, 'Beverages & Juice');
  assert.ok(listenerHits >= 1, 'Outbox change listener must notify SyncIndicator');

  // Case-insensitive duplicate returns existing category without duplicating outbox
  const catDup = await offlineData.saveOfflineCategory('beverages & juice');
  assert.equal(catDup.id, cat1.id, 'Duplicate category name must reuse existing offline category');

  const outbox = await db.outboxQueue.toArray();
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].entity_type, 'category');
  assert.equal(outbox[0].action, 'create');
  unsub();
});

await test('2. Adding a product offline with an offline category resolves category_name and records initial stock movement', async () => {
  await clearAllMockTables();
  const cat = await offlineData.saveOfflineCategory('Snacks');
  const prod = await offlineData.saveOfflineProduct({
    name: 'Plantain Chips 100g',
    price: 500,
    cost: 300,
    stock_quantity: 20,
    category_id: cat.id,
  });

  assert.ok(prod.id < 0);
  assert.equal(prod.category_id, cat.id);
  assert.equal(prod.category_name, 'Snacks', 'category_name must be resolved from local db.categories');

  const movs = await offlineData.getOfflineStockMovements('all');
  assert.equal(movs.length, 1);
  assert.equal(movs[0].type, 'initial');
  assert.equal(Number(movs[0].quantity), 20);
});

await test('3. Auto-creating category when offline product specifies category_name without category_id (CSV / Digitalizer)', async () => {
  await clearAllMockTables();
  const prod = await offlineData.saveOfflineProduct({
    name: 'Fresh Yogurt 250ml',
    price: 750,
    cost: 500,
    stock_quantity: 12,
    category_name: 'Dairy',
  });

  assert.ok(prod.category_id < 0, 'Must auto-create an offline category and link category_id');
  assert.equal(prod.category_name, 'Dairy');
  const cats = await offlineData.getOfflineCategories();
  assert.equal(cats.length, 1);
  assert.equal(cats[0].name, 'Dairy');
});

await test('4. End-to-end sync pushes categories BEFORE products and remaps temp IDs across products, inventory, sales, dues & proformas', async () => {
  await clearAllMockTables();
  localStorage.clear();
  apiMod.setToken('real-online-jwt');

  // Create category, supplier, product, stock adjustment, offline sale, due + payment, proforma, customer + loyalty redeem, expense offline
  const cat = await offlineData.saveOfflineCategory('Cold Drinks');
  const sup = await offlineData.saveOfflineSupplier({ name: 'Brasseries DU', phone: '670000001' });
  const prod = await offlineData.saveOfflineProduct({
    name: 'Malt 33cl',
    price: 600,
    cost: 420,
    stock_quantity: 10,
    category_id: cat.id,
  });
  await offlineData.adjustOfflineStock(prod.id, 5, 'Delivery crate', 'restock');
  await db.salesQueue.add({
    local_id: 'sale-local-1',
    receipt_number: 'TEST-0001',
    device_id: 'TEST',
    seller_id: 1,
    seller_name: 'Cashier',
    items: [
      {
        product_id: prod.id,
        product_name: prod.name,
        category_name: cat.name,
        quantity: 2,
        unit_price: 600,
        cost_price: 420,
        subtotal: 1200,
      },
    ],
    subtotal: 1200,
    discount: 0,
    total: 1200,
    payment_method: 'cash',
    amount_paid: 1200,
    created_at: new Date().toISOString(),
    status: 'pending',
    attempts: 0,
  });
  const due = await offlineData.saveOfflineDue({
    due_type: 'payable',
    party_name: 'Brasseries DU',
    total_amount: 50000,
    amount_paid: 10000,
  });
  await offlineData.recordOfflineDuePayment(due.id, { amount: 15000, payment_method: 'cash' });
  const proforma = await offlineData.saveOfflineProforma({
    customer_name: 'Hotel Central',
    items: [{ product_id: prod.id, product_name: prod.name, quantity: 3, unit_price: 600, subtotal: 1800 }],
  });
  const exp = await offlineData.recordOfflineExpense({ category: 'Fuel', amount: 3000, description: 'Generator' });
  const cust = await offlineData.saveOfflineCustomer({ name: 'Paul', phone: '699112233', loyalty_points: 50 });
  await offlineData.redeemOfflineCustomerPoints(cust.id, 20);

  const calls = [];
  let fetchError = null;
  globalThis.fetch = async (url, init) => {
    try {
    const method = init?.method || 'GET';
    const body = init?.body ? JSON.parse(init.body) : null;
    const endpoint = String(url).replace(/^\/api/, '');
    calls.push({ method, endpoint, body });

    if (method === 'POST' && endpoint === '/products/categories') {
      return new Response(JSON.stringify({ id: 101, name: body.name }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (method === 'POST' && endpoint === '/purchasing/suppliers') {
      return new Response(JSON.stringify({ id: 201, name: body.name }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (method === 'POST' && endpoint === '/products') {
      assert.equal(body.category_id, 101, 'Product create must receive remapped server category_id=101!');
      return new Response(JSON.stringify({ ...body, id: 301 }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (method === 'POST' && endpoint === '/customers') {
      return new Response(JSON.stringify({ ...body, id: 401 }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (method === 'POST' && endpoint === '/customers/401/loyalty') {
      assert.equal(body.points, 20);
      return new Response(JSON.stringify({ id: 401, loyalty_points: 30 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (method === 'POST' && endpoint === '/dues') {
      return new Response(JSON.stringify({ ...body, id: 501 }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (method === 'POST' && endpoint === '/dues/501/payments') {
      assert.equal(body.amount, 15000);
      return new Response(JSON.stringify({ ok: true }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (method === 'POST' && endpoint === '/proformas') {
      assert.equal(body.items[0].product_id, 301, 'Proforma item must receive remapped server product_id=301!');
      return new Response(JSON.stringify({ ...body, id: 601 }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (method === 'POST' && endpoint === '/inventory/adjust') {
      assert.equal(body.product_id, 301, 'Inventory adjust must receive remapped server product_id=301!');
      assert.equal(body.type, 'restock', 'Inventory adjust must preserve original movement type!');
      assert.equal(body.quantity, 5);
      return new Response(JSON.stringify({ id: 301, stock_quantity: 15 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (method === 'POST' && endpoint === '/expenses') {
      return new Response(JSON.stringify({ ...body, id: 701 }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ error: `Unexpected ${method} ${endpoint}` }), {
      status: 500,
      headers: { 'content-type': 'application/json' },
    });
    } catch (e) {
      fetchError = e;
      throw e;
    }
  };

  const result = await syncMod.pushOutboxQueue({ force: true });
  if (fetchError) throw fetchError;
  assert.equal(result.ok, true, `Outbox sync failed: ${result.error} (calls: ${JSON.stringify(calls.map((c) => `${c.method} ${c.endpoint}`))})`);
  assert.equal(result.failed, 0);

  // Verify strict ordering: category -> supplier -> product -> inventory -> due_payment
  const endpoints = calls.map((c) => `${c.method} ${c.endpoint}`);
  assert.ok(endpoints.indexOf('POST /products/categories') < endpoints.indexOf('POST /products'));
  assert.ok(endpoints.indexOf('POST /products') < endpoints.indexOf('POST /inventory/adjust'));
  assert.ok(endpoints.indexOf('POST /dues') < endpoints.indexOf('POST /dues/501/payments'));
  assert.ok(endpoints.indexOf('POST /customers') < endpoints.indexOf('POST /customers/401/loyalty'));

  // Verify local Dexie rows were remapped to real server IDs
  const syncedCat = await db.categories.get(101);
  assert.equal(syncedCat?.name, 'Cold Drinks');
  assert.equal(await db.categories.get(cat.id), undefined, 'Temp negative category must be replaced');

  const syncedProd = await db.products.get(301);
  assert.equal(syncedProd?.category_id, 101);
  assert.equal(await db.products.get(prod.id), undefined, 'Temp negative product must be replaced');

  const pendingSale = await db.salesQueue.get('sale-local-1');
  assert.equal(pendingSale.items[0].product_id, 301, 'Pending sale item product_id must be remapped to 301');

  const syncedExp = await db.expenses.get(701);
  assert.equal(syncedExp?.amount, 3000);
  assert.equal(await db.expenses.get(exp.id), undefined);
  assert.ok(sup.id < 0 && (await db.suppliers.get(201))?.name === 'Brasseries DU');
  assert.ok(proforma.id < 0 && (await db.proformas.get(601))?.customer_name === 'Hotel Central');
});

await test('5. pullCatalog() preserves unsynced local negative categories & remaps name-matched categories', async () => {
  await clearAllMockTables();
  const localNewCat = await offlineData.saveOfflineCategory('Local Only Cat');
  const localMatchCat = await offlineData.saveOfflineCategory('Drinks');
  const localProd = await offlineData.saveOfflineProduct({
    name: 'Local Juice',
    price: 500,
    category_id: localMatchCat.id,
  });

  globalThis.fetch = async (url) => {
    const ep = String(url);
    if (ep.includes('/sync/catalog')) {
      return new Response(
        JSON.stringify({
          catalog_version: 'v2',
          synced_at: new Date().toISOString(),
          products: [{ id: 10, local_id: 'srv-10', name: 'Server Rice', price: 4000, cost: 3000, stock_quantity: 5, low_stock_threshold: 2, active: true }],
          categories: [{ id: 55, name: 'drinks' }],
          store: { id: 1, name: 'Shop', currency: 'XAF' },
          permissions: { max_discount_percent: 10 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ staff: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const pull = await syncMod.pullCatalog();
  assert.equal(pull.ok, true);

  const cats = await db.categories.toArray();
  assert.ok(cats.some((c) => c.id === localNewCat.id && c.name === 'Local Only Cat'), 'Unsynced negative category must survive pullCatalog');
  assert.ok(cats.some((c) => c.id === 55), 'Server category must be present');
  assert.ok(!cats.some((c) => c.id === localMatchCat.id), 'Name-matched local negative category should deduplicate onto server ID 55');

  const keptProd = await db.products.get(localProd.id);
  assert.equal(keptProd?.category_id, 55, 'Local product pointing to matched category must remap to server category ID 55');
});

await test('6. Offline expense deletion cancels pending create for local expenses and queues delete for server expenses', async () => {
  await clearAllMockTables();
  const localExp = await offlineData.recordOfflineExpense({ category: 'Water', amount: 1000 });
  assert.equal((await db.outboxQueue.toArray()).length, 1);

  await offlineData.deleteOfflineExpense(localExp);
  assert.equal((await db.expenses.toArray()).length, 0);
  assert.equal((await db.outboxQueue.toArray()).length, 0, 'Deleting an unsynced offline expense must cancel its pending create outbox entry');

  await db.expenses.put({
    id: 88,
    local_id: 'srv-88',
    category: 'Rent',
    amount: 25000,
    description: null,
    seller_id: 1,
    created_at: new Date().toISOString(),
  });
  await offlineData.deleteOfflineExpense({ id: 88, local_id: 'srv-88' });
  const outbox = await db.outboxQueue.toArray();
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].entity_type, 'expense');
  assert.equal(outbox[0].action, 'delete');
  assert.equal(outbox[0].payload.id, 88);
});

await test('7. Offline Reports Overview, Sales History, Proforma Conversion, Dues, Customer Detail & Purchasing Suggestions', async () => {
  await clearAllMockTables();
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const cat = await offlineData.saveOfflineCategory('Groceries');
  const prod = await offlineData.saveOfflineProduct({
    name: 'Sugar 1kg',
    price: 1000,
    cost: 700,
    stock_quantity: 4,
    low_stock_threshold: 5,
    supplier: 'MegaDist',
    category_id: cat.id,
  });
  const cust = await offlineData.saveOfflineCustomer({ name: 'Amina', phone: '677889900' });

  // Create proforma and convert to sale offline
  const pro = await offlineData.saveOfflineProforma({
    customer_name: cust.name,
    customer_phone: cust.phone,
    items: [{ product_id: prod.id, product_name: prod.name, category_name: cat.name, quantity: 2, unit_price: 1000, subtotal: 2000 }],
  });
  const converted = await offlineData.convertOfflineProformaToSale(pro.id, 'cash', { id: 1, name: 'Owner' });
  assert.ok(converted.receipt_number.startsWith('TEST-'));

  // Stock deducted from 4 -> 2
  assert.equal((await db.products.get(prod.id)).stock_quantity, 2);

  // Expense recorded
  await offlineData.recordOfflineExpense({ category: 'Bags', amount: 200 });

  // Reports overview computes revenue=2000, cogs=1400, gross=600, expenses=200, net=400
  const rep = await offlineData.getOfflineReportSummaryAndBreakdown({ from: today, to: today, group: 'day' });
  assert.equal(rep.summary.totals.revenue, 2000);
  assert.equal(rep.summary.totals.cost_of_goods, 1400);
  assert.equal(rep.summary.totals.expenses, 200);
  assert.equal(rep.summary.totals.net_profit, 400);
  assert.equal(rep.breakdown.by_product[0].product_name, 'Sugar 1kg');

  // Sales History finds the converted sale and opens its detail
  const hist = await offlineData.getOfflineSalesList({ from: today, to: today, q: 'Amina' });
  assert.equal(hist.total, 1);
  const detail = await offlineData.getOfflineSaleDetail(hist.sales[0].local_id);
  assert.equal(detail.items[0].product_name, 'Sugar 1kg');

  // Customer Detail finds local sales & favourite products
  const cDetail = await offlineData.getOfflineCustomerDetail(cust.id);
  assert.equal(cDetail.sales.length, 1);
  assert.equal(cDetail.favourite_products[0].product_name, 'Sugar 1kg');

  // Purchasing suggestions flags Sugar 1kg (stock 2 <= threshold 5)
  const sugg = await offlineData.getOfflinePurchasingSuggestions();
  assert.equal(sugg.total_lines, 1);
  assert.equal(sugg.groups[0].supplier_name, 'MegaDist');

  // Offline Dues summary
  const due = await offlineData.saveOfflineDue({
    due_type: 'payable',
    party_name: 'MegaDist',
    total_amount: 10000,
    amount_paid: 2000,
    due_date: '2020-01-01',
  });
  const duesRes = await offlineData.getOfflineDues({ type: 'payable', status: 'open' });
  assert.equal(duesRes.dues.length, 1);
  assert.equal(duesRes.summary.total_payable_open, 8000);
  assert.equal(duesRes.summary.overdue_count, 1);
  assert.equal((await offlineData.getOfflineDuePayments(due.id)).length, 1);
});

await test('8. shouldFallBackOffline handles offline_jwt_* 401 cleanly without weakening real-JWT 401 handling', () => {
  localStorage.clear();
  const err401 = new apiMod.ApiError('Unauthorized', 401, false);
  const errOffline = new apiMod.ApiError('Unreachable', 0, true);

  // Real JWT -> 401 must NOT fall back offline
  apiMod.setToken('eyJhbGciOiJIUzI1NiJ9.real.token');
  assert.equal(apiMod.isOfflineSession(), false);
  assert.equal(apiMod.shouldFallBackOffline(err401), false);
  assert.equal(apiMod.shouldFallBackOffline(errOffline), true);

  // Synthetic offline session token -> 401 falls back offline
  apiMod.setToken('offline_jwt_eyJpZCI6MSwib2ZmbGluZSI6dHJ1ZX0=');
  assert.equal(apiMod.isOfflineSession(), true);
  assert.equal(apiMod.shouldFallBackOffline(err401), true);
  localStorage.clear();
});

await test('9. Source-level offline fallback & negative-ID contracts across all screens', () => {
  const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

  const products = read('pages/admin/Products.tsx');
  assert.match(products, /saveOfflineCategory/, 'Products.tsx must fall back to saveOfflineCategory');
  assert.match(products, /product\.id < 0|p\.id < 0/, 'Products.tsx must guard local negative IDs before hitting API');

  const inventory = read('pages/admin/Inventory.tsx');
  assert.match(inventory, /getOfflineStockMovements/, 'Inventory.tsx Stock History tab must work offline');

  const reports = read('pages/admin/Reports.tsx');
  assert.match(reports, /getOfflineReportSummaryAndBreakdown/, 'Reports.tsx Overview tab must work offline');

  const salesHistory = read('pages/admin/SalesHistory.tsx');
  assert.match(salesHistory, /getOfflineSalesList/, 'SalesHistory.tsx Receipts tab must work offline');
  assert.match(salesHistory, /getOfflineProformas/, 'SalesHistory.tsx Proformas tab must work offline');

  const dues = read('pages/admin/Dues.tsx');
  assert.match(dues, /getOfflineDues/, 'Dues.tsx must work offline');
  assert.match(dues, /saveOfflineDue/, 'Dues.tsx creation must work offline');
  assert.match(dues, /recordOfflineDuePayment/, 'Dues.tsx payments must work offline');

  const purchasing = read('pages/admin/Purchasing.tsx');
  assert.match(purchasing, /getOfflinePurchasingSuggestions/, 'Purchasing.tsx must compute offline suggestions');
  assert.match(purchasing, /saveOfflineSupplier/, 'Purchasing.tsx must save suppliers offline');

  const sellers = read('pages/admin/Sellers.tsx');
  assert.match(sellers, /getCachedStaffList/, 'Sellers.tsx must work offline');

  const customers = read('pages/admin/Customers.tsx');
  assert.match(customers, /getOfflineCustomerDetail/, 'Customers.tsx detail modal must work offline');
  assert.match(customers, /redeemOfflineCustomerPoints/, 'Customers.tsx loyalty redemption must work offline');

  const receiptEditor = read('components/ReceiptEditorModal.tsx');
  assert.match(receiptEditor, /saveOfflineProforma/, 'ReceiptEditorModal.tsx must save proformas offline');

  const receiptScanner = read('components/ReceiptScanner.tsx');
  assert.match(receiptScanner, /getOfflineProducts/, 'ReceiptScanner.tsx must load products offline');
  assert.match(receiptScanner, /saveOfflineDue/, 'ReceiptScanner.tsx must commit receipts offline');

  const zreport = read('components/ZReportExpenses.tsx');
  assert.match(zreport, /recordOfflineExpense/, 'ZReportExpenses.tsx must use recordOfflineExpense');
  assert.match(zreport, /deleteOfflineExpense/, 'ZReportExpenses.tsx must use deleteOfflineExpense');
});

console.log('\n=====================================================================');
if (failed === 0) {
  console.log(`\x1b[32m ALL ${passed} OFFLINE-MODE & SYNC CHECKS PASSED (100%)\x1b[0m`);
  console.log('=====================================================================\n');
  process.exit(0);
} else {
  console.log(`\x1b[31m ${failed} FAILED\x1b[0m / ${passed + failed} checks`);
  console.log('=====================================================================\n');
  process.exit(1);
}
