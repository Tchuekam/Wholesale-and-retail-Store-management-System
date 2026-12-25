/**
 * MAGIDA VISUAL COUNTER — Camera Product Recognition, Counting, Visual Memory & Categorization API
 *
 * Routes:
 *   GET    /api/vision/capabilities               — Reports Cloud AI Vision readiness, models & visual memory summary
 *   PUT    /api/vision/config                     — Admin-only per-store optional Gemini / Groq Vision API key config
 *   GET    /api/vision/signatures                 — Lists store's learned visual embeddings for few-shot neural recognition
 *   POST   /api/vision/signatures                 — Stores a 1024-dim MobileNetV3 visual fingerprint for a catalog product
 *   DELETE /api/vision/signatures/:id             — Deletes a single visual signature
 *   DELETE /api/vision/signatures/product/:pid    — Deletes all visual signatures for a product
 *   POST   /api/vision/analyze                    — Analyzes a captured camera frame (Gemini 4 Hydrogen -> Groq Llama 4 Vision)
 *   POST   /api/vision/apply                      — Atomically applies counted stock / new products / category updates
 */

const express = require('express');
const crypto = require('crypto');
const pool = require('../db');
const { requireAuth, requireAdmin, requireManager } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');
const { applyStockMovement } = require('../lib/stock');
const { aiPool } = require('../lib/aiFallbackPool');
const { wrapRouter, parsePositiveInt, isSafeImageUrl, isValidIsoDate } = require('../middleware/asyncHandler');
const { storeToday } = require('../lib/storeTime');
const { encryptSecret, decryptSecret } = require('../lib/cryptoSecrets');
const { resolveExecutionPlan } = require('../lib/ai/credentialStore');

/**
 * The caller's vision credential plan. Photo features follow the same AI mode
 * as the assistant: a BYOK-only user's photos are never sent through the
 * platform's keys, and platform calls count against the store's daily
 * allowance. Store vision keys saved in Settings are part of the plan.
 * If the plan cannot be built, no cloud vision is used (fail closed).
 */
async function resolveVisionPlan(req) {
  try {
    return await resolveExecutionPlan({ storeId: req.user.store_id, userId: req.user.id, purpose: 'vision', aiPool });
  } catch (err) {
    console.warn('[vision] credential plan unavailable, not using cloud vision:', err?.message || err);
    return { mode: 'auto', storeId: req.user.store_id, steps: [], error: null };
  }
}

const router = express.Router();

const visionAiLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 80,
  message: 'AI Vision rate limit reached. Please wait a moment and try again.',
});

const MAX_IMAGE_BASE64_LEN = 7 * 1024 * 1024; // ~5 MB binary image
const MAX_MONEY = 999999999.99;
const MAX_SIGNATURES_PER_PRODUCT = 8;
const MAX_SIGNATURES_PER_STORE = 600;
const MAX_THUMBNAIL_LEN = 160 * 1024;

function splitKeyList(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

function maskApiKey(raw) {
  const list = splitKeyList(raw);
  if (list.length === 0) return null;
  const first = list[0];
  const masked = first.length <= 10 ? '••••••••' : `${first.slice(0, 6)}••••${first.slice(-4)}`;
  return list.length > 1 ? `${masked} (+${list.length - 1})` : masked;
}

async function getStoreVisionKeys(storeId) {
  try {
    const r = await pool.query(
      `SELECT vision_gemini_key, vision_groq_key FROM stores WHERE id = $1`,
      [storeId]
    );
    const row = r.rows[0] || {};
    const aad = `store:${storeId}:ai_keys`;
    const geminiPlain = decryptSecret(row.vision_gemini_key, { purpose: 'ai_credentials', aad }) || '';
    const groqPlain = decryptSecret(row.vision_groq_key, { purpose: 'ai_credentials', aad }) || '';
    const geminiKeys = splitKeyList(geminiPlain);
    const groqKeys = splitKeyList(groqPlain);
    return {
      geminiKey: geminiKeys[0] || null,
      groqKey: groqKeys[0] || null,
      geminiKeys,
      groqKeys,
    };
  } catch (err) {
    if (err?.code === '42703') return { geminiKey: null, groqKey: null, geminiKeys: [], groqKeys: [] };
    throw err;
  }
}

function normalizeAndValidateEmbedding(raw) {
  if (!Array.isArray(raw) || raw.length < 32 || raw.length > 2048) return null;
  let normSq = 0;
  const nums = new Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const n = Number(raw[i]);
    if (!Number.isFinite(n)) return null;
    nums[i] = n;
    normSq += n * n;
  }
  const norm = Math.sqrt(normSq);
  if (norm < 1e-6) return null;
  return nums.map((n) => Math.round((n / norm) * 100000) / 100000);
}

