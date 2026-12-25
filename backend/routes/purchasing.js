const express = require('express');
const pool = require('../db');
const { requireAuth, requireManager } = require('../middleware/auth');
const { applyStockMovement } = require('../lib/stock');
const forecast = require('../lib/forecast');
const { wrapRouter, parsePositiveInt } = require('../middleware/asyncHandler');

const router = express.Router();

const { STORE_TZ: TZ } = require('../lib/storeTime');
const localDate = (col) => `(${col} AT TIME ZONE '${TZ}')::date`;
const today = () => `(now() AT TIME ZONE '${TZ}')::date`;

const text = (v, max) => {
  if (typeof v !== 'string') return null;
  const cleaned = v.replace(/\s+/g, ' ').trim().slice(0, max);
  return cleaned || null;
};
const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

// ===========================================================================
// SUPPLIERS
// ===========================================================================

router.get('/suppliers', requireAuth, requireManager, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT s.*,
            (SELECT COUNT(*) FROM products p WHERE p.supplier_id = s.id AND p.active = true) AS product_count,
            (SELECT COUNT(*) FROM purchase_orders po WHERE po.supplier_id = s.id) AS order_count
     FROM suppliers s
     WHERE s.store_id = $1 AND s.active = true
     ORDER BY s.name ASC`,
    [req.user.store_id]
  );
  res.json(rows);
});

router.post('/suppliers', requireAuth, requireManager, async (req, res) => {
  const name = text(req.body?.name, 120);
  if (!name) return res.status(400).json({ error: 'Supplier name is required' });
  try {
    const { rows } = await pool.query(
      `INSERT INTO suppliers (store_id, name, phone, email, address, notes, lead_time_days)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [
        req.user.store_id,
        name,
        text(req.body?.phone, 40),
        text(req.body?.email, 120),
        text(req.body?.address, 240),
        text(req.body?.notes, 500),
        Math.round(Math.max(0, Math.min(num(req.body?.lead_time_days, 3), 365))),
      ]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    if (err.code === '23505') {
      // Idempotent offline outbox retries include local_id — return existing supplier cleanly.
      if (req.body?.local_id) {
        const existing = await pool.query(
          'SELECT * FROM suppliers WHERE store_id = $1 AND lower(name) = lower($2) LIMIT 1',
          [req.user.store_id, name]
        );
        if (existing.rows[0]) return res.status(200).json(existing.rows[0]);
      }
      return res.status(409).json({ error: 'A supplier with that name already exists' });
    }
    throw err;
  }
});

router.put('/suppliers/:id', requireAuth, requireManager, async (req, res) => {
  const supId = parsePositiveInt(req.params.id);
  if (!supId) return res.status(400).json({ error: 'Invalid supplier ID' });
  const hasName = req.body?.name !== undefined;
  const hasPhone = req.body?.phone !== undefined;
  const hasEmail = req.body?.email !== undefined;
  const hasAddress = req.body?.address !== undefined;
  const hasNotes = req.body?.notes !== undefined;
  const hasLeadTime = req.body?.lead_time_days !== undefined;

  const name = text(req.body?.name, 120);
  if (hasName && !name) return res.status(400).json({ error: 'Supplier name cannot be empty' });

  try {
    const { rows } = await pool.query(
      `UPDATE suppliers SET
         name = CASE WHEN $1::boolean THEN $2 ELSE name END,
         phone = CASE WHEN $3::boolean THEN $4 ELSE phone END,
         email = CASE WHEN $5::boolean THEN $6 ELSE email END,
         address = CASE WHEN $7::boolean THEN $8 ELSE address END,
         notes = CASE WHEN $9::boolean THEN $10 ELSE notes END,
         lead_time_days = CASE WHEN $11::boolean THEN $12 ELSE lead_time_days END
       WHERE id = $13 AND store_id = $14 RETURNING *`,
      [
        hasName,
        name,
        hasPhone,
        text(req.body?.phone, 40),
        hasEmail,
        text(req.body?.email, 120),
        hasAddress,
        text(req.body?.address, 240),
        hasNotes,
        text(req.body?.notes, 500),
        hasLeadTime,
        Math.round(Math.max(0, Math.min(num(req.body?.lead_time_days, 3), 365))),
        supId,
        req.user.store_id,
      ]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Supplier not found' });
    res.json(rows[0]);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'A supplier with that name already exists' });
    throw err;
  }
});

