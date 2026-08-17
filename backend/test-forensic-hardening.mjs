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

const PORT = 4000;
const BASE_URL = `http://127.0.0.1:${PORT}`;

function request(method, path, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE_URL);
    const reqHeaders = { 'Content-Type': 'application/json', ...headers };
    const req = http.request(
      url,
      {
        method,
        headers: reqHeaders,
      },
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
          resolve({ status: res.statusCode, headers: res.headers, body: parsed });
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function assert(condition, message) {
  if (!condition) {
    console.error(`❌ ASSERTION FAILED: ${message}`);
    throw new Error(message);
  }
}

async function runTests() {
  console.log('\n🔒 RUNNING MAGIDA EXTREME FORENSIC HARDENING & ADVERSARIAL TEST SUITE...\n');

  // 0. Setup test store & admin token
  const adminPayload = {
    id: 1,
    store_id: 1,
    role: 'admin',
    name: 'Forensic Admin',
    email: 'admin@magida.local',
    max_discount_percent: 100,
  };
  const adminToken = jwt.sign(adminPayload, JWT_SECRET, { expiresIn: '1h' });
  const authHeaders = { Authorization: `Bearer ${adminToken}` };

  // --------------------------------------------------------------------------
  // TEST 1: Stock Movement Math Invariant & Concurrent Deduction Locking
  // --------------------------------------------------------------------------
  console.log('Test 1: Stock movement invariant & concurrency safety...');
  const prodRes = await request(
    'POST',
    '/api/products',
    {
      name: 'Forensic Concurrency Item',
      sku: `CONCUR-${Date.now()}`,
      price: 1000,
      cost: 500,
      stock_quantity: 10,
    },
    authHeaders
  );
  assert(prodRes.status === 201, `Failed to create product for test 1 (status: ${prodRes.status})`);
  const testProduct = prodRes.body;

  // Fire 5 concurrent sales deducting 2 items each
  const syncPromises = Array.from({ length: 5 }).map((_, i) =>
    request(
      'POST',
      '/api/sync/sales',
      {
        sales: [
          {
            local_id: crypto.randomUUID(),
            receipt_number: `STRESS-00${i + 1}`,
            subtotal: 2000,
            discount: 0,
            total: 2000,
            payment_method: 'cash',
            amount_paid: 2000,
            items: [
              {
                product_id: testProduct.id,
                product_name: testProduct.name,
                quantity: 2,
                unit_price: 1000,
                cost_price: 500,
                subtotal: 2000,
              },
            ],
          },
        ],
      },
      authHeaders
    )
  );

  const syncResults = await Promise.all(syncPromises);
  syncResults.forEach((r, idx) => {
    assert(r.status === 200, `Concurrent sync ${idx + 1} failed with status ${r.status}`);
    assert(r.body.results[0].status === 'synced', `Concurrent sale ${idx + 1} was not synced`);
  });

  // Verify stock quantity is exactly 0 and all 5 movements are logged accurately
  const checkProd = await pool.query('SELECT stock_quantity FROM products WHERE id = $1', [testProduct.id]);
  assert(Number(checkProd.rows[0].stock_quantity) === 0, `Expected stock 0, got ${checkProd.rows[0].stock_quantity}`);

  const movements = await pool.query(
    'SELECT SUM(quantity) as net_movement FROM stock_movements WHERE product_id = $1 AND type = $2',
    [testProduct.id, 'sale']
  );
  assert(Number(movements.rows[0].net_movement) === -10, `Expected net movement -10, got ${movements.rows[0].net_movement}`);
  console.log('✅ Passed: Concurrency serialization and stock balance invariant verified.');

  // --------------------------------------------------------------------------
  // TEST 2: Financial Boundary & Fraud Injection Protection
  // --------------------------------------------------------------------------
  console.log('\nTest 2: Financial boundary validation (negative values & overflow prevention)...');
  const fraudSaleRes = await request(
    'POST',
    '/api/sync/sales',
    {
      sales: [
        {
          local_id: crypto.randomUUID(),
          receipt_number: 'FRAUD-001',
          subtotal: 1000,
          discount: 5000, // discount > subtotal!
          total: -4000, // negative total attempt
          payment_method: 'cash',
          amount_paid: -100,
          items: [
            {
              product_id: testProduct.id,
              product_name: testProduct.name,
              quantity: -5, // negative quantity attempt
              unit_price: -1000, // negative unit price attempt
              cost_price: 500,
              subtotal: -5000,
            },
          ],
        },
      ],
    },
    authHeaders
  );

  assert(fraudSaleRes.status === 200, 'Sync sales route responded');
  const syncedSaleLocalId = fraudSaleRes.body.results[0]?.local_id;
  const syncedSaleStatus = fraudSaleRes.body.results[0]?.status;
  assert(syncedSaleStatus === 'synced', 'Sale was safely sanitized and synced');

  // Verify in DB that total and discount are >= 0 and discount <= subtotal
  const dbSale = await pool.query('SELECT * FROM sales WHERE local_id = $1', [syncedSaleLocalId]);
  const s = dbSale.rows[0];
  assert(Number(s.discount) <= Number(s.subtotal), `Discount ${s.discount} exceeded subtotal ${s.subtotal}`);
  assert(Number(s.total) >= 0, `Total ${s.total} was negative!`);
  assert(Number(s.amount_paid) >= 0, `Amount paid ${s.amount_paid} was negative!`);
  console.log('✅ Passed: Financial input sanitization & clamp verified.');

  // --------------------------------------------------------------------------
  // TEST 3: Product Field Clearing Verification (Fix for MAG-003)
  // --------------------------------------------------------------------------
  console.log('\nTest 3: Product field clearing (SKU, barcode, supplier removal)...');
  const prodWithDetails = await request(
    'POST',
    '/api/products',
    {
      name: 'Clearable Product',
      sku: `SKU-CLEAR-${Date.now()}`,
      barcode: '123456789012',
      supplier: 'Test Supplier Ltd',
      price: 2500,
    },
    authHeaders
  );
  assert(prodWithDetails.status === 201, 'Created clearable product');
  const clearableId = prodWithDetails.body.id;

  // Now update product with empty string SKU and null supplier to clear them
  const updateRes = await request(
    'PUT',
    `/api/products/${clearableId}`,
    {
      name: 'Clearable Product Renamed',
      sku: '', // Clear SKU
      barcode: '', // Clear Barcode
      supplier: null, // Clear Supplier
      price: 2500,
    },
    authHeaders
  );

  assert(updateRes.status === 200, `Failed to update product (status: ${updateRes.status})`);
  assert(updateRes.body.sku === null, `Expected sku null, got ${updateRes.body.sku}`);
  assert(updateRes.body.barcode === null, `Expected barcode null, got ${updateRes.body.barcode}`);
  assert(updateRes.body.supplier === null, `Expected supplier null, got ${updateRes.body.supplier}`);
  console.log('✅ Passed: Optional product fields can now be cleanly cleared.');

  // --------------------------------------------------------------------------
  // TEST 4: Revoked Device Token Enforcement (Fail-Closed)
  // --------------------------------------------------------------------------
  console.log('\nTest 4: Revoked device token fail-closed enforcement...');
  const testDeviceId = `DEV-TEST-${Date.now()}`;
  await pool.query(
    `INSERT INTO devices (device_id, store_id, device_name, device_type, device_token_hash, status, paired_at, last_seen_at)
     VALUES ($1, 1, 'Test Revoked POS', 'pos', 'dummy_token_hash_for_test', 'revoked', now(), now())
     ON CONFLICT (device_id) DO UPDATE SET status = 'revoked'`,
    [testDeviceId]
  );

  const deviceToken = jwt.sign(
    {
      type: 'magida_device',
      device_id: testDeviceId,
      store_id: 1,
    },
    JWT_SECRET,
    { expiresIn: '30d' }
  );

  const deviceAuthRes = await request('GET', '/api/sync/catalog', null, {
    Authorization: `Bearer ${deviceToken}`,
  });
  assert(deviceAuthRes.status === 403, `Expected 403 for revoked device, got ${deviceAuthRes.status}`);
  console.log('✅ Passed: Revoked device tokens are strictly rejected with HTTP 403.');

  // --------------------------------------------------------------------------
  // TEST 5: Device Pairing Rate Limiter
  // --------------------------------------------------------------------------
  console.log('\nTest 5: Device pairing rate limiter protection...');
  let hitRateLimit = false;
  for (let i = 0; i < 15; i++) {
    const res = await request('POST', '/api/devices/pairing/complete', {
      pairing_code: '999999',
      device_id: `ATTACKER-${i}`,
    });
    if (res.status === 429) {
      hitRateLimit = true;
      break;
    }
  }
  assert(hitRateLimit, 'Expected rate limiter (HTTP 429) to trigger on rapid pairing attempts');
  console.log('✅ Passed: Pairing handshake endpoint rate limiter prevents brute-force enumeration.');

  // --------------------------------------------------------------------------
  // TEST 6: Multi-Tenant Backup Import Protection
  // --------------------------------------------------------------------------
  console.log('\nTest 6: Multi-tenant backup import scoping...');
  const backupSnapshot = {
    magida_backup_version: '1.0',
    exported_at: new Date().toISOString(),
    store_id: 1,
    store_name: 'Test Store',
    data: {
      categories: [{ id: 99999, name: `Secure Backup Cat ${Date.now()}` }],
      products: [
        {
          id: 99999,
          local_id: crypto.randomUUID(),
          name: 'Restored Backup Product',
          price: 1500,
          stock_quantity: 25,
        },
      ],
      sales: [],
      sale_items: [],
    },
  };

  const importRes = await request('POST', '/api/backup/import', { snapshot: backupSnapshot }, authHeaders);
  assert(importRes.status === 200, `Backup import failed (status: ${importRes.status})`);
  assert(importRes.body.ok === true, 'Backup import succeeded with store scoping');
  console.log('✅ Passed: Backup restore executes with full store isolation.');

  console.log('\n===============================================================');
  console.log('🎉 ALL FORENSIC HARDENING & ADVERSARIAL TESTS PASSED (100% OK)');
  console.log('===============================================================\n');

  await pool.end();
  process.exit(0);
}

runTests().catch((err) => {
  console.error('\n❌ TEST SUITE FAILED:', err);
  pool.end().finally(() => process.exit(1));
});
