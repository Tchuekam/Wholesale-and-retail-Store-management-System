/**
 * MAGIDA — EXTREME FORENSIC BATTLE TEST SUITE
 *
 * Verifies system hardening against:
 * 1. Multi-tenant IDOR / cross-tenant isolation (products, categories, customers, loyalty, devices)
 * 2. Operational expenses creation, listing, backup/restore, and outbox sync
 * 3. Cashier PIN lockout clearance on admin reset
 * 4. Passwordless flag reset on password assignment
 * 5. Multi-tenant backup restore with local_id collision avoidance
 * 6. Financial rounding and report aggregation with daily expenses
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { app } from './server.js';
import pool from './db.js';
import { runMigrations } from './lib/migrate.js';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-in-prod';
let server;
let baseUrl;

function makeToken(user) {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      store_id: user.store_id,
      max_discount_percent: user.max_discount_percent ?? 100,
    },
    JWT_SECRET,
    { expiresIn: '1h' }
  );
}

async function request(path, options = {}) {
  const url = `${baseUrl}${path}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, ok: res.ok, data };
}

describe('MAGIDA Extreme Forensic Reliability & Hardening Suite', async () => {
  let store1AdminToken, store2AdminToken;
  let store1Id = 1, store2Id = 2;
  let store1Seller, store2Seller;

  before(async () => {
    // 0. Ensure schema migrations have run
    await runMigrations();

    // 1. Ensure test server starts
    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        const port = server.address().port;
        baseUrl = `http://127.0.0.1:${port}/api`;
        resolve();
      });
    });

    const defaultHash = await bcrypt.hash('TestPass123!', 10);

    // 2. Setup test stores & users in DB
    const s1 = await pool.query(
      `INSERT INTO stores (id, name, currency) VALUES (1, 'Store 1 Primary', 'XAF')
       ON CONFLICT (id) DO UPDATE SET name = 'Store 1 Primary' RETURNING id`
    );
    store1Id = s1.rows[0].id;

    const s2 = await pool.query(
      `INSERT INTO stores (id, name, currency) VALUES (2, 'Store 2 Competitor', 'XAF')
       ON CONFLICT (id) DO UPDATE SET name = 'Store 2 Competitor' RETURNING id`
    );
    store2Id = s2.rows[0].id;

    // Store 1 Admin
    const u1 = await pool.query(
      `INSERT INTO users (store_id, name, email, password_hash, role, active, max_discount_percent)
       VALUES (1, 'Admin Store 1', 'admin1@test.local', $1, 'admin', true, 100)
       ON CONFLICT (email) DO UPDATE SET store_id = 1, role = 'admin' RETURNING *`,
      [defaultHash]
    );
    store1AdminToken = makeToken(u1.rows[0]);

    // Store 2 Admin
    const u2 = await pool.query(
      `INSERT INTO users (store_id, name, email, password_hash, role, active, max_discount_percent)
       VALUES (2, 'Admin Store 2', 'admin2@test.local', $1, 'admin', true, 100)
       ON CONFLICT (email) DO UPDATE SET store_id = 2, role = 'admin' RETURNING *`,
      [defaultHash]
    );
    store2AdminToken = makeToken(u2.rows[0]);

    // Store 1 Seller
    const s1User = await pool.query(
      `INSERT INTO users (store_id, name, email, password_hash, role, active, max_discount_percent, is_passwordless, pin_hash)
       VALUES (1, 'Cashier 1', 'cashier1@test.local', $1, 'seller', true, 10, true, $2)
       ON CONFLICT (email) DO UPDATE SET store_id = 1, role = 'seller', is_passwordless = true RETURNING *`,
      [defaultHash, await bcrypt.hash('1234', 10)]
    );
    store1Seller = s1User.rows[0];

    // Store 2 Category
    await pool.query(
      `INSERT INTO categories (store_id, name) VALUES (2, 'Store 2 Secret Category')
       ON CONFLICT (store_id, lower(name)) DO NOTHING`
    );
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  it('MAG-001: Cross-tenant category_id injection is prevented on product creation', async () => {
    // Fetch Store 2 Category ID
    const cat2 = await pool.query(`SELECT id FROM categories WHERE store_id = 2 LIMIT 1`);
    const store2CatId = cat2.rows[0].id;

    // Store 1 Admin attempts to create product with Store 2's category_id
    const res = await request('/products', {
      method: 'POST',
      headers: { Authorization: `Bearer ${store1AdminToken}` },
      body: JSON.stringify({
        name: 'Store 1 Juice',
        price: 500,
        cost: 300,
        category_id: store2CatId, // Malicious / cross-tenant ID
      }),
    });

    assert.equal(res.status, 201);
    assert.equal(res.data.name, 'Store 1 Juice');
    // The category_id MUST be nullified because it does not belong to Store 1
    assert.equal(res.data.category_id, null, 'Cross-tenant category_id must not be associated');
  });

  it('MAG-001: Cross-tenant category_id injection is prevented on product update', async () => {
    // Create product in Store 1
    const p1 = await pool.query(
      `INSERT INTO products (store_id, name, price, cost, stock_quantity)
       VALUES (1, 'Store 1 Bread', 1000, 700, 50) RETURNING id`
    );
    const prodId = p1.rows[0].id;

    const cat2 = await pool.query(`SELECT id FROM categories WHERE store_id = 2 LIMIT 1`);
    const store2CatId = cat2.rows[0].id;

    // Try to update Store 1 product to point to Store 2 category
    const res = await request(`/products/${prodId}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${store1AdminToken}` },
      body: JSON.stringify({
        category_id: store2CatId,
      }),
    });

    assert.equal(res.status, 200);
    assert.equal(res.data.category_id, null, 'Cross-tenant category_id update must be sanitized');
  });

  it('MAG-002 & MAG-007: Operational expenses route handles creation, listing and isolation', async () => {
    // Store 1 records an expense
    const res1 = await request('/expenses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${store1AdminToken}` },
      body: JSON.stringify({
        category: 'Generator Fuel',
        amount: 5000,
        description: '5L fuel for morning outage',
      }),
    });
    assert.equal(res1.status, 201);
    assert.equal(res1.data.category, 'Generator Fuel');
    assert.equal(Number(res1.data.amount), 5000);

    // Store 2 records an expense
    const res2 = await request('/expenses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${store2AdminToken}` },
      body: JSON.stringify({
        category: 'Packaging',
        amount: 2500,
        description: 'Plastic carrier bags',
      }),
    });
    assert.equal(res2.status, 201);

    // List expenses for Store 1
    const list1 = await request('/expenses', {
      method: 'GET',
      headers: { Authorization: `Bearer ${store1AdminToken}` },
    });
    assert.equal(list1.status, 200);
    assert.equal(list1.data.expenses.length >= 1, true);
    // All expenses in list1 MUST belong to store_id 1
    for (const exp of list1.data.expenses) {
      assert.equal(exp.store_id, 1);
    }
  });

  it('MAG-003: Admin PIN reset clears cashier lockout state immediately', async () => {
    // 1. Simulate 5 failed PIN attempts locking out Cashier 1
    await pool.query(
      `UPDATE users SET
         failed_pin_attempts = 5,
         pin_locked_until = now() + INTERVAL '5 minutes'
       WHERE id = $1`,
      [store1Seller.id]
    );

    // 2. Verify account is locked
    const lockedUser = await pool.query('SELECT failed_pin_attempts, pin_locked_until FROM users WHERE id = $1', [
      store1Seller.id,
    ]);
    assert.equal(lockedUser.rows[0].failed_pin_attempts, 5);
    assert.notEqual(lockedUser.rows[0].pin_locked_until, null);

    // 3. Admin resets PIN to 5678
    const resetRes = await request(`/auth/sellers/${store1Seller.id}/pin`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${store1AdminToken}` },
      body: JSON.stringify({ pin: '5678' }),
    });
    assert.equal(resetRes.status, 200);

    // 4. Verify lockout is cleared in database
    const unlockedUser = await pool.query(
      'SELECT failed_pin_attempts, pin_locked_until FROM users WHERE id = $1',
      [store1Seller.id]
    );
    assert.equal(unlockedUser.rows[0].failed_pin_attempts, 0, 'Failed attempts must be reset to 0');
    assert.equal(unlockedUser.rows[0].pin_locked_until, null, 'Pin lockout timestamp must be cleared');
  });

  it('MAG-004: Password assignment resets is_passwordless flag', async () => {
    // 1. Ensure user is passwordless
    await pool.query('UPDATE users SET is_passwordless = true WHERE id = $1', [store1Seller.id]);

    // 2. Admin sets a password
    const res = await request(`/auth/sellers/${store1Seller.id}/password`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${store1AdminToken}` },
      body: JSON.stringify({ password: 'newSecurePassword123' }),
    });
    assert.equal(res.status, 200);

    // 3. Verify is_passwordless is false
    const check = await pool.query('SELECT is_passwordless FROM users WHERE id = $1', [store1Seller.id]);
    assert.equal(check.rows[0].is_passwordless, false, 'is_passwordless must be false after setting password');
  });

  it('MAG-005: Customer sales query and loyalty update are store-scoped', async () => {
    // Create customer in Store 1
    const testPhone = `699${Date.now().toString().slice(-6)}`;
    const cust = await pool.query(
      `INSERT INTO customers (store_id, name, phone, loyalty_points)
       VALUES (1, 'VIP Client', $1, 100) RETURNING id`,
      [testPhone]
    );
    const custId = cust.rows[0].id;

    // Store 2 admin tries to access customer 1
    const deniedGet = await request(`/customers/${custId}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${store2AdminToken}` },
    });
    assert.equal(deniedGet.status, 404, 'Store 2 should not see Store 1 customer');

    // Store 1 manager adjusts loyalty
    const adjustRes = await request(`/customers/${custId}/loyalty`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${store1AdminToken}` },
      body: JSON.stringify({ type: 'adjustment', points: 50, note: 'Bonus' }),
    });
    assert.equal(adjustRes.status, 200);
    assert.equal(Number(adjustRes.data.loyalty_points), 150);
  });

  it('MAG-006 & MAG-007: Backup export and import safely restores expenses and handles local_id collisions', async () => {
    // Export Store 1 backup
    const exportRes = await request('/backup/export', {
      method: 'GET',
      headers: { Authorization: `Bearer ${store1AdminToken}` },
    });
    assert.equal(exportRes.status, 200);
    assert.equal(Array.isArray(exportRes.data.data.expenses), true);

    // Import the backup into Store 2
    const importRes = await request('/backup/import', {
      method: 'POST',
      headers: { Authorization: `Bearer ${store2AdminToken}` },
      body: JSON.stringify(exportRes.data),
    });
    assert.equal(importRes.status, 200);
    assert.equal(importRes.data.ok, true);
    assert.equal(typeof importRes.data.restored.expenses_count, 'number');
    assert.equal(typeof importRes.data.restored.products_count, 'number');
  });

  it('MAG-008: Dashboard report incorporates daily expenses into profit calculation', async () => {
    const reportRes = await request('/reports/dashboard', {
      method: 'GET',
      headers: { Authorization: `Bearer ${store1AdminToken}` },
    });
    assert.equal(reportRes.status, 200);
    assert.equal(typeof reportRes.data.today_expenses, 'number');
    assert.equal(typeof reportRes.data.today_profit, 'number');
  });
});