/** Soft delete: purchase history must keep pointing at a supplier that existed. */
router.delete('/suppliers/:id', requireAuth, requireManager, async (req, res) => {
  const supId = parsePositiveInt(req.params.id);
  if (!supId) return res.status(400).json({ error: 'Invalid supplier ID' });
  const { rows } = await pool.query(
    `UPDATE suppliers SET active = false WHERE id=$1 AND store_id=$2 RETURNING id`,
    [supId, req.user.store_id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Supplier not found' });
  res.json({ ok: true });
});

// ===========================================================================
// REORDER SUGGESTIONS — the intelligence that makes this a procurement system
// rather than a stock counter.
// ===========================================================================

/** Load every active product with the velocity and supplier data the forecast needs. */
async function loadProductAnalytics(storeId, windowDays) {
  const { rows } = await pool.query(
    `SELECT p.id, p.name, p.unit, p.stock_quantity, p.cost,
            p.reorder_point, p.reorder_quantity, p.supplier_id,
            sup.name AS supplier_name, sup.lead_time_days,
            COALESCE(w.units, 0) AS units_sold_window,
            EXTRACT(DAY FROM (now() - last.last_sold_at)) AS days_since_last_sale
     FROM products p
     LEFT JOIN suppliers sup ON sup.id = p.supplier_id
     LEFT JOIN (
       SELECT si.product_id, SUM(si.quantity) AS units
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE s.store_id = $1 AND s.status <> 'voided' AND ${localDate('s.created_at')} > ${today()} - $2::int
       GROUP BY si.product_id
     ) w ON w.product_id = p.id
     LEFT JOIN (
       SELECT si.product_id, MAX(s.created_at) AS last_sold_at
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE s.store_id = $1 AND s.status <> 'voided' GROUP BY si.product_id
     ) last ON last.product_id = p.id
     WHERE p.store_id = $1 AND p.active = true`,
    [storeId, windowDays]
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    unit: r.unit,
    stock_quantity: Number(r.stock_quantity),
    cost: Number(r.cost),
    units_sold_window: Number(r.units_sold_window),
    reorder_point: r.reorder_point == null ? null : Number(r.reorder_point),
    reorder_quantity: r.reorder_quantity == null ? null : Number(r.reorder_quantity),
    supplier_id: r.supplier_id,
    supplier_name: r.supplier_name,
    lead_time_days: r.lead_time_days == null ? null : Number(r.lead_time_days),
    days_since_last_sale: r.days_since_last_sale == null ? null : Number(r.days_since_last_sale),
  }));
}

/**
 * GET /api/purchasing/suggestions
 * What to buy, how much, from whom, and what it will cost — grouped into orders
 * that can actually be placed.
 */
router.get('/suggestions', requireAuth, requireManager, async (req, res) => {
  const windowDays = Math.max(1, Math.min(Math.floor(num(req.query.window, forecast.DEFAULTS.windowDays)), 180));
  const products = await loadProductAnalytics(req.user.store_id, windowDays);
  const lines = forecast.reorderList(products, { windowDays });
  const groups = forecast.groupBySupplier(lines);
  const dead = forecast.deadStockList(products, { windowDays });

  res.json({
    window_days: windowDays,
    generated_at: new Date().toISOString(),
    total_lines: lines.length,
    estimated_total: Number(lines.reduce((s, l) => s + l.estimated_cost, 0).toFixed(2)),
    groups,
    dead_stock: dead.slice(0, 50),
    dead_stock_value: Number(dead.reduce((s, l) => s + l.idle_value, 0).toFixed(2)),
  });
});

/** GET /api/purchasing/analysis — the full per-product picture, for the UI table. */
router.get('/analysis', requireAuth, requireManager, async (req, res) => {
  const windowDays = Math.max(1, Math.min(Math.floor(num(req.query.window, forecast.DEFAULTS.windowDays)), 180));
  const products = await loadProductAnalytics(req.user.store_id, windowDays);
  res.json({
    window_days: windowDays,
    products: products.map((p) => forecast.analyseProduct(p, { windowDays })),
  });
});

// ===========================================================================
// PURCHASE ORDERS
// ===========================================================================

