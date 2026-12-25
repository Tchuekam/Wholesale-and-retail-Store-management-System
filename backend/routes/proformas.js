/**
 * MAGIDA SAVED PROFORMAS (QUOTES) API
 *
 * Persists proforma invoices/quotes so staff and admins can revisit, edit any
 * mistakes, reprint/share, or convert an approved quote straight into a sale.
 *
 * Routes:
 *   GET    /api/proformas              — List store proformas (searchable, filterable)
 *   GET    /api/proformas/:id          — Get single proforma with line items
 *   POST   /api/proformas              — Save a new proforma (idempotent on local_id)
 *   PUT    /api/proformas/:id          — Edit an existing proforma (items, customer, discount, validity, note)
 *   POST   /api/proformas/:id/convert  — Atomically convert an open proforma into a completed sale receipt
 *   DELETE /api/proformas/:id          — Cancel or delete a proforma (manager/admin)
 */

const express = require('express');
const crypto = require('crypto');
const pool = require('../db');
const { requireAuth, requireUserSession, requireManager } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');
const { applyStockMovement } = require('../lib/stock');
const { linkCustomer } = require('./sync');
const { wrapRouter, parsePositiveInt } = require('../middleware/asyncHandler');

const router = express.Router();

const proformaWriteLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 120,
  message: 'Too many proforma requests. Please wait a moment and try again.',
});

const MAX_MONEY = 999999999.99;
const MAX_QUANTITY = 1000000;
const VALID_PAYMENT_METHODS = ['cash', 'momo', 'om', 'card', 'credit', 'other'];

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

function parseValidUntil(raw) {
  if (!raw) {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return d.toISOString();
  }
  const d = new Date(raw);
  if (!Number.isFinite(d.getTime())) {
    const fallback = new Date();
    fallback.setDate(fallback.getDate() + 7);
    return fallback.toISOString();
  }
  return d.toISOString();
}

function sanitizeItems(rawItems) {
  if (!Array.isArray(rawItems)) return [];
  const out = [];
  for (const raw of rawItems.slice(0, 200)) {
    const name = cleanStr(raw?.product_name, 200);
    const rawQty = Number(raw?.quantity);
    if (!name || !Number.isFinite(rawQty) || rawQty <= 0) continue;
    const qty = Math.round(Math.min(rawQty, MAX_QUANTITY) * 100) / 100;
    if (qty <= 0) continue;
    const unitPrice = clampMoney(raw?.unit_price, 0);
    const subtotal = clampMoney(Math.round(unitPrice * qty * 100) / 100, 0);
    const pid = Number.isInteger(Number(raw?.product_id)) && Number(raw?.product_id) > 0 ? Number(raw.product_id) : null;
    out.push({
      product_id: pid,
      product_name: name,
      category_name: cleanStr(raw?.category_name, 100),
      quantity: qty,
      unit_price: unitPrice,
      subtotal,
    });
  }
  return out;
}

async function resolveValidProductIds(client, storeId, items) {
  const ids = [...new Set(items.map((i) => i.product_id).filter(Boolean))];
  if (ids.length === 0) return new Map();
  const r = await client.query(
    `SELECT p.id, p.cost, p.min_price, c.name AS category_name
     FROM products p LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.id = ANY($1::int[]) AND p.store_id = $2`,
    [ids, storeId]
  );
  return new Map(r.rows.map((row) => [Number(row.id), row]));
}

