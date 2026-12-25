const express = require('express');
const pool = require('../db');
const { requireAuth, requireManager } = require('../middleware/auth');
const { applyStockMovement, signedQuantity } = require('../lib/stock');
const { wrapRouter, parsePositiveInt, isValidIsoDate } = require('../middleware/asyncHandler');

const { STORE_TZ: TZ } = require('../lib/storeTime');
const localDate = (col) => `(${col} AT TIME ZONE '${TZ}')::date`;

const router = express.Router();

const ADJUSTMENT_TYPES = ['restock', 'damage', 'loss', 'adjustment', 'return'];
const MAX_QUANTITY = 999999;

// GET /api/inventory/movements?product_id=&type=&from=&to=&limit=&offset=
router.get('/movements', requireAuth, requireManager, async (req, res) => {
  const limit = Math.max(1, Math.min(Math.floor(Number(req.query.limit) || 50), 200));
  const offset = Math.max(0, Math.floor(Number(req.query.offset) || 0));

  const filters = ['m.store_id = $1'];
  const params = [req.user.store_id];

  if (req.query.product_id) {
    const pid = parsePositiveInt(req.query.product_id);
    if (!pid) return res.status(400).json({ error: 'Invalid product_id' });
    params.push(pid);
    filters.push(`m.product_id = $${params.length}`);
  }
  if (req.query.type) {
    params.push(String(req.query.type));
    filters.push(`m.type = $${params.length}`);
  }
  if (req.query.from) {
    if (!isValidIsoDate(String(req.query.from))) return res.status(400).json({ error: 'Invalid from date (expected YYYY-MM-DD)' });
    params.push(String(req.query.from).trim());
    filters.push(`${localDate('m.created_at')} >= $${params.length}`);
  }
  if (req.query.to) {
    if (!isValidIsoDate(String(req.query.to))) return res.status(400).json({ error: 'Invalid to date (expected YYYY-MM-DD)' });
    params.push(String(req.query.to).trim());
    filters.push(`${localDate('m.created_at')} <= $${params.length}`);
  }

  params.push(limit, offset);

  const { rows } = await pool.query(
    `SELECT m.id, m.type, m.quantity, m.note, m.created_at, m.balance_after, m.sale_id,
            p.name AS product_name, p.unit, p.id AS product_id,
            u.name AS created_by_name
     FROM stock_movements m
     JOIN products p ON p.id = m.product_id
     LEFT JOIN users u ON u.id = m.created_by
     WHERE ${filters.join(' AND ')}
     ORDER BY m.created_at DESC, m.id DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  res.json(rows);
});

// POST /api/inventory/adjust — damage, loss, returns and manual corrections
router.post('/adjust', requireAuth, requireManager, async (req, res) => {
  const { product_id, type, quantity, note, local_id } = req.body;
  const idempotencyKey =
    (typeof local_id === 'string' && local_id.trim()) ||
    (typeof req.headers['x-idempotency-key'] === 'string' && req.headers['x-idempotency-key'].trim()) ||
    null;
  const parsedProductId = parsePositiveInt(product_id);
  if (!parsedProductId) return res.status(400).json({ error: 'Valid product required' });
  if (!ADJUSTMENT_TYPES.includes(type)) {
    return res.status(400).json({ error: `Type must be one of: ${ADJUSTMENT_TYPES.join(', ')}` });
  }
  const rawQty = Number(quantity);
  if (!Number.isFinite(rawQty) || rawQty === 0 || Math.abs(rawQty) > MAX_QUANTITY) {
    return res.status(400).json({ error: 'Valid non-zero quantity required' });
  }
  if (type !== 'adjustment' && rawQty < 0) {
    return res.status(400).json({ error: `Quantity for ${type} must be a positive number` });
  }
  const magnitude = Math.abs(rawQty);

  // A free-form correction can go either way; everything else has a fixed direction.
  const delta = type === 'adjustment' ? rawQty : signedQuantity(type, magnitude);
  if (!delta) return res.status(400).json({ error: 'Quantity required' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const product = await applyStockMovement(client, {
      productId: parsedProductId,
      storeId: req.user.store_id,
      type,
      quantity: delta,
      note: note ? String(note).trim() : null,
      userId: req.user.id,
      localId: idempotencyKey,
    });
    await client.query('COMMIT');
    res.json(product);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Inventory adjust error:', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error' });
  } finally {
    client.release();
  }
});

// GET /api/inventory/summary — valuation + what needs attention
router.get('/summary', requireAuth, requireManager, async (req, res) => {
  const storeId = req.user.store_id;

  const [valuation, lowStock, outOfStock, recentMovements] = await Promise.all([
    pool.query(
      `SELECT
         COUNT(*) AS product_count,
         COALESCE(SUM(stock_quantity), 0) AS total_units,
         COALESCE(SUM(stock_quantity * cost), 0) AS cost_value,
         COALESCE(SUM(stock_quantity * price), 0) AS retail_value
       FROM products WHERE store_id = $1 AND active = true`,
      [storeId]
    ),
    pool.query(
      `SELECT id, name, sku, stock_quantity, low_stock_threshold, unit, supplier
       FROM products
       WHERE store_id = $1 AND active = true
         AND stock_quantity <= low_stock_threshold AND stock_quantity > 0
       ORDER BY stock_quantity ASC LIMIT 50`,
      [storeId]
    ),
    pool.query(
      `SELECT id, name, sku, unit, supplier FROM products
       WHERE store_id = $1 AND active = true AND stock_quantity <= 0
       ORDER BY name ASC LIMIT 50`,
      [storeId]
    ),
    pool.query(
      `SELECT type, COALESCE(SUM(quantity), 0) AS net_quantity, COUNT(*) AS movement_count
       FROM stock_movements
       WHERE store_id = $1 AND created_at >= now() - interval '30 days'
       GROUP BY type`,
      [storeId]
    ),
  ]);

  const v = valuation.rows[0];
  res.json({
    product_count: Number(v.product_count),
    total_units: Number(v.total_units),
    cost_value: Number(v.cost_value),
    retail_value: Number(v.retail_value),
    potential_margin: Number(v.retail_value) - Number(v.cost_value),
    low_stock: lowStock.rows,
    out_of_stock: outOfStock.rows,
    movements_30d: recentMovements.rows,
  });
});

module.exports = wrapRouter(router);