router.get('/orders', requireAuth, requireManager, async (req, res) => {
  const limit = Math.max(1, Math.min(Math.floor(num(req.query.limit, 50)), 200));
  const filters = ['po.store_id = $1'];
  const params = [req.user.store_id];
  if (req.query.status) {
    params.push(req.query.status);
    filters.push(`po.status = $${params.length}`);
  }
  params.push(limit);
  const { rows } = await pool.query(
    `SELECT po.*, s.name AS supplier_name, u.name AS created_by_name,
            (SELECT COUNT(*) FROM purchase_order_items i WHERE i.purchase_order_id = po.id) AS line_count
     FROM purchase_orders po
     LEFT JOIN suppliers s ON s.id = po.supplier_id
     LEFT JOIN users u ON u.id = po.created_by
     WHERE ${filters.join(' AND ')}
     ORDER BY po.created_at DESC LIMIT $${params.length}`,
    params
  );
  res.json(rows);
});

router.get('/orders/:id', requireAuth, requireManager, async (req, res) => {
  const orderId = parsePositiveInt(req.params.id);
  if (!orderId) return res.status(400).json({ error: 'Invalid purchase order ID' });
  const order = await pool.query(
    `SELECT po.*, s.name AS supplier_name, s.phone AS supplier_phone, u.name AS created_by_name
     FROM purchase_orders po
     LEFT JOIN suppliers s ON s.id = po.supplier_id
     LEFT JOIN users u ON u.id = po.created_by
     WHERE po.id = $1 AND po.store_id = $2`,
    [orderId, req.user.store_id]
  );
  if (!order.rows[0]) return res.status(404).json({ error: 'Purchase order not found' });
  const items = await pool.query(
    `SELECT i.*, p.unit, p.stock_quantity AS current_stock
     FROM purchase_order_items i
     LEFT JOIN products p ON p.id = i.product_id
     WHERE i.purchase_order_id = $1 ORDER BY i.id ASC`,
    [orderId]
  );
  res.json({ ...order.rows[0], items: items.rows });
});

/**
 * POST /api/purchasing/orders
 * Body: { supplier_id, note, items: [{ product_id, quantity, unit_cost }] }
 *
 * Creating an order does NOT move stock. Goods that have been ordered are not
 * goods that have arrived, and a count that says otherwise is a count that sends
 * somebody to an empty shelf. Stock moves at receiving, below.
 */
router.post('/orders', requireAuth, requireManager, async (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  if (items.length === 0) return res.status(400).json({ error: 'A purchase order needs at least one line' });
  if (items.length > 500) return res.status(413).json({ error: 'Too many lines in one order' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Validate every product belongs to this store before writing anything.
    const productIds = items.map((i) => Number(i.product_id)).filter(Boolean);
    const known = new Map();
    if (productIds.length) {
      const { rows } = await client.query(
        `SELECT id, name, cost FROM products WHERE id = ANY($1::int[]) AND store_id = $2`,
        [productIds, req.user.store_id]
      );
      rows.forEach((r) => known.set(r.id, r));
    }

    let supplierId = req.body?.supplier_id ? Number(req.body.supplier_id) : null;
    if (supplierId) {
      const ok = await client.query('SELECT id FROM suppliers WHERE id=$1 AND store_id=$2', [
        supplierId,
        req.user.store_id,
      ]);
      if (!ok.rows[0]) supplierId = null;
    }

    const poLocalId = text(req.body?.local_id, 128) || text(req.headers['x-idempotency-key'], 128);
    if (poLocalId) {
      const existingPo = await client.query(
        'SELECT * FROM purchase_orders WHERE store_id = $1 AND local_id = $2 LIMIT 1',
        [req.user.store_id, poLocalId]
      );
      if (existingPo.rows[0]) {
        const existingItems = await client.query(
          'SELECT * FROM purchase_order_items WHERE purchase_order_id = $1 ORDER BY id ASC',
          [existingPo.rows[0].id]
        );
        await client.query('COMMIT');
        return res.status(200).json({ ...existingPo.rows[0], items: existingItems.rows });
      }
    }

    const lines = [];
    for (const raw of items) {
      const product = known.get(Number(raw.product_id));
      if (!product) continue;
      const rawQty = Number(raw.quantity);
      if (!Number.isFinite(rawQty) || rawQty <= 0 || rawQty > 999999) continue;
      const qty = Math.round(rawQty * 100) / 100;
      const unitCost = Math.max(0, Math.min(Math.round(num(raw.unit_cost, Number(product.cost) || 0) * 100) / 100, 999999999.99));
      lines.push({ product_id: product.id, product_name: product.name, quantity: qty, unit_cost: unitCost });
    }
    if (lines.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'No valid lines — check the products and quantities' });
    }

    const expectedTotal = Math.round(lines.reduce((s, l) => s + l.quantity * l.unit_cost, 0) * 100) / 100;

    const po = await client.query(
      `INSERT INTO purchase_orders (store_id, local_id, supplier_id, reference, status, note, expected_total, created_by)
       VALUES ($1,$2,$3,$4,'draft',$5,$6,$7) RETURNING *`,
      [
        req.user.store_id,
        poLocalId,
        supplierId,
        text(req.body?.reference, 40) || `PO-${Date.now().toString(36).toUpperCase()}`,
        text(req.body?.note, 500),
        expectedTotal,
        req.user.id,
      ]
    );

    for (const l of lines) {
      await client.query(
        `INSERT INTO purchase_order_items (purchase_order_id, product_id, product_name, quantity_ordered, unit_cost)
         VALUES ($1,$2,$3,$4,$5)`,
        [po.rows[0].id, l.product_id, l.product_name, l.quantity, l.unit_cost]
      );
    }

    await client.query('COMMIT');
    res.status(201).json({ ...po.rows[0], items: lines });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Create PO error:', err);
    res.status(500).json({ error: 'Could not create the purchase order' });
  } finally {
    client.release();
  }
});

