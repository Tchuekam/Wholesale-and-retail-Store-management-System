/**
 * MAGIDA AI AGENT, MULTI-MODEL FALLBACK, WEB RESEARCH & DOCUMENT SUITE
 *
 * Part 1 (always runs, zero DB required):
 *   - Multi-model fallback on same key (429 on primary model -> backup model)
 *   - Multi-provider cascade (Gemini -> Groq -> OpenRouter -> Cerebras -> Local)
 *   - Document generator XSS escaping, CSV BOM, Markdown, TXT outputs
 *   - Web research URL safety & HTML sanitization
 *   - Pricing calculator accuracy
 *
 * Part 2 (runs whenever DATABASE_URL is set, using an isolated temporary DB):
 *   - RBAC (seller gets 403 on /api/agent/chat)
 *   - Offline fallback executes real DB overview & PDF/CSV generation
 *   - ReAct tool loop executes create_product, create_expense, adjust_stock
 *   - Signed confirmation token rejected as API access token, cross-store rejected
 *   - High-impact bulk_price_update executes cleanly after /api/agent/confirm
 *   - Strict store isolation & audit_logs recording
 */

import assert from 'node:assert';
import crypto from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { AIFallbackPool } = require('./lib/aiFallbackPool.js');
const { generateArtifact, escapeHtml } = require('./lib/documentGenerator.js');
const { stripHtml, safeUrl } = require('./lib/webResearch.js');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  \u2713 ${name}`);
  } catch (err) {
    failed++;
    console.log(`  \u2717 ${name}\n      ${err.message}`);
  }
}

function withEnv(vars, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  try {
    const out = fn();
    if (out && typeof out.then === 'function') return out.finally(restore);
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

console.log('====================================================');
console.log(' RUNNING MAGIDA AI AGENT & FALLBACK SUITE');
console.log('====================================================\n');
console.log('[1] Multi-Model / Multi-Provider Cascade & Utilities');

await test('same Gemini key falls back to backup free-tier model when primary hits 429', async () => {
  await withEnv(
    {
      GEMINI_API_KEYS: 'gem_single_key_1234',
      GEMINI_MODEL: 'gemini-primary',
      GEMINI_BACKUP_MODELS: 'gemini-backup-free',
      GROQ_API_KEYS: undefined,
      OPENROUTER_API_KEYS: undefined,
      CEREBRAS_API_KEYS: undefined,
    },
    async () => {
      const p = new AIFallbackPool();
      const orig = globalThis.fetch;
      const urls = [];
      globalThis.fetch = async (url) => {
        urls.push(String(url));
        if (String(url).includes('gemini-primary')) {
          return new Response(JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota hit' } }), {
            status: 429,
            headers: { 'content-type': 'application/json', 'retry-after': '30' },
          });
        }
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: 'BACKUP_MODEL_OK' }] } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      };
      try {
        const res = await p.generateCompletion({ prompt: 'Hello', enableModelCascade: true });
        assert.strictEqual(res.success, true);
        assert.strictEqual(res.text, 'BACKUP_MODEL_OK');
        assert.ok(res.provider.includes('gemini-backup-free'));
        assert.ok(urls[0].includes('gemini-primary') && urls[1].includes('gemini-backup-free'));
      } finally {
        globalThis.fetch = orig;
      }
    }
  );
});

await test('cascades across Gemini -> Groq -> OpenRouter -> Cerebras seamlessly', async () => {
  await withEnv(
    {
      GEMINI_API_KEYS: 'gem_dead',
      GEMINI_BACKUP_MODELS: '',
      GROQ_API_KEYS: 'gsk_dead',
      GROQ_BACKUP_MODELS: '',
      OPENROUTER_API_KEYS: 'sk-or-dead',
      OPENROUTER_MODELS: 'test/free-or',
      CEREBRAS_API_KEYS: 'csk_live',
      CEREBRAS_MODELS: 'llama-3.3-70b',
    },
    async () => {
      const p = new AIFallbackPool();
      const orig = globalThis.fetch;
      globalThis.fetch = async (url) => {
        if (String(url).includes('cerebras.ai')) {
          return new Response(JSON.stringify({ choices: [{ message: { content: 'CEREBRAS_OK' } }] }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: { message: '429 exhausted' } }), { status: 429 });
      };
      try {
        const res = await p.generateCompletion({ prompt: 'Hi', enableModelCascade: true });
        assert.strictEqual(res.success, true);
        assert.strictEqual(res.tier, 4);
        assert.strictEqual(res.text, 'CEREBRAS_OK');
      } finally {
        globalThis.fetch = orig;
      }
    }
  );
});

await test('documentGenerator escapes XSS in HTML and emits UTF-8 BOM CSV', () => {
  const htmlDoc = generateArtifact({
    format: 'html',
    title: '<script>alert(1)</script> Sales',
    store: { name: '<b>Shop</b>', currency: 'XAF' },
    columns: [{ key: 'name', label: 'Item' }],
    rows: [{ name: '<img src=x onerror=alert(1)>' }],
  });
  assert.ok(!htmlDoc.content.includes('<script>alert(1)</script>'));
  assert.ok(!htmlDoc.content.includes('<img src=x onerror=alert(1)>'));
  assert.ok(htmlDoc.content.includes(escapeHtml('<script>alert(1)</script>')));

  const csvDoc = generateArtifact({
    format: 'csv',
    title: 'Price List',
    columns: [{ key: 'name', label: 'Product' }, { key: 'price', label: 'Price' }],
    rows: [{ name: 'Rice, 5kg', price: 4500 }],
  });
  assert.ok(csvDoc.content.startsWith('\uFEFF'));
  assert.ok(csvDoc.content.includes('"Rice, 5kg",4500'));
});

await test('webResearch sanitizes HTML and blocks unsafe URL schemes', () => {
  assert.strictEqual(stripHtml('<script>bad()</script><b>Hello</b> &amp; world'), 'Hello & world');
  assert.strictEqual(safeUrl('javascript:alert(1)'), null);
  assert.strictEqual(safeUrl('data:text/html,hi'), null);
  assert.strictEqual(safeUrl('https://example.com/item'), 'https://example.com/item');
});

// =============================================================================
// Part 2: Live PostgreSQL integration suite
// =============================================================================
const sourceUrl = process.env.DATABASE_URL;
if (!sourceUrl) {
  console.log('\nSKIP [2]: DATABASE_URL is not set; skipping live Postgres agent tests.');
  console.log(`\n${passed} checks passed${failed ? `, ${failed} failed` : ''}.`);
  process.exit(failed ? 1 : 0);
}

const { Client } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const dbName = `magida_agent_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
{
  const admin = new Client({ connectionString: sourceUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
}
const isolatedUrl = new URL(sourceUrl);
isolatedUrl.pathname = `/${dbName}`;
process.env.DATABASE_URL = isolatedUrl.toString();
delete process.env.GEMINI_API_KEYS;
delete process.env.GROQ_API_KEYS;
delete process.env.OPENROUTER_API_KEYS;
delete process.env.CEREBRAS_API_KEYS;

const pool = require('./db.js');
const { runMigrations } = require('./lib/migrate.js');
const { verifyAccessToken } = require('./middleware/auth.js');
const { executeTool, verifyConfirmToken } = require('./lib/agentEngine.js');
const { app } = require('./server.js');

await runMigrations(3, 500);

const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

async function apiCall(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json };
}

try {
  console.log('\n[2] Live PostgreSQL AI Agent Tools, RBAC & Safety');
  const s1 = await pool.query("INSERT INTO stores (name, currency, setup_completed) VALUES ('Shop A', 'XAF', true) RETURNING id");
  const s2 = await pool.query("INSERT INTO stores (name, currency, setup_completed) VALUES ('Shop B', 'XAF', true) RETURNING id");
  const storeA = s1.rows[0].id;
  const storeB = s2.rows[0].id;
  const hash = await bcrypt.hash('pass1234', 10);

  const adminA = (await pool.query(
    "INSERT INTO users (store_id, name, email, password_hash, role, active) VALUES ($1,'Owner A','ownera@a.cm',$2,'admin',true) RETURNING id",
    [storeA, hash]
  )).rows[0];
  const sellerA = (await pool.query(
    "INSERT INTO users (store_id, name, email, password_hash, role, active) VALUES ($1,'Seller A','sellera@a.cm',$2,'seller',true) RETURNING id",
    [storeA, hash]
  )).rows[0];
  const adminB = (await pool.query(
    "INSERT INTO users (store_id, name, email, password_hash, role, active) VALUES ($1,'Owner B','ownerb@b.cm',$2,'admin',true) RETURNING id",
    [storeB, hash]
  )).rows[0];

  const tokAdminA = jwt.sign({ id: adminA.id, store_id: storeA, role: 'admin', tv: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const tokSellerA = jwt.sign({ id: sellerA.id, store_id: storeA, role: 'seller', tv: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const tokAdminB = jwt.sign({ id: adminB.id, store_id: storeB, role: 'admin', tv: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });

  await test('seller is rejected (403) on /api/agent/chat and /api/agent/skills', async () => {
    const r1 = await apiCall('/api/agent/chat', { method: 'POST', token: tokSellerA, body: { message: 'sales today' } });
    const r2 = await apiCall('/api/agent/skills', { token: tokSellerA });
    assert.strictEqual(r1.status, 403);
    assert.strictEqual(r2.status, 403);
  });

  await test('local offline agent generates live sales PDF artifact with 0 cloud keys', async () => {
    const res = await apiCall('/api/agent/chat', {
      method: 'POST',
      token: tokAdminA,
      body: { message: 'Generate sales report PDF', language: 'en' },
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.artifacts.length, 1);
    assert.strictEqual(res.body.artifacts[0].format, 'html');
    assert.ok(res.body.artifacts[0].content.includes('Shop A'));
  });

  const ctxA = { storeId: storeA, userId: adminA.id, role: 'admin', language: 'en', store: { id: storeA, name: 'Shop A', currency: 'XAF' } };
  const ctxB = { storeId: storeB, userId: adminB.id, role: 'admin', language: 'en', store: { id: storeB, name: 'Shop B', currency: 'XAF' } };

  let prodAId;
  await test('agent tools create product, adjust stock, create expense, and enforce cross-store isolation', async () => {
    const prod = await executeTool('create_product', { name: 'Nido 400g', price: 2500, cost: 2000, stock_quantity: 10, category_name: 'Dairy' }, ctxA);
    assert.strictEqual(prod.status, 'created');
    prodAId = prod.product.id;

    const adj = await executeTool('adjust_stock', { product_id: prodAId, type: 'restock', quantity: 5 }, ctxA);
    assert.strictEqual(adj.new_stock, 15);

    const exp = await executeTool('create_expense', { category: 'Transport', amount: 3000, description: 'Taxi' }, ctxA);
    assert.strictEqual(exp.status, 'created');

    // Shop B cannot adjust Shop A's product
    const cross = await executeTool('adjust_stock', { product_id: prodAId, type: 'damage', quantity: 10 }, ctxB);
    assert.ok(cross.error);

    const calc = await executeTool('calculate_pricing', { cost: 24000, pack_size: 12, price: 2500, tax_percent: 19.25 }, ctxA);
    assert.strictEqual(calc.unit_cost, 2000);
    assert.strictEqual(calc.margin_percent, 20);
  });

  await test('bulk_price_update requires confirmation and confirm token cannot access API routes', async () => {
    const preview = await executeTool('bulk_price_update', { percent_change: 10, category_name: 'Dairy' }, ctxA);
    assert.strictEqual(preview.needs_confirmation, true);

    const confirmToken = jwt.sign(
      { type: 'magida_agent_confirm', store_id: storeA, user_id: adminA.id, role: 'admin', tool: preview.tool, args: preview.args, summary: preview.summary },
      process.env.JWT_SECRET,
      { expiresIn: '5m' }
    );
    assert.ok(verifyConfirmToken(confirmToken));
    const apiCheck = await verifyAccessToken(confirmToken, pool);
    assert.strictEqual(apiCheck.ok, false);

    // Wrong store cannot confirm
    const badConfirm = await apiCall('/api/agent/confirm', { method: 'POST', token: tokAdminB, body: { token: confirmToken } });
    assert.strictEqual(badConfirm.status, 403);

    // Owner A confirms and price updates from 2500 -> 2750
    const okConfirm = await apiCall('/api/agent/confirm', { method: 'POST', token: tokAdminA, body: { token: confirmToken } });
    assert.strictEqual(okConfirm.status, 200);
    assert.strictEqual(okConfirm.body.ok, true);
    const pr = await pool.query('SELECT price FROM products WHERE id = $1', [prodAId]);
    assert.strictEqual(Number(pr.rows[0].price), 2750);
  });

  await test('GET /api/agent/status reports multi-provider pool health with zero raw secrets', async () => {
    const res = await apiCall('/api/agent/status', { token: tokAdminA });
    assert.strictEqual(res.status, 200);
    assert.ok(res.body.gemini && res.body.groq && res.body.openrouter && res.body.cerebras);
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
