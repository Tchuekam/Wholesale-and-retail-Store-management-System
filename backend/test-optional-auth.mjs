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
const { app } = await import('./server.js');
const { runMigrations } = await import('./lib/migrate.js');

let server;
let BASE_URL = '';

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
  await runMigrations();

  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      BASE_URL = `http://127.0.0.1:${port}`;
      resolve();
    });
  });

  console.log('\n======================================================');
  console.log(`🚀 MAGIDA OPTIONAL AUTHENTICATION & GUEST FLOW TEST (${BASE_URL})`);
  console.log('======================================================\n');

  // Ensure deterministic unclaimed fixture when running sequentially after other
  // suites on a test database (never alters a live production database).
  const isTestDb =
    process.env.NODE_ENV === 'test' ||
    /test/i.test(process.env.DATABASE_URL || '');
  if (isTestDb) {
    await pool.query('UPDATE stores SET setup_completed = false WHERE id = 1');
    // Deactivate rather than delete: earlier suites leave stock movements and
    // sales that reference these admins, so a DELETE fails on the foreign key.
    // An inactive admin does not count as a claimed owner, which is all this
    // fixture needs.
    await pool.query(
      `UPDATE users SET active = false
       WHERE store_id = 1 AND role = 'admin' AND NOT is_preset`
    );
  }

  // --------------------------------------------------------------------------
  // TEST 1: POST /api/auth/guest-session Issues Valid Guest Admin Token
  // --------------------------------------------------------------------------
  console.log('Test 1: Guest session initialization without login barriers...');
  const guestRes = await request('POST', '/api/auth/guest-session', {});
  assert(guestRes.status === 200, `Guest session expected 200, got ${guestRes.status}`);
  assert(guestRes.body.token, 'Expected token in guest session response');
  assert(guestRes.body.user.role === 'admin', 'Expected guest user to have role admin');
  assert(guestRes.body.user.is_guest === true, 'Expected is_guest to be true');
  console.log('  ✓ PASS: Guest session issued successfully with admin permissions');

  const guestToken = guestRes.body.token;
  const guestHeaders = { Authorization: `Bearer ${guestToken}` };

  // --------------------------------------------------------------------------
  // TEST 2: Guest Admin Can Perform Full Store Operations (Products, POS, etc.)
  // --------------------------------------------------------------------------
  console.log('Test 2: Guest admin full operational access (Products & Catalog)...');
  const sku = `GUEST-PROD-${Date.now()}`;
  const prodRes = await request(
    'POST',
    '/api/products',
    {
      name: 'Guest Created Item',
      sku,
      price: 1500,
      cost: 1000,
      stock_quantity: 50,
      unit: 'pcs',
    },
    guestHeaders
  );
  assert(prodRes.status === 201, `Product create under guest expected 201, got ${prodRes.status}`);
  const createdProductId = prodRes.body.id;
  console.log(`  ✓ PASS: Guest admin created product #${createdProductId} successfully`);

  // Verify guest can sync sales
  const saleLocalId = crypto.randomUUID();
  const saleSyncRes = await request(
    'POST',
    '/api/sync/sales',
    {
      sales: [
        {
          local_id: saleLocalId,
          receipt_number: 'REC-GUEST-001',
          subtotal: 3000,
          discount: 0,
          total: 3000,
          payment_method: 'cash',
          amount_paid: 3000,
          items: [
            {
              product_id: createdProductId,
              product_name: 'Guest Created Item',
              quantity: 2,
              unit_price: 1500,
              cost_price: 1000,
              subtotal: 3000,
            },
          ],
        },
      ],
    },
    guestHeaders
  );
  assert(saleSyncRes.status === 200, `Sale sync under guest expected 200, got ${saleSyncRes.status}`);
  assert(saleSyncRes.body.results[0].status === 'synced', 'Sale status should be synced');
  console.log('  ✓ PASS: Guest admin successfully recorded POS transaction');

  // --------------------------------------------------------------------------
  // TEST 3: Claim/Register Admin Profile with Optional Password & PIN
  // --------------------------------------------------------------------------
  console.log('Test 3: Upgrading guest session to registered admin account (optional password)...');
  const claimRes = await request(
    'POST',
    '/api/auth/claim-admin',
    {
      name: 'Rostand Owner',
      email: `owner_${Date.now()}@boutique.com`,
      // Password left optional / blank
      pin: '5826',
    },
    guestHeaders
  );
  assert(claimRes.status === 200, `Claim admin expected 200, got ${claimRes.status}`);
  assert(claimRes.body.ok === true, 'Claim admin ok should be true');
  assert(claimRes.body.user.name === 'Rostand Owner', 'User name should be updated');
  assert(claimRes.body.user.is_guest === false, 'User is_guest should now be false');
  assert(claimRes.body.user.has_pin === true, 'User should have PIN configured');
  console.log('  ✓ PASS: Guest account upgraded to registered admin without mandatory password');

  const registeredToken = claimRes.body.token;
  const registeredHeaders = { Authorization: `Bearer ${registeredToken}` };

  // --------------------------------------------------------------------------
  // TEST 4: Data Invariant — Previous Data Associated and Intact
  // --------------------------------------------------------------------------
  console.log('Test 4: Verifying pre-existing products and sales persist after claiming account...');
  const checkProdRes = await request('GET', `/api/products/${createdProductId}`, null, registeredHeaders);
  assert(checkProdRes.status === 200, `Product lookup expected 200, got ${checkProdRes.status}`);
  assert(checkProdRes.body.sku === sku, 'SKU must match original item');

  // Check sales history
  const salesHistoryRes = await request('GET', '/api/reports/sales/list?limit=10', null, registeredHeaders);
  assert(salesHistoryRes.status === 200, `Sales history expected 200, got ${salesHistoryRes.status}`);
  const matchingSale = salesHistoryRes.body.sales.find((s) => s.local_id === saleLocalId);
  assert(matchingSale, 'Sale made under guest must exist under registered account');
  console.log('  ✓ PASS: 100% Data preservation verified across authentication upgrade');

  // --------------------------------------------------------------------------
  // TEST 5: Setting Password on Passwordless Account (No Current Password Required)
  // --------------------------------------------------------------------------
  console.log('Test 5: Setting new password on passwordless account...');
  const setPassRes = await request(
    'POST',
    '/api/auth/password',
    {
      new_password: 'superSecretPassword123!',
    },
    registeredHeaders
  );
  assert(setPassRes.status === 200, `Set password expected 200, got ${setPassRes.status}`);
  assert(setPassRes.body.token, 'Expected rotated token after setting password');

  // Verify previous token is invalidated immediately after password change
  const staleCheck = await request('GET', '/api/auth/me', null, registeredHeaders);
  assert(staleCheck.status === 401, `Previous token must be invalidated after password change, got ${staleCheck.status}`);

  const rotatedHeaders = { Authorization: `Bearer ${setPassRes.body.token}` };
  console.log('  ✓ PASS: New password set on passwordless account and previous token revoked');

  // --------------------------------------------------------------------------
  // TEST 6: Changing Password on Secured Account Enforces Current Password
  // --------------------------------------------------------------------------
  console.log('Test 6: Changing password now requires valid current password...');
  const badChangeRes = await request(
    'POST',
    '/api/auth/password',
    {
      current_password: 'wrongPassword',
      new_password: 'anotherNewPassword456!',
    },
    rotatedHeaders
  );
  assert(badChangeRes.status === 401, `Expected 401 with wrong current password, got ${badChangeRes.status}`);

  const goodChangeRes = await request(
    'POST',
    '/api/auth/password',
    {
      current_password: 'superSecretPassword123!',
      new_password: 'anotherNewPassword456!',
    },
    rotatedHeaders
  );
  assert(goodChangeRes.status === 200, `Expected 200 with correct current password, got ${goodChangeRes.status}`);
  assert(goodChangeRes.body.token, 'Expected rotated token after changing password');
  console.log('  ✓ PASS: Password change security enforced once password is set');

  // --------------------------------------------------------------------------
  // TEST 7: Setup Status Endpoint is Non-Blocking
  // --------------------------------------------------------------------------
  console.log('Test 7: Setup status endpoint non-blocking check...');
  const setupStatusRes = await request('GET', '/api/setup/status', null, {});
  assert(setupStatusRes.status === 200, `Setup status expected 200, got ${setupStatusRes.status}`);
  assert(setupStatusRes.body.setup_required === false, 'Setup required must be false');
  console.log('  ✓ PASS: First launch is never blocked by setup requirement');

  // --------------------------------------------------------------------------
  // CLEANUP
  // --------------------------------------------------------------------------
  console.log('\nCleaning up test artifacts...');
  await pool.query('DELETE FROM sales WHERE local_id = $1', [saleLocalId]);
  await pool.query('DELETE FROM products WHERE id = $1', [createdProductId]);

  console.log('\n======================================================');
  console.log('🎉 ALL OPTIONAL AUTH & GUEST FLOW TESTS PASSED (100% OK)');
  console.log('======================================================\n');
  if (server) server.close();
  await pool.end().catch(() => {});
  process.exit(0);
}

runTests().catch(async (err) => {
  console.error('Test execution failed:', err);
  if (server) server.close();
  await pool.end().catch(() => {});
  process.exit(1);
});