// Allowed manual status transitions. 'partial' and 'received' can ONLY be reached
// through POST /orders/:id/receive so goods cannot be marked received without stock movements.
const ALLOWED_STATUS_TRANSITIONS = {
  draft: new Set(['draft', 'sent', 'cancelled']),
  sent: new Set(['sent', 'cancelled']),
  partial: new Set(['partial']),
  received: new Set([]),
  cancelled: new Set([]),
};

router.patch('/orders/:id/status', requireAuth, requireManager, async (req, res) => {
  const orderId = parsePositiveInt(req.params.id);
  if (!orderId) return res.status(400).json({ error: 'Invalid purchase order ID' });
  const status = req.body?.status;
  if (!['draft', 'sent', 'cancelled'].includes(status)) {
    return res.status(400).json({
      error: status === 'received' || status === 'partial'
        ? 'Use the delivery receive action to record received goods and update stock.'
        : 'Unknown status',
    });
  }

  const cur = await pool.query('SELECT id, status FROM purchase_orders WHERE id = $1 AND store_id = $2', [
    orderId,
    req.user.store_id,
  ]);
  if (!cur.rows[0]) return res.status(404).json({ error: 'Purchase order not found' });
  const allowedNext = ALLOWED_STATUS_TRANSITIONS[cur.rows[0].status] || new Set();
  if (!allowedNext.has(status)) {
    return res.status(409).json({
      error: `Cannot change purchase order status from '${cur.rows[0].status}' to '${status}'`,
    });
  }

  const { rows } = await pool.query(
    `UPDATE purchase_orders
     SET status = $1,
         sent_at = CASE WHEN $1 = 'sent' AND sent_at IS NULL THEN now() ELSE sent_at END
     WHERE id = $2 AND store_id = $3 AND status = $4
     RETURNING *`,
    [status, orderId, req.user.store_id, cur.rows[0].status]
  );
  if (!rows[0]) return res.status(409).json({ error: 'Purchase order status changed concurrently' });
  res.json(rows[0]);
});

/**
 * POST /api/purchasing/orders/:id/receive
 * Body: { lines: [{ item_id, quantity_received }] }
 *
 * The moment goods arrive. Every received line goes through applyStockMovement
 * as a `restock`, so the stock ledger explains the increase exactly the way it
 * explains a sale — one code path, one audit trail. Partial deliveries are
 * normal here, so receiving is additive and can be run more than once.
 */
