/**
 * MAGIDA AGENT INTELLIGENCE & AUTONOMY UPGRADE — REGRESSION & INTEGRATION SUITE
 *
 * Part 1 (no DB): dynamic skill routing, token savings, model-tier routing,
 *                 real provider token telemetry, spoken-reply cleaning,
 *                 compact history, tenant-isolated working memory.
 * Part 2 (real PostgreSQL, isolated temp DB, scripted mock LLM):
 *   - Business Brain snapshot & proactive intelligence grounded in seeded SQL
 *   - Autonomous tools: diagnose_profit_leaks, build_replenishment_plan,
 *     prioritize_debt_collection, optimize_product_pricing, run_executive_playbook
 *   - Zero-token deterministic executive playbooks via /api/agent/chat
 *   - Parallel read-only batches, in-batch dedupe, per-turn cache hits,
 *     duplicate-mutation prevention, adaptive "did_you_mean" recovery
 *   - Dynamic tool loading (unrelated tools never sent to the LLM) + discover_skills
 *   - Entity reference continuity ("that product") isolated per store
 *   - apply_price_optimizations confirmation gate, cross-store 403, replay 409
 *   - RBAC: seller 403 on /api/agent/proactive; cross-store proactive isolation
 */

import assert from 'node:assert';
import crypto from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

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
console.log(' MAGIDA AGENT AUTONOMY & TOKEN-EFFICIENCY SUITE');
console.log('====================================================\n');
console.log('[1] Router, Model Routing, Telemetry & Memory (no DB)');

const { AIFallbackPool } = require('./lib/aiFallbackPool.js');
const router = require('./lib/agentSkillRouter.js');
const memory = require('./lib/agentMemory.js');

await test('dynamic skill loading cuts tool-prompt tokens by more than 55% vs full catalog', () => {
  const r = router.routeAgentRequest({ message: 'list suppliers' });
  assert.deepStrictEqual(r.selectedPacks, ['inventory']);
  const block = router.buildDynamicToolBlock(r.selectedPacks);
  assert.ok(block.fullTokens > 0 && block.compactTokens > 0);
  const savedPct = (block.savedTokensPerStep / block.fullTokens) * 100;
  console.log(`      tool block: ${block.compactTokens} tok vs ${block.fullTokens} tok full (-${savedPct.toFixed(1)}%)`);
  assert.ok(savedPct > 55, `expected >55% savings, got ${savedPct.toFixed(1)}%`);
  assert.ok(block.toolBlock.includes('discover_skills'), 'on-demand loader must be advertised');
  assert.ok(!block.toolBlock.includes('create_staff'), 'admin tools must not be loaded for a supplier query');
});

await test('complexity classifier routes simple -> fast, multi-objective -> reasoning, playbooks -> zero', () => {
  const simple = router.routeAgentRequest({ message: 'list suppliers' });
  assert.strictEqual(simple.complexity, 'simple');
  assert.strictEqual(simple.modelTier, 'fast');

  const complex = router.routeAgentRequest({ message: 'Analyze my margins and recommend a pricing strategy for my top products' });
  assert.strictEqual(complex.complexity, 'complex');
  assert.strictEqual(complex.modelTier, 'reasoning');

  const playbook = router.routeAgentRequest({ message: 'Prepare the business for tomorrow' });
  assert.strictEqual(playbook.modelTier, 'zero');
  assert.deepStrictEqual(playbook.deterministicFastPath, { kind: 'playbook', mode: 'daily_prep' });

  const fr = router.routeAgentRequest({ message: 'Occupe-toi de mon stock' });
  assert.strictEqual(fr.deterministicFastPath?.mode, 'stock_takeover');

  const fx = router.routeAgentRequest({ message: 'convert 100 USD to XAF' });
  assert.deepStrictEqual(fx.deterministicFastPath, { kind: 'fx', amount: 100, base: 'USD', target: 'XAF' });
});

await test('read-only classification protects mutations from parallel/cached execution', () => {
  assert.strictEqual(router.isReadOnlyTool('get_store_overview'), true);
  assert.strictEqual(router.isReadOnlyTool('run_executive_playbook'), true);
  assert.strictEqual(router.isReadOnlyTool('create_expense'), false);
  assert.strictEqual(router.isReadOnlyTool('apply_price_optimizations'), false);
  assert.strictEqual(router.isReadOnlyTool('adjust_stock'), false);
});

