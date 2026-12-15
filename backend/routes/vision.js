/**
 * MAGIDA VISUAL COUNTER — Camera Product Recognition, Counting & Categorization API
 *
 * Routes:
 *   GET  /api/vision/capabilities  — Reports Cloud AI Vision readiness + store catalog summary
 *   POST /api/vision/analyze       — Analyzes a captured camera frame (Cloud AI Vision when keys configured,
 *                                    structured fallback metadata for on-device CV otherwise)
 *   POST /api/vision/apply         — Atomically applies counted stock / new products / category updates
 */

const express = require('express');
const crypto = require('crypto');
const pool = require('../db');
const { requireAuth, requireManager } = require('../middleware/auth');
const { applyStockMovement } = require('../lib/stock');
const { aiPool } = require('../lib/aiFallbackPool');
const { wrapRouter, parsePositiveInt, isSafeImageUrl } = require('../middleware/asyncHandler');

const router = express.Router();

const MAX_IMAGE_BASE64_LEN = 7 * 1024 * 1024; // ~5 MB binary image
const MAX_MONEY = 999999999.99;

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

  // 3. Token overlap score against product name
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
    const score = overlap / Math.max(queryTokens.size, pTokens.size);
    if (score > bestScore) {
      bestScore = score;
      best = p;
    }
  }
  return bestScore >= 0.5 ? best : null;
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

// GET /api/vision/capabilities
router.get('/capabilities', requireAuth, requireManager, async (req, res) => {
  const storeId = req.user.store_id;
  const [cats, prods] = await Promise.all([
    pool.query(`SELECT id, name FROM categories WHERE store_id = $1 ORDER BY name ASC`, [storeId]),
    pool.query(`SELECT COUNT(*) AS count FROM products WHERE store_id = $1 AND active = true`, [storeId]),
  ]);

  const poolStatus = aiPool.getPoolStatus();
  const cloudReady = (poolStatus.gemini?.healthyKeys || 0) > 0;

  res.json({
    cloud_ai_ready: cloudReady,
    provider: cloudReady ? `Gemini Vision (${aiPool.geminiVisionModel || aiPool.geminiModel})` : 'On-Device Local Vision',
    catalog_products: Number(prods.rows[0]?.count || 0),
    categories: cats.rows,
  });
});

// POST /api/vision/analyze
router.post('/analyze', requireAuth, requireManager, async (req, res) => {
  const { image_base64, mime_type, language } = req.body || {};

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
  const [productsRes, categoriesRes] = await Promise.all([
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
  });

  if (!aiResult) {
    return res.json({
      mode: 'local_fallback',
      cloud_ai_ready: false,
      provider: 'On-Device Local Vision',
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
    const confidence = Math.max(0.1, Math.min(1, Number(raw.confidence) || 0.75));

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
      bbox,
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

    for (const item of items) {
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

module.exports = wrapRouter(router);
