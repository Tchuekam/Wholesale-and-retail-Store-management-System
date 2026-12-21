/**
 * MAGIDA — Deep Forensic Hardening & Audit Verification Test Suite
 *
 * Runs comprehensive automated regression tests against live/test Hub:
 * 1. Category route isolation (no /:id conflict on /categories/all)
 * 2. Campaign route isolation (no /:id conflict on /campaigns/list)
 * 3. Outbox inventory adjustment endpoint contract (/api/inventory/adjust)
 * 4. Sales sync foreign key resilience (negative / non-existent product IDs)
 * 5. Sales history retention for deactivated / unassigned staff (LEFT JOINs)
 * 6. Store profile optional field null-clearing (PUT /api/auth/store)
 * 7. Backup & Restore full relational coverage (suppliers, customers, stock_movements, sales)
 */

import http from 'http';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import path from 'path';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '.env') });

const pool = (await import('./db.js')).default;
const { JWT_SECRET } = await import('./middleware/auth.js');
const { runMigrations } = await import('./lib/migrate.js');
const { app } = await import('./server.js');

const PORT = 4058;
const BASE_URL = `http://127.0.0.1:${PORT}/api`;

function makeToken(user) {
  return jwt.sign(
    { id: user.id, store_id: user.store_id, role: user.role || 'admin', email: user.email },
    JWT_SECRET,
    { expiresIn: '1h' }
  );
}

function request(pathStr, options = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(`${BASE_URL}${pathStr}`);
    const req = http.request(
      url,
      {
        method: options.method || 'GET',
        headers: {
          'Content-Type': 'application/json',
          ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
          ...(options.headers || {}),
        },
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          try {
            const parsed = body ? JSON.parse(body) : null;
            resolve({ status: res.statusCode, headers: res.headers, body: parsed, rawBody: body });
          } catch {
            resolve({ status: res.statusCode, headers: res.headers, body: null, rawBody: body });
          }
        });
      }
    );
    req.on('error', reject);
    if (options.body) req.write(JSON.stringify(options.body));
    req.end();
  });
}

function assert(condition, message) {
  if (!condition) {
    console.error(`❌ FAIL: ${message}`);
    throw new Error(message);
  }
  console.log(`  ✓ ${message}`);
}