// GET /api/proformas?status=open|converted|cancelled|all&q=&limit=&offset=
router.get('/', requireAuth, requireUserSession, async (req, res) => {
  const storeId = req.user.store_id;
  const status = String(req.query.status || 'all').toLowerCase();
  const q = cleanStr(String(req.query.q || ''), 80);
  const limit = Math.max(1, Math.min(Math.floor(Number(req.query.limit) || 25), 100));
  const offset = Math.max(0, Math.floor(Number(req.query.offset) || 0));

  const filters = ['p.store_id = $1'];
  const params = [storeId];

  if (req.user.role === 'seller') {
    params.push(req.user.id);
    filters.push(`p.seller_id = $${params.length}`);
  }
  if (['open', 'converted', 'cancelled'].includes(status)) {
    params.push(status);
    filters.push(`p.status = $${params.length}`);
  }
  if (q) {
    params.push(`%${q}%`);
    filters.push(
      `(p.proforma_number ILIKE $${params.length} OR p.customer_name ILIKE $${params.length} OR p.customer_phone ILIKE $${params.length} OR CAST(p.id AS TEXT) ILIKE $${params.length})`
    );
  }

  const where = filters.join(' AND ');
  try {
    const [rowsRes, countRes] = await Promise.all([
      pool.query(
        `SELECT p.*,
                COALESCE(u.name, 'Unknown') AS seller_name,
                eu.name AS edited_by_name,
                (SELECT COUNT(*) FROM proforma_items pi WHERE pi.proforma_id = p.id) AS item_count
         FROM proformas p
         LEFT JOIN users u ON u.id = p.seller_id
         LEFT JOIN users eu ON eu.id = p.edited_by
         WHERE ${where}
         ORDER BY p.created_at DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      ),
      pool.query(
        `SELECT COUNT(*) AS total, COALESCE(SUM(p.total), 0) AS total_amount FROM proformas p WHERE ${where}`,
        params
      ),
    ]);

    res.json({
      proformas: rowsRes.rows,
      total: Number(countRes.rows[0]?.total || 0),
      total_amount: Number(countRes.rows[0]?.total_amount || 0),
      limit,
      offset,
    });
  } catch (err) {
    if (err?.code === '42P01') {
      return res.json({ proformas: [], total: 0, total_amount: 0, limit, offset });
    }
    throw err;
  }
});

// GET /api/proformas/:id
router.get('/:id', requireAuth, requireUserSession, async (req, res) => {
  const proformaId = parsePositiveInt(req.params.id);
  if (!proformaId) return res.status(400).json({ error: 'Invalid proforma ID' });

  const r = await pool.query(
    `SELECT p.*, COALESCE(u.name, 'Unknown') AS seller_name, eu.name AS edited_by_name
     FROM proformas p
     LEFT JOIN users u ON u.id = p.seller_id
     LEFT JOIN users eu ON eu.id = p.edited_by
     WHERE p.id = $1 AND p.store_id = $2`,
    [proformaId, req.user.store_id]
  );
  const proforma = r.rows[0];
  if (!proforma) return res.status(404).json({ error: 'Proforma not found' });
  if (req.user.role === 'seller' && proforma.seller_id !== req.user.id) {
    return res.status(403).json({ error: 'You can only view your own proformas' });
  }

  const itemsRes = await pool.query(
    `SELECT id, product_id, product_name, category_name, quantity, unit_price, subtotal
     FROM proforma_items WHERE proforma_id = $1 ORDER BY id ASC`,
    [proformaId]
  );
  res.json({ ...proforma, items: itemsRes.rows });
});

// POST /api/proformas — Save a new proforma quote
router.post('/', requireAuth, requireUserSession, proformaWriteLimiter, async (req, res) => {
  const storeId = req.user.store_id;
  const userId = req.user.id;
  const body = req.body || {};

  const items = sanitizeItems(body.items);
  if (items.length === 0) {
    return res.status(400).json({ error: 'At least one item with positive quantity is required' });
  }

  const localId = cleanStr(body.local_id, 100) || crypto.randomUUID();
  const proformaNumber =
    cleanStr(body.proforma_number, 64) || `PRO-${Date.now().toString(36).toUpperCase().slice(-6)}`;
  const subtotal = clampMoney(items.reduce((s, i) => s + i.subtotal, 0), 0);
  const discount = Math.min(clampMoney(body.discount, 0), subtotal);
  const total = clampMoney(Math.max(0, subtotal - discount), 0);
  const customerName = cleanStr(body.customer_name, 120);
  const customerPhone = cleanStr(body.customer_phone, 40);
  const validUntil = parseValidUntil(body.valid_until);
  const note = cleanStr(body.note, 400);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const existing = await client.query(
      `SELECT id FROM proformas WHERE local_id = $1 AND store_id = $2`,
      [localId, storeId]
    );
    if (existing.rows[0]) {
      const pRow = await client.query(
        `SELECT p.*, COALESCE(u.name, 'Unknown') AS seller_name FROM proformas p LEFT JOIN users u ON u.id = p.seller_id WHERE p.id = $1`,
        [existing.rows[0].id]
      );
      const pItems = await client.query(
        `SELECT id, product_id, product_name, category_name, quantity, unit_price, subtotal FROM proforma_items WHERE proforma_id = $1 ORDER BY id ASC`,
        [existing.rows[0].id]
      );
      await client.query('COMMIT');
      return res.json({ ...pRow.rows[0], items: pItems.rows });
    }

    const prodMap = await resolveValidProductIds(client, storeId, items);

    const ins = await client.query(
      `INSERT INTO proformas
         (local_id, store_id, proforma_number, seller_id, customer_name, customer_phone,
          subtotal, discount, total, valid_until, note, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'open')
       RETURNING *`,
      [localId, storeId, proformaNumber, userId, customerName, customerPhone, subtotal, discount, total, validUntil, note]
    );
    const created = ins.rows[0];

    const savedItems = [];
    for (const item of items) {
      const prod = item.product_id ? prodMap.get(item.product_id) : null;
      const itemIns = await client.query(
        `INSERT INTO proforma_items
           (proforma_id, product_id, product_name, category_name, quantity, unit_price, subtotal)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING id, product_id, product_name, category_name, quantity, unit_price, subtotal`,
        [
          created.id,
          prod ? prod.id : null,
          item.product_name,
          item.category_name || prod?.category_name || null,
          item.quantity,
          item.unit_price,
          item.subtotal,
        ]
      );
      savedItems.push(itemIns.rows[0]);
    }

    const sellerRes = await client.query('SELECT name FROM users WHERE id = $1', [userId]);
    await client.query('COMMIT');
    res.status(201).json({
      ...created,
      seller_name: sellerRes.rows[0]?.name || 'Unknown',
      items: savedItems,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
});

// PUT /api/proformas/:id — Edit an existing saved proforma
router.put('/:id', requireAuth, requireUserSession, proformaWriteLimiter, async (req, res) => {
  const proformaId = parsePositiveInt(req.params.id);
  if (!proformaId) return res.status(400).json({ error: 'Invalid proforma ID' });

  const storeId = req.user.store_id;
  const userId = req.user.id;
  const body = req.body || {};

  const items = sanitizeItems(body.items);
  if (items.length === 0) {
    return res.status(400).json({ error: 'Proforma must contain at least one item with positive quantity' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const curRes = await client.query(
      `SELECT * FROM proformas WHERE id = $1 AND store_id = $2 FOR UPDATE`,
      [proformaId, storeId]
    );
    const current = curRes.rows[0];
    if (!current) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Proforma not found' });
    }
    if (req.user.role === 'seller' && current.seller_id !== userId) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'You can only edit your own proformas' });
    }
    if (current.status === 'converted') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Converted proformas cannot be edited. Edit the resulting receipt instead.' });
    }
    if (req.user.role === 'seller') {
      if (current.status === 'cancelled') {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Cancelled proformas can only be reopened by a manager.' });
      }
      if (current.valid_until && new Date(current.valid_until).getTime() < Date.now()) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Expired proformas can only be extended or edited by a manager.' });
      }
    }

    const prodMap = await resolveValidProductIds(client, storeId, items);
    const subtotal = clampMoney(items.reduce((s, i) => s + i.subtotal, 0), 0);
    const discount = Math.min(clampMoney(body.discount ?? current.discount, 0), subtotal);
    const total = clampMoney(Math.max(0, subtotal - discount), 0);
    const customerName = body.customer_name !== undefined ? cleanStr(body.customer_name, 120) : current.customer_name;
    const customerPhone = body.customer_phone !== undefined ? cleanStr(body.customer_phone, 40) : current.customer_phone;
    const validUntil =
      body.valid_until !== undefined && req.user.role !== 'seller'
        ? parseValidUntil(body.valid_until)
        : current.valid_until;
    const note = body.note !== undefined ? cleanStr(body.note, 400) : current.note;
    const nextStatus =
      req.user.role !== 'seller' && ['open', 'cancelled'].includes(body.status) ? body.status : current.status;

    const upd = await client.query(
      `UPDATE proformas
       SET customer_name = $1,
           customer_phone = $2,
           subtotal = $3,
           discount = $4,
           total = $5,
           valid_until = $6,
           note = $7,
           status = $8,
           updated_at = now(),
           edited_by = $9
       WHERE id = $10 AND store_id = $11
       RETURNING *`,
      [customerName, customerPhone, subtotal, discount, total, validUntil, note, nextStatus, userId, proformaId, storeId]
    );

    await client.query('DELETE FROM proforma_items WHERE proforma_id = $1', [proformaId]);
    const savedItems = [];
    for (const item of items) {
      const prod = item.product_id ? prodMap.get(item.product_id) : null;
      const itemIns = await client.query(
        `INSERT INTO proforma_items
           (proforma_id, product_id, product_name, category_name, quantity, unit_price, subtotal)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING id, product_id, product_name, category_name, quantity, unit_price, subtotal`,
        [
          proformaId,
          prod ? prod.id : null,
          item.product_name,
          item.category_name || prod?.category_name || null,
          item.quantity,
          item.unit_price,
          item.subtotal,
        ]
      );
      savedItems.push(itemIns.rows[0]);
    }

    await client.query(
      `INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, 'proforma_edited', $3)`,
      [
        storeId,
        userId,
        JSON.stringify({
          proforma_id: proformaId,
          proforma_number: current.proforma_number,
          before_total: Number(current.total),
          after_total: total,
          item_count: savedItems.length,
        }),
      ]
    );

    const metaRes = await client.query(
      `SELECT COALESCE(u.name, 'Unknown') AS seller_name, eu.name AS edited_by_name
       FROM proformas p
       LEFT JOIN users u ON u.id = p.seller_id
       LEFT JOIN users eu ON eu.id = p.edited_by
       WHERE p.id = $1`,
      [proformaId]
    );

    await client.query('COMMIT');
    res.json({
      ...upd.rows[0],
      seller_name: metaRes.rows[0]?.seller_name || 'Unknown',
      edited_by_name: metaRes.rows[0]?.edited_by_name || null,
      items: savedItems,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
});

// POST /api/proformas/:id/convert — Convert open proforma into a completed sale + receipt
router.post('/:id/convert', requireAuth, requireUserSession, proformaWriteLimiter, async (req, res) => {
  const proformaId = parsePositiveInt(req.params.id);
  if (!proformaId) return res.status(400).json({ error: 'Invalid proforma ID' });

  const storeId = req.user.store_id;
  const userId = req.user.id;
  const isManagerOrAdmin = req.user.role === 'admin' || req.user.role === 'manager';
  const body = req.body || {};
  const paymentMethod = VALID_PAYMENT_METHODS.includes(body.payment_method) ? body.payment_method : 'cash';
  const paymentReference = cleanStr(body.payment_reference, 120);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const curRes = await client.query(
      `SELECT * FROM proformas WHERE id = $1 AND store_id = $2 FOR UPDATE`,
      [proformaId, storeId]
    );
    const proforma = curRes.rows[0];
    if (!proforma) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Proforma not found' });
    }
    if (!isManagerOrAdmin && Number(proforma.seller_id) !== Number(userId)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'You can only convert your own proformas' });
    }
    if (proforma.status === 'converted') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Proforma has already been converted to a sale' });
    }
    if (proforma.status === 'cancelled') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Cancelled proformas cannot be converted' });
    }
    if (proforma.valid_until && new Date(proforma.valid_until).getTime() < Date.now() && !isManagerOrAdmin) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'This proforma quote has expired. Ask a manager to convert or extend it.' });
    }

    const itemsRes = await client.query(
      `SELECT product_id, product_name, category_name, quantity, unit_price, subtotal
       FROM proforma_items WHERE proforma_id = $1 ORDER BY id ASC`,
      [proformaId]
    );
    if (itemsRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Proforma has no items' });
    }

    const prodMap = await resolveValidProductIds(client, storeId, itemsRes.rows);
    const subtotal = clampMoney(proforma.subtotal, 0);
    const discount = Math.min(clampMoney(proforma.discount, 0), subtotal);
    const total = clampMoney(Math.max(0, subtotal - discount), 0);
    const amountPaid =
      body.amount_paid === undefined || body.amount_paid === null || body.amount_paid === ''
        ? total
        : clampMoney(body.amount_paid, total);

    const maxAllowedDiscountPct = isManagerOrAdmin ? 100 : Number(req.user.max_discount_percent ?? 0);
    const maxAuthorizedDiscount = Math.round(((subtotal * maxAllowedDiscountPct) / 100) * 100) / 100;
    const discountOverLimit = discount > maxAuthorizedDiscount + 0.005;
    if (discountOverLimit && !isManagerOrAdmin) {
      await client.query('ROLLBACK');
      return res.status(403).json({
        error: `This proforma's discount exceeds your maximum allowed limit (${maxAllowedDiscountPct}%). Ask a manager to convert it.`,
      });
    }

    const receiptNumber = `PRO-SALE-${proforma.id}-${Date.now().toString(36).toUpperCase().slice(-4)}`;

    const saleIns = await client.query(
      `INSERT INTO sales
         (local_id, store_id, seller_id, subtotal, discount, total, payment_method,
          amount_paid, payment_reference, payment_verified, status, receipt_number,
          customer_name, customer_phone, discount_over_limit, synced_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true,'completed',$10,$11,$12,$13,now())
       RETURNING *`,
      [
        crypto.randomUUID(),
        storeId,
        userId,
        subtotal,
        discount,
        total,
        paymentMethod,
        amountPaid,
        paymentReference,
        receiptNumber,
        proforma.customer_name,
        proforma.customer_phone,
        discountOverLimit,
      ]
    );
    const sale = saleIns.rows[0];

    // Sort lines by product_id before acquiring stock row locks to prevent deadlocks
    const sortedItems = [...itemsRes.rows].sort(
      (a, b) => (Number(a.product_id) || 0) - (Number(b.product_id) || 0)
    );

    for (const item of sortedItems) {
      const prod = item.product_id ? prodMap.get(Number(item.product_id)) : null;
      const qty = Number(item.quantity);
      const unitPrice = Number(item.unit_price);
      const floor = prod?.min_price != null ? Number(prod.min_price) : null;
      const belowFloor = floor != null && unitPrice < floor - 0.001;
      const costPrice = prod?.cost != null ? Number(prod.cost) : 0;

      if (prod && qty > 0) {
        await applyStockMovement(client, {
          productId: prod.id,
          storeId,
          type: 'sale',
          quantity: -qty,
          note: `Converted from ${proforma.proforma_number}`,
          userId,
          saleId: sale.id,
        });
      }

      await client.query(
        `INSERT INTO sale_items
           (sale_id, product_id, product_name, category_name, quantity, unit_price,
            cost_price, subtotal, min_price, below_min_price)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          sale.id,
          prod ? prod.id : null,
          item.product_name,
          item.category_name || prod?.category_name || null,
          qty,
          unitPrice,
          costPrice,
          item.subtotal,
          floor,
          belowFloor,
        ]
      );
    }

    // Link customer profile & award loyalty points identically to POS sales
    const storeRow = await client.query(
      'SELECT loyalty_enabled, loyalty_points_per_currency FROM stores WHERE id = $1',
      [storeId]
    );
    await linkCustomer(client, {
      storeId,
      saleId: sale.id,
      name: proforma.customer_name,
      phone: proforma.customer_phone,
      total,
      store: storeRow.rows[0] || null,
      saleCreatedAt: sale.created_at,
    });

    await client.query(
      `UPDATE proformas SET status = 'converted', converted_sale_id = $1, updated_at = now(), edited_by = $2
       WHERE id = $3`,
      [sale.id, userId, proformaId]
    );

    await client.query(
      `INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, 'proforma_converted', $3)`,
      [storeId, userId, JSON.stringify({ proforma_id: proformaId, sale_id: sale.id, total })]
    );

    await client.query('COMMIT');
    res.status(201).json({ ok: true, sale, proforma_id: proformaId });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
});

// POST /api/proformas/:id/mark-converted — Idempotently mark a proforma converted after an offline sale syncs
router.post('/:id/mark-converted', requireAuth, requireUserSession, proformaWriteLimiter, async (req, res) => {
  const proformaId = parsePositiveInt(req.params.id);
  if (!proformaId) return res.status(400).json({ error: 'Invalid proforma ID' });

  const storeId = req.user.store_id;
  const userId = req.user.id;
  const isManagerOrAdmin = req.user.role === 'admin' || req.user.role === 'manager';
  const saleLocalId = cleanStr(req.body?.sale_local_id, 128);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const curRes = await client.query(
      'SELECT * FROM proformas WHERE id = $1 AND store_id = $2 FOR UPDATE',
      [proformaId, storeId]
    );
    const proforma = curRes.rows[0];
    if (!proforma) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Proforma not found' });
    }
    if (!isManagerOrAdmin && Number(proforma.seller_id) !== Number(userId)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'You can only update your own proformas' });
    }
    if (proforma.status === 'cancelled') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Cancelled proformas cannot be marked converted' });
    }

    let saleId = proforma.converted_sale_id || null;
    if (!saleId && saleLocalId) {
      const saleRes = await client.query(
        'SELECT id FROM sales WHERE store_id = $1 AND local_id = $2 LIMIT 1',
        [storeId, saleLocalId]
      );
      saleId = saleRes.rows[0]?.id ?? null;
    }
    if (proforma.status === 'open' && !saleId && !isManagerOrAdmin) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'A synced sale matching sale_local_id is required to mark this proforma converted' });
    }

    const upd = await client.query(
      `UPDATE proformas
       SET status = 'converted',
           converted_sale_id = COALESCE($1, converted_sale_id),
           updated_at = now(),
           edited_by = $2
       WHERE id = $3 AND store_id = $4
       RETURNING *`,
      [saleId, userId, proformaId, storeId]
    );
    await client.query('COMMIT');
    res.json({ ok: true, proforma: upd.rows[0] });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
});

// DELETE /api/proformas/:id — Remove an unconverted proforma (manager/admin)
router.delete('/:id', requireAuth, requireManager, async (req, res) => {
  const proformaId = parsePositiveInt(req.params.id);
  if (!proformaId) return res.status(400).json({ error: 'Invalid proforma ID' });
  const existing = await pool.query(
    `SELECT id, proforma_number, status FROM proformas WHERE id = $1 AND store_id = $2`,
    [proformaId, req.user.store_id]
  );
  if (!existing.rows[0]) return res.status(404).json({ error: 'Proforma not found' });
  if (existing.rows[0].status === 'converted') {
    return res.status(409).json({ error: 'Converted proformas cannot be deleted because they are linked to a completed sale.' });
  }
  const del = await pool.query(
    `DELETE FROM proformas WHERE id = $1 AND store_id = $2 AND status <> 'converted' RETURNING id`,
    [proformaId, req.user.store_id]
  );
  if (!del.rows[0]) {
    return res.status(409).json({ error: 'Converted proformas cannot be deleted because they are linked to a completed sale.' });
  }
  pool
    .query(
      `INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, 'proforma_deleted', $3)`,
      [req.user.store_id, req.user.id, JSON.stringify({ proforma_id: proformaId, proforma_number: existing.rows[0].proforma_number })]
    )
    .catch(() => {});
  res.json({ ok: true, deleted_id: proformaId });
});

module.exports = wrapRouter(router);