function normalizeToken(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Match a recognized label/barcode against the store's real product catalog.
 */
function matchCatalogProduct(detected, products) {
  if (!Array.isArray(products) || products.length === 0) return null;

  // 1. Direct ID match if model returned a valid catalog product ID
  if (detected.matched_product_id) {
    const byId = products.find((p) => Number(p.id) === Number(detected.matched_product_id));
    if (byId) return byId;
  }

  // 2. Exact barcode / SKU match
  if (detected.barcode) {
    const bc = String(detected.barcode).trim().toLowerCase();
    const byCode = products.find(
      (p) => (p.barcode && String(p.barcode).trim().toLowerCase() === bc) || (p.sku && String(p.sku).trim().toLowerCase() === bc)
    );
    if (byCode) return byCode;
  }

  // 3. Token overlap + brand substring score against product name
  const queryNorm = normalizeToken(detected.label || detected.name);
  if (!queryNorm) return null;
  const queryTokens = new Set(queryNorm.split(' ').filter((w) => w.length >= 2));
  if (queryTokens.size === 0) return null;

  let best = null;
  let bestScore = 0;
  for (const p of products) {
    const nameNorm = normalizeToken(p.name);
    if (nameNorm === queryNorm) return p;
    const pTokens = new Set(nameNorm.split(' ').filter((w) => w.length >= 2));
    if (pTokens.size === 0) continue;
    let overlap = 0;
    for (const tok of queryTokens) {
      if (pTokens.has(tok)) overlap++;
    }
    const jaccard = overlap / Math.max(queryTokens.size, pTokens.size);
    const containment =
      nameNorm.length >= 4 && queryNorm.length >= 4 && (queryNorm.includes(nameNorm) || nameNorm.includes(queryNorm))
        ? 0.72
        : 0;
    const score = Math.max(jaccard, containment);
    if (score > bestScore) {
      bestScore = score;
      best = p;
    }
  }
  return bestScore >= 0.45 ? best : null;
}

/**
 * Match or suggest a category from existing store categories.
 */
function matchCategory(categoryName, categories) {
  const target = normalizeToken(categoryName);
  if (!target || !Array.isArray(categories)) return null;
  for (const c of categories) {
    const norm = normalizeToken(c.name);
    if (norm === target || norm.includes(target) || target.includes(norm)) {
      return c;
    }
  }
  return null;
}

// GET /api/vision/digitizer-status — Lightweight AI readiness check for POS Sellers & Managers
router.get('/digitizer-status', requireAuth, async (req, res) => {
  const storeId = req.user.store_id;
  const storeKeys = await getStoreVisionKeys(storeId);
  const poolStatus = aiPool.getPoolStatus();
  const geminiConfigured = (poolStatus.gemini?.totalKeys || 0) > 0 || storeKeys.geminiKeys.length > 0;
  const groqConfigured = (poolStatus.groq?.totalKeys || 0) > 0 || storeKeys.groqKeys.length > 0;
  const openrouterConfigured = (poolStatus.openrouter?.totalKeys || 0) > 0;
  const mistralConfigured = (poolStatus.mistral?.totalKeys || 0) > 0;
  const githubConfigured = (poolStatus.github?.totalKeys || 0) > 0;
  res.json({
    cloud_ai_ready: geminiConfigured || groqConfigured || openrouterConfigured || mistralConfigured || githubConfigured,
  });
});

// GET /api/vision/capabilities
router.get('/capabilities', requireAuth, requireManager, async (req, res) => {
  const storeId = req.user.store_id;
  const [cats, prods, storeKeys, sigStats] = await Promise.all([
    pool.query(`SELECT id, name FROM categories WHERE store_id = $1 ORDER BY name ASC`, [storeId]),
    pool.query(`SELECT COUNT(*) AS count FROM products WHERE store_id = $1 AND active = true`, [storeId]),
    getStoreVisionKeys(storeId),
    pool
      .query(
        `SELECT COUNT(*) AS total, COUNT(DISTINCT product_id) AS products
         FROM product_visual_signatures WHERE store_id = $1`,
        [storeId]
      )
      .catch((err) => (err?.code === '42P01' ? { rows: [{ total: 0, products: 0 }] } : Promise.reject(err))),
  ]);

  const poolStatus = aiPool.getPoolStatus();
  const envGeminiReady = (poolStatus.gemini?.totalKeys || 0) > 0;
  const envGroqReady = (poolStatus.groq?.totalKeys || 0) > 0;
  const geminiConfigured = envGeminiReady || storeKeys.geminiKeys.length > 0;
  const groqConfigured = envGroqReady || storeKeys.groqKeys.length > 0;
  const openrouterConfigured = (poolStatus.openrouter?.totalKeys || 0) > 0;
  const mistralConfigured = (poolStatus.mistral?.totalKeys || 0) > 0;
  const githubConfigured = (poolStatus.github?.totalKeys || 0) > 0;
  const cloudReady = geminiConfigured || groqConfigured || openrouterConfigured || mistralConfigured || githubConfigured;

  const activeNames = [];
  if (geminiConfigured) activeNames.push(`Gemini (${aiPool.geminiVisionModel})`);
  if (groqConfigured) activeNames.push('Groq Llama 4');
  if (openrouterConfigured) activeNames.push('OpenRouter VL');
  if (mistralConfigured) activeNames.push('Mistral Pixtral');
  if (githubConfigured) activeNames.push('GitHub Vision');
  const provider = activeNames.length > 0 ? activeNames.join(' → ') : 'On-Device Neural Vision (MediaPipe)';

  res.json({
    cloud_ai_ready: cloudReady,
    provider,
    gemini_configured: geminiConfigured,
    groq_configured: groqConfigured,
    openrouter_configured: openrouterConfigured,
    mistral_configured: mistralConfigured,
    github_configured: githubConfigured,
    gemini_source: storeKeys.geminiKeys.length > 0 ? 'store' : envGeminiReady ? 'server' : 'none',
    groq_source: storeKeys.groqKeys.length > 0 ? 'store' : envGroqReady ? 'server' : 'none',
    store_gemini_masked: maskApiKey(storeKeys.geminiKeys.join(',')),
    store_groq_masked: maskApiKey(storeKeys.groqKeys.join(',')),
    gemini_model: aiPool.geminiVisionModel,
    groq_vision_model: aiPool.groqVisionModel,
    vision_providers: [
      { id: 'gemini', name: 'Google Gemini Vision', configured: geminiConfigured, keys: (poolStatus.gemini?.totalKeys || 0) + storeKeys.geminiKeys.length, models: aiPool.geminiVisionModels.length },
      { id: 'groq', name: 'Groq Llama 4 Vision', configured: groqConfigured, keys: (poolStatus.groq?.totalKeys || 0) + storeKeys.groqKeys.length, models: aiPool.groqVisionModels.length },
      { id: 'openrouter', name: 'OpenRouter Free VL', configured: openrouterConfigured, keys: poolStatus.openrouter?.totalKeys || 0, models: aiPool.openrouterVisionModels.length },
      { id: 'mistral', name: 'Mistral Pixtral', configured: mistralConfigured, keys: poolStatus.mistral?.totalKeys || 0, models: aiPool.mistralVisionModels.length },
      { id: 'github', name: 'GitHub Models Vision', configured: githubConfigured, keys: poolStatus.github?.totalKeys || 0, models: aiPool.githubVisionModels.length },
    ],
    signatures_count: Number(sigStats.rows[0]?.total || 0),
    trained_products_count: Number(sigStats.rows[0]?.products || 0),
    catalog_products: Number(prods.rows[0]?.count || 0),
    categories: cats.rows,
  });
});

// PUT /api/vision/config — Admin-only per-store optional Gemini / Groq Vision API keys (supports comma-separated pools)
router.put('/config', requireAuth, requireAdmin, visionAiLimiter, async (req, res) => {
  const storeId = req.user.store_id;
  const { gemini_api_key, groq_api_key, test = false } = req.body || {};

  const updates = [];
  const params = [];
  const testResults = {};

  if (gemini_api_key !== undefined) {
    const clean = typeof gemini_api_key === 'string' ? gemini_api_key.trim() : '';
    if (clean.length > 4000) return res.status(400).json({ error: 'Gemini API key list is too long' });
    const firstKey = splitKeyList(clean)[0] || '';
    if (firstKey && test) {
      const check = await aiPool.testVisionKey('gemini', firstKey);
      testResults.gemini = check;
      if (!check.ok) {
        return res.status(400).json({ error: `Gemini key check failed: ${check.error}`, test_results: testResults });
      }
    }
    const aad = `store:${storeId}:ai_keys`;
    params.push(clean ? encryptSecret(clean, { purpose: 'ai_credentials', aad }) : null);
    updates.push(`vision_gemini_key = $${params.length}`);
  }

  if (groq_api_key !== undefined) {
    const clean = typeof groq_api_key === 'string' ? groq_api_key.trim() : '';
    if (clean.length > 4000) return res.status(400).json({ error: 'Groq API key list is too long' });
    const firstKey = splitKeyList(clean)[0] || '';
    if (firstKey && test) {
      const check = await aiPool.testVisionKey('groq', firstKey);
      testResults.groq = check;
      if (!check.ok) {
        return res.status(400).json({ error: `Groq key check failed: ${check.error}`, test_results: testResults });
      }
    }
    const aad = `store:${storeId}:ai_keys`;
    params.push(clean ? encryptSecret(clean, { purpose: 'ai_credentials', aad }) : null);
    updates.push(`vision_groq_key = $${params.length}`);
  }

  if (updates.length === 0) {
    return res.status(400).json({ error: 'Provide gemini_api_key and/or groq_api_key to update' });
  }

  params.push(storeId);
  await pool.query(`UPDATE stores SET ${updates.join(', ')} WHERE id = $${params.length}`, params);

  await pool
    .query(`INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, $3, $4)`, [
      storeId,
      req.user.id,
      'vision_config_updated',
      JSON.stringify({
        gemini_updated: gemini_api_key !== undefined,
        groq_updated: groq_api_key !== undefined,
        tested: Boolean(test),
      }),
    ])
    .catch(() => {});

  const freshKeys = await getStoreVisionKeys(storeId);
  const poolStatus = aiPool.getPoolStatus();
  const geminiConfigured = (poolStatus.gemini?.totalKeys || 0) > 0 || freshKeys.geminiKeys.length > 0;
  const groqConfigured = (poolStatus.groq?.totalKeys || 0) > 0 || freshKeys.groqKeys.length > 0;
  const otherVisionConfigured =
    (poolStatus.openrouter?.totalKeys || 0) > 0 ||
    (poolStatus.mistral?.totalKeys || 0) > 0 ||
    (poolStatus.github?.totalKeys || 0) > 0;

  res.json({
    ok: true,
    cloud_ai_ready: geminiConfigured || groqConfigured || otherVisionConfigured,
    gemini_configured: geminiConfigured,
    groq_configured: groqConfigured,
    store_gemini_masked: maskApiKey(freshKeys.geminiKeys.join(',')),
    store_groq_masked: maskApiKey(freshKeys.groqKeys.join(',')),
    test_results: testResults,
  });
});

// GET /api/vision/signatures — Fetch all trained visual fingerprints for on-device matching
router.get('/signatures', requireAuth, requireManager, async (req, res) => {
  const storeId = req.user.store_id;
  try {
    const r = await pool.query(
      `SELECT s.id, s.product_id, s.embedding, s.thumbnail_url, s.label, s.created_at,
              p.name AS product_name, p.price, p.cost, p.stock_quantity, p.unit, p.barcode,
              p.category_id, c.name AS category_name
       FROM product_visual_signatures s
       JOIN products p ON p.id = s.product_id AND p.store_id = s.store_id AND p.active = true
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE s.store_id = $1
       ORDER BY s.created_at DESC
       LIMIT $2`,
      [storeId, MAX_SIGNATURES_PER_STORE]
    );
    res.json({ signatures: r.rows });
  } catch (err) {
    if (err?.code === '42P01') return res.json({ signatures: [] });
    throw err;
  }
});

// POST /api/vision/signatures — Teach AI a product's visual fingerprint from camera crop
router.post('/signatures', requireAuth, requireManager, async (req, res) => {
  const storeId = req.user.store_id;
  const userId = req.user.id;
  const { product_id, embedding, thumbnail_url, label } = req.body || {};

  const productId = parsePositiveInt(product_id);
  if (!productId) return res.status(400).json({ error: 'Valid product_id is required' });

  const normalized = normalizeAndValidateEmbedding(embedding);
  if (!normalized) {
    return res.status(400).json({ error: 'Valid numeric neural embedding array (32..2048 floats) is required' });
  }

  const prodRes = await pool.query(
    `SELECT p.id, p.name, p.category_id, c.name AS category_name
     FROM products p
     LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.id = $1 AND p.store_id = $2 AND p.active = true`,
    [productId, storeId]
  );
  const product = prodRes.rows[0];
  if (!product) return res.status(404).json({ error: 'Product not found in store' });

  const safeThumb =
    typeof thumbnail_url === 'string' && thumbnail_url.length <= MAX_THUMBNAIL_LEN && isSafeImageUrl(thumbnail_url)
      ? thumbnail_url
      : null;
  const safeLabel = typeof label === 'string' && label.trim() ? label.trim().slice(0, 120) : product.name;

  // Keep at most MAX_SIGNATURES_PER_PRODUCT angles per product (evict oldest)
  await pool.query(
    `DELETE FROM product_visual_signatures
     WHERE id IN (
       SELECT id FROM product_visual_signatures
       WHERE store_id = $1 AND product_id = $2
       ORDER BY created_at DESC
       OFFSET $3
     )`,
    [storeId, productId, MAX_SIGNATURES_PER_PRODUCT - 1]
  );

  const inserted = await pool.query(
    `INSERT INTO product_visual_signatures (store_id, product_id, embedding, thumbnail_url, label, created_by)
     VALUES ($1, $2, $3::jsonb, $4, $5, $6)
     RETURNING id, product_id, embedding, thumbnail_url, label, created_at`,
    [storeId, productId, JSON.stringify(normalized), safeThumb, safeLabel, userId]
  );

  res.status(201).json({
    signature: {
      ...inserted.rows[0],
      product_name: product.name,
      category_id: product.category_id,
      category_name: product.category_name,
    },
  });
});

// DELETE /api/vision/signatures/product/:productId — Clear all learned angles for a product
router.delete('/signatures/product/:productId', requireAuth, requireManager, async (req, res) => {
  const productId = parsePositiveInt(req.params.productId);
  if (!productId) return res.status(400).json({ error: 'Invalid product id' });
  const r = await pool.query(
    `DELETE FROM product_visual_signatures WHERE store_id = $1 AND product_id = $2`,
    [req.user.store_id, productId]
  );
  res.json({ ok: true, deleted: r.rowCount });
});

// DELETE /api/vision/signatures/:id — Delete a single visual signature
router.delete('/signatures/:id', requireAuth, requireManager, async (req, res) => {
  const sigId = parsePositiveInt(req.params.id);
  if (!sigId) return res.status(400).json({ error: 'Invalid signature id' });
  const r = await pool.query(
    `DELETE FROM product_visual_signatures WHERE id = $1 AND store_id = $2`,
    [sigId, req.user.store_id]
  );
  if (r.rowCount === 0) return res.status(404).json({ error: 'Visual signature not found' });
  res.json({ ok: true });
});

// POST /api/vision/analyze
router.post('/analyze', requireAuth, requireManager, visionAiLimiter, async (req, res) => {
  const { image_base64, mime_type, language, prompt_hint } = req.body || {};

  if (typeof image_base64 !== 'string' || image_base64.trim().length < 64) {
    return res.status(400).json({ error: 'Valid base64 camera image is required' });
  }
  if (image_base64.length > MAX_IMAGE_BASE64_LEN) {
    return res.status(413).json({ error: 'Image is too large. Please capture a smaller frame (max 5 MB).' });
  }

  // Strip data URL prefix if present
  let cleanBase64 = image_base64.trim();
  let detectedMime = typeof mime_type === 'string' && /^image\/(jpeg|jpg|png|webp)$/i.test(mime_type) ? mime_type : 'image/jpeg';
  const dataUrlMatch = cleanBase64.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,(.+)$/i);
  if (dataUrlMatch) {
    detectedMime = dataUrlMatch[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : dataUrlMatch[1].toLowerCase();
    cleanBase64 = dataUrlMatch[2];
  }

  const storeId = req.user.store_id;
  const [productsRes, categoriesRes, storeKeys] = await Promise.all([
    pool.query(
      `SELECT p.id, p.name, p.sku, p.barcode, p.price, p.cost, p.stock_quantity, p.unit, p.category_id,
              c.name AS category_name
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.store_id = $1 AND p.active = true
       ORDER BY p.name ASC
       LIMIT 300`,
      [storeId]
    ),
    pool.query(`SELECT id, name FROM categories WHERE store_id = $1 ORDER BY name ASC`, [storeId]),
    getStoreVisionKeys(storeId),
  ]);

  const products = productsRes.rows;
  const categories = categoriesRes.rows;

  const aiResult = await aiPool.aiAnalyzeProductImage({
    imageBase64: cleanBase64,
    mimeType: detectedMime,
    catalog: products.map((p) => ({
      id: p.id,
      name: p.name,
      category: p.category_name || 'Uncategorised',
      unit: p.unit,
      barcode: p.barcode || undefined,
    })),
    categories: categories.map((c) => c.name),
    language: language || 'en',
    customHint: typeof prompt_hint === 'string' && prompt_hint.trim() ? prompt_hint.trim().slice(0, 220) : null,
    extraGeminiKeys: storeKeys.geminiKeys,
    extraGroqKeys: storeKeys.groqKeys,
    plan: await resolveVisionPlan(req),
  });

  if (!aiResult) {
    return res.json({
      mode: 'local_fallback',
      cloud_ai_ready: false,
      provider: 'On-Device Neural Vision',
      scene_summary: null,
      items: [],
      total_count: 0,
    });
  }

  const enrichedItems = (Array.isArray(aiResult.items) ? aiResult.items : []).map((raw, idx) => {
    const matchedProd = matchCatalogProduct(raw, products);
    const matchedCat = matchedProd?.category_id
      ? { id: matchedProd.category_id, name: matchedProd.category_name }
      : matchCategory(raw.category_name, categories);

    const count = Math.max(1, Math.min(9999, Math.round(Number(raw.count) || 1)));
    const confidence = Math.max(0.1, Math.min(1, Number(raw.confidence) || 0.78));

    const bbox =
      raw.bbox &&
      Number.isFinite(Number(raw.bbox.x)) &&
      Number.isFinite(Number(raw.bbox.y)) &&
      Number.isFinite(Number(raw.bbox.w)) &&
      Number.isFinite(Number(raw.bbox.h))
        ? {
            x: Math.max(0, Math.min(1, Number(raw.bbox.x))),
            y: Math.max(0, Math.min(1, Number(raw.bbox.y))),
            w: Math.max(0.02, Math.min(1, Number(raw.bbox.w))),
            h: Math.max(0.02, Math.min(1, Number(raw.bbox.h))),
          }
        : null;

    const unitPoints = Array.isArray(raw.unit_points)
      ? raw.unit_points
          .filter((pt) => pt && Number.isFinite(Number(pt.x)) && Number.isFinite(Number(pt.y)))
          .slice(0, 30)
          .map((pt) => ({
            x: Math.max(0.02, Math.min(0.98, Number(pt.x))),
            y: Math.max(0.02, Math.min(0.98, Number(pt.y))),
          }))
      : null;

    return {
      detection_id: `ai-${Date.now()}-${idx}`,
      label: String(raw.label || matchedProd?.name || 'Product').trim().slice(0, 120),
      count,
      confidence: Number(confidence.toFixed(2)),
      unit: String(raw.unit || matchedProd?.unit || 'pcs').trim().slice(0, 20),
      matched_product_id: matchedProd ? Number(matchedProd.id) : null,
      matched_product_name: matchedProd ? matchedProd.name : null,
      current_stock: matchedProd ? Number(matchedProd.stock_quantity) : null,
      price: matchedProd ? Number(matchedProd.price) : Math.max(0, Number(raw.estimated_price) || 0),
      cost: matchedProd ? Number(matchedProd.cost) : 0,
      category_id: matchedCat ? Number(matchedCat.id) : null,
      category_name: matchedCat ? matchedCat.name : String(raw.category_name || 'General').trim().slice(0, 60),
      barcode: raw.barcode ? String(raw.barcode).trim().slice(0, 80) : matchedProd?.barcode || null,
      bbox,
      unit_points: unitPoints,
      notes: raw.notes ? String(raw.notes).trim().slice(0, 180) : null,
      source: 'cloud_ai',
    };
  });

  const totalCount = enrichedItems.reduce((sum, item) => sum + item.count, 0);

  res.json({
    mode: 'cloud_ai',
    cloud_ai_ready: true,
    provider: aiResult.provider,
    scene_summary: aiResult.scene_summary || null,
    items: enrichedItems,
    total_count: totalCount,
  });
});

// POST /api/vision/apply — atomically apply visual stocktake, categorization, and new catalog items
router.post('/apply', requireAuth, requireManager, async (req, res) => {
  const { mode = 'set_stock', items, note } = req.body || {};
  if (!['set_stock', 'add_stock', 'categorize_only'].includes(mode)) {
    return res.status(400).json({ error: 'Invalid apply mode (expected set_stock, add_stock, or categorize_only)' });
  }
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'At least one counted item is required' });
  }
  if (items.length > 200) {
    return res.status(400).json({ error: 'Maximum 200 items per visual session' });
  }

  const storeId = req.user.store_id;
  const userId = req.user.id;
  const sessionNote = (typeof note === 'string' && note.trim() ? note.trim() : 'Visual camera count').slice(0, 200);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Load categories map for quick lookup / auto-creation
    const existingCats = await client.query(`SELECT id, name FROM categories WHERE store_id = $1`, [storeId]);
    const catByLower = new Map(existingCats.rows.map((c) => [c.name.toLowerCase(), Number(c.id)]));

    async function ensureCategory(categoryId, categoryName) {
      if (categoryId) {
        const parsedId = parsePositiveInt(categoryId);
        if (parsedId) {
          const check = await client.query(`SELECT id FROM categories WHERE id = $1 AND store_id = $2`, [parsedId, storeId]);
          if (check.rows[0]) return parsedId;
        }
      }
      const cleanName = typeof categoryName === 'string' ? categoryName.trim().slice(0, 60) : '';
      if (!cleanName) return null;
      const lower = cleanName.toLowerCase();
      if (catByLower.has(lower)) return catByLower.get(lower);

      const ins = await client.query(
        `INSERT INTO categories (store_id, name) VALUES ($1, $2)
         ON CONFLICT (store_id, lower(name)) DO NOTHING
         RETURNING id`,
        [storeId, cleanName]
      );
      let id = ins.rows[0]?.id;
      if (!id) {
        const sel = await client.query(`SELECT id FROM categories WHERE store_id = $1 AND lower(name) = lower($2)`, [
          storeId,
          cleanName,
        ]);
        id = sel.rows[0]?.id;
      }
      if (id) catByLower.set(lower, Number(id));
      return id ? Number(id) : null;
    }

    let stockUpdated = 0;
    let categoriesUpdated = 0;
    let productsCreated = 0;
    const applied = [];

    // Sort items with existing product IDs ascending so concurrent FOR UPDATE locks acquire in consistent order.
    const sortedItems = [...items].sort((a, b) => {
      const idA = parsePositiveInt(a?.matched_product_id) || Number.MAX_SAFE_INTEGER;
      const idB = parsePositiveInt(b?.matched_product_id) || Number.MAX_SAFE_INTEGER;
      return idA - idB;
    });

    for (const item of sortedItems) {
      const counted = Math.max(0, Math.min(999999, Number(item.count) || 0));
      const resolvedCatId = await ensureCategory(item.category_id, item.category_name);

      if (item.matched_product_id) {
        const productId = parsePositiveInt(item.matched_product_id);
        if (!productId) continue;

        const existingRes = await client.query(
          `SELECT id, name, stock_quantity, category_id FROM products WHERE id = $1 AND store_id = $2 FOR UPDATE`,
          [productId, storeId]
        );
        const existing = existingRes.rows[0];
        if (!existing) continue;

        // Update category if assigned & different
        if (resolvedCatId && Number(existing.category_id) !== resolvedCatId) {
          await client.query(`UPDATE products SET category_id = $1, updated_at = now() WHERE id = $2 AND store_id = $3`, [
            resolvedCatId,
            productId,
            storeId,
          ]);
          categoriesUpdated++;
        }

        if (mode !== 'categorize_only') {
          const currentQty = Number(existing.stock_quantity) || 0;
          const delta = mode === 'set_stock' ? counted - currentQty : counted;
          if (delta !== 0) {
            await applyStockMovement(client, {
              productId,
              storeId,
              type: mode === 'add_stock' ? 'restock' : 'adjustment',
              quantity: delta,
              note: `${sessionNote} (${mode === 'set_stock' ? `counted ${counted}` : `+${counted}`})`,
              userId,
              localId: item.local_id ? String(item.local_id) : null,
            });
            stockUpdated++;
          }
        }

        applied.push({ product_id: productId, name: existing.name, action: 'updated', counted });
      } else if (item.create_if_new && typeof item.label === 'string' && item.label.trim()) {
        const name = item.label.trim().slice(0, 120);
        const price = Math.max(0, Math.min(Number(item.price) || 0, MAX_MONEY));
        const cost = Math.max(0, Math.min(Number(item.cost) || 0, MAX_MONEY));
        const unit = typeof item.unit === 'string' && item.unit.trim() ? item.unit.trim().slice(0, 20) : 'pcs';
        const imageUrl = isSafeImageUrl(item.image_url) ? item.image_url : null;
        const barcode = typeof item.barcode === 'string' && item.barcode.trim() ? item.barcode.trim().slice(0, 80) : null;
        const localId = crypto.randomUUID();

        const createdRes = await client.query(
          `INSERT INTO products (local_id, store_id, name, barcode, category_id, price, min_price, cost, stock_quantity, unit, image_url)
           VALUES ($1, $2, $3, $4, $5, $6, $6, $7, 0, $8, $9)
           RETURNING id, name`,
          [localId, storeId, name, barcode, resolvedCatId, price, cost, unit, imageUrl]
        );
        const newProduct = createdRes.rows[0];
        if (counted > 0) {
          await applyStockMovement(client, {
            productId: newProduct.id,
            storeId,
            type: 'initial',
            quantity: counted,
            note: `${sessionNote} (new product)`,
            userId,
          });
        }
        productsCreated++;
        applied.push({ product_id: newProduct.id, name: newProduct.name, action: 'created', counted });
      }
    }

    await client.query(
      `INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, $3, $4)`,
      [
        storeId,
        userId,
        'visual_counter_applied',
        JSON.stringify({ mode, stockUpdated, categoriesUpdated, productsCreated, itemCount: items.length }),
      ]
    );

    await client.query('COMMIT');
    res.json({
      ok: true,
      mode,
      stock_updated: stockUpdated,
      categories_updated: categoriesUpdated,
      products_created: productsCreated,
      applied,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[vision] Apply failed:', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Failed to apply visual count session' });
  } finally {
    client.release();
  }
});

