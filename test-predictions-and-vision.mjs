/**
 * MAGIDA v1.6.0 — Business Predictions, Visual Counter & Public Distribution Test Suite
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'));

const { computeBusinessPredictions } = require('./backend/lib/predictions.js');
const { AIFallbackPool } = require('./backend/lib/aiFallbackPool.js');

let passed = 0;
let failed = 0;

async function test(label, fn) {
  process.stdout.write(`  • ${label} ... `);
  try {
    await fn();
    console.log('\x1b[32m✓ PASS\x1b[0m');
    passed++;
  } catch (err) {
    console.log('\x1b[31m✗ FAIL\x1b[0m');
    console.error('   ', err.message || err);
    failed++;
  }
}

console.log('\n====================================================================');
console.log(' MAGIDA v1.6.0 — PREDICTIONS, VISUAL COUNTER & DISTRIBUTION SUITE');
console.log('====================================================================\n');

// 1. Multi-signal prediction accuracy on realistic 30-day shop history
await test('Predictions compute growing revenue trend, confidence bands, and Saturday peak', () => {
  const dailySales = [];
  const dailyExpenses = [];
  // Generate 30 days of realistic upward-trending sales peaking on Saturdays
  const baseDate = new Date(Date.UTC(2026, 10, 16)); // 2026-11-16
  for (let i = 0; i < 30; i++) {
    const dt = new Date(baseDate.getTime() + i * 86400000);
    const iso = dt.toISOString().slice(0, 10);
    const isSat = dt.getUTCDay() === 6;
    const rev = Math.round((80000 + i * 1800) * (isSat ? 1.45 : 1.0));
    const cogs = Math.round(rev * 0.68);
    dailySales.push({
      date: iso,
      revenue: rev,
      cogs,
      profit: rev - cogs,
      discount: 500,
      sales_count: isSat ? 45 : 28,
      units_sold: isSat ? 110 : 70,
    });
    dailyExpenses.push({ date: iso, amount: 12000 });
  }

  const res = computeBusinessPredictions(
    {
      todayIso: '2026-12-15',
      dailySales,
      dailyExpenses,
      products: [
        {
          id: 1,
          name: 'Coca-Cola 50cl',
          unit: 'bottle',
          price: 500,
          cost: 350,
          stock_quantity: 12,
          low_stock_threshold: 10,
          units_sold_window: 140, // 10/day -> 1.2 days left!
          days_since_last_sale: 0,
          lead_time_days: 3,
          category_name: 'Beverages',
        },
        {
          id: 2,
          name: 'Old Fan',
          unit: 'pcs',
          price: 25000,
          cost: 18000,
          stock_quantity: 5,
          low_stock_threshold: 2,
          units_sold_window: 0,
          days_since_last_sale: 45,
          lead_time_days: 3,
          category_name: 'Appliances',
        },
      ],
      categoriesRecent: [
        { category_name: 'Beverages', revenue_recent_14d: 650000, revenue_prev_14d: 500000, units_recent_14d: 900 },
        { category_name: 'Snacks', revenue_recent_14d: 120000, revenue_prev_14d: 180000, units_recent_14d: 200 },
      ],
      customers: [
        { id: 1, name: 'Awa', phone: '677000001', total_spent: 250000, visit_count: 10, days_since_last_purchase: 4 },
        { id: 2, name: 'Paul', phone: '677000002', total_spent: 180000, visit_count: 6, days_since_last_purchase: 42 },
      ],
      paymentMix: [
        { payment_method: 'cash', sales_count: 500, revenue: 2100000 },
        { payment_method: 'momo', sales_count: 200, revenue: 900000 },
      ],
      pendingPoTotal: 150000,
      inventoryValuation: { cost_value: 450000, retail_value: 680000, product_count: 2 },
    },
    { horizonDays: 30 }
  );

  assert.strictEqual(res.horizon_days, 30);
  assert.strictEqual(res.forecast_series.length, 30);
  assert.ok(res.kpis.projected_revenue > 2500000, 'Projected 30d revenue should reflect ~100k+/day baseline');
  assert.ok(res.kpis.momentum_pct > 10, `Expected positive momentum, got ${res.kpis.momentum_pct}`);
  assert.strictEqual(res.seasonality.peak_day_name, 'Saturday', 'Saturday peak must be detected');
  assert.ok(res.kpis.revenue_at_risk_stockout > 0, 'Fast-moving low-stock item must produce stockout revenue at risk');
  assert.ok(res.kpis.restock_capital_needed > 0, 'Restock capital must be computed');
  assert.strictEqual(res.kpis.dead_stock_value, 90000, 'Dead stock idle cost value should equal 5 * 18,000');
  assert.ok(res.kpis.break_even_daily_revenue > 30000, 'Daily break-even must equal daily expenses / gross margin ratio');
  assert.strictEqual(res.category_forecasts[0].trend, 'growing');
  assert.strictEqual(res.category_forecasts[1].trend, 'declining');
  assert.strictEqual(res.customer_outlook.at_risk_count, 1);
  assert.ok(res.customer_outlook.recoverable_revenue > 0);
  assert.strictEqual(res.payment_forecast.length, 2);

  for (const pt of res.forecast_series) {
    assert.ok(pt.revenue_low <= pt.revenue && pt.revenue <= pt.revenue_high, `Band order violated on ${pt.date}`);
    assert.ok(Number.isFinite(pt.net_profit), 'Net profit must be finite');
  }
});

// 2. Brand-new empty store produces safe finite zero-crash output for 7d/30d/90d
await test('Predictions handle empty brand-new store cleanly across 7d, 30d, and 90d horizons', () => {
  for (const horizonDays of [7, 30, 90]) {
    const res = computeBusinessPredictions(
      {
        todayIso: '2026-12-15',
        dailySales: [],
        dailyExpenses: [],
        products: [],
        categoriesRecent: [],
        customers: [],
        paymentMix: [],
        pendingPoTotal: 0,
        inventoryValuation: { cost_value: 0, retail_value: 0, product_count: 0 },
      },
      { horizonDays }
    );
    assert.strictEqual(res.forecast_series.length, horizonDays);
    assert.strictEqual(res.kpis.projected_revenue, 0);
    assert.strictEqual(res.confidence.level, 'low');
    assert.ok(Number.isFinite(res.health_score) && res.health_score >= 10 && res.health_score <= 100);
  }
});

// 3. Vision AI Pool: zero-key graceful fallback + multimodal Gemini mock execution
await test('AIFallbackPool vision degrades cleanly without keys and parses multimodal Gemini JSON with key', async () => {
  const savedKeys = process.env.GEMINI_API_KEYS;
  const savedKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEYS;
  delete process.env.GEMINI_API_KEY;
  try {
    const emptyPool = new AIFallbackPool();
    const fallback = await emptyPool.aiAnalyzeProductImage({ imageBase64: 'AAAA' });
    assert.strictEqual(fallback, null, 'Empty key pool must return null for local vision fallback');

    process.env.GEMINI_API_KEYS = 'gem_vision_test_key_9999';
    const livePool = new AIFallbackPool();
    const origFetch = globalThis.fetch;
    let capturedBody = null;
    let capturedHeader = '';
    globalThis.fetch = async (_url, init) => {
      capturedHeader = init?.headers?.['x-goog-api-key'] || '';
      capturedBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      scene_summary: 'Counted 6 bottles of Coca-Cola 50cl.',
                      items: [
                        {
                          label: 'Coca-Cola 50cl',
                          matched_product_id: 1,
                          category_name: 'Beverages',
                          count: 6,
                          unit: 'bottle',
                          confidence: 0.95,
                          bbox: { x: 0.1, y: 0.2, w: 0.4, h: 0.5 },
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };
    try {
      const result = await livePool.aiAnalyzeProductImage({
        imageBase64: 'dGVzdGltYWdl',
        mimeType: 'image/jpeg',
        catalog: [{ id: 1, name: 'Coca-Cola 50cl', category: 'Beverages', unit: 'bottle' }],
        categories: ['Beverages'],
      });
      assert.strictEqual(capturedHeader, 'gem_vision_test_key_9999');
      assert.strictEqual(capturedBody.contents[0].parts[1].inlineData.data, 'dGVzdGltYWdl');
      assert.strictEqual(result.items.length, 1);
      assert.strictEqual(result.items[0].count, 6);
      assert.strictEqual(result.items[0].matched_product_id, 1);
    } finally {
      globalThis.fetch = origFetch;
    }

    // Store-key Groq Vision cascade when Gemini is unavailable
    delete process.env.GEMINI_API_KEYS;
    const groqOnlyPool = new AIFallbackPool();
    let groqAuthHeader = '';
    let groqModelUsed = '';
    globalThis.fetch = async (url, init) => {
      assert.ok(String(url).includes('api.groq.com'), `Expected Groq endpoint, got ${url}`);
      groqAuthHeader = init?.headers?.Authorization || '';
      const payload = JSON.parse(init.body);
      groqModelUsed = payload.model;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  scene_summary: 'Groq counted 4 cartons of milk.',
                  items: [
                    {
                      label: 'Nido Milk 400g',
                      matched_product_id: null,
                      category_name: 'Dairy & Breakfast',
                      count: 4,
                      unit: 'tin',
                      confidence: 0.91,
                      bbox: { x: 0.15, y: 0.2, w: 0.5, h: 0.5 },
                      unit_points: [
                        { x: 0.25, y: 0.45 },
                        { x: 0.35, y: 0.45 },
                        { x: 0.45, y: 0.45 },
                        { x: 0.55, y: 0.45 },
                      ],
                    },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };
    try {
      const groqRes = await groqOnlyPool.aiAnalyzeProductImage({
        imageBase64: 'dGVzdGltYWdl',
        mimeType: 'image/jpeg',
        extraGroqKeys: ['gsk_store_vision_key_123456'],
      });
      assert.strictEqual(groqAuthHeader, 'Bearer gsk_store_vision_key_123456');
      assert.ok(groqModelUsed.includes('llama-4'), `Expected Llama 4 vision model, got ${groqModelUsed}`);
      assert.strictEqual(groqRes.items[0].count, 4);
      assert.strictEqual(groqRes.items[0].unit_points.length, 4);
    } finally {
      globalThis.fetch = origFetch;
    }
  } finally {
    if (savedKeys !== undefined) process.env.GEMINI_API_KEYS = savedKeys;
    else delete process.env.GEMINI_API_KEYS;
    if (savedKey !== undefined) process.env.GEMINI_API_KEY = savedKey;
    else delete process.env.GEMINI_API_KEY;
  }
});

// 3b. Neural Vision Engine, Teach AI, POS Handoff & Offline SW Caching Wiring
await test('Neural Vision Engine, Dexie v6 Visual Memory, POS Handoff & SW Model Caching are wired', () => {
  const neuralTs = fs.readFileSync(path.join(ROOT, 'frontend/src/lib/neuralVision.ts'), 'utf8');
  assert.match(neuralTs, /efficientdet_lite0\.tflite/, 'Must use official MediaPipe EfficientDet-Lite0');
  assert.match(neuralTs, /efficientnet_lite2\.tflite/, 'Must use official MediaPipe EfficientNet-Lite2 int8');
  assert.match(neuralTs, /mobilenet_v3_small\.tflite/, 'Must use official MediaPipe MobileNetV3-Small embedder');
  assert.match(neuralTs, /cosineSimilarity/, 'Must export cosineSimilarity');
  assert.match(neuralTs, /applyNms/, 'Must implement IoU Non-Maximum Suppression');

  const dexieTs = fs.readFileSync(path.join(ROOT, 'frontend/src/db/dexie.ts'), 'utf8');
  assert.match(dexieTs, /this\.version\(6\)/, 'Dexie must declare v6 schema for visualSignatures');
  assert.match(dexieTs, /visualSignatures:/, 'Dexie v6 must index visualSignatures');

  const posTsx = fs.readFileSync(path.join(ROOT, 'frontend/src/pages/pos/POS.tsx'), 'utf8');
  assert.match(posTsx, /magida_vision_cart_handoff/, 'POS must consume Visual Counter cart handoff');

  const viteTs = fs.readFileSync(path.join(ROOT, 'frontend/vite.config.ts'), 'utf8');
  assert.match(viteTs, /vendor-vision/, 'Vite must split @mediapipe/tasks-vision into lazy vendor-vision chunk');
  assert.match(viteTs, /magida-vision-models/, 'Workbox SW must cache MediaPipe models for offline use');
});

// 4. Frontend & Backend Integration Wiring Checks
await test('Frontend wires Visual Counter rubric, Business Predictions, Z-Report, CSV modal, Share QR & Checklist', () => {
  const appTsx = fs.readFileSync(path.join(ROOT, 'frontend/src/App.tsx'), 'utf8');
  assert.match(appTsx, /path="vision"/, 'App.tsx must register /admin/vision route');
  assert.match(appTsx, /VisualCounter/, 'App.tsx must import VisualCounter');

  const layoutTsx = fs.readFileSync(path.join(ROOT, 'frontend/src/pages/admin/AdminLayout.tsx'), 'utf8');
  assert.match(layoutTsx, /to:\s*'\/admin\/vision'/, 'AdminLayout must expose Visual Counter sidebar rubric');

  const reportsTsx = fs.readFileSync(path.join(ROOT, 'frontend/src/pages/admin/Reports.tsx'), 'utf8');
  assert.match(reportsTsx, /BusinessPredictions/, 'Reports.tsx must mount BusinessPredictions');
  assert.match(reportsTsx, /ZReportExpenses/, 'Reports.tsx must mount ZReportExpenses');

  const productsTsx = fs.readFileSync(path.join(ROOT, 'frontend/src/pages/admin/Products.tsx'), 'utf8');
  assert.match(productsTsx, /ProductCsvModal/, 'Products.tsx must mount ProductCsvModal');

  const downloadTsx = fs.readFileSync(path.join(ROOT, 'frontend/src/pages/DownloadApp.tsx'), 'utf8');
  assert.match(downloadTsx, /QRCodeSVG/, 'DownloadApp.tsx must render scannable Share QR');

  const dashTsx = fs.readFileSync(path.join(ROOT, 'frontend/src/pages/admin/Dashboard.tsx'), 'utf8');
  assert.match(dashTsx, /LaunchChecklist/, 'Dashboard.tsx must render LaunchChecklist');

  const serverJs = fs.readFileSync(path.join(ROOT, 'backend/server.js'), 'utf8');
  assert.match(serverJs, /app\.use\('\/api\/vision',\s*visionRoutes\)/, 'backend/server.js must mount /api/vision');
});

console.log('\n====================================================================');
if (failed === 0) {
  console.log(`\x1b[32m ALL ${passed} NEW FEATURE CHECKS PASSED (100%)\x1b[0m`);
  console.log('====================================================================\n');
  process.exit(0);
} else {
  console.log(`\x1b[31m ${failed} FAILED\x1b[0m / ${passed + failed} checks`);
  process.exit(1);
}