async function runTests() {
  console.log('\n======================================================');
  console.log('🚀 MAGIDA DEEP FORENSIC HARDENING TEST SUITE');
  console.log('======================================================\n');

  // This suite owns its data: its own schema check, store and admin. Test 7
  // restores a backup over the whole store, so it must never borrow a store
  // that another suite (or a real shop) is using.
  if (!(await runMigrations())) throw new Error('Could not prepare the database schema');

  const suffix = `${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const client = await pool.connect();
  let adminUser;
  let storeId;
  try {
    const storeRes = await client.query(
      "INSERT INTO stores (name, currency, setup_completed) VALUES ($1, 'XAF', true) RETURNING id",
      [`Deep Audit Store ${suffix}`]
    );
    storeId = storeRes.rows[0].id;
    const uRes = await client.query(
      `INSERT INTO users (store_id, name, email, password_hash, role, max_discount_percent, is_passwordless)
       VALUES ($1, 'Deep Audit Owner', $2, '!test-fixture', 'admin', 100, true)
       RETURNING *`,
      [storeId, `deep-audit-${suffix}@store.test`]
    );
    adminUser = uRes.rows[0];
  } finally {
    client.release();
  }

  const adminToken = makeToken(adminUser);

  // -------------------------------------------------------------------------
  // Test 1: Category Route Isolation
  // -------------------------------------------------------------------------
  console.log('\n[1/7] Testing Category Route Isolation (GET /categories/all & POST /categories)...');
  const catAllRes = await request('/products/categories/all', { token: adminToken });
  assert(catAllRes.status === 200, `GET /products/categories/all returned 200 (got ${catAllRes.status})`);
  assert(Array.isArray(catAllRes.body), 'GET /products/categories/all returns an array of categories');

  const testCatName = `TestCat_${Date.now()}`;
  const createCatRes = await request('/products/categories', {
    method: 'POST',
    token: adminToken,
    body: { name: testCatName },
  });
  assert(createCatRes.status === 201 || createCatRes.status === 200, 'POST /products/categories created category');
  assert(createCatRes.body?.name === testCatName, 'Created category has matching name');

  // -------------------------------------------------------------------------
  // Test 2: Campaign Route Isolation
  // -------------------------------------------------------------------------
  console.log('\n[2/7] Testing Campaign Route Isolation (GET /customers/campaigns/list)...');
  const campListRes = await request('/customers/campaigns/list', { token: adminToken });
  assert(campListRes.status === 200, `GET /customers/campaigns/list returned 200 (got ${campListRes.status})`);
  assert(Array.isArray(campListRes.body), 'GET /customers/campaigns/list returns an array of campaigns');

  // -------------------------------------------------------------------------
  // Test 3: Outbox Inventory Adjustment Endpoint
  // -------------------------------------------------------------------------
  console.log('\n[3/7] Testing Inventory Adjustment Contract (POST /inventory/adjust)...');
  // Create a product first
  const prodRes = await request('/products', {
    method: 'POST',
    token: adminToken,
    body: {
      name: `AdjProduct_${Date.now()}`,
      price: 1500,
      cost: 1000,
      stock_quantity: 20,
    },
  });
  assert(prodRes.status === 201, 'Created test product for inventory adjust');
  const testProdId = prodRes.body.id;

  const adjustRes = await request('/inventory/adjust', {
    method: 'POST',
    token: adminToken,
    body: {
      product_id: testProdId,
      type: 'adjustment',
      quantity: -5,
      note: 'Forensic test adjustment',
    },
  });
  assert(adjustRes.status === 200, `POST /inventory/adjust returned 200 (got ${adjustRes.status})`);
  assert(Number(adjustRes.body.stock_quantity) === 15, `Stock correctly adjusted from 20 to 15 (got ${adjustRes.body.stock_quantity})`);

  // -------------------------------------------------------------------------
  // Test 4: Sales Sync Foreign Key Resilience (Negative & Deleted Product IDs)
  // -------------------------------------------------------------------------
  console.log('\n[4/7] Testing Sales Sync Foreign Key Resilience (Negative / Non-existent product IDs)...');
  const localIdNegative = crypto.randomUUID();
  const salesPayload = {
    sales: [
      {
        local_id: localIdNegative,
        receipt_number: `REC-NEG-${Date.now()}`,
        seller_id: adminUser.id,
        subtotal: 3000,
        discount: 0,
        total: 3000,
        payment_method: 'cash',
        amount_paid: 3000,
        items: [
          {
            product_id: -1, // Temporary offline local ID
            product_name: 'Offline Unsynced Bread',
            category_name: 'Bakery',
            quantity: 2,
            unit_price: 1000,
            cost_price: 600,
            subtotal: 2000,
          },
          {
            product_id: testProdId, // Valid server product
            product_name: prodRes.body.name,
            quantity: 1,
            unit_price: 1000,
            cost_price: 500,
            subtotal: 1000,
          },
        ],
      },
    ],
  };

  const syncRes = await request('/sync/sales', {
    method: 'POST',
    token: adminToken,
    body: salesPayload,
  });
  assert(syncRes.status === 200, `POST /sync/sales returned 200 (got ${syncRes.status})`);
  assert(syncRes.body?.results?.[0]?.status === 'synced', `Sale with negative product_id successfully synced (result: ${syncRes.body?.results?.[0]?.status})`);

  // Verify that valid product stock was decremented from 15 to 14
  const checkProd = await request(`/products/${testProdId}`, { token: adminToken });
  assert(Number(checkProd.body.stock_quantity) === 14, `Valid product stock decremented to 14 (got ${checkProd.body.stock_quantity})`);

  // -------------------------------------------------------------------------
  // Test 5: Sales History for Deactivated Sellers (LEFT JOIN)
  // -------------------------------------------------------------------------
  console.log('\n[5/7] Testing Sales History Retention for Deactivated Sellers...');
  // Create a temporary seller
  const sellerEmail = `temp_seller_${Date.now()}@store.local`;
  const sellerRes = await request('/auth/sellers', {
    method: 'POST',
    token: adminToken,
    body: {
      name: `Temp Seller ${Date.now()}`,
      email: sellerEmail,
      password: 'sellerpassword123',
      pin: '5829',
      role: 'seller',
    },
  });
  assert(sellerRes.status === 201, 'Created temporary seller');
  const tempSellerId = sellerRes.body.id;
  const tempSellerToken = makeToken({ id: tempSellerId, store_id: storeId, role: 'seller', email: sellerEmail });

  // Record a sale by this seller
  const sellerSaleLocalId = crypto.randomUUID();
  const sellerSaleReceipt = `REC-SELLER-${Date.now()}`;
  const sellerSaleSync = await request('/sync/sales', {
    method: 'POST',
    token: tempSellerToken,
    body: {
      sales: [
        {
          local_id: sellerSaleLocalId,
          receipt_number: sellerSaleReceipt,
          seller_id: tempSellerId,
          subtotal: 2500,
          discount: 0,
          total: 2500,
          payment_method: 'momo',
          amount_paid: 2500,
          items: [
            {
              product_name: 'Biscuits',
              quantity: 1,
              unit_price: 2500,
              subtotal: 2500,
            },
          ],
        },
      ],
    },
  });
  assert(sellerSaleSync.body?.results?.[0]?.status === 'synced', 'Seller sale successfully synced');
  const sellerSaleServerId = sellerSaleSync.body.results[0].server_id;

  // Deactivate the seller
  await request(`/auth/sellers/${tempSellerId}`, {
    method: 'PATCH',
    token: adminToken,
    body: { active: false },
  });

  // Verify the sale is still visible in /reports/sales/list and /reports/sales/:id
  const salesListRes = await request(`/reports/sales/list?q=${sellerSaleReceipt}`, { token: adminToken });
  assert(salesListRes.status === 200, 'GET /reports/sales/list returned 200');
  assert(salesListRes.body?.sales?.length > 0, 'Sale by deactivated seller is preserved in sales list');
  assert(Boolean(salesListRes.body?.sales[0]?.seller_name), 'Seller name is preserved in sales list');

  const saleDetailRes = await request(`/reports/sales/${sellerSaleServerId}`, { token: adminToken });
  assert(saleDetailRes.status === 200, `GET /reports/sales/:id returned 200 for deactivated seller (got ${saleDetailRes.status})`);
  assert(Boolean(saleDetailRes.body?.seller_name), 'Seller name is present on receipt detail');

  // -------------------------------------------------------------------------
  // Test 6: Store Profile Null-Clearing
  // -------------------------------------------------------------------------
  console.log('\n[6/7] Testing Store Profile Null-Clearing (PUT /api/auth/store)...');
  // First set phone and address
  await request('/auth/store', {
    method: 'PUT',
    token: adminToken,
    body: {
      name: 'Magida Test Store',
      phone: '+237 600000000',
      address: '123 Main Street',
    },
  });

  // Now clear address and phone
  const clearStoreRes = await request('/auth/store', {
    method: 'PUT',
    token: adminToken,
    body: {
      name: 'Magida Test Store',
      phone: null,
      address: '',
    },
  });
  assert(clearStoreRes.status === 200, 'PUT /auth/store returned 200');
  assert(clearStoreRes.body.phone === null, 'Phone successfully cleared to null');
  assert(clearStoreRes.body.address === null, 'Address successfully cleared to null');

  // -------------------------------------------------------------------------
  // Test 7: Full Backup & Restore Relational Coverage
  // -------------------------------------------------------------------------
  console.log('\n[7/7] Testing Full Backup Export & Import (Suppliers, Customers, Stock Movements)...');
  // Create a supplier and a customer
  const supRes = await request('/purchasing/suppliers', {
    method: 'POST',
    token: adminToken,
    body: {
      name: `BackupSup_${Date.now()}`,
      phone: '677112233',
    },
  });
  assert(supRes.status === 201, 'Created test supplier for backup');

  const custRes = await request('/customers', {
    method: 'POST',
    token: adminToken,
    body: {
      name: `BackupCust_${Date.now()}`,
      phone: `699${Date.now().toString().slice(-6)}`,
    },
  });
  assert(custRes.status === 201, 'Created test customer for backup');

  // Export backup
  const exportRes = await request('/backup/export', { token: adminToken });
  assert(exportRes.status === 200, 'GET /backup/export returned 200');
  const backup = exportRes.body;
  assert(backup.data?.suppliers?.length > 0, 'Backup data contains suppliers array');
  assert(backup.data?.customers?.length > 0, 'Backup data contains customers array');
  assert(backup.data?.stock_movements?.length > 0, 'Backup data contains stock_movements array');

  // Import / Restore backup
  const importRes = await request('/backup/import', {
    method: 'POST',
    token: adminToken,
    body: { snapshot: backup },
  });
  assert(importRes.status === 200, `POST /backup/import returned 200 (got ${importRes.status})`);
  assert(importRes.body.ok === true, 'Backup restore returned ok: true');
  assert(importRes.body.restored?.suppliers_count >= 1, 'Restored suppliers count reported');
  assert(importRes.body.restored?.customers_count >= 1, 'Restored customers count reported');
  assert(importRes.body.restored?.stock_movements_count >= 1, 'Restored stock movements count reported');

  console.log('\n======================================================');
  console.log('🎉 ALL 7 FORENSIC HARDENING AUDIT TESTS PASSED CLEANLY!');
  console.log('======================================================\n');
}

async function main() {
  process.env.PORT = String(PORT);
  process.env.NODE_ENV = 'test';

  const server = app.listen(PORT, '127.0.0.1', async () => {
    try {
      await runTests();
      server.close();
      await pool.end();
      process.exit(0);
    } catch (err) {
      console.error('\n❌ TEST SUITE FAILED:', err);
      server.close();
      await pool.end();
      process.exit(1);
    }
  });
}

main();