// =============================================================================
// ULTRA-FAST PRODUCT DIGITALIZER (Point Camera -> Auto-Extract & Commit)
// =============================================================================

function parseBase64Image(image_base64, mime_type) {
  if (typeof image_base64 !== 'string' || image_base64.trim().length < 64) {
    return { error: 'Valid base64 camera image is required', status: 400 };
  }
  if (image_base64.length > MAX_IMAGE_BASE64_LEN) {
    return { error: 'Image is too large. Please capture a smaller frame (max 5 MB).', status: 413 };
  }
  let cleanBase64 = image_base64.trim();
  let detectedMime =
    typeof mime_type === 'string' && /^image\/(jpeg|jpg|png|webp)$/i.test(mime_type) ? mime_type : 'image/jpeg';
  const dataUrlMatch = cleanBase64.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,(.+)$/i);
  if (dataUrlMatch) {
    detectedMime = dataUrlMatch[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : dataUrlMatch[1].toLowerCase();
    cleanBase64 = dataUrlMatch[2];
  }
  return { cleanBase64, detectedMime };
}

function clampMoney(v, fallback = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(Math.round(n * 100) / 100, MAX_MONEY));
}

function cleanStr(v, max) {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim().slice(0, max);
  return s || null;
}

function computeReceiptFingerprint({ vendor_name, receipt_number, receipt_date, total_amount }) {
  const parts = [
    normalizeToken(vendor_name || ''),
    normalizeToken(receipt_number || ''),
    String(receipt_date || '').trim(),
    String(Math.round((Number(total_amount) || 0) * 100)),
  ];
  if (!parts[0] && !parts[1] && Number(total_amount || 0) <= 0) return null;
  return crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
}

