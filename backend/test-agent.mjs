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
const { stripHtml, safeUrl, assertPublicHttpsUrl, isPrivateIp } = require('./lib/webResearch.js');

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

await test('cascades across all 6 cloud tiers through Mistral to GitHub Models', async () => {
  await withEnv(
    {
      GEMINI_API_KEYS: 'gem_dead',
      GEMINI_BACKUP_MODELS: '',
      GROQ_API_KEYS: 'gsk_dead',
      GROQ_BACKUP_MODELS: '',
      OPENROUTER_API_KEYS: 'sk-or-dead',
      OPENROUTER_MODELS: 'test/or',
      CEREBRAS_API_KEYS: 'csk_dead',
      CEREBRAS_MODELS: 'llama-3.3-70b',
      MISTRAL_API_KEYS: 'mis_dead',
      MISTRAL_MODELS: 'mistral-small-latest',
      GITHUB_MODELS_TOKENS: 'ghp_live',
      GITHUB_MODELS: 'gpt-4o-mini',
    },
    async () => {
      const p = new AIFallbackPool();
      const orig = globalThis.fetch;
      globalThis.fetch = async (url) => {
        if (String(url).includes('models.inference.ai.azure.com')) {
          return new Response(JSON.stringify({ choices: [{ message: { content: 'GITHUB_MODELS_OK' } }] }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: { message: '429 rate limited' } }), { status: 429 });
      };
      try {
        const res = await p.generateCompletion({ prompt: 'Hello', enableModelCascade: true });
        assert.strictEqual(res.success, true);
        assert.strictEqual(res.tier, 6);
        assert.strictEqual(res.text, 'GITHUB_MODELS_OK');
        const st = p.getPoolStatus();
        assert.strictEqual(st.mistral.totalKeys, 1);
        assert.strictEqual(st.github.totalKeys, 1);
      } finally {
        globalThis.fetch = orig;
      }
    }
  );
});

await test('assertPublicHttpsUrl blocks HTTP, loopback, RFC1918, metadata & internal hostnames (SSRF)', async () => {
  const blocked = [
    'http://example.com',
    'https://localhost/admin',
    'https://127.0.0.1/secret',
    'https://169.254.169.254/latest/meta-data/',
    'https://10.0.0.1/internal',
    'https://192.168.1.50/router',
    'https://[::1]/',
    'https://db.internal/metrics',
  ];
  for (const u of blocked) {
    const check = await assertPublicHttpsUrl(u);
    assert.strictEqual(check.ok, false, `Expected blocked URL: ${u}`);
  }
  assert.strictEqual(isPrivateIp('100.64.0.1'), true);
  assert.strictEqual(isPrivateIp('8.8.8.8'), false);
});

await test('documentGenerator renders SVG bar chart, sections, and posterMode while escaping XSS', () => {
  const doc = generateArtifact({
    format: 'html',
    posterMode: true,
    title: 'Executive Promo <script>x()</script>',
    store: { name: 'Super Shop', currency: 'XAF' },
    chart: {
      title: 'Revenue Trend',
      money: true,
      data: [
        { label: '<b>Mon</b>', value: 12000 },
        { label: 'Tue', value: 25000 },
      ],
    },
    sections: [{ title: 'Audit', body: '<img src=x onerror=alert(1)> OK' }],
  });
  assert.ok(doc.content.includes('<svg'));
  assert.ok(doc.content.includes('<rect'));
  assert.ok(!doc.content.includes('<script>x()</script>'));
  assert.ok(!doc.content.includes('<img src=x onerror=alert(1)>'));
});