await test('compactToolObservation strips visuals/artifacts and caps long arrays without losing KPIs', () => {
  const big = { revenue: 123456, items: Array.from({ length: 40 }, (_, i) => ({ id: i })), visual: { kind: 'table', rows: [] }, artifact: { title: 'X', filename: 'x.html', content: 'A'.repeat(50000) } };
  const out = router.compactToolObservation('x', big);
  assert.ok(out.includes('123456'));
  assert.ok(out.includes('"items_total_count":40'));
  assert.ok(!out.includes('AAAAAAAAAA'));
  assert.ok(out.length <= 2400);
});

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
  return Promise.resolve()
    .then(fn)
    .finally(restore);
}

await test('routingTier=fast tries the lite model first; reasoning tries the flagship first; balanced keeps legacy order', async () => {
  await withEnv(
    { GEMINI_API_KEYS: 'gem_route_key', GEMINI_MODEL: 'gemini-4-hydrogen', GEMINI_BACKUP_MODELS: 'gemini-2.5-flash,gemini-2.5-flash-lite', GROQ_API_KEYS: undefined, OPENROUTER_API_KEYS: undefined, CEREBRAS_API_KEYS: undefined, MISTRAL_API_KEYS: undefined, GITHUB_MODELS_TOKENS: undefined },
    async () => {
      const p = new AIFallbackPool();
      const orig = globalThis.fetch;
      const urls = [];
      globalThis.fetch = async (url) => {
        urls.push(String(url));
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] } }], usageMetadata: { promptTokenCount: 321, candidatesTokenCount: 12, totalTokenCount: 333 } }),
          { status: 200 }
        );
      };
      try {
        const fast = await p.generateCompletion({ prompt: 'hi', enableModelCascade: true, routingTier: 'fast' });
        assert.ok(urls[0].includes('gemini-2.5-flash-lite'), urls[0]);
        assert.strictEqual(fast.routingTier, 'fast');
        assert.strictEqual(fast.usage.promptTokens, 321);
        assert.strictEqual(fast.usage.completionTokens, 12);
        assert.ok(fast.latencyMs >= 0);

        await p.generateCompletion({ prompt: 'hi', enableModelCascade: true, routingTier: 'reasoning' });
        assert.ok(urls[1].includes('gemini-4-hydrogen'), urls[1]);

        await p.generateCompletion({ prompt: 'hi', enableModelCascade: true });
        assert.ok(urls[2].includes('gemini-4-hydrogen'), 'balanced must preserve legacy primary-first order');

        const st = p.getPoolStatus().stats;
        assert.strictEqual(st.fastRouted, 1);
        assert.strictEqual(st.reasoningRouted, 1);
        assert.strictEqual(st.balancedRouted, 1);
        assert.strictEqual(st.promptTokens, 963);
        assert.strictEqual(st.totalTokens, 999);
      } finally {
        globalThis.fetch = orig;
      }
    }
  );
});

await test('OpenAI-compatible providers report real usage tokens', async () => {
  await withEnv(
    { GEMINI_API_KEYS: undefined, GEMINI_API_KEY: undefined, GROQ_API_KEYS: 'gsk_usage', GROQ_BACKUP_MODELS: '', OPENROUTER_API_KEYS: undefined, CEREBRAS_API_KEYS: undefined, MISTRAL_API_KEYS: undefined, GITHUB_MODELS_TOKENS: undefined },
    async () => {
      const p = new AIFallbackPool();
      const orig = globalThis.fetch;
      globalThis.fetch = async () => new Response(JSON.stringify({ choices: [{ message: { content: 'GROQ' } }], usage: { prompt_tokens: 50, completion_tokens: 7, total_tokens: 57 } }), { status: 200 });
      try {
        const res = await p.generateCompletion({ prompt: 'x', enableModelCascade: true });
        assert.strictEqual(res.tier, 2);
        assert.strictEqual(res.usage.totalTokens, 57);
      } finally {
        globalThis.fetch = orig;
      }
    }
  );
});