function matchPartyByNameOrPhone(name, phone, list) {
  if (!Array.isArray(list) || list.length === 0) return null;
  const cleanPhone = String(phone || '').replace(/\D+/g, '');
  if (cleanPhone.length >= 6) {
    const byPhone = list.find((p) => {
      const pPhone = String(p.phone || '').replace(/\D+/g, '');
      return pPhone.length >= 6 && (pPhone.endsWith(cleanPhone.slice(-8)) || cleanPhone.endsWith(pPhone.slice(-8)));
    });
    if (byPhone) return byPhone;
  }
  const norm = normalizeToken(name);
  if (!norm) return null;
  for (const p of list) {
    const pNorm = normalizeToken(p.name);
    if (!pNorm) continue;
    if (pNorm === norm || (norm.length >= 4 && (pNorm.includes(norm) || norm.includes(pNorm)))) {
      return p;
    }
  }
  return null;
}

// POST /api/vision/digitize — Point at an article -> instant AI catalog extraction (manager/admin only)
router.post('/digitize', requireAuth, requireManager, visionAiLimiter, async (req, res) => {
  const { image_base64, mime_type, barcode_hint, language } = req.body || {};
  const img = parseBase64Image(image_base64, mime_type);
  if (img.error) return res.status(img.status).json({ error: img.error });

  const storeId = req.user.store_id;
  const [storeRes, productsRes, categoriesRes, storeKeys] = await Promise.all([
    pool.query(`SELECT currency FROM stores WHERE id = $1`, [storeId]),
    pool.query(
      `SELECT p.id, p.name, p.sku, p.barcode, p.price, p.min_price, p.cost, p.stock_quantity, p.unit,
              p.category_id, p.image_url, c.name AS category_name
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.store_id = $1 AND p.active = true
       ORDER BY p.name ASC
       LIMIT 300`,
      [storeId]
    ),
    pool.query(`SELECT id, name FROM categories WHERE store_id = $1 ORDER BY name ASC`, [storeId]),
    getStoreVisionKeys(storeId),
  ]);

  const currency = storeRes.rows[0]?.currency || 'XAF';
  const products = productsRes.rows;
  const categories = categoriesRes.rows;
  const cleanBarcodeHint = cleanStr(barcode_hint, 80);

  // Fast exact barcode lookup before even waiting on Cloud AI if a barcode was decoded
  const barcodeMatch = cleanBarcodeHint
    ? products.find(
        (p) =>
          (p.barcode && String(p.barcode).trim().toLowerCase() === cleanBarcodeHint.toLowerCase()) ||
          (p.sku && String(p.sku).trim().toLowerCase() === cleanBarcodeHint.toLowerCase())
      )
    : null;

  const aiResult = await aiPool.aiDigitizeProductImage({
    imageBase64: img.cleanBase64,
    mimeType: img.detectedMime,
    catalog: products.map((p) => ({
      id: p.id,
      name: p.name,
      category: p.category_name || 'Uncategorised',
      unit: p.unit,
      barcode: p.barcode || undefined,
    })),
    categories: categories.map((c) => c.name),
    currency,
    language: language || 'en',
    barcodeHint: cleanBarcodeHint,
    extraGeminiKeys: storeKeys.geminiKeys,
    extraGroqKeys: storeKeys.groqKeys,
    plan: await resolveVisionPlan(req),
  });

  if (!aiResult || !aiResult.product) {
    return res.json({
      mode: 'local_fallback',
      cloud_ai_ready: false,
      provider: 'On-Device Neural Vision',
      existing_product: barcodeMatch
        ? {
            id: Number(barcodeMatch.id),
            name: barcodeMatch.name,
            price: Number(barcodeMatch.price),
            cost: Number(barcodeMatch.cost),
            stock_quantity: Number(barcodeMatch.stock_quantity),
            unit: barcodeMatch.unit,
            category_id: barcodeMatch.category_id ? Number(barcodeMatch.category_id) : null,
            category_name: barcodeMatch.category_name || null,
            barcode: barcodeMatch.barcode,
            image_url: barcodeMatch.image_url,
          }
        : null,
      product: null,
    });
  }

  const raw = aiResult.product;
  const effectiveBarcode = cleanStr(raw.barcode, 80) || cleanBarcodeHint || null;
  const matchedProd =
    barcodeMatch ||
    matchCatalogProduct(
      {
        matched_product_id: raw.matched_product_id,
        barcode: effectiveBarcode,
        name: raw.name,
        label: raw.name,
      },
      products
    );

  const matchedCat = matchedProd?.category_id
    ? { id: Number(matchedProd.category_id), name: matchedProd.category_name }
    : matchCategory(raw.category_name, categories);

  const bbox =
    raw.bbox &&
    Number.isFinite(Number(raw.bbox.x)) &&
    Number.isFinite(Number(raw.bbox.y)) &&
    Number.isFinite(Number(raw.bbox.w)) &&
    Number.isFinite(Number(raw.bbox.h))
      ? {
          x: Math.max(0, Math.min(1, Number(raw.bbox.x))),
          y: Math.max(0, Math.min(1, Number(raw.bbox.y))),
          w: Math.max(0.05, Math.min(1, Number(raw.bbox.w))),
          h: Math.max(0.05, Math.min(1, Number(raw.bbox.h))),
        }
      : null;

  const visiblePrice =
    raw.visible_price_tag !== null && raw.visible_price_tag !== undefined && Number(raw.visible_price_tag) > 0
      ? clampMoney(raw.visible_price_tag, 0)
      : null;

  const detectedCount = Math.max(1, Math.min(9999, Math.round(Number(raw.detected_count) || 1)));
  const unitsPerPack = Math.max(1, Math.min(1000, Math.round(Number(raw.units_per_pack) || 1)));
  const packagingType = ['retail_unit', 'multi_pack', 'wholesale_carton', 'bulk'].includes(raw.packaging_type)
    ? raw.packaging_type
    : 'retail_unit';

  const suggestedLowStock = Math.max(
    1,
    Math.min(500, Math.round(Number(raw.suggested_low_stock_threshold) || (packagingType === 'wholesale_carton' ? 2 : 5)))
  );

  res.json({
    mode: 'cloud_ai',
    cloud_ai_ready: true,
    provider: aiResult.provider,
    already_in_catalog: Boolean(matchedProd),
    existing_product: matchedProd
      ? {
          id: Number(matchedProd.id),
          name: matchedProd.name,
          price: Number(matchedProd.price),
          min_price: Number(matchedProd.min_price ?? matchedProd.price),
          cost: Number(matchedProd.cost),
          stock_quantity: Number(matchedProd.stock_quantity),
          unit: matchedProd.unit,
          category_id: matchedProd.category_id ? Number(matchedProd.category_id) : null,
          category_name: matchedProd.category_name || null,
          barcode: matchedProd.barcode,
          image_url: matchedProd.image_url,
        }
      : null,
    product: {
      name: cleanStr(raw.name, 120) || matchedProd?.name || 'New Article',
      brand: cleanStr(raw.brand, 80),
      size_label: cleanStr(raw.size_label, 40),
      unit: cleanStr(raw.unit, 20) || matchedProd?.unit || 'pcs',
      packaging_type: packagingType,
      units_per_pack: unitsPerPack,
      category_id: matchedCat ? Number(matchedCat.id) : null,
      category_name: matchedCat ? matchedCat.name : cleanStr(raw.category_name, 60) || 'General',
      is_new_category: !matchedCat && Boolean(cleanStr(raw.category_name, 60)),
      barcode: effectiveBarcode || matchedProd?.barcode || null,
      sku: cleanStr(raw.sku_suggestion, 40),
      description: cleanStr(raw.description, 260),
      price: matchedProd ? Number(matchedProd.price) : visiblePrice ?? 0,
      cost: matchedProd ? Number(matchedProd.cost) : 0,
      visible_price_tag: visiblePrice,
      low_stock_threshold: suggestedLowStock,
      detected_count: detectedCount,
      confidence: Number(Math.max(0.1, Math.min(1, Number(raw.confidence) || 0.85)).toFixed(2)),
      tags: Array.isArray(raw.tags)
        ? raw.tags.map((x) => cleanStr(String(x || ''), 40)).filter(Boolean).slice(0, 6)
        : [],
      bbox,
      notes: cleanStr(raw.notes, 200),
    },
  });
});

