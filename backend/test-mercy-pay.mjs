/**
 * MERCY PAY PAYMENT GATEWAY — LIVE SANDBOX, PG INTEGRATION & SECURITY SUITE
 *
 * Verifies:
 *   1. Phone normalization, provider mapping, key mode detection & masking
 *   2. Cryptographic HMAC-SHA256 webhook signature verification (valid, rotation,
 *      tampered body, wrong secret, >5min replay rejection)
 *   3. Live Mercy Pay Sandbox API via isolated PostgreSQL 16 DB:
 *      - GET /api/payments/account (merchant profile, wallets, operators)
 *      - GET /api/payments/status (cashier-safe, zero secrets/balances)
 *      - Strict RBAC (seller 403 on admin/manager routes; manager 403 on config/refund/payout)
 *      - Live POST /api/payments/checkout-session (real cs_... + mercy-pay.com URL)
 *      - Live POST /api/payments/payment-link linked to a customer due + wa.me link
 *      - Live GET /api/payments/transactions/:id/status + cross-store isolation (404)
 *      - Signed webhook settlement (rejects bad sig 401, settles due atomically,
 *        deduplicates duplicate MercyPay-Event-Id deliveries)
 *      - Backup export strips mercy_pay_api_key & mercy_pay_webhook_secret
 */

import assert from 'node:assert';
import crypto from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';
import dotenv from 'dotenv';