await test('buildSpokenReply produces clean 1-2 sentence voice output without markdown or links', () => {
  const s = memory.buildSpokenReply('**Revenue** is 120,000 XAF today. See https://example.com/x for details. | Table | row |\n- bullet three\n- bullet four. Extra sentence here.', 'en');
  assert.ok(!/[*|#`]/.test(s), s);
  assert.ok(!s.includes('http'), s);
  assert.ok(s.length <= 231);
  assert.ok(s.startsWith('Revenue is 120,000 XAF today.'));
});

await test('compactConversationHistory keeps last turns and summarizes older ones compactly', () => {
  const hist = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `message number ${i} `.repeat(40) }));
  const out = memory.compactConversationHistory(hist);
  const raw = hist.map((m) => m.content).join('\n');
  assert.ok(out.includes('EARLIER TOPICS'));
  assert.ok(out.length < raw.length * 0.25, `compact ${out.length} vs raw ${raw.length}`);
});

await test('working entity memory is isolated per store/user/thread', () => {
  const a = memory.getWorkingContext(901, 1, 't1');
  memory.recordEntitiesFromToolResult(a, 'search_products', { products: [{ id: 7, name: 'Secret Soap', stock_quantity: 3 }] });
  const b = memory.getWorkingContext(902, 1, 't1');
  assert.strictEqual(b.products.length, 0);
  assert.ok(memory.formatWorkingContextBlock(a).includes('Secret Soap'));
  assert.strictEqual(memory.formatWorkingContextBlock(b), '');
});

// =============================================================================
// Part 2: Live PostgreSQL integration with scripted mock LLM
// =============================================================================
const sourceUrl = process.env.DATABASE_URL;
if (!sourceUrl) {
  console.log('\nSKIP [2]: DATABASE_URL is not set; skipping live Postgres autonomy tests.');
  console.log(`\n${passed} checks passed${failed ? `, ${failed} failed` : ''}.`);
  process.exit(failed ? 1 : 0);
}