// POST /api/vision/digitize/commit — Atomically publish 1 or a batch of digitized products + auto-learn visual memory
router.post('/digitize/commit', requireAuth, requireManager, async (req, res) => {
  const rawItems = Array.isArray(req.body?.items) ? req.body.items : req.body?.item ? [req.body.item] : [];
  if (rawItems.length === 0) {
    return res.status(400).json({ error: 'Provide at least one digitized article to save' });
  }
  if (rawItems.length > 100) {
    return res.status(400).json({ error: 'Maximum 100 digitized articles per batch' });
  }

  const storeId = req.user.store_id;
  const userId = req.user.id;
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const existingCats = await client.query(`SELECT id, name FROM categories WHERE store_id = $1`, [storeId]);
    const catByLower = new Map(existingCats.rows.map((c) => [c.name.toLowerCase(), Number(c.id)]));

    async function ensureCategory(categoryId, categoryName) {
      if (categoryId) {
        const parsedId = parsePositiveInt(categoryId);
        if (parsedId) {
          const check = await client.query(`SELECT id FROM categories WHERE id = $1 AND store_id = $2`, [parsedId, storeId]);
          if (check.rows[0]) return parsedId;
        }
      }
      const cleanName = cleanStr(categoryName, 60);
      if (!cleanName) return null;
      const lower = cleanName.toLowerCase();
      if (catByLower.has(lower)) return catByLower.get(lower);

      const ins = await client.query(
        `INSERT INTO categories (store_id, name) VALUES ($1, $2)
         ON CONFLICT (store_id, lower(name)) DO NOTHING
         RETURNING id`,
        [storeId, cleanName]
      );
      let id = ins.rows[0]?.id;
      if (!id) {
        const sel = await client.query(`SELECT id FROM categories WHERE store_id = $1 AND lower(name) = lower($2)`, [
          storeId,
          cleanName,
        ]);
        id = sel.rows[0]?.id;
      }
      if (id) catByLower.set(lower, Number(id));
      return id ? Number(id) : null;
    }

    const savedProducts = [];
    let createdCount = 0;
    let updatedCount = 0;
    let signaturesSaved = 0;

    const sortedRawItems = [...rawItems].sort((a, b) => {
      const idA = a?.action === 'update_existing' ? (parsePositiveInt(a?.existing_product_id) || Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
      const idB = b?.action === 'update_existing' ? (parsePositiveInt(b?.existing_product_id) || Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
      return idA - idB;
    });

    for (const item of sortedRawItems) {
      const name = cleanStr(item.name, 120);
      if (!name) continue;

      const resolvedCatId = await ensureCategory(item.category_id, item.category_name);
      const price = clampMoney(item.price, 0);
      const cost = clampMoney(item.cost, 0);
      const minPrice = item.min_price !== undefined && item.min_price !== null && item.min_price !== ''
        ? Math.min(clampMoney(item.min_price, price), price)
        : price;
      const wholesalePrice =
        item.wholesale_price !== undefined && item.wholesale_price !== null && Number(item.wholesale_price) > 0
          ? clampMoney(item.wholesale_price, 0)
          : null;
      const unitsPerPack = Math.max(1, Math.min(1000, Math.round(Number(item.units_per_pack) || 1)));
      const unit = cleanStr(item.unit, 20) || 'pcs';
      const lowStockThreshold =
        item.low_stock_threshold !== undefined && item.low_stock_threshold !== null && item.low_stock_threshold !== ''
          ? Math.max(0, Math.min(9999, Number(item.low_stock_threshold) || 0))
          : 5;
      const barcode = cleanStr(item.barcode, 80);
      const rawSku = cleanStr(item.sku, 40);
      const brand = cleanStr(item.brand, 80);
      const sizeLabel = cleanStr(item.size_label, 40);
      const description = cleanStr(item.description, 260);
      const supplier = cleanStr(item.supplier, 120);
      const imageUrl = isSafeImageUrl(item.image_url) ? item.image_url || null : null;
      const stockQty = Math.max(0, Math.min(999999, Number(item.stock_quantity ?? item.add_stock ?? 0) || 0));

      let productRow = null;

      if (item.action === 'update_existing' && item.existing_product_id) {
        const existingId = parsePositiveInt(item.existing_product_id);
        if (existingId) {
          const existingRes = await client.query(
            `SELECT * FROM products WHERE id = $1 AND store_id = $2 FOR UPDATE`,
            [existingId, storeId]
          );
          const existing = existingRes.rows[0];
          if (existing) {
            const nextPrice = price > 0 ? price : Number(existing.price);
            const nextCost = cost > 0 ? cost : Number(existing.cost);
            const nextMin = item.min_price !== undefined && item.min_price !== null ? minPrice : Number(existing.min_price ?? nextPrice);
            const upd = await client.query(
              `UPDATE products SET
                 name = COALESCE($1, name),
                 category_id = COALESCE($2, category_id),
                 barcode = COALESCE($3, barcode),
                 price = $4,
                 min_price = $5,
                 cost = $6,
                 unit = COALESCE($7, unit),
                 brand = COALESCE($8, brand),
                 size_label = COALESCE($9, size_label),
                 description = COALESCE($10, description),
                 image_url = COALESCE($11, image_url),
                 wholesale_price = COALESCE($12, wholesale_price),
                 units_per_pack = GREATEST(1, COALESCE($13, units_per_pack)),
                 updated_at = now()
               WHERE id = $14 AND store_id = $15
               RETURNING *`,
              [
                name,
                resolvedCatId,
                barcode,
                nextPrice,
                Math.min(nextMin, nextPrice),
                nextCost,
                unit,
                brand,
                sizeLabel,
                description,
                imageUrl,
                wholesalePrice,
                unitsPerPack,
                existingId,
                storeId,
              ]
            );
            productRow = upd.rows[0];
            if (stockQty > 0) {
              const mv = await applyStockMovement(client, {
                productId: existingId,
                storeId,
                type: 'restock',
                quantity: stockQty,
                note: 'Camera Product Digitalizer restock',
                userId,
              });
              productRow.stock_quantity = Number(mv.stock_quantity);
            }
            updatedCount++;
          }
        }
      }

      if (!productRow) {
        // Ensure auto-suggested SKU doesn't collide with an existing SKU in this store
        let safeSku = rawSku;
        if (safeSku) {
          const dupSku = await client.query(
            `SELECT id FROM products WHERE store_id = $1 AND lower(sku) = lower($2) LIMIT 1`,
            [storeId, safeSku]
          );
          if (dupSku.rows[0]) {
            safeSku = `${safeSku.slice(0, 32)}-${Math.floor(100 + Math.random() * 900)}`;
          }
        }

        const localId = cleanStr(item.local_id, 128) || crypto.randomUUID();
        const ins = await client.query(
          `INSERT INTO products
             (local_id, store_id, name, sku, barcode, category_id, price, min_price, cost,
              wholesale_price, units_per_pack, stock_quantity, unit, low_stock_threshold,
              supplier, brand, size_label, description, image_url)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,0,$12,$13,$14,$15,$16,$17,$18)
           RETURNING *`,
          [
            localId,
            storeId,
            name,
            safeSku,
            barcode,
            resolvedCatId,
            price,
            minPrice,
            cost,
            wholesalePrice,
            unitsPerPack,
            unit,
            lowStockThreshold,
            supplier,
            brand,
            sizeLabel,
            description,
            imageUrl,
          ]
        );
        productRow = ins.rows[0];
        if (stockQty > 0) {
          const mv = await applyStockMovement(client, {
            productId: productRow.id,
            storeId,
            type: 'initial',
            quantity: stockQty,
            note: 'Camera Product Digitalizer initial stock',
            userId,
          });
          productRow.stock_quantity = Number(mv.stock_quantity);
        }
        createdCount++;
      }

      // Auto-learn on-device MediaPipe visual fingerprint inside a SAVEPOINT so a
      // signature failure can never poison the enclosing PostgreSQL transaction (25P02).
      const normalizedEmb = normalizeAndValidateEmbedding(item.embedding);
      if (normalizedEmb && productRow?.id) {
        const safeThumb =
          typeof imageUrl === 'string' && imageUrl.length <= MAX_THUMBNAIL_LEN && isSafeImageUrl(imageUrl)
            ? imageUrl
            : null;
        await client.query('SAVEPOINT digitize_sig');
        try {
          await client.query(
            `INSERT INTO product_visual_signatures (store_id, product_id, embedding, thumbnail_url, label, created_by)
             VALUES ($1, $2, $3::jsonb, $4, $5, $6)`,
            [storeId, productRow.id, JSON.stringify(normalizedEmb), safeThumb, productRow.name, userId]
          );
          await client.query('RELEASE SAVEPOINT digitize_sig');
          signaturesSaved++;
        } catch (sigErr) {
          console.warn('[vision/digitize] visual signature insert skipped:', sigErr.message);
          await client.query('ROLLBACK TO SAVEPOINT digitize_sig');
        }
      }

      // Attach resolved category_name for immediate Dexie hydration on the client
      const catNameRes = resolvedCatId
        ? await client.query(`SELECT name FROM categories WHERE id = $1`, [resolvedCatId])
        : null;
      savedProducts.push({
        ...productRow,
        category_name: catNameRes?.rows[0]?.name || null,
      });
    }

    await client.query(
      `INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, $3, $4)`,
      [
        storeId,
        userId,
        'products_digitized',
        JSON.stringify({ created: createdCount, updated: updatedCount, signatures_saved: signaturesSaved }),
      ]
    );

    await client.query('COMMIT');
    res.status(201).json({
      ok: true,
      created: createdCount,
      updated: updatedCount,
      signatures_saved: signaturesSaved,
      products: savedProducts,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[vision] Digitize commit failed:', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Failed to save digitized product(s)' });
  } finally {
    client.release();
  }
});

// =============================================================================
// SMART RECEIPT & INVOICE SCANNER (Snap Receipt -> Auto-Route Stock, Accounting & Dues)
// =============================================================================

// POST /api/vision/receipt/scan — AI OCR & smart accounting/stock/dues classification
router.post('/receipt/scan', requireAuth, requireManager, visionAiLimiter, async (req, res) => {
  const { image_base64, mime_type, language } = req.body || {};
  const img = parseBase64Image(image_base64, mime_type);
  if (img.error) return res.status(img.status).json({ error: img.error });

  const storeId = req.user.store_id;
  const [storeRes, productsRes, categoriesRes, suppliersRes, customersRes, storeKeys] = await Promise.all([
    pool.query(`SELECT currency FROM stores WHERE id = $1`, [storeId]),
    pool.query(
      `SELECT p.id, p.name, p.sku, p.barcode, p.price, p.cost, p.stock_quantity, p.unit, p.category_id,
              c.name AS category_name
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.store_id = $1 AND p.active = true
       ORDER BY p.name ASC
       LIMIT 300`,
      [storeId]
    ),
    pool.query(`SELECT id, name FROM categories WHERE store_id = $1 ORDER BY name ASC`, [storeId]),
    pool.query(`SELECT id, name, phone FROM suppliers WHERE store_id = $1 AND active = true ORDER BY name ASC LIMIT 120`, [
      storeId,
    ]),
    pool.query(`SELECT id, name, phone FROM customers WHERE store_id = $1 AND active = true ORDER BY name ASC LIMIT 120`, [
      storeId,
    ]),
    getStoreVisionKeys(storeId),
  ]);

  const currency = storeRes.rows[0]?.currency || 'XAF';
  const products = productsRes.rows;
  const categories = categoriesRes.rows;
  const suppliers = suppliersRes.rows;
  const customers = customersRes.rows;

  const aiResult = await aiPool.aiScanReceiptImage({
    imageBase64: img.cleanBase64,
    mimeType: img.detectedMime,
    catalog: products.map((p) => ({
      id: p.id,
      name: p.name,
      category: p.category_name || 'Uncategorised',
      unit: p.unit,
      cost: Number(p.cost),
      price: Number(p.price),
    })),
    categories: categories.map((c) => c.name),
    suppliers,
    customers,
    currency,
    language: language || 'en',
    extraGeminiKeys: storeKeys.geminiKeys,
    extraGroqKeys: storeKeys.groqKeys,
    plan: await resolveVisionPlan(req),
  });

  if (!aiResult || !aiResult.receipt) {
    return res.json({
      mode: 'manual_fallback',
      cloud_ai_ready: false,
      provider: 'Manual Entry (Cloud AI Vision key not configured)',
      receipt: null,
    });
  }

  const raw = aiResult.receipt;
  const docType = ['supplier_purchase', 'operational_expense', 'mixed', 'customer_credit'].includes(raw.document_type)
    ? raw.document_type
    : 'supplier_purchase';

  const vendorName = cleanStr(raw.vendor_name, 120);
  const vendorPhone = cleanStr(raw.vendor_phone, 40);
  const matchedSupplier =
    docType !== 'customer_credit'
      ? (raw.matched_supplier_id
          ? suppliers.find((s) => Number(s.id) === Number(raw.matched_supplier_id))
          : null) || matchPartyByNameOrPhone(vendorName, vendorPhone, suppliers)
      : null;
  const matchedCustomer =
    docType === 'customer_credit'
      ? (raw.matched_customer_id
          ? customers.find((c) => Number(c.id) === Number(raw.matched_customer_id))
          : null) || matchPartyByNameOrPhone(vendorName, vendorPhone, customers)
      : null;

  const rawLines = Array.isArray(raw.lines) ? raw.lines : [];
  const enrichedLines = rawLines.map((line, idx) => {
    const routeTo = ['stock', 'expense', 'ignore'].includes(line.route_to)
      ? line.route_to
      : docType === 'operational_expense'
      ? 'expense'
      : 'stock';
    const qty = Math.max(0.01, Math.min(999999, Number(line.quantity) || 1));
    let lineTotal = clampMoney(line.line_total, 0);
    let unitCost = clampMoney(line.unit_cost, 0);
    if (lineTotal <= 0 && unitCost > 0) lineTotal = clampMoney(qty * unitCost, 0);
    if (unitCost <= 0 && lineTotal > 0 && qty > 0) unitCost = clampMoney(lineTotal / qty, 0);

    const matchedProd =
      routeTo === 'stock'
        ? matchCatalogProduct(
            {
              matched_product_id: line.matched_product_id,
              name: line.product_name || line.raw_description,
              label: line.product_name || line.raw_description,
            },
            products
          )
        : null;

    const matchedCat =
      routeTo === 'stock'
        ? matchedProd?.category_id
          ? { id: Number(matchedProd.category_id), name: matchedProd.category_name }
          : matchCategory(line.category_name, categories)
        : null;

    const suggestedRetail = matchedProd
      ? Number(matchedProd.price)
      : clampMoney(line.suggested_retail_price, 0) || (unitCost > 0 ? Math.ceil((unitCost * 1.2) / 25) * 25 : 0);

    return {
      line_id: `rline-${Date.now()}-${idx}`,
      route_to: routeTo,
      raw_description: cleanStr(line.raw_description, 160) || cleanStr(line.product_name, 160) || `Line ${idx + 1}`,
      product_name: cleanStr(line.product_name, 120) || matchedProd?.name || cleanStr(line.raw_description, 120) || `Item ${idx + 1}`,
      matched_product_id: matchedProd ? Number(matchedProd.id) : null,
      matched_product_name: matchedProd ? matchedProd.name : null,
      current_stock: matchedProd ? Number(matchedProd.stock_quantity) : null,
      current_cost: matchedProd ? Number(matchedProd.cost) : null,
      create_if_new: routeTo === 'stock' && !matchedProd,
      category_id: matchedCat ? Number(matchedCat.id) : null,
      category_name:
        matchedCat?.name ||
        cleanStr(line.category_name, 60) ||
        (routeTo === 'expense' ? 'General' : categories[0]?.name || 'General'),
      quantity: qty,
      unit: cleanStr(line.unit, 20) || matchedProd?.unit || 'pcs',
      unit_cost: unitCost,
      line_total: lineTotal,
      suggested_retail_price: suggestedRetail,
      notes: cleanStr(line.notes, 180),
    };
  });

  const linesSum = enrichedLines.reduce((s, l) => s + (l.route_to !== 'ignore' ? l.line_total : 0), 0);
  const tax = clampMoney(raw.tax, 0);
  const discount = clampMoney(raw.discount, 0);
  const subtotal = clampMoney(raw.subtotal, 0) || clampMoney(linesSum, 0);
  const totalAmount = clampMoney(raw.total_amount, 0) || clampMoney(Math.max(0, subtotal + tax - discount), 0);

  let paymentStatus = ['paid', 'partial', 'unpaid'].includes(raw.payment_status) ? raw.payment_status : 'paid';
  let amountPaid = clampMoney(raw.amount_paid, 0);
  let balanceDue = clampMoney(raw.balance_due, 0);

  if (paymentStatus === 'unpaid') {
    amountPaid = 0;
    balanceDue = totalAmount;
  } else if (paymentStatus === 'partial') {
    if (balanceDue <= 0 && amountPaid > 0 && amountPaid < totalAmount) {
      balanceDue = clampMoney(totalAmount - amountPaid, 0);
    } else if (amountPaid <= 0 && balanceDue > 0 && balanceDue < totalAmount) {
      amountPaid = clampMoney(totalAmount - balanceDue, 0);
    }
    if (balanceDue <= 0) paymentStatus = 'paid';
  } else {
    if (balanceDue > 0 && balanceDue < totalAmount) {
      paymentStatus = 'partial';
      amountPaid = clampMoney(totalAmount - balanceDue, 0);
    } else if (balanceDue >= totalAmount && totalAmount > 0) {
      paymentStatus = 'unpaid';
      amountPaid = 0;
      balanceDue = totalAmount;
    } else {
      amountPaid = totalAmount;
      balanceDue = 0;
    }
  }

  const receiptDate = isValidIsoDate(raw.receipt_date) ? String(raw.receipt_date).trim() : storeToday();
  const dueDate = isValidIsoDate(raw.due_date) ? String(raw.due_date).trim() : null;
  const receiptNumber = cleanStr(raw.receipt_number, 80);

  const fingerprint = computeReceiptFingerprint({
    vendor_name: matchedSupplier?.name || matchedCustomer?.name || vendorName,
    receipt_number: receiptNumber,
    receipt_date: receiptDate,
    total_amount: totalAmount,
  });

  let duplicateWarning = null;
  if (fingerprint) {
    const dupRes = await pool
      .query(
        `SELECT id, vendor_name, receipt_number, total_amount, created_at
         FROM scanned_receipts
         WHERE store_id = $1 AND fingerprint = $2
         ORDER BY created_at DESC LIMIT 1`,
        [storeId, fingerprint]
      )
      .catch(() => ({ rows: [] }));
    if (dupRes.rows[0]) {
      duplicateWarning = dupRes.rows[0];
    }
  }

  res.json({
    mode: 'cloud_ai',
    cloud_ai_ready: true,
    provider: aiResult.provider,
    duplicate_warning: duplicateWarning,
    receipt: {
      document_type: docType,
      confidence: Number(Math.max(0.1, Math.min(1, Number(raw.confidence) || 0.85)).toFixed(2)),
      summary: cleanStr(raw.summary, 280),
      vendor_name: matchedSupplier?.name || matchedCustomer?.name || vendorName || '',
      vendor_phone: vendorPhone || matchedSupplier?.phone || matchedCustomer?.phone || null,
      vendor_address: cleanStr(raw.vendor_address, 200),
      matched_supplier_id: matchedSupplier ? Number(matchedSupplier.id) : null,
      matched_customer_id: matchedCustomer ? Number(matchedCustomer.id) : null,
      receipt_number: receiptNumber,
      receipt_date: receiptDate,
      due_date: dueDate,
      currency: cleanStr(raw.currency, 10) || currency,
      subtotal,
      tax,
      discount,
      total_amount: totalAmount,
      amount_paid: amountPaid,
      balance_due: balanceDue,
      payment_status: paymentStatus,
      payment_method: ['cash', 'momo', 'om', 'card', 'credit', 'other'].includes(raw.payment_method)
        ? raw.payment_method
        : paymentStatus === 'unpaid'
        ? 'credit'
        : 'cash',
      accounting_notes: Array.isArray(raw.accounting_notes)
        ? raw.accounting_notes.map((n) => cleanStr(String(n || ''), 200)).filter(Boolean).slice(0, 6)
        : [],
      lines: enrichedLines,
    },
  });
});

// POST /api/vision/receipt/commit — Atomically route scanned receipt into Stock, Catalog, POs, Expenses & Dues
router.post('/receipt/commit', requireAuth, requireManager, async (req, res) => {
  const body = req.body || {};
  const storeId = req.user.store_id;
  const userId = req.user.id;

  const docType = ['supplier_purchase', 'operational_expense', 'mixed', 'customer_credit'].includes(body.document_type)
    ? body.document_type
    : 'supplier_purchase';
  const vendorName = cleanStr(body.vendor_name, 120) || (docType === 'customer_credit' ? 'Credit Customer' : 'Supplier');
  const vendorPhone = cleanStr(body.vendor_phone, 40);
  const vendorAddress = cleanStr(body.vendor_address, 200);
  const receiptNumber = cleanStr(body.receipt_number, 80);
  const receiptDate = isValidIsoDate(body.receipt_date) ? String(body.receipt_date).trim() : storeToday();
  const dueDate = isValidIsoDate(body.due_date) ? String(body.due_date).trim() : null;
  const paymentMethod = ['cash', 'momo', 'om', 'card', 'credit', 'other'].includes(body.payment_method)
    ? body.payment_method
    : 'cash';
  const costUpdateStrategy = body.cost_strategy === 'weighted_average' ? 'weighted_average' : 'latest';
  const recordStockAsExpense = Boolean(body.record_stock_as_expense);
  const note = cleanStr(body.note, 300);
  const imageThumb =
    typeof body.image_thumbnail === 'string' && body.image_thumbnail.length <= 220 * 1024 && isSafeImageUrl(body.image_thumbnail)
      ? body.image_thumbnail
      : null;

  const lines = Array.isArray(body.lines) ? body.lines.slice(0, 200) : [];
  const tax = clampMoney(body.tax, 0);
  const discount = clampMoney(body.discount, 0);
  const totalAmount = clampMoney(body.total_amount, 0);
  const rawPaid = clampMoney(body.amount_paid, 0);
  let paymentStatus = ['paid', 'partial', 'unpaid'].includes(body.payment_status) ? body.payment_status : 'paid';
  let amountPaid = rawPaid;
  let balanceDue = clampMoney(body.balance_due, 0);

  if (paymentStatus === 'paid') {
    amountPaid = totalAmount;
    balanceDue = 0;
  } else if (paymentStatus === 'unpaid') {
    amountPaid = 0;
    balanceDue = totalAmount;
  } else {
    amountPaid = Math.min(rawPaid, totalAmount);
    balanceDue = clampMoney(Math.max(0, totalAmount - amountPaid), 0);
    if (balanceDue <= 0) paymentStatus = 'paid';
    else if (amountPaid <= 0) paymentStatus = 'unpaid';
  }

  if (totalAmount <= 0 && lines.length === 0) {
    return res.status(400).json({ error: 'Receipt must have a positive total or at least one line item' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Duplicate-commit guard: compute fingerprint upfront and block accidental
    // double-submission unless the user explicitly confirmed `allow_duplicate: true`.
    const fingerprint = computeReceiptFingerprint({
      vendor_name: vendorName,
      receipt_number: receiptNumber,
      receipt_date: receiptDate,
      total_amount: totalAmount,
    });
    if (fingerprint && body.allow_duplicate !== true) {
      // Serialize concurrent commits of the exact same receipt fingerprint within this store
      const lockHash = crypto.createHash('sha256').update(`${storeId}:${fingerprint}`).digest();
      const lockKey = lockHash.readInt32BE(0);
      await client.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [Number(storeId) & 0x7fffffff, lockKey]);
      const dupCheck = await client.query(
        `SELECT id, created_at FROM scanned_receipts
         WHERE store_id = $1 AND fingerprint = $2
         ORDER BY created_at DESC LIMIT 1`,
        [storeId, fingerprint]
      );
      if (dupCheck.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: 'This receipt has already been committed. Confirm duplicate submission to apply it again.',
          duplicate_receipt_id: dupCheck.rows[0].id,
        });
      }
    }

    // 1. Resolve or auto-create Supplier / Customer
    let supplierId = parsePositiveInt(body.matched_supplier_id);
    let customerId = parsePositiveInt(body.matched_customer_id);
    let supplierCreated = false;
    let customerCreated = false;

    if (docType === 'customer_credit') {
      if (customerId) {
        const chk = await client.query(`SELECT id FROM customers WHERE id = $1 AND store_id = $2`, [customerId, storeId]);
        if (!chk.rows[0]) customerId = null;
      }
      if (!customerId && vendorName) {
        if (vendorPhone) {
          const byPhone = await client.query(`SELECT id FROM customers WHERE store_id = $1 AND phone = $2 LIMIT 1`, [
            storeId,
            vendorPhone,
          ]);
          customerId = byPhone.rows[0]?.id || null;
        }
        if (!customerId) {
          const insC = await client.query(
            `INSERT INTO customers (store_id, name, phone, notes) VALUES ($1, $2, $3, $4) RETURNING id`,
            [storeId, vendorName, vendorPhone, 'Created via Smart Receipt Scanner']
          );
          customerId = insC.rows[0].id;
          customerCreated = true;
        }
      }
    } else {
      if (supplierId) {
        const chk = await client.query(`SELECT id FROM suppliers WHERE id = $1 AND store_id = $2`, [supplierId, storeId]);
        if (!chk.rows[0]) supplierId = null;
      }
      if (!supplierId && vendorName && (docType === 'supplier_purchase' || docType === 'mixed' || balanceDue > 0)) {
        const existingSup = await client.query(
          `SELECT id FROM suppliers WHERE store_id = $1 AND lower(name) = lower($2) LIMIT 1`,
          [storeId, vendorName]
        );
        if (existingSup.rows[0]) {
          supplierId = existingSup.rows[0].id;
        } else {
          const insS = await client.query(
            `INSERT INTO suppliers (store_id, name, phone, address, notes)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (store_id, lower(name)) DO NOTHING
             RETURNING id`,
            [storeId, vendorName, vendorPhone, vendorAddress, 'Created via Smart Receipt Scanner']
          );
          if (insS.rows[0]) {
            supplierId = insS.rows[0].id;
            supplierCreated = true;
          } else {
            const selS = await client.query(
              `SELECT id FROM suppliers WHERE store_id = $1 AND lower(name) = lower($2) LIMIT 1`,
              [storeId, vendorName]
            );
            supplierId = selS.rows[0]?.id || null;
          }
        }
      }
    }

    // Category lookup cache
    const existingCats = await client.query(`SELECT id, name FROM categories WHERE store_id = $1`, [storeId]);
    const catByLower = new Map(existingCats.rows.map((c) => [c.name.toLowerCase(), Number(c.id)]));

    async function ensureCategory(categoryId, categoryName) {
      if (categoryId) {
        const parsedId = parsePositiveInt(categoryId);
        if (parsedId) {
          const check = await client.query(`SELECT id FROM categories WHERE id = $1 AND store_id = $2`, [parsedId, storeId]);
          if (check.rows[0]) return parsedId;
        }
      }
      const cleanName = cleanStr(categoryName, 60);
      if (!cleanName) return null;
      const lower = cleanName.toLowerCase();
      if (catByLower.has(lower)) return catByLower.get(lower);
      const ins = await client.query(
        `INSERT INTO categories (store_id, name) VALUES ($1, $2)
         ON CONFLICT (store_id, lower(name)) DO NOTHING
         RETURNING id`,
        [storeId, cleanName]
      );
      let id = ins.rows[0]?.id;
      if (!id) {
        const sel = await client.query(`SELECT id FROM categories WHERE store_id = $1 AND lower(name) = lower($2)`, [
          storeId,
          cleanName,
        ]);
        id = sel.rows[0]?.id;
      }
      if (id) catByLower.set(lower, Number(id));
      return id ? Number(id) : null;
    }

    // 2. Route STOCK lines (restock existing or create new + record received Purchase Order)
    // Sort matched products by product_id to prevent multi-row FOR UPDATE deadlocks.
    const stockLines = lines
      .filter((l) => l && l.route_to === 'stock' && docType !== 'customer_credit')
      .sort((a, b) => (parsePositiveInt(a.matched_product_id) || 0) - (parsePositiveInt(b.matched_product_id) || 0));
    const expenseLines = lines.filter((l) => l && l.route_to === 'expense');

    let productsRestocked = 0;
    let productsCreated = 0;
    let totalUnitsAdded = 0;
    let stockCostTotal = 0;
    const poItemsToInsert = [];

    for (const line of stockLines) {
      const qty = Math.max(0, Math.min(999999, Number(line.quantity) || 0));
      if (qty <= 0) continue;
      const lineTotal = clampMoney(line.line_total, 0);
      const unitCost = clampMoney(line.unit_cost, 0) || (lineTotal > 0 ? clampMoney(lineTotal / qty, 0) : 0);
      const effectiveLineTotal = lineTotal > 0 ? lineTotal : clampMoney(qty * unitCost, 0);
      stockCostTotal += effectiveLineTotal;

      const resolvedCatId = await ensureCategory(line.category_id, line.category_name);
      const matchedProdId = parsePositiveInt(line.matched_product_id);

      if (matchedProdId) {
        const prodRes = await client.query(
          `SELECT id, name, stock_quantity, cost, price, supplier_id FROM products WHERE id = $1 AND store_id = $2 FOR UPDATE`,
          [matchedProdId, storeId]
        );
        const prod = prodRes.rows[0];
        if (prod) {
          const oldQty = Math.max(0, Number(prod.stock_quantity) || 0);
          const oldCost = Math.max(0, Number(prod.cost) || 0);
          let nextCost = oldCost;
          if (unitCost > 0) {
            nextCost =
              costUpdateStrategy === 'weighted_average' && oldQty > 0 && oldCost > 0
                ? Math.round(((oldQty * oldCost + qty * unitCost) / (oldQty + qty)) * 100) / 100
                : unitCost;
          }
          await client.query(
            `UPDATE products SET
               cost = $1,
               supplier_id = COALESCE($2, supplier_id),
               supplier = COALESCE($3, supplier),
               category_id = COALESCE(category_id, $4),
               updated_at = now()
             WHERE id = $5 AND store_id = $6`,
            [nextCost, supplierId, vendorName, resolvedCatId, prod.id, storeId]
          );

          await applyStockMovement(client, {
            productId: prod.id,
            storeId,
            type: 'restock',
            quantity: qty,
            note: `Receipt ${receiptNumber || receiptDate} (${vendorName})`,
            userId,
          });

          productsRestocked++;
          totalUnitsAdded += qty;
          poItemsToInsert.push({
            product_id: prod.id,
            product_name: prod.name,
            quantity: qty,
            unit_cost: unitCost,
          });
          continue;
        }
      }

      if (line.create_if_new !== false) {
        const prodName = cleanStr(line.product_name, 120) || cleanStr(line.raw_description, 120);
        if (!prodName) continue;
        const unit = cleanStr(line.unit, 20) || 'pcs';
        const retailPrice =
          clampMoney(line.suggested_retail_price, 0) || (unitCost > 0 ? Math.ceil((unitCost * 1.2) / 25) * 25 : 0);
        const localId = crypto.randomUUID();
        const insP = await client.query(
          `INSERT INTO products
             (local_id, store_id, name, category_id, price, min_price, cost, stock_quantity, unit, supplier, supplier_id)
           VALUES ($1,$2,$3,$4,$5,$5,$6,0,$7,$8,$9)
           RETURNING id, name`,
          [localId, storeId, prodName, resolvedCatId, retailPrice, unitCost, unit, vendorName, supplierId]
        );
        const createdProd = insP.rows[0];
        await applyStockMovement(client, {
          productId: createdProd.id,
          storeId,
          type: 'initial',
          quantity: qty,
          note: `New from receipt ${receiptNumber || receiptDate} (${vendorName})`,
          userId,
        });
        productsCreated++;
        totalUnitsAdded += qty;
        poItemsToInsert.push({
          product_id: createdProd.id,
          product_name: createdProd.name,
          quantity: qty,
          unit_cost: unitCost,
        });
      }
    }

    // Create a received Purchase Order record if any stock items arrived
    let purchaseOrderId = null;
    if (poItemsToInsert.length > 0) {
      const poRef = receiptNumber || `RCP-${receiptDate.replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`;
      const poIns = await client.query(
        `INSERT INTO purchase_orders (store_id, supplier_id, reference, status, note, expected_total, created_by, received_at)
         VALUES ($1, $2, $3, 'received', $4, $5, $6, now())
         RETURNING id`,
        [
          storeId,
          supplierId,
          poRef,
          note || `Auto-created from scanned receipt (${vendorName})`,
          clampMoney(stockCostTotal || totalAmount, 0),
          userId,
        ]
      );
      purchaseOrderId = poIns.rows[0].id;
      for (const poi of poItemsToInsert) {
        await client.query(
          `INSERT INTO purchase_order_items (purchase_order_id, product_id, product_name, quantity_ordered, quantity_received, unit_cost)
           VALUES ($1, $2, $3, $4, $4, $5)`,
          [purchaseOrderId, poi.product_id, poi.product_name, poi.quantity, poi.unit_cost]
        );
      }
    }

    // 3. Route ACCOUNTING / EXPENSE lines
    let expensesCreated = 0;
    let expensesTotal = 0;

    for (const expLine of expenseLines) {
      const amt = clampMoney(expLine.line_total || (Number(expLine.quantity) || 1) * (Number(expLine.unit_cost) || 0), 0);
      if (amt <= 0) continue;
      const expCat = cleanStr(expLine.category_name, 60) || 'General';
      const expDesc = `${cleanStr(expLine.product_name || expLine.raw_description, 180) || expCat} — ${vendorName}${
        receiptNumber ? ` (#${receiptNumber})` : ''
      }`.slice(0, 300);

      await client.query(
        `INSERT INTO expenses (local_id, store_id, category, amount, description, seller_id, created_at, synced_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, now())`,
        [crypto.randomUUID(), storeId, expCat, amt, expDesc, userId, `${receiptDate}T12:00:00Z`]
      );
      expensesCreated++;
      expensesTotal += amt;
    }

    // If operational_expense receipt had no separate lines, log the total as one expense
    if (docType === 'operational_expense' && expensesCreated === 0 && totalAmount > 0) {
      const expDesc = `${vendorName}${receiptNumber ? ` (#${receiptNumber})` : ''}${note ? ` — ${note}` : ''}`.slice(0, 300);
      await client.query(
        `INSERT INTO expenses (local_id, store_id, category, amount, description, seller_id, created_at, synced_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, now())`,
        [crypto.randomUUID(), storeId, cleanStr(body.expense_category, 60) || 'Operational', totalAmount, expDesc, userId, `${receiptDate}T12:00:00Z`]
      );
      expensesCreated++;
      expensesTotal += totalAmount;
    }

    // Optional cash-basis expense mirror for stock purchases (off by default to avoid COGS double-counting)
    // Only record actual cash paid (`amountPaid > 0`), never unpaid credit purchases.
    if (recordStockAsExpense && stockCostTotal > 0 && amountPaid > 0) {
      const cashStockOutlay = Math.min(stockCostTotal, amountPaid);
      if (cashStockOutlay > 0) {
        await client.query(
          `INSERT INTO expenses (local_id, store_id, category, amount, description, seller_id, created_at, synced_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, now())`,
          [
            crypto.randomUUID(),
            storeId,
            'Stock Purchase',
            cashStockOutlay,
            `Stock purchase: ${vendorName}${receiptNumber ? ` (#${receiptNumber})` : ''}`.slice(0, 300),
            userId,
            `${receiptDate}T12:00:00Z`,
          ]
        );
        expensesCreated++;
        expensesTotal += cashStockOutlay;
      }
    }

    // 4. Route DUES / PAYABLES or CUSTOMER RECEIVABLES when balance_due > 0
    let dueId = null;
    if (balanceDue > 0) {
      const dueType = docType === 'customer_credit' ? 'receivable' : 'payable';
      const dueStatus = amountPaid > 0 ? 'partial' : 'unpaid';
      const dueIns = await client.query(
        `INSERT INTO dues
           (local_id, store_id, due_type, party_name, party_phone, supplier_id, customer_id,
            purchase_order_id, reference, total_amount, amount_paid, balance_due, status,
            due_date, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
         RETURNING id`,
        [
          crypto.randomUUID(),
          storeId,
          dueType,
          vendorName,
          vendorPhone,
          supplierId,
          customerId,
          purchaseOrderId,
          receiptNumber || `RCP-${receiptDate}`,
          totalAmount,
          amountPaid,
          balanceDue,
          dueStatus,
          dueDate,
          note || `Auto-logged from scanned ${docType.replace('_', ' ')}`,
          userId,
        ]
      );
      dueId = dueIns.rows[0].id;

      // Record initial deposit in due_payments for a complete audit trail
      if (amountPaid > 0) {
        await client.query(
          `INSERT INTO due_payments (store_id, due_id, amount, payment_method, reference, note, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [storeId, dueId, amountPaid, paymentMethod, receiptNumber, 'Initial payment on receipt', userId]
        );
      }
    }

    // 5. Archive the scanned receipt + fingerprint for duplicate prevention & history
    const appliedSummary = {
      products_restocked: productsRestocked,
      products_created: productsCreated,
      total_units_added: totalUnitsAdded,
      stock_cost_total: clampMoney(stockCostTotal, 0),
      purchase_order_id: purchaseOrderId,
      expenses_created: expensesCreated,
      expenses_total: clampMoney(expensesTotal, 0),
      due_id: dueId,
      due_type: dueId ? (docType === 'customer_credit' ? 'receivable' : 'payable') : null,
      balance_due: balanceDue,
      supplier_created: supplierCreated,
      customer_created: customerCreated,
    };

    const scanIns = await client.query(
      `INSERT INTO scanned_receipts
         (store_id, document_type, supplier_id, customer_id, vendor_name, vendor_phone,
          receipt_number, receipt_date, fingerprint, currency, subtotal, tax, discount,
          total_amount, amount_paid, balance_due, payment_status, payment_method,
          purchase_order_id, due_id, image_thumbnail, extracted_payload, applied_summary, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22::jsonb,$23::jsonb,$24)
       RETURNING id, created_at`,
      [
        storeId,
        docType,
        supplierId,
        customerId,
        vendorName,
        vendorPhone,
        receiptNumber,
        receiptDate,
        fingerprint,
        cleanStr(body.currency, 10) || 'XAF',
        clampMoney(body.subtotal, totalAmount),
        tax,
        discount,
        totalAmount,
        amountPaid,
        balanceDue,
        paymentStatus,
        paymentMethod,
        purchaseOrderId,
        dueId,
        imageThumb,
        JSON.stringify({ lines }),
        JSON.stringify(appliedSummary),
        userId,
      ]
    );

    await client.query(
      `INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, $3, $4)`,
      [
        storeId,
        userId,
        'receipt_scanned_and_applied',
        JSON.stringify({
          scanned_receipt_id: scanIns.rows[0].id,
          document_type: docType,
          vendor_name: vendorName,
          total_amount: totalAmount,
          ...appliedSummary,
        }),
      ]
    );

    await client.query('COMMIT');
    res.status(201).json({
      ok: true,
      scanned_receipt_id: scanIns.rows[0].id,
      created_at: scanIns.rows[0].created_at,
      summary: appliedSummary,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[vision] Receipt commit failed:', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Failed to apply scanned receipt' });
  } finally {
    client.release();
  }
});