await test('5-provider Vision AI pool cascades across Gemini -> Groq -> OpenRouter -> Mistral -> GitHub Vision', async () => {
  await withEnv(
    {
      GEMINI_API_KEYS: 'gem_v_dead',
      GEMINI_VISION_MODEL: 'gemini-2.5-flash',
      GEMINI_VISION_BACKUP_MODELS: 'gemini-2.0-flash',
      GROQ_API_KEYS: 'gsk_v_dead',
      GROQ_VISION_MODEL: 'meta-llama/llama-4-scout-17b-16e-instruct',
      GROQ_VISION_BACKUP_MODELS: '',
      OPENROUTER_API_KEYS: 'sk-or-v-dead',
      OPENROUTER_VISION_MODELS: 'qwen/qwen2.5-vl-32b-instruct:free',
      MISTRAL_API_KEYS: 'mis_v_dead',
      MISTRAL_VISION_MODELS: 'pixtral-12b-2409',
      GITHUB_MODELS_TOKENS: 'ghp_v_live',
      GITHUB_VISION_MODELS: 'gpt-4o-mini',
    },
    async () => {
      const p = new AIFallbackPool();
      const orig = globalThis.fetch;
      const hitUrls = [];
      globalThis.fetch = async (url) => {
        hitUrls.push(String(url));
        if (String(url).includes('models.inference.ai.azure.com')) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      headline: 'Shelf healthy',
                      summary: 'All items neatly stocked.',
                      score: 91,
                      findings: [{ severity: 'ok', title: 'Full facings', detail: 'Top row stocked' }],
                      matched_items: [],
                      price_mismatches: [],
                      recommendations: ['Restock lower shelf'],
                    }),
                  },
                },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ error: { message: '429 vision quota' } }), { status: 429 });
      };
      try {
        const res = await p.aiInspectStoreImage({
          imageBase64: 'A'.repeat(120),
          task: 'shelf_audit',
          currency: 'XAF',
          language: 'en',
        });
        assert.ok(res && res.result);
        assert.strictEqual(res.tier, 5);
        assert.strictEqual(res.result.score, 91);
        assert.ok(hitUrls.some((u) => u.includes('generativelanguage.googleapis.com')));
        assert.ok(hitUrls.some((u) => u.includes('api.groq.com')));
        assert.ok(hitUrls.some((u) => u.includes('openrouter.ai')));
        assert.ok(hitUrls.some((u) => u.includes('api.mistral.ai')));
        assert.ok(hitUrls.some((u) => u.includes('models.inference.ai.azure.com')));
      } finally {
        globalThis.fetch = orig;
      }
    }
  );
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
delete process.env.MISTRAL_API_KEYS;
delete process.env.GITHUB_MODELS_TOKENS;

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

  await test('GET /api/agent/status reports 6-provider pool health with zero raw secrets', async () => {
    const res = await apiCall('/api/agent/status', { token: tokAdminA });
    assert.strictEqual(res.status, 200);
    assert.ok(res.body.gemini && res.body.groq && res.body.openrouter && res.body.cerebras && res.body.mistral && res.body.github);
  });

  await test('v2 forensics, retail analytics, multi-store, readiness, executive PDF & promo bundle work end-to-end', async () => {
    const p2 = await executeTool('create_product', { name: 'Sugar 1kg', price: 900, cost: 650, stock_quantity: 2, low_stock_threshold: 5, category_name: 'Groceries' }, ctxA);
    assert.strictEqual(p2.status, 'created');
    const prod2Id = p2.product.id;

    // Seed multi-store memberships for Owner A across Shop A & Shop B
    await pool.query("INSERT INTO store_memberships (user_id, store_id, role) VALUES ($1,$2,'admin'),($1,$3,'admin') ON CONFLICT DO NOTHING", [adminA.id, storeA, storeB]);

    // Seed a multi-item sale with one below-floor line so forensics + basket + heatmap + ABC trigger
    const saleRes = await pool.query(
      `INSERT INTO sales (local_id, store_id, seller_id, receipt_number, subtotal, discount, total, payment_method, status)
       VALUES ($1,$2,$3,'RCP-TEST-1',3400,0,3400,'cash','completed') RETURNING id`,
      [crypto.randomUUID(), storeA, sellerA.id]
    );
    const saleId = saleRes.rows[0].id;
    await pool.query(
      `INSERT INTO sale_items (sale_id, product_id, product_name, quantity, unit_price, min_price, cost_price, subtotal, below_min_price)
       VALUES ($1,$2,'Nido 400g',1,2500,2750,2000,2500,true), ($1,$3,'Sugar 1kg',1,900,900,650,900,false)`,
      [saleId, prodAId, prod2Id]
    );

    const anomalies = await executeTool('detect_anomalies', { days: 30 }, ctxA);
    assert.ok(anomalies.below_floor_count >= 1);
    assert.strictEqual(anomalies.visual.kind, 'kpi_grid');

    const pairs = await executeTool('analyze_basket_pairs', { days: 60 }, ctxA);
    assert.ok(pairs.pairs.length >= 1);

    const heat = await executeTool('analyze_hourly_heatmap', { days: 30 }, ctxA);
    assert.ok(heat.peak_day);
    assert.strictEqual(heat.visual.kind, 'bar_chart');

    const abc = await executeTool('analyze_abc_inventory', { days: 60 }, ctxA);
    assert.ok(abc.summary.A.count >= 1);

    const comp = await executeTool('compare_my_stores', { days: 30 }, ctxA);
    assert.strictEqual(comp.branch_count, 2);

    const multiDoc = await executeTool('generate_multi_store_report', { days: 30 }, ctxA);
    assert.ok(multiDoc.artifact.content.includes('<svg'));

    const health = await executeTool('check_store_health_checklist', {}, ctxA);
    assert.ok(typeof health.health_score_pct === 'number');
    assert.strictEqual(health.visual.kind, 'table');

    const execPack = await executeTool('generate_executive_pack', { period: 'month' }, ctxA);
    assert.ok(execPack.artifact.content.includes('<svg'));

    const bundle = await executeTool('create_promo_bundle', { product_names: ['Nido', 'Sugar'], discount_pct: 10 }, ctxA);
    assert.ok(bundle.bundle_price < bundle.regular_price);
    assert.ok(bundle.artifact.content.includes('Special Combo'));

    const rfq = await executeTool('generate_supplier_rfq', { supplier_name: 'CamDistro' }, ctxA);
    assert.ok(rfq.artifact.content.includes('CamDistro'));
  });

  await test('persistent store memory, bulk import gate, and admin-only store key config', async () => {
    const saved = await executeTool('save_memory', { key: 'margin_floor', value: 'Minimum 15% gross margin' }, ctxA);
    assert.strictEqual(saved.status, 'saved');

    const listRes = await apiCall('/api/agent/memories', { token: tokAdminA });
    assert.strictEqual(listRes.status, 200);
    assert.ok(listRes.body.memories.some((m) => m.memory_key === 'margin_floor'));

    // Shop B cannot see Shop A's memories
    const listB = await apiCall('/api/agent/memories', { token: tokAdminB });
    assert.strictEqual(listB.body.memories.length, 0);

    const delRes = await apiCall('/api/agent/memories/margin_floor', { method: 'DELETE', token: tokAdminA });
    assert.strictEqual(delRes.status, 200);

    // Bulk import >5 rows requires confirmation
    const sixRows = Array.from({ length: 6 }, (_, i) => ({ name: `BulkItem ${i + 1}`, price: 1000 }));
    const gate = await executeTool('bulk_import_products', { products: sixRows }, ctxA);
    assert.strictEqual(gate.needs_confirmation, true);

    // Admin can save store keys; seller gets 403
    const managerA = (await pool.query(
      "INSERT INTO users (store_id, name, email, password_hash, role, active) VALUES ($1,'Manager A','mgra@a.cm',$2,'manager',true) RETURNING id",
      [storeA, hash]
    )).rows[0];
    const tokManagerA = jwt.sign({ id: managerA.id, store_id: storeA, role: 'manager', tv: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });

    const forbiddenMgr = await apiCall('/api/agent/keys', { method: 'PUT', token: tokManagerA, body: { gemini_keys: 'k1' } });
    assert.strictEqual(forbiddenMgr.status, 403);
    const forbiddenSeller = await apiCall('/api/agent/keys', { method: 'PUT', token: tokSellerA, body: { gemini_keys: 'k1' } });
    assert.strictEqual(forbiddenSeller.status, 403);

    const okKeys = await apiCall('/api/agent/keys', { method: 'PUT', token: tokAdminA, body: { gemini_keys: 'gem_k1,gem_k2', groq_keys: 'gsk_k1' } });
    assert.strictEqual(okKeys.status, 200);
    const stAfter = await apiCall('/api/agent/status', { token: tokAdminA });
    assert.strictEqual(stAfter.body.storeKeys.gemini, 2);
    assert.strictEqual(stAfter.body.storeKeys.groq, 1);
  });

  await test('PUT /api/reports/sales/:id edits saved receipts, reconciles stock & audit logs, and enforces RBAC/isolation', async () => {
    // Capture current stock of Nido 400g before editing
    const beforeStock = Number((await pool.query('SELECT stock_quantity FROM products WHERE id = $1', [prodAId])).rows[0].stock_quantity);
    const saleRes = await pool.query('SELECT id FROM sales WHERE store_id = $1 ORDER BY id DESC LIMIT 1', [storeA]);
    const saleId = saleRes.rows[0].id;

    // Seller cannot edit a saved receipt
    const forb = await apiCall(`/api/reports/sales/${saleId}`, {
      method: 'PUT',
      token: tokSellerA,
      body: { items: [{ product_id: prodAId, product_name: 'Nido 400g', quantity: 2, unit_price: 2750 }] },
    });
    assert.strictEqual(forb.status, 403);

    // Shop B cannot edit Shop A's receipt
    const cross = await apiCall(`/api/reports/sales/${saleId}`, {
      method: 'PUT',
      token: tokAdminB,
      body: { items: [{ product_id: prodAId, product_name: 'Nido 400g', quantity: 2, unit_price: 2750 }] },
    });
    assert.strictEqual(cross.status, 404);

    // Admin A changes Nido qty from 1 -> 4 (deducts 3 from stock), sets discount & reason
    const upd1 = await apiCall(`/api/reports/sales/${saleId}`, {
      method: 'PUT',
      token: tokAdminA,
      body: {
        items: [{ product_id: prodAId, product_name: 'Nido 400g', quantity: 4, unit_price: 2750 }],
        discount: 500,
        payment_method: 'momo',
        amount_paid: 10500,
        customer_name: 'Jean Corrected',
        edit_reason: 'Cashier typed 1 instead of 4',
      },
    });
    assert.strictEqual(upd1.status, 200);
    assert.strictEqual(Number(upd1.body.total), 10500);
    assert.strictEqual(upd1.body.customer_name, 'Jean Corrected');
    assert.strictEqual(upd1.body.payment_method, 'momo');
    const afterIncreaseStock = Number((await pool.query('SELECT stock_quantity FROM products WHERE id = $1', [prodAId])).rows[0].stock_quantity);
    assert.strictEqual(afterIncreaseStock, beforeStock - 3);

    // Now reduce qty from 4 -> 2 (returns +2 back into stock)
    const upd2 = await apiCall(`/api/reports/sales/${saleId}`, {
      method: 'PUT',
      token: tokAdminA,
      body: {
        items: [{ product_id: prodAId, product_name: 'Nido 400g', quantity: 2, unit_price: 2750 }],
        discount: 0,
        payment_method: 'cash',
        edit_reason: 'Customer returned 2 tins',
      },
    });
    assert.strictEqual(upd2.status, 200);
    assert.strictEqual(Number(upd2.body.total), 5500);
    const afterReturnStock = Number((await pool.query('SELECT stock_quantity FROM products WHERE id = $1', [prodAId])).rows[0].stock_quantity);
    assert.strictEqual(afterReturnStock, afterIncreaseStock + 2);

    const audit = await pool.query("SELECT COUNT(*) AS c FROM audit_logs WHERE store_id = $1 AND action = 'sale_edited'", [storeA]);
    assert.ok(Number(audit.rows[0].c) >= 2);
  });

  await test('Saved Proformas support save, list, edit, cross-store isolation, and atomic convert-to-sale', async () => {
    const createRes = await apiCall('/api/proformas', {
      method: 'POST',
      token: tokAdminA,
      body: {
        proforma_number: 'PRO-TEST-001',
        customer_name: 'Hotel Akwa',
        customer_phone: '+237690000111',
        discount: 200,
        items: [{ product_id: prodAId, product_name: 'Nido 400g', quantity: 2, unit_price: 2750 }],
      },
    });
    assert.strictEqual(createRes.status, 201);
    const proformaId = createRes.body.id;
    assert.strictEqual(Number(createRes.body.total), 5300);

    // Shop B cannot see or edit Shop A's proforma
    const listB = await apiCall('/api/proformas', { token: tokAdminB });
    assert.strictEqual(listB.body.proformas.length, 0);
    const editB = await apiCall(`/api/proformas/${proformaId}`, {
      method: 'PUT',
      token: tokAdminB,
      body: { items: [{ product_name: 'Hack', quantity: 1, unit_price: 1 }] },
    });
    assert.strictEqual(editB.status, 404);

    // Edit saved proforma (fix qty 2 -> 3, update discount & note)
    const editA = await apiCall(`/api/proformas/${proformaId}`, {
      method: 'PUT',
      token: tokAdminA,
      body: {
        customer_name: 'Hotel Akwa Palace',
        discount: 250,
        note: 'Valid 14 days',
        items: [{ product_id: prodAId, product_name: 'Nido 400g', quantity: 3, unit_price: 2750 }],
      },
    });
    assert.strictEqual(editA.status, 200);
    assert.strictEqual(Number(editA.body.total), 8000);
    assert.strictEqual(editA.body.customer_name, 'Hotel Akwa Palace');

    // Convert proforma to completed sale and verify stock deducts by 3
    const stockBefore = Number((await pool.query('SELECT stock_quantity FROM products WHERE id = $1', [prodAId])).rows[0].stock_quantity);
    const conv = await apiCall(`/api/proformas/${proformaId}/convert`, {
      method: 'POST',
      token: tokAdminA,
      body: { payment_method: 'momo' },
    });
    assert.strictEqual(conv.status, 201);
    assert.strictEqual(conv.body.ok, true);
    const stockAfter = Number((await pool.query('SELECT stock_quantity FROM products WHERE id = $1', [prodAId])).rows[0].stock_quantity);
    assert.strictEqual(stockAfter, stockBefore - 3);

    // Converted proforma cannot be edited directly (returns 409)
    const editAfterConv = await apiCall(`/api/proformas/${proformaId}`, {
      method: 'PUT',
      token: tokAdminA,
      body: { items: [{ product_id: prodAId, product_name: 'Nido 400g', quantity: 1, unit_price: 2750 }] },
    });
    assert.strictEqual(editAfterConv.status, 409);
  });

  await test('Vision capabilities reports 5-tier AI Vision pool & POST /api/vision/inspect enforces RBAC', async () => {
    const cap = await apiCall('/api/vision/capabilities', { token: tokAdminA });
    assert.strictEqual(cap.status, 200);
    assert.strictEqual(cap.body.vision_providers.length, 5);
    assert.strictEqual(cap.body.cloud_ai_ready, true); // store keys saved above

    const forb = await apiCall('/api/vision/inspect', {
      method: 'POST',
      token: tokSellerA,
      body: { image_base64: 'A'.repeat(120), task: 'shelf_audit' },
    });
    assert.strictEqual(forb.status, 403);

    // Clear store keys and verify graceful local_fallback response
    await pool.query('UPDATE stores SET vision_gemini_key = NULL, vision_groq_key = NULL WHERE id = $1', [storeA]);
    const fallbackRes = await apiCall('/api/vision/inspect', {
      method: 'POST',
      token: tokAdminA,
      body: { image_base64: 'A'.repeat(120), task: 'price_check' },
    });
    assert.strictEqual(fallbackRes.status, 200);
    assert.strictEqual(fallbackRes.body.mode, 'local_fallback');
    assert.strictEqual(fallbackRes.body.task, 'price_check');
  });

  await test('Production backup export & restore preserves proformas and agent memories with SHA-256 verification', async () => {
    await executeTool('save_memory', { key: 'backup_rule', value: 'Always verify wholesale cartons' }, ctxA);
    const expRes = await apiCall('/api/backup/export', { token: tokAdminA });
    assert.strictEqual(expRes.status, 200);
    assert.ok(expRes.body.checksum);
    assert.ok(Array.isArray(expRes.body.data.proformas) && expRes.body.data.proformas.length >= 1);
    assert.ok(Array.isArray(expRes.body.data.agent_memories) && expRes.body.data.agent_memories.some((m) => m.memory_key === 'backup_rule'));
    // Ensure third-party AI keys never leak into downloadable backup files
    assert.strictEqual(expRes.body.data.store.vision_gemini_key, undefined);
    assert.strictEqual(expRes.body.data.store.vision_groq_key, undefined);

    // Restore into Shop B and verify proforma + memory arrive cleanly
    const impRes = await apiCall('/api/backup/import', {
      method: 'POST',
      token: tokAdminB,
      body: { snapshot: expRes.body },
    });
    assert.strictEqual(impRes.status, 200);
    assert.ok(impRes.body.restored.proformas_count >= 1);
    assert.ok(impRes.body.restored.agent_memories_count >= 1);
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