const { Client } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const dbName = `magida_autonomy_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
{
  const admin = new Client({ connectionString: sourceUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
}
const isolatedUrl = new URL(sourceUrl);
isolatedUrl.pathname = `/${dbName}`;
process.env.DATABASE_URL = isolatedUrl.toString();

// One mock Gemini key so the autonomous ReAct loop is active; fetch is intercepted below.
process.env.GEMINI_API_KEYS = 'gem_mock_autonomy_key';
process.env.GEMINI_MODEL = 'gemini-mock';
process.env.GEMINI_BACKUP_MODELS = 'gemini-mock-lite';
for (const k of ['GROQ_API_KEYS', 'GROQ_API_KEY', 'OPENROUTER_API_KEYS', 'CEREBRAS_API_KEYS', 'MISTRAL_API_KEYS', 'GITHUB_MODELS_TOKENS']) delete process.env[k];
const { aiPool } = require('./lib/aiFallbackPool.js');
aiPool.reloadFromEnv();

const pool = require('./db.js');
const { runMigrations } = require('./lib/migrate.js');
const { executeTool } = require('./lib/agentEngine.js');
const { app } = require('./server.js');

await runMigrations(3, 500);

// Scripted mock LLM: intercepts ONLY Gemini endpoints, passes everything else through.
const realFetch = globalThis.fetch;
const llmQueue = [];
const llmRequests = [];
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u.includes('generativelanguage.googleapis.com')) {
    const body = JSON.parse(init?.body || '{}');
    llmRequests.push({ url: u, body });
    const next = llmQueue.shift();
    if (!next) {
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ action: 'final', reply: 'Queue empty.' }) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } }), { status: 200 });
    }
    return new Response(
      JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(next) }] } }], usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 30, totalTokenCount: 230 } }),
      { status: 200 }
    );
  }
  return realFetch(url, init);
};
function systemPromptOf(req) {
  return (
    req?.body?.systemInstruction?.parts?.[0]?.text ||
    req?.body?.contents?.[0]?.parts?.[0]?.text ||
    ''
  );
}

const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

async function apiCall(path, { method = 'GET', token, body } = {}) {
  const res = await realFetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json };
}

try {
  console.log('\n[2] Live PostgreSQL Business Brain, Autonomous Execution & Security');
  const storeA = (await pool.query("INSERT INTO stores (name, currency, setup_completed) VALUES ('Brain Shop A', 'XAF', true) RETURNING id")).rows[0].id;
  const storeB = (await pool.query("INSERT INTO stores (name, currency, setup_completed) VALUES ('Brain Shop B', 'XAF', true) RETURNING id")).rows[0].id;
  const hash = await bcrypt.hash('pass1234', 10);
  const mkUser = async (store, name, email, role) =>
    (await pool.query('INSERT INTO users (store_id, name, email, password_hash, role, active) VALUES ($1,$2,$3,$4,$5,true) RETURNING id', [store, name, email, hash, role])).rows[0].id;
  const adminA = await mkUser(storeA, 'Owner A', 'brain-a@a.cm', 'admin');
  const sellerA = await mkUser(storeA, 'Seller A', 'brain-sa@a.cm', 'seller');
  const adminB = await mkUser(storeB, 'Owner B', 'brain-b@b.cm', 'admin');
  const sign = (id, store, role) => jwt.sign({ id, store_id: store, role, tv: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const tokA = sign(adminA, storeA, 'admin');
  const tokSellerA = sign(sellerA, storeA, 'seller');
  const tokB = sign(adminB, storeB, 'admin');

  // ---------------- Seed realistic Store A data ----------------
  const sup = (await pool.query("INSERT INTO suppliers (store_id, name, phone, lead_time_days) VALUES ($1,'CamDistro','690111222',3) RETURNING id", [storeA])).rows[0].id;
  const mkProd = async (store, name, price, cost, stock, threshold, supplierId = null, ageDays = 90) =>
    (await pool.query(
      `INSERT INTO products (store_id, name, price, min_price, cost, stock_quantity, low_stock_threshold, supplier_id, created_at)
       VALUES ($1,$2,$3,$3,$4,$5,$6,$7, now() - ($8 || ' days')::interval) RETURNING id`,
      [store, name, price, cost, stock, threshold, supplierId, String(ageDays)]
    )).rows[0].id;
  const rice = await mkProd(storeA, 'Rice 5kg', 4000, 4500, 3, 5, sup);
  const oil = await mkProd(storeA, 'Oil 1L', 1000, 900, 50, 5, sup);
  const soap = await mkProd(storeA, 'Soap Bar', 500, 300, 1, 5, sup);
  const dead = await mkProd(storeA, 'Dusty Lamp', 2000, 1500, 40, 5, null, 60);
  await mkProd(storeB, 'B Secret Loss Item', 100, 900, 2, 5, null);

  const mkSale = async (items, daysAgo) => {
    const total = items.reduce((s, it) => s + it.qty * it.price, 0);
    const saleId = (await pool.query(
      `INSERT INTO sales (local_id, store_id, seller_id, receipt_number, subtotal, discount, total, payment_method, status, created_at)
       VALUES ($1,$2,$3,$4,$5,0,$5,'cash','completed', now() - ($6 || ' days')::interval) RETURNING id`,
      [crypto.randomUUID(), storeA, sellerA, `RCP-${crypto.randomBytes(3).toString('hex')}`, total, String(daysAgo)]
    )).rows[0].id;
    for (const it of items) {
      await pool.query(
        `INSERT INTO sale_items (sale_id, product_id, product_name, quantity, unit_price, cost_price, subtotal)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [saleId, it.id, it.name, it.qty, it.price, it.cost, it.qty * it.price]
      );
    }
  };
  for (let d = 1; d <= 10; d++) {
    await mkSale([
      { id: oil, name: 'Oil 1L', qty: 3, price: 1000, cost: 900 },
      { id: soap, name: 'Soap Bar', qty: 1, price: 500, cost: 300 },
    ], d);
  }
  await mkSale([{ id: rice, name: 'Rice 5kg', qty: 5, price: 4000, cost: 4500 }], 2);

  const po1 = (await pool.query("INSERT INTO purchase_orders (store_id, supplier_id, status, created_at) VALUES ($1,$2,'received', now() - interval '40 days') RETURNING id", [storeA, sup])).rows[0].id;
  await pool.query("INSERT INTO purchase_order_items (purchase_order_id, product_id, product_name, quantity_ordered, quantity_received, unit_cost) VALUES ($1,$2,'Oil 1L',100,100,900)", [po1, oil]);
  const po2 = (await pool.query("INSERT INTO purchase_orders (store_id, supplier_id, status, created_at) VALUES ($1,$2,'received', now() - interval '3 days') RETURNING id", [storeA, sup])).rows[0].id;
  await pool.query("INSERT INTO purchase_order_items (purchase_order_id, product_id, product_name, quantity_ordered, quantity_received, unit_cost) VALUES ($1,$2,'Oil 1L',100,100,1000)", [po2, oil]);

  await pool.query(
    `INSERT INTO dues (store_id, due_type, party_name, party_phone, total_amount, amount_paid, balance_due, status, due_date)
     VALUES ($1,'receivable','Paul Debtor','690000001',50000,10000,40000,'partial', CURRENT_DATE - 20),
            ($1,'receivable','Marie Credit',NULL,5000,0,5000,'unpaid', CURRENT_DATE + 10)`,
    [storeA]
  );
  await pool.query("INSERT INTO expenses (store_id, category, amount, description, created_at) VALUES ($1,'Repairs',100000,'Generator repair', now() - interval '2 days')", [storeA]);
  await pool.query("INSERT INTO stock_movements (store_id, product_id, type, quantity, note) VALUES ($1,$2,'damage',-2,'Crushed carton')", [storeA, soap]);

  const ctxA = { storeId: storeA, userId: adminA, role: 'admin', language: 'en', store: { id: storeA, name: 'Brain Shop A', currency: 'XAF' } };

  await test('Business Brain snapshot is grounded in SQL and cached with TTL', async () => {
    const { buildBusinessContextSnapshot } = require('./lib/agentBusinessBrain.js');
    const s1 = await buildBusinessContextSnapshot(storeA, { forceRefresh: true });
    // 10 days * (3000 + 500) + 20000 rice = 55000
    assert.strictEqual(s1.revenue_30d, 55000);
    assert.strictEqual(s1.sales_30d, 11);
    // COGS: 10*(2700+300) + 22500 = 52500 -> gross 2500
    assert.strictEqual(s1.gross_profit_30d, 2500);
    assert.strictEqual(s1.expenses_30d, 100000);
    assert.strictEqual(s1.net_profit_30d, -97500);
    assert.strictEqual(s1.negative_margin_skus, 1);
    assert.strictEqual(s1.receivables_open, 45000);
    assert.strictEqual(s1.receivables_overdue_count, 1);
    const s2 = await buildBusinessContextSnapshot(storeA);
    assert.strictEqual(s2.cache_hit, true);
  });

  await test('GET /api/agent/proactive detects all seeded risks, enforces RBAC and store isolation', async () => {
    const res = await apiCall('/api/agent/proactive?refresh=1', { token: tokA });
    assert.strictEqual(res.status, 200);
    const ids = res.body.alerts.map((a) => a.id);
    for (const expected of ['negative_margins', 'supplier_cost_hikes', 'imminent_stockouts', 'customer_debt_risk', 'expense_spike', 'abnormal_shrinkage', 'dead_stock_capital']) {
      assert.ok(ids.includes(expected), `missing alert ${expected}; got ${ids.join(',')}`);
    }
    assert.strictEqual(res.body.alerts[0].severity, 'critical');
    for (const a of res.body.alerts) {
      assert.ok(a.executable_prompt && a.recommended_action && a.why_it_matters, `alert ${a.id} incomplete`);
    }
    const serializedA = JSON.stringify(res.body);
    assert.ok(!serializedA.includes('B Secret Loss Item'), 'Store A must never see Store B data');

    const seller = await apiCall('/api/agent/proactive', { token: tokSellerA });
    assert.strictEqual(seller.status, 403);

    const resB = await apiCall('/api/agent/proactive', { token: tokB });
    assert.strictEqual(resB.status, 200);
    const serializedB = JSON.stringify(resB.body);
    assert.ok(!serializedB.includes('Rice 5kg') && !serializedB.includes('Paul Debtor'), 'Store B must never see Store A data');
    assert.ok(serializedB.includes('B Secret Loss Item'));
  });

  await test('diagnose_profit_leaks identifies the loss-maker, supplier hike and shrinkage with exact figures', async () => {
    const r = await executeTool('diagnose_profit_leaks', { days: 30 }, ctxA);
    const riceRow = r.money_losers.find((m) => m.product_name === 'Rice 5kg');
    assert.ok(riceRow, 'Rice must be flagged');
    assert.strictEqual(riceRow.realized_profit, -2500);
    assert.strictEqual(riceRow.unit_margin, -500);
    assert.ok(riceRow.suggested_price > 4500);
    const hike = r.supplier_cost_hikes.find((h) => h.product_name === 'Oil 1L');
    assert.ok(hike && Number(hike.latest_cost) === 1000 && Number(hike.prior_cost) === 900);
    assert.strictEqual(r.shrinkage_loss, 600); // 2 soap * 300 cost
    assert.ok(r.recommendations.length >= 2);
  });

  await test('build_replenishment_plan is velocity- and supplier-aware and labelled as a projection', async () => {
    const r = await executeTool('build_replenishment_plan', { horizon_days: 14 }, ctxA);
    const names = r.items.map((i) => i.product_name);
    assert.ok(names.includes('Soap Bar') && names.includes('Rice 5kg'), names.join(','));
    assert.ok(!names.includes('Dusty Lamp'));
    assert.strictEqual(r.is_projection, true);
    assert.ok(r.by_supplier.some((g) => g.supplier_name === 'CamDistro'));
    const soapRow = r.items.find((i) => i.product_name === 'Soap Bar');
    assert.strictEqual(soapRow.daily_velocity, 0.33);
    assert.ok(soapRow.suggested_qty >= 1);
  });

  await test('prioritize_debt_collection ranks by risk and builds personalized wa.me reminders', async () => {
    const r = await executeTool('prioritize_debt_collection', {}, ctxA);
    assert.strictEqual(r.account_count, 2);
    assert.strictEqual(r.total_receivables_exposure, 45000);
    assert.strictEqual(r.prioritized_dues[0].party_name, 'Paul Debtor');
    assert.strictEqual(r.prioritized_dues[0].overdue_days, 20);
    assert.ok(r.prioritized_dues[0].whatsapp_url.startsWith('https://wa.me/237690000001?text='));
    assert.ok(decodeURIComponent(r.prioritized_dues[0].whatsapp_url).includes('40,000') || decodeURIComponent(r.prioritized_dues[0].whatsapp_url).includes('40000'));
    assert.strictEqual(r.prioritized_dues[1].whatsapp_url, null);
    assert.strictEqual(r.whatsapp_ready_count, 1);
  });

  await test('optimize_product_pricing proposes bounded, rounded prices without touching the database', async () => {
    const before = Number((await pool.query('SELECT price FROM products WHERE id = $1', [oil])).rows[0].price);
    const r = await executeTool('optimize_product_pricing', { target_margin_pct: 22, max_increase_pct: 10 }, ctxA);
    const oilC = r.candidates.find((c) => c.product_name === 'Oil 1L');
    assert.ok(oilC, 'thin-margin Oil must be a candidate');
    assert.ok(oilC.suggested_price <= 1100, 'competitiveness cap of +10% must be respected');
    assert.strictEqual(oilC.suggested_price % 5, 0);
    const riceC = r.candidates.find((c) => c.product_name === 'Rice 5kg');
    assert.ok(riceC && riceC.suggested_price > 4500, 'loss-maker must be lifted above cost');
    assert.strictEqual(r.is_projection, true);
    const after = Number((await pool.query('SELECT price FROM products WHERE id = $1', [oil])).rows[0].price);
    assert.strictEqual(after, before, 'a simulation must never mutate prices');
  });

  let stagedToken = null;
  await test('"Prepare the business for tomorrow" runs a zero-token deterministic playbook and stages approval', async () => {
    llmRequests.length = 0;
    const res = await apiCall('/api/agent/chat', { method: 'POST', token: tokA, body: { message: 'Prepare the business for tomorrow', language: 'en', voice_mode: true } });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(llmRequests.length, 0, 'no LLM call must be made');
    assert.strictEqual(res.body.metrics.deterministic, true);
    assert.strictEqual(res.body.metrics.total_tokens, 0);
    assert.ok(res.body.metrics.estimated_tokens_saved > 0);
    assert.ok(res.body.plan.some((p) => p.tool === 'run_executive_playbook' && p.status === 'ok'));
    assert.ok(res.body.pending_confirmation?.token, 'pricing fixes must be staged for approval');
    assert.ok(res.body.reply.includes('alert'));
    assert.ok(res.body.spoken_reply && !/[*#|`]/.test(res.body.spoken_reply) && res.body.spoken_reply.length <= 231);
    assert.ok(res.body.visuals.length >= 1);
    stagedToken = res.body.pending_confirmation.token;
  });

  await test('apply_price_optimizations: cross-store confirm 403, owner confirm applies + audits, replay 409', async () => {
    const cross = await apiCall('/api/agent/confirm', { method: 'POST', token: tokB, body: { token: stagedToken } });
    assert.strictEqual(cross.status, 403);
    const ok = await apiCall('/api/agent/confirm', { method: 'POST', token: tokA, body: { token: stagedToken } });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.strictEqual(ok.body.result.verified, true);
    const ricePrice = Number((await pool.query('SELECT price FROM products WHERE id = $1', [rice])).rows[0].price);
    assert.ok(ricePrice > 4500, `Rice repriced above cost (got ${ricePrice})`);
    const audit = await pool.query("SELECT COUNT(*)::int AS c FROM audit_logs WHERE store_id = $1 AND details->>'tool' = 'apply_price_optimizations'", [storeA]);
    assert.ok(audit.rows[0].c >= 1);
    const replay = await apiCall('/api/agent/confirm', { method: 'POST', token: tokA, body: { token: stagedToken } });
    assert.strictEqual(replay.status, 409);
  });

  await test('apply_price_optimizations refuses products from another store', async () => {
    const bProd = (await pool.query('SELECT id FROM products WHERE store_id = $1 LIMIT 1', [storeB])).rows[0].id;
    const r = await executeTool('apply_price_optimizations', { updates: [{ product_id: bProd, new_price: 999 }] }, ctxA);
    assert.ok(r.error && /not found/i.test(r.error));
  });

  await test('ReAct loop: parallel read batch, in-batch dedupe, cache hits, real token metrics, dynamic tools only', async () => {
    llmRequests.length = 0;
    llmQueue.push(
      { action: 'tools', calls: [
        { tool: 'get_store_overview', args: { period: 'month' } },
        { tool: 'list_suppliers', args: {} },
        { tool: 'get_store_overview', args: { period: 'month' } },
      ] },
      { action: 'tool', tool: 'get_store_overview', args: { period: 'month' } },
      { action: 'final', reply: 'Revenue and suppliers reviewed.', spoken_reply: 'Revenue and suppliers reviewed.', suggestions: ['Build replenishment plan'] }
    );
    const res = await apiCall('/api/agent/chat', { method: 'POST', token: tokA, body: { message: 'Compare this month revenue with our supplier list and analyze our purchasing position', thread_id: 'thread-1' } });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    const m = res.body.metrics;
    assert.strictEqual(m.llm_calls, 3);
    assert.strictEqual(m.tool_calls, 2, 'only 2 real tool executions despite 4 requested calls');
    assert.ok(m.cache_hits >= 2, `cache hits ${m.cache_hits}`);
    assert.strictEqual(m.parallel_batches, 1);
    assert.strictEqual(m.prompt_tokens, 600);
    assert.strictEqual(m.completion_tokens, 90);
    assert.strictEqual(m.model_route, 'reasoning');
    assert.ok(m.estimated_tokens_saved > 0);
    assert.strictEqual(res.body.reply, 'Revenue and suppliers reviewed.');
    const sys = systemPromptOf(llmRequests[0]);
    assert.ok(sys.includes('list_suppliers'));
    assert.ok(!sys.includes('create_staff') && !sys.includes('revoke_device'), 'admin tools must not be sent to the LLM');
    assert.ok(sys.includes('LIVE STORE SNAPSHOT'), 'complex turns receive the compact business snapshot');
  });

  await test('entity reference continuity: "that product" resolves within store and thread, never across stores', async () => {
    llmRequests.length = 0;
    llmQueue.push(
      { action: 'tool', tool: 'search_products', args: { query: 'Soap' } },
      { action: 'final', reply: 'Soap Bar has 1 unit.' }
    );
    await apiCall('/api/agent/chat', { method: 'POST', token: tokA, body: { message: 'find soap', thread_id: 'thread-ref' } });
    llmQueue.push({ action: 'final', reply: 'Noted.' });
    await apiCall('/api/agent/chat', { method: 'POST', token: tokA, body: { message: 'restock that product by 10', thread_id: 'thread-ref' } });
    const followUpPrompt = systemPromptOf(llmRequests[llmRequests.length - 1]);
    assert.ok(followUpPrompt.includes('SESSION ENTITY CONTEXT') && followUpPrompt.includes('Soap Bar'), 'follow-up must carry resolved entity');

    llmQueue.push({ action: 'final', reply: 'Noted B.' });
    await apiCall('/api/agent/chat', { method: 'POST', token: tokB, body: { message: 'restock that product by 10', thread_id: 'thread-ref' } });
    const bPrompt = systemPromptOf(llmRequests[llmRequests.length - 1]);
    assert.ok(!bPrompt.includes('Soap Bar'), 'Store B must never receive Store A entity memory');
  });

  await test('duplicate mutation in one batch is prevented; unknown product gets did_you_mean recovery', async () => {
    llmQueue.push(
      { action: 'tools', calls: [
        { tool: 'create_expense', args: { category: 'Fuel', amount: 1234, description: 'Dup guard test' } },
        { tool: 'create_expense', args: { category: 'Fuel', amount: 1234, description: 'Dup guard test' } },
        { tool: 'adjust_stock', args: { product_name: 'Soap Barz', type: 'restock', quantity: 5 } },
      ] },
      { action: 'final', reply: 'Logged.' }
    );
    llmRequests.length = 0;
    const res = await apiCall('/api/agent/chat', { method: 'POST', token: tokA, body: { message: 'log fuel expense of 1234 and restock soap barz by 5', thread_id: 'thread-dup' } });
    assert.strictEqual(res.status, 200);
    const count = (await pool.query("SELECT COUNT(*)::int AS c FROM expenses WHERE store_id = $1 AND description = 'Dup guard test'", [storeA])).rows[0].c;
    assert.strictEqual(count, 1, 'duplicate mutation must execute exactly once');
    assert.ok(res.body.plan.some((p) => p.status === 'skipped'));
    const secondPrompt = llmRequests[1]?.body?.contents?.slice(-1)[0]?.parts?.[0]?.text || '';
    assert.ok(secondPrompt.includes('did_you_mean') && secondPrompt.includes('Soap Bar'), 'recovery hints must be fed back to the agent');
  });

  await test('discover_skills loads additional tool packs on demand', async () => {
    const r = await executeTool('discover_skills', { categories: ['admin'] }, ctxA);
    assert.deepStrictEqual(r.loaded, ['admin']);
    assert.ok(r.signatures.includes('create_staff'));
  });

  await test('all five executive playbook modes execute against live data', async () => {
    for (const mode of ['daily_prep', 'stock_takeover', 'monthly_rescue', 'profit_recovery', 'vip_protection']) {
      const r = await executeTool('run_executive_playbook', { mode }, ctxA);
      assert.ok(!r.error, `${mode}: ${r.error}`);
      assert.strictEqual(r.mode, mode);
      assert.ok(Array.isArray(r.steps) && r.steps.length >= 1 && r.steps.every((s) => s.status === 'ok'));
      assert.ok(typeof r.summary === 'string' && r.summary.length > 20);
    }
  });

  await test('debt collection playbook via chat returns WhatsApp action links at 0 tokens', async () => {
    llmRequests.length = 0;
    const res = await apiCall('/api/agent/chat', { method: 'POST', token: tokA, body: { message: 'Find customers who owe us money, prioritize them by risk, and prepare personalized WhatsApp reminders.' } });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(llmRequests.length, 0);
    assert.ok(res.body.actions.some((a) => a.kind === 'link' && a.to.startsWith('https://wa.me/')));
    assert.ok(res.body.reply.includes('Paul Debtor'));
  });

  await test('seller remains forbidden on /api/agent/chat', async () => {
    const r = await apiCall('/api/agent/chat', { method: 'POST', token: tokSellerA, body: { message: 'Prepare the business for tomorrow' } });
    assert.strictEqual(r.status, 403);
  });
} finally {
  globalThis.fetch = realFetch;
  server.close();
  await pool.end().catch(() => {});
  const admin = new Client({ connectionString: sourceUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await admin.end();
}

console.log(`\n${passed} checks passed${failed ? `, ${failed} failed` : ''}.`);
if (failed) process.exit(1);