// GET /api/vision/receipts — Scanned receipt history archive
router.get('/receipts', requireAuth, requireManager, async (req, res) => {
  const storeId = req.user.store_id;
  const limit = Math.max(1, Math.min(Math.floor(Number(req.query.limit) || 40), 100));
  try {
    const { rows } = await pool.query(
      `SELECT r.id, r.document_type, r.vendor_name, r.vendor_phone, r.receipt_number, r.receipt_date,
              r.currency, r.total_amount, r.amount_paid, r.balance_due, r.payment_status, r.payment_method,
              r.purchase_order_id, r.due_id, r.image_thumbnail, r.applied_summary, r.created_at,
              u.name AS created_by_name
       FROM scanned_receipts r
       LEFT JOIN users u ON u.id = r.created_by
       WHERE r.store_id = $1
       ORDER BY r.created_at DESC
       LIMIT $2`,
      [storeId, limit]
    );
    res.json({ receipts: rows });
  } catch (err) {
    if (err?.code === '42P01') return res.json({ receipts: [] });
    throw err;
  }
});

// POST /api/vision/inspect — AI Vision Lab (Shelf Audit, Price Tag Check, Expiry/Damage, Visual Checkout, Visual Q&A)
router.post('/inspect', requireAuth, requireManager, visionAiLimiter, async (req, res) => {
  const { image_base64, mime_type, task = 'shelf_audit', question = '', language = 'en' } = req.body || {};
  const img = parseBase64Image(image_base64, mime_type);
  if (img.error) return res.status(img.status).json({ error: img.error });

  const allowedTasks = ['shelf_audit', 'price_check', 'expiry_damage', 'visual_checkout', 'ask_ai'];
  const safeTask = allowedTasks.includes(task) ? task : 'shelf_audit';
  const storeId = req.user.store_id;

  const [storeRes, productsRes, categoriesRes, storeKeys] = await Promise.all([
    pool.query(`SELECT currency FROM stores WHERE id = $1`, [storeId]),
    pool.query(
      `SELECT p.id, p.name, p.price, p.cost, p.stock_quantity, p.unit, p.barcode, c.name AS category_name
       FROM products p LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.store_id = $1 AND p.active = true
       ORDER BY p.name ASC LIMIT 250`,
      [storeId]
    ),
    pool.query(`SELECT id, name FROM categories WHERE store_id = $1 ORDER BY name ASC`, [storeId]),
    getStoreVisionKeys(storeId),
  ]);

  const currency = storeRes.rows[0]?.currency || 'XAF';
  const products = productsRes.rows;
  const categories = categoriesRes.rows;

  const aiRes = await aiPool.aiInspectStoreImage({
    imageBase64: img.cleanBase64,
    mimeType: img.detectedMime,
    task: safeTask,
    question: cleanStr(question, 300) || '',
    catalog: products.map((p) => ({
      id: Number(p.id),
      name: p.name,
      price: Number(p.price),
      stock: Number(p.stock_quantity),
      unit: p.unit,
      category: p.category_name || 'General',
    })),
    categories: categories.map((c) => c.name),
    currency,
    language,
    extraGeminiKeys: storeKeys.geminiKeys,
    extraGroqKeys: storeKeys.groqKeys,
    plan: await resolveVisionPlan(req),
  });

  if (!aiRes || !aiRes.result) {
    return res.json({
      mode: 'local_fallback',
      cloud_ai_ready: false,
      provider: 'On-Device Neural Vision (Cloud AI keys not configured)',
      task: safeTask,
      headline: null,
      summary: null,
      score: null,
      findings: [],
      matched_items: [],
      price_mismatches: [],
      recommendations: [],
    });
  }

  const raw = aiRes.result;
  const matchedItems = (Array.isArray(raw.matched_items) ? raw.matched_items : []).slice(0, 40).map((it) => {
    const prod = matchCatalogProduct({ matched_product_id: it.matched_product_id, label: it.label, name: it.label }, products);
    return {
      label: cleanStr(it.label, 120) || prod?.name || 'Item',
      matched_product_id: prod ? Number(prod.id) : null,
      matched_product_name: prod ? prod.name : null,
      catalog_price: prod ? Number(prod.price) : null,
      current_stock: prod ? Number(prod.stock_quantity) : null,
      count: Math.max(1, Math.min(999, Math.round(Number(it.count) || 1))),
      detected_price: it.detected_price != null && Number.isFinite(Number(it.detected_price)) ? Number(it.detected_price) : null,
      expiry_date: cleanStr(it.expiry_date, 40),
      condition: ['good', 'damaged', 'near_expiry', 'expired'].includes(it.condition) ? it.condition : 'good',
    };
  });

  const priceMismatches = (Array.isArray(raw.price_mismatches) ? raw.price_mismatches : []).slice(0, 30).map((pm) => {
    const prod = matchCatalogProduct({ matched_product_id: pm.matched_product_id, label: pm.product_name, name: pm.product_name }, products);
    const catalogPrice = prod ? Number(prod.price) : Number(pm.catalog_price) || 0;
    const tagPrice = Number(pm.tag_price) || 0;
    return {
      product_name: cleanStr(pm.product_name, 120) || prod?.name || 'Item',
      matched_product_id: prod ? Number(prod.id) : null,
      tag_price: tagPrice,
      catalog_price: catalogPrice,
      diff: Math.round((tagPrice - catalogPrice) * 100) / 100,
      note: cleanStr(pm.note, 200),
    };
  });

  const findings = (Array.isArray(raw.findings) ? raw.findings : []).slice(0, 20).map((f) => ({
    severity: ['critical', 'warning', 'ok', 'info'].includes(f.severity) ? f.severity : 'info',
    title: cleanStr(f.title, 120) || 'Finding',
    detail: cleanStr(f.detail, 320) || '',
  }));

  res.json({
    mode: 'cloud_ai',
    cloud_ai_ready: true,
    provider: aiRes.provider,
    task: safeTask,
    headline: cleanStr(raw.headline, 160),
    summary: cleanStr(raw.summary, 600),
    score: raw.score != null && Number.isFinite(Number(raw.score)) ? Math.max(0, Math.min(100, Math.round(Number(raw.score)))) : null,
    findings,
    matched_items: matchedItems,
    price_mismatches: priceMismatches,
    recommendations: Array.isArray(raw.recommendations)
      ? raw.recommendations.map((r) => cleanStr(String(r || ''), 240)).filter(Boolean).slice(0, 8)
      : [],
  });
});

module.exports = wrapRouter(router);