router.post('/orders/:id/receive', requireAuth, requireManager, async (req, res) => {
  const orderId = parsePositiveInt(req.params.id);
  if (!orderId) return res.status(400).json({ error: 'Invalid purchase order ID' });
  const lines = Array.isArray(req.body?.lines) ? req.body.lines : [];
  if (lines.length === 0) return res.status(400).json({ error: 'Nothing to receive' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Lock the order so two people receiving the same delivery on two phones
    // cannot both add the stock.
    const order = await client.query(
      `SELECT * FROM purchase_orders WHERE id=$1 AND store_id=$2 FOR UPDATE`,
      [orderId, req.user.store_id]
    );
    if (!order.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Purchase order not found' });
    }
    if (order.rows[0].status === 'received' || order.rows[0].status === 'cancelled') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'This order is already closed' });
    }

    const existing = await client.query(
      `SELECT * FROM purchase_order_items WHERE purchase_order_id = $1`,
      [orderId]
    );
    const byId = new Map(existing.rows.map((r) => [r.id, r]));

    // Sort lines by product_id to prevent multi-row stock lock deadlocks.
    const normalizedLines = lines
      .map((raw) => ({ raw, item: byId.get(Number(raw?.item_id)) || null }))
      .filter((x) => x.item)
      .sort((a, b) => (Number(a.item.product_id) || 0) - (Number(b.item.product_id) || 0));

    const batchLocalId = text(req.body?.local_id, 96) || text(req.headers['x-idempotency-key'], 96);

    const applied = [];
    for (const { raw, item } of normalizedLines) {
      const rawQty = Number(raw.quantity_received);
      if (!Number.isFinite(rawQty) || rawQty <= 0 || rawQty > 999999) continue;
      const qty = Math.round(rawQty * 100) / 100;

      // Never receive more than was ordered — a typo must not silently inflate
      // stock. The remainder is clamped and reported back.
      const outstanding = Number(item.quantity_ordered) - Number(item.quantity_received);
      const receiving = Math.round(Math.min(qty, Math.max(0, outstanding)) * 100) / 100;
      if (receiving <= 0) continue;

      const movementLocalId = batchLocalId ? `${batchLocalId}:poitem:${item.id}` : null;
      if (movementLocalId) {
        const already = await client.query(
          'SELECT 1 FROM stock_movements WHERE store_id = $1 AND local_id = $2 LIMIT 1',
          [req.user.store_id, movementLocalId]
        );
        if (already.rows[0]) {
          applied.push({ item_id: item.id, received: 0, idempotent: true });
          continue;
        }
      }

      if (item.product_id) {
        try {
          await applyStockMovement(client, {
            productId: item.product_id,
            storeId: req.user.store_id,
            type: 'restock',
            quantity: receiving,
            note: `PO ${order.rows[0].reference || `#${order.rows[0].id}`}`,
            userId: req.user.id,
            localId: movementLocalId,
          });
        } catch (stockErr) {
          if (stockErr.status !== 404) throw stockErr;
          console.warn(`Receive: product ${item.product_id} no longer in store, stock not adjusted`);
        }
      }

      await client.query(
        `UPDATE purchase_order_items SET quantity_received = quantity_received + $1 WHERE id = $2`,
        [receiving, item.id]
      );
      // Track updated quantity_received in memory so duplicate item_id rows in
      // a single receive request can never over-receive beyond quantity_ordered.
      item.quantity_received = Number(item.quantity_received) + receiving;
      applied.push({ item_id: item.id, received: receiving });
    }

    if (applied.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Nothing left to receive on this order' });
    }

    // Fully received when no line has an outstanding quantity.
    const after = await client.query(
      `SELECT COALESCE(SUM(quantity_ordered - quantity_received), 0) AS outstanding
       FROM purchase_order_items WHERE purchase_order_id = $1`,
      [orderId]
    );
    const complete = Number(after.rows[0].outstanding) <= 0;

    const updated = await client.query(
      `UPDATE purchase_orders
       SET status = $1, received_at = CASE WHEN $2::bool THEN now() ELSE received_at END
       WHERE id = $3 RETURNING *`,
      [complete ? 'received' : 'partial', complete, orderId]
    );

    await client.query('COMMIT');
    res.json({ ...updated.rows[0], applied });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Receive PO error:', err);
    res.status(500).json({ error: 'Could not receive this delivery' });
  } finally {
    client.release();
  }
});

module.exports = wrapRouter(router);
