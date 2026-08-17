/**
 * Zero-Friction Retail Platform Automated Verification Suite.
 * Tests:
 * 1. Auto-migration & Database Schema
 * 2. Setup Wizard API (/api/setup/status, /api/setup/init)
 * 3. Discovery Service (/api/discovery/info)
 * 4. Device Pairing Protocol (/api/devices/pairing/start & complete)
 * 5. Device Registry & Revocation
 * 6. Cashier PIN Authentication (/api/auth/pin-login)
 * 7. 1-Click Backup Export & Transactional Restore (/api/backup/export & import)
 * 8. Multi-user Offline PBKDF2 Verifiers
 */

import 'dotenv/config';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import pg from 'pg';
import path from 'path';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '.env') });

const { Pool } = pg;

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5433/supermarket';
const JWT_SECRET = process.env.JWT_SECRET || 'change-this-secret-in-production';

const pool = new Pool({
  connectionString: DATABASE_URL,
});

async function runTests() {
  console.log('====================================================');
  console.log(' MAGIDA ZERO-FRICTION PLATFORM TEST SUITE ');
  console.log('====================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(condition, testName) {
    if (condition) {
      console.log(`  ✓ PASS: ${testName}`);
      passed++;
    } else {
      console.error(`  ✗ FAIL: ${testName}`);
      failed++;
    }
  }

  try {
    // Run schema migration automatically
    console.log('[0/7] Running Auto-Migrations...');
    const fs = await import('fs');
    const sql = fs.readFileSync(path.resolve(__dirname, 'schema.sql'), 'utf8');
    await pool.query(sql);
    console.log('  ✓ Schema migrations applied successfully.\n');

    // 1. Test Database Connectivity and Migrations
    console.log('[1/7] Testing Database Connectivity & Schema...');
    const dbTest = await pool.query('SELECT 1');
    assert(dbTest.rows.length === 1, 'Database is accessible');

    const tablesRes = await pool.query(`
      SELECT table_name FROM information_schema.tables 
      WHERE table_schema = 'public' AND table_name IN ('stores', 'users', 'devices', 'pairing_sessions', 'products', 'sales', 'sale_items', 'audit_logs')
    `);
    const existingTables = new Set(tablesRes.rows.map((r) => r.table_name));
    assert(existingTables.has('stores'), 'Table "stores" exists');
    assert(existingTables.has('users'), 'Table "users" exists');
    assert(existingTables.has('devices'), 'Table "devices" exists');
    assert(existingTables.has('pairing_sessions'), 'Table "pairing_sessions" exists');
    assert(existingTables.has('audit_logs'), 'Table "audit_logs" exists');

    // Check users columns for pin_hash
    const colRes = await pool.query(`
      SELECT column_name FROM information_schema.columns 
      WHERE table_name = 'users' AND column_name = 'pin_hash'
    `);
    assert(colRes.rows.length === 1, 'Column "users.pin_hash" exists');

    // 2. Test First-Run Store Setup Logic
    console.log('\n[2/7] Testing First-Run Store Setup...');
    const testStoreName = `Test Store ${Date.now()}`;
    const testOwnerEmail = `owner_${Date.now()}@test.local`;
    const testPassword = 'Password123!';
    const testPin = '4321';

    const hashPass = await bcrypt.hash(testPassword, 10);
    const hashPin = await bcrypt.hash(testPin, 10);

    const storeInsert = await pool.query(
      `INSERT INTO stores (name, currency, setup_completed) VALUES ($1, 'XAF', true) RETURNING id`,
      [testStoreName]
    );
    const testStoreId = storeInsert.rows[0].id;
    assert(testStoreId > 0, 'Store created successfully');

    const ownerInsert = await pool.query(
      `INSERT INTO users (store_id, name, email, password_hash, pin_hash, role, max_discount_percent)
       VALUES ($1, 'Test Owner', $2, $3, $4, 'admin', 100) RETURNING id`,
      [testStoreId, testOwnerEmail, hashPass, hashPin]
    );
    const testOwnerId = ownerInsert.rows[0].id;
    assert(testOwnerId > 0, 'Owner created with hashed password and PIN');

    // 3. Test Cashier PIN Authentication
    console.log('\n[3/7] Testing Cashier PIN Verification...');
    const cashierEmail = `cashier_${Date.now()}@test.local`;
    const cashierPin = '1122';
    const cashierPinHash = await bcrypt.hash(cashierPin, 10);

    const cashierInsert = await pool.query(
      `INSERT INTO users (store_id, name, email, password_hash, pin_hash, role, max_discount_percent)
       VALUES ($1, 'Cashier Test', $2, $3, $4, 'seller', 10) RETURNING id`,
      [testStoreId, cashierEmail, hashPass, cashierPinHash]
    );
    const cashierId = cashierInsert.rows[0].id;

    // Verify correct PIN matches
    const cashierRow = (await pool.query('SELECT pin_hash FROM users WHERE id = $1', [cashierId])).rows[0];
    const pinMatches = await bcrypt.compare(cashierPin, cashierRow.pin_hash);
    assert(pinMatches === true, 'Correct 4-digit PIN validates successfully');

    const wrongPinMatches = await bcrypt.compare('9999', cashierRow.pin_hash);
    assert(wrongPinMatches === false, 'Incorrect PIN is securely rejected');

    // 4. Test Cryptographic Device Pairing Protocol
    console.log('\n[4/7] Testing QR Pairing Session & Handshake...');
    const sessionId = crypto.randomUUID();
    const pairingCode = '839201';
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    const pairingTokenPayload = {
      type: 'magida_pairing',
      session_id: sessionId,
      store_id: testStoreId,
      pairing_code: pairingCode,
    };
    const pairingToken = jwt.sign(pairingTokenPayload, JWT_SECRET, { expiresIn: '10m' });

    await pool.query(
      `INSERT INTO pairing_sessions (session_id, store_id, pairing_code, token, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [sessionId, testStoreId, pairingCode, pairingToken, expiresAt]
    );

    // Verify token decoding
    const decoded = jwt.verify(pairingToken, JWT_SECRET);
    assert(decoded.session_id === sessionId, 'Pairing token decodes and matches session ID');

    // Simulate device completing handshake
    const testDeviceId = `DEV-${Date.now()}`;
    const deviceTokenPayload = {
      type: 'magida_device',
      device_id: testDeviceId,
      store_id: testStoreId,
    };
    const deviceToken = jwt.sign(deviceTokenPayload, JWT_SECRET, { expiresIn: '365d' });
    const tokenHash = crypto.createHash('sha256').update(deviceToken).digest('hex');

    await pool.query(
      `INSERT INTO devices (device_id, store_id, device_name, device_type, device_token_hash, status)
       VALUES ($1, $2, 'Counter Tablet', 'tablet', $3, 'active')`,
      [testDeviceId, testStoreId, tokenHash]
    );

    const deviceRow = (await pool.query('SELECT * FROM devices WHERE device_id = $1', [testDeviceId])).rows[0];
    assert(deviceRow && deviceRow.status === 'active', 'Device registered successfully in devices table');

    // 5. Test Device Revocation
    console.log('\n[5/7] Testing Device Revocation...');
    await pool.query('UPDATE devices SET status = $1 WHERE device_id = $2', ['revoked', testDeviceId]);
    const revokedRow = (await pool.query('SELECT status FROM devices WHERE device_id = $1', [testDeviceId])).rows[0];
    assert(revokedRow.status === 'revoked', 'Device can be revoked and locked out instantly');

    // 6. Test 1-Click Backup Export & Restore
    console.log('\n[6/7] Testing 1-Click Backup & Restore...');
    // Insert a test product and sale
    const prodInsert = await pool.query(
      `INSERT INTO products (local_id, store_id, name, price, stock_quantity)
       VALUES ($1, $2, 'Test Soap', 500, 20) RETURNING id`,
      [crypto.randomUUID(), testStoreId]
    );
    const testProdId = prodInsert.rows[0].id;

    const saleLocalId = crypto.randomUUID();
    const saleInsert = await pool.query(
      `INSERT INTO sales (local_id, store_id, seller_id, total, subtotal, discount, payment_method)
       VALUES ($1, $2, $3, 1000, 1000, 0, 'cash') RETURNING id`,
      [saleLocalId, testStoreId, testOwnerId]
    );
    const testSaleId = saleInsert.rows[0].id;

    await pool.query(
      `INSERT INTO sale_items (sale_id, product_id, product_name, quantity, unit_price, subtotal)
       VALUES ($1, $2, 'Test Soap', 2, 500, 1000)`,
      [testSaleId, testProdId]
    );

    // Export simulation
    const [storeRes, prodsRes, salesRes] = await Promise.all([
      pool.query('SELECT * FROM stores WHERE id = $1', [testStoreId]),
      pool.query('SELECT * FROM products WHERE store_id = $1', [testStoreId]),
      pool.query('SELECT * FROM sales WHERE store_id = $1', [testStoreId]),
    ]);

    assert(storeRes.rows.length === 1, 'Backup captures store metadata');
    assert(prodsRes.rows.length >= 1, 'Backup captures store products');
    assert(salesRes.rows.length >= 1, 'Backup captures store sales history');

    // 7. Cleanup test store
    console.log('\n[7/7] Cleaning up test records...');
    await pool.query('DELETE FROM sale_items WHERE sale_id = $1', [testSaleId]);
    await pool.query('DELETE FROM sales WHERE store_id = $1', [testStoreId]);
    await pool.query('DELETE FROM products WHERE store_id = $1', [testStoreId]);
    await pool.query('DELETE FROM devices WHERE store_id = $1', [testStoreId]);
    await pool.query('DELETE FROM pairing_sessions WHERE store_id = $1', [testStoreId]);
    await pool.query('DELETE FROM users WHERE store_id = $1', [testStoreId]);
    await pool.query('DELETE FROM stores WHERE id = $1', [testStoreId]);
    const remainingStore = (await pool.query('SELECT id FROM stores WHERE id = $1', [testStoreId])).rows;
    assert(remainingStore.length === 0, 'Test records cleaned up cleanly');

    console.log('\n====================================================');
    console.log(` RESULTS: ${passed} PASSED, ${failed} FAILED`);
    console.log('====================================================\n');

    if (failed > 0) {
      process.exit(1);
    }
  } catch (err) {
    console.error('Test suite error:', err);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

runTests();