dotenv.config();
const require = createRequire(import.meta.url);

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const mercy = require('./lib/mercyPay.js');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  \u2713 ${name}`);
  } catch (err) {
    failed++;
    console.log(`  \u2717 ${name}\n      ${err?.stack || err?.message || err}`);
  }
}

console.log('====================================================');
console.log(' MAGIDA MERCY PAY GATEWAY INTEGRATION & SECURITY');
console.log('====================================================\n');
console.log('[1] Client Helpers & Cryptographic Webhook Verification');

await test('normalizes Cameroon mobile numbers and maps providers accurately', () => {
  assert.strictEqual(mercy.normalizeMercyPhone('659 24 89 52', 'CMR'), '237659248952');
  assert.strictEqual(mercy.normalizeMercyPhone('+237 670-00-00-00', 'CMR'), '237670000000');
  assert.strictEqual(mercy.resolveMercyProvider('momo', 'CMR'), 'MTN_MOMO_CMR');
  assert.strictEqual(mercy.resolveMercyProvider('om', 'CMR'), 'ORANGE_CMR');
  assert.strictEqual(mercy.resolveMercyProvider('ORANGE_CMR', 'CMR'), 'ORANGE_CMR');
  assert.strictEqual(mercy.detectKeyMode('mp_sandbox_abc123456'), 'sandbox');
  assert.strictEqual(mercy.detectKeyMode('mp_live_xyz987654'), 'live');
  assert.strictEqual(mercy.detectKeyMode('sk_invalid'), null);
  const masked = mercy.maskApiKey('mp_sandbox_1234567890abcdef');
  assert.ok(masked.startsWith('mp_sandbox_') && !masked.includes('1234567890abcdef'));
});

await test('verifyWebhookSignature validates HMAC-SHA256, secret rotation, tampering & 5-min replay', () => {
  const secret = 'whsec_test_secret_0123456789';
  const raw = JSON.stringify({ id: 'evt_1', type: 'payment.succeeded', data: { id: 'pay_1', amount: 5000 } });
  const nowSec = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', secret).update(`${nowSec}.${raw}`, 'utf8').digest('hex');

  assert.strictEqual(mercy.verifyWebhookSignature(raw, `t=${nowSec},v1=${sig}`, secret).ok, true);
  // Multi-v1 rotation header
  assert.strictEqual(mercy.verifyWebhookSignature(raw, `t=${nowSec},v1=deadbeef,v1=${sig}`, secret).ok, true);
  // Tampered payload
  assert.strictEqual(mercy.verifyWebhookSignature(`${raw} `, `t=${nowSec},v1=${sig}`, secret).ok, false);
  // Wrong secret
  assert.strictEqual(mercy.verifyWebhookSignature(raw, `t=${nowSec},v1=${sig}`, 'whsec_other').ok, false);
  // Expired timestamp (> 5 minutes old)
  const oldTs = nowSec - 600;
  const oldSig = crypto.createHmac('sha256', secret).update(`${oldTs}.${raw}`, 'utf8').digest('hex');
  const stale = mercy.verifyWebhookSignature(raw, `t=${oldTs},v1=${oldSig}`, secret);
  assert.strictEqual(stale.ok, false);
  assert.strictEqual(stale.reason, 'timestamp_out_of_tolerance');
});

const sourceUrl = process.env.DATABASE_URL;
const liveSandboxKey = process.env.MERCY_PAY_API_KEY;
if (!sourceUrl || !liveSandboxKey) {
  console.log('\nSKIP [2]: DATABASE_URL or MERCY_PAY_API_KEY not set; skipping live Postgres + Sandbox tests.');
  console.log(`\n${passed} checks passed${failed ? `, ${failed} failed` : ''}.`);
  process.exit(failed ? 1 : 0);
}

const { Client } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const dbName = `magida_mercy_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
{
  const admin = new Client({ connectionString: sourceUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
}
const isolatedUrl = new URL(sourceUrl);
isolatedUrl.pathname = `/${dbName}`;
process.env.DATABASE_URL = isolatedUrl.toString();

const pool = require('./db.js');
const { runMigrations } = require('./lib/migrate.js');
const { app } = require('./server.js');

await runMigrations(3, 500);

const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

async function apiCall(path, { method = 'GET', token, body, headers = {} } = {}) {
  const raw = body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: raw,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json };
}

try {
  console.log('\n[2] Live Mercy Pay Sandbox + PostgreSQL 16 Integration & Security');
  const storeA = (await pool.query("INSERT INTO stores (name, currency, setup_completed) VALUES ('Mercy Shop A', 'XAF', true) RETURNING id")).rows[0].id;
  const storeB = (await pool.query("INSERT INTO stores (name, currency, setup_completed) VALUES ('Mercy Shop B', 'XAF', true) RETURNING id")).rows[0].id;
  const hash = await bcrypt.hash('pass1234', 10);
  const mkUser = async (store, name, email, role) =>
    (await pool.query('INSERT INTO users (store_id, name, email, password_hash, role, active) VALUES ($1,$2,$3,$4,$5,true) RETURNING id', [store, name, email, hash, role])).rows[0].id;
  const adminA = await mkUser(storeA, 'Admin A', 'ma@a.cm', 'admin');
  const managerA = await mkUser(storeA, 'Mgr A', 'mm@a.cm', 'manager');
  const sellerA = await mkUser(storeA, 'Seller A', 'ms@a.cm', 'seller');
  const adminB = await mkUser(storeB, 'Admin B', 'mb@b.cm', 'admin');
  const sign = (id, store, role) => jwt.sign({ id, store_id: store, role, tv: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const tokAdminA = sign(adminA, storeA, 'admin');
  const tokMgrA = sign(managerA, storeA, 'manager');
  const tokSellerA = sign(sellerA, storeA, 'seller');
  const tokAdminB = sign(adminB, storeB, 'admin');

  const webhookSecret = 'whsec_magida_test_99887766';

  await test('PUT /api/payments/config verifies live Mercy Pay sandbox key and enforces Admin-only RBAC', async () => {
    const sellerForb = await apiCall('/api/payments/config', { method: 'PUT', token: tokSellerA, body: { api_key: liveSandboxKey } });
    assert.strictEqual(sellerForb.status, 403);
    const mgrForb = await apiCall('/api/payments/config', { method: 'PUT', token: tokMgrA, body: { api_key: liveSandboxKey } });
    assert.strictEqual(mgrForb.status, 403);
    const badKey = await apiCall('/api/payments/config', { method: 'PUT', token: tokAdminA, body: { api_key: 'bad_key' } });
    assert.strictEqual(badKey.status, 400);

    const ok = await apiCall('/api/payments/config', {
      method: 'PUT',
      token: tokAdminA,
      body: { api_key: liveSandboxKey, webhook_secret: webhookSecret, enabled: true },
    });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.strictEqual(ok.body.configured, true);
    assert.strictEqual(ok.body.mode, 'sandbox');
    assert.strictEqual(ok.body.webhook_secret_configured, true);
    assert.ok(ok.body.merchant?.name, 'live merchant profile must be returned');
  });

  await test('GET /api/payments/status is POS-safe for sellers and never leaks secrets or balances', async () => {
    const res = await apiCall('/api/payments/status', { token: tokSellerA });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.active, true);
    assert.strictEqual(res.body.mode, 'sandbox');
    assert.ok(Array.isArray(res.body.operators) && res.body.operators.length >= 2);
    const raw = JSON.stringify(res.body);
    assert.ok(!raw.includes(liveSandboxKey) && !raw.includes('available_balance') && !raw.includes(webhookSecret));
  });

  await test('GET /api/payments/account returns live merchant profile, wallets & operators and rejects sellers (403)', async () => {
    const forb = await apiCall('/api/payments/account', { token: tokSellerA });
    assert.strictEqual(forb.status, 403);

    const res = await apiCall('/api/payments/account', { token: tokAdminA });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.account.merchant.status, 'active');
    assert.ok(Array.isArray(res.body.account.wallets) && res.body.account.wallets.length >= 1);
    assert.ok(!JSON.stringify(res.body).includes(liveSandboxKey), 'raw API key must never appear in response');
  });

  let createdSessionId = null;
  await test('POST /api/payments/checkout-session creates a live Mercy Pay sandbox checkout URL & persists locally', async () => {
    const res = await apiCall('/api/payments/checkout-session', {
      method: 'POST',
      token: tokSellerA,
      body: {
        amount: 2500,
        currency: 'XAF',
        description: 'MAGIDA Integration Test Checkout',
        preferred_payment_method: 'mobile_money',
        payer_phone: '659248952',
      },
    });
    assert.strictEqual(res.status, 201, JSON.stringify(res.body));
    assert.ok(res.body.checkout_url && res.body.checkout_url.startsWith('https://mercy-pay.com/'));
    assert.ok(res.body.transaction.gateway_id.startsWith('cs_'));
    createdSessionId = res.body.transaction.gateway_id;
  });

  await test('GET /api/payments/transactions/:id/status polls live Mercy Pay & isolates stores (Store B gets 404)', async () => {
    const cross = await apiCall(`/api/payments/transactions/${encodeURIComponent(createdSessionId)}/status`, { token: tokAdminB });
    assert.strictEqual(cross.status, 404);

    const ok = await apiCall(`/api/payments/transactions/${encodeURIComponent(createdSessionId)}/status`, { token: tokSellerA });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.ok(['pending', 'processing', 'succeeded', 'expired'].includes(ok.body.status));
  });

  let dueId = null;
  let dueSessionId = null;
  await test('POST /api/payments/payment-link creates a live Mercy Pay link + WhatsApp link for a customer due', async () => {
    const dueR = await pool.query(
      `INSERT INTO dues (store_id, due_type, party_name, party_phone, total_amount, amount_paid, balance_due, status, reference)
       VALUES ($1,'receivable','Client Paul','659248952',10000,0,10000,'unpaid','INV-MERCY-1') RETURNING id`,
      [storeA]
    );
    dueId = dueR.rows[0].id;

    const sellerForb = await apiCall('/api/payments/payment-link', { method: 'POST', token: tokSellerA, body: { due_id: dueId } });
    assert.strictEqual(sellerForb.status, 403);

    const res = await apiCall('/api/payments/payment-link', { method: 'POST', token: tokMgrA, body: { due_id: dueId } });
    assert.strictEqual(res.status, 201, JSON.stringify(res.body));
    assert.ok(res.body.url && res.body.url.startsWith('https://mercy-pay.com/'));
    assert.ok(res.body.whatsapp_url && res.body.whatsapp_url.startsWith('https://wa.me/237659248952?text='));
    dueSessionId = res.body.transaction.gateway_id;
  });

  await test('Signed Mercy Pay webhook rejects invalid signatures (401), atomically settles linked due & deduplicates retries', async () => {
    const eventPayload = {
      id: `evt_test_${crypto.randomBytes(6).toString('hex')}`,
      object: 'event',
      type: 'payment.succeeded',
      livemode: false,
      data: {
        id: `pay_test_${crypto.randomBytes(6).toString('hex')}`,
        object: 'payment',
        checkout_session: dueSessionId,
        amount: 10000,
        fee_amount: 350,
        net_amount: 9650,
        currency: 'XAF',
        payment_method: 'mobile_money',
        mobile_money_provider: 'ORANGE_CMR',
        status: 'succeeded',
        metadata: { magida_store_id: String(storeA), magida_due_id: String(dueId) },
      },
    };
    const raw = JSON.stringify(eventPayload);
    const nowSec = Math.floor(Date.now() / 1000);

    // 1. Bad signature -> 401
    const bad = await apiCall(`/api/payments/webhook/${storeA}`, {
      method: 'POST',
      body: raw,
      headers: { 'MercyPay-Signature': `t=${nowSec},v1=0000000000000000000000000000000000000000000000000000000000000000`, 'MercyPay-Event-Id': eventPayload.id },
    });
    assert.strictEqual(bad.status, 401);

    // 2. Valid signature -> settles due to paid!
    const validSig = crypto.createHmac('sha256', webhookSecret).update(`${nowSec}.${raw}`, 'utf8').digest('hex');
    const good = await apiCall(`/api/payments/webhook/${storeA}`, {
      method: 'POST',
      body: raw,
      headers: { 'MercyPay-Signature': `t=${nowSec},v1=${validSig}`, 'MercyPay-Event-Id': eventPayload.id, 'MercyPay-Event-Type': 'payment.succeeded' },
    });
    assert.strictEqual(good.status, 200, JSON.stringify(good.body));
    assert.strictEqual(good.body.reconciled?.due_settled, true);

    const dueAfter = (await pool.query('SELECT status, amount_paid, balance_due FROM dues WHERE id = $1', [dueId])).rows[0];
    assert.strictEqual(dueAfter.status, 'paid');
    assert.strictEqual(Number(dueAfter.amount_paid), 10000);
    assert.strictEqual(Number(dueAfter.balance_due), 0);

    // 3. Duplicate webhook retry -> acknowledged idempotently without double-inserting due_payments
    const dup = await apiCall(`/api/payments/webhook/${storeA}`, {
      method: 'POST',
      body: raw,
      headers: { 'MercyPay-Signature': `t=${nowSec},v1=${validSig}`, 'MercyPay-Event-Id': eventPayload.id },
    });
    assert.strictEqual(dup.status, 200);
    assert.strictEqual(dup.body.duplicate, true);
    const payCount = (await pool.query('SELECT COUNT(*)::int AS c FROM due_payments WHERE due_id = $1', [dueId])).rows[0].c;
    assert.strictEqual(payCount, 1);
  });

  await test('Backup export strips mercy_pay_api_key and mercy_pay_webhook_secret completely', async () => {
    const exp = await apiCall('/api/backup/export', { token: tokAdminA });
    assert.strictEqual(exp.status, 200);
    const serialized = JSON.stringify(exp.body);
    assert.strictEqual(exp.body.data.store.mercy_pay_api_key, undefined);
    assert.strictEqual(exp.body.data.store.mercy_pay_webhook_secret, undefined);
    assert.ok(!serialized.includes(liveSandboxKey), 'Mercy Pay API key must NEVER appear in backup exports');
    assert.ok(!serialized.includes(webhookSecret), 'Mercy Pay webhook secret must NEVER appear in backup exports');
  });

  await test('Refund and Payout endpoints strictly enforce Admin-only RBAC', async () => {
    const rMgr = await apiCall(`/api/payments/transactions/${encodeURIComponent(createdSessionId)}/refund`, { method: 'POST', token: tokMgrA, body: {} });
    const pMgr = await apiCall('/api/payments/payouts', { method: 'POST', token: tokMgrA, body: { amount: 1000, provider: 'momo', phone: '670000000' } });
    assert.strictEqual(rMgr.status, 403);
    assert.strictEqual(pMgr.status, 403);
  });
} finally {
  server.close();
  await pool.end().catch(() => {});
  const admin = new Client({ connectionString: sourceUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await admin.end();
}

console.log(`\n${passed} checks passed${failed ? `, ${failed} failed` : ''}.`);
if (failed) process.exit(1);
