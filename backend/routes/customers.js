const express = require('express');
const pool = require('../db');
const { requireAuth, requireManager } = require('../middleware/auth');
const forecast = require('../lib/forecast');
const { wrapRouter, parsePositiveInt } = require('../middleware/asyncHandler');

const router = express.Router();

const text = (v, max) => {
  if (typeof v !== 'string') return null;
  const cleaned = v.replace(/\s+/g, ' ').trim().slice(0, max);
  return cleaned || null;
};
const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

/** Every customer with rollups, run through the shared segmentation rules. */
async function loadSegmented(storeId) {
  const { rows } = await pool.query(
    `SELECT c.id, c.name, c.phone, c.email, c.notes, c.loyalty_points,
            c.total_spent, c.visit_count, c.first_purchase_at, c.last_purchase_at,
            EXTRACT(DAY FROM (now() - c.last_purchase_at)) AS days_since_last_purchase
     FROM customers c
     WHERE c.store_id = $1 AND c.active = true`,
    [storeId]
  );
  const threshold = forecast.vipThresholdFor(rows.map((r) => r.total_spent));
  return {
    threshold,
    customers: rows.map((r) => forecast.segmentCustomer(r, threshold)),
  };
}

// ---------------------------------------------------------------------------
// GET /api/customers?segment=&q=&limit=&offset=
// ---------------------------------------------------------------------------
router.get('/', requireAuth, requireManager, async (req, res) => {
  const { customers, threshold } = await loadSegmented(req.user.store_id);

  let filtered = customers;
  if (req.query.segment && req.query.segment !== 'all') {
    const seg = String(req.query.segment);
    filtered = seg === 'vip' ? filtered.filter((c) => c.is_vip) : filtered.filter((c) => c.segment === seg);
  }
  if (req.query.q) {
    const q = String(req.query.q).toLowerCase().trim();
    filtered = filtered.filter(
      (c) => (c.name || '').toLowerCase().includes(q) || (c.phone || '').includes(q)
    );
  }

  filtered.sort((a, b) => b.total_spent - a.total_spent);

  const limit = Math.max(1, Math.min(Math.floor(num(req.query.limit, 50)), 200));
  const offset = Math.max(0, Math.floor(num(req.query.offset, 0)));

  // Counts are over the whole base, not the filtered page, so the segment chips
  // keep showing the real size of each group while a filter is applied.
  const counts = customers.reduce(
    (acc, c) => {
      acc.all += 1;
      acc[c.segment] = (acc[c.segment] || 0) + 1;
      if (c.is_vip) acc.vip += 1;
      return acc;
    },
    { all: 0, vip: 0 }
  );

  res.json({
    customers: filtered.slice(offset, offset + limit),
    total: filtered.length,
    counts,
    vip_threshold: threshold,
    limit,
    offset,
  });
});

/** GET /api/customers/summary — the retention headline for the dashboard. */
router.get('/summary', requireAuth, requireManager, async (req, res) => {
  const { customers } = await loadSegmented(req.user.store_id);
  const atRisk = customers.filter((c) => c.segment === 'at_risk');
  const lost = customers.filter((c) => c.segment === 'lost');
  const active = customers.filter((c) => c.segment === 'active' || c.segment === 'loyal' || c.segment === 'new');

  res.json({
    total: customers.length,
    active: active.length,
    at_risk: atRisk.length,
    lost: lost.length,
    vip: customers.filter((c) => c.is_vip).length,
    at_risk_vip: atRisk.filter((c) => c.is_vip).length,
    at_risk_value: Number(atRisk.reduce((s, c) => s + c.total_spent, 0).toFixed(2)),
    lifetime_value: Number(customers.reduce((s, c) => s + c.total_spent, 0).toFixed(2)),
    average_basket:
      customers.length > 0
        ? Number(
          (
            customers.reduce((s, c) => s + c.total_spent, 0) /
            Math.max(1, customers.reduce((s, c) => s + c.visit_count, 0))
          ).toFixed(2)
        )
        : 0,
  });
});

// ---------------------------------------------------------------------------
// CAMPAIGNS (declared before /:id to prevent route collision)
// ---------------------------------------------------------------------------

router.get('/campaigns/list', requireAuth, requireManager, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT c.*, u.name AS created_by_name FROM customer_campaigns c
     LEFT JOIN users u ON u.id = c.created_by
     WHERE c.store_id = $1 ORDER BY c.created_at DESC LIMIT 50`,
    [req.user.store_id]
  );
  res.json(rows);
});

/**
 * POST /api/customers/campaigns
 * Body: { name, segment, message }
 * Records the campaign and returns the recipients with a ready-to-send
 * `wa_link` per customer — tapping it opens WhatsApp with the text prefilled.
 */
router.post('/campaigns', requireAuth, requireManager, async (req, res) => {
  const name = text(req.body?.name, 120) || 'Campaign';
  const segment = text(req.body?.segment, 40) || 'at_risk';
  const message = text(req.body?.message, 1000);
  if (!message) return res.status(400).json({ error: 'A message is required' });

  const { customers } = await loadSegmented(req.user.store_id);
  const recipients = (segment === 'vip'
    ? customers.filter((c) => c.is_vip)
    : segment === 'all'
      ? customers
      : customers.filter((c) => c.segment === segment)
  ).filter((c) => c.phone);

  const { rows } = await pool.query(
    `INSERT INTO customer_campaigns (store_id, name, segment, message, customer_count, created_by)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [req.user.store_id, name, segment, message, recipients.length, req.user.id]
  );

  res.status(201).json({
    ...rows[0],
    recipients: recipients.map((c) => {
      // Personalise, then encode once for the wa.me deep link.
      const body = message.replace(/\{name\}/g, c.name || '').replace(/\{points\}/g, String(c.loyalty_points ?? 0));
      return {
        id: c.id,
        name: c.name,
        phone: c.phone,
        total_spent: c.total_spent,
        segment: c.segment,
        is_vip: c.is_vip,
        message: body,
        wa_link: `https://wa.me/${String(c.phone).replace(/[^0-9]/g, '')}?text=${encodeURIComponent(body)}`,
      };
    }),
  });
});

// ---------------------------------------------------------------------------
// GET /api/customers/:id — profile with purchase history and loyalty ledger
// ---------------------------------------------------------------------------
router.get('/:id', requireAuth, requireManager, async (req, res) => {
  const custId = parsePositiveInt(req.params.id);
  if (!custId) return res.status(400).json({ error: 'Invalid customer ID' });
  const customer = await pool.query(
    `SELECT c.*, EXTRACT(DAY FROM (now() - c.last_purchase_at)) AS days_since_last_purchase
     FROM customers c WHERE c.id = $1 AND c.store_id = $2`,
    [custId, req.user.store_id]
  );
  if (!customer.rows[0]) return res.status(404).json({ error: 'Customer not found' });

  const [sales, loyalty, favourites, all] = await Promise.all([
    pool.query(
      `SELECT s.id, s.receipt_number, s.total, s.discount, s.payment_method, s.created_at,
              (SELECT COUNT(*) FROM sale_items WHERE sale_id = s.id) AS item_count
       FROM sales s WHERE s.customer_id = $1 AND s.store_id = $2 ORDER BY s.created_at DESC LIMIT 25`,
      [custId, req.user.store_id]
    ),
    pool.query(
      `SELECT id, points, type, note, balance_after, created_at
       FROM loyalty_events WHERE customer_id = $1 AND store_id = $2 ORDER BY created_at DESC LIMIT 25`,
      [custId, req.user.store_id]
    ),
    pool.query(
      `SELECT si.product_name, SUM(si.quantity) AS units, SUM(si.subtotal) AS spent
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE s.customer_id = $1 AND s.store_id = $2
       GROUP BY si.product_name ORDER BY spent DESC LIMIT 8`,
      [custId, req.user.store_id]
    ),
    pool.query(`SELECT total_spent FROM customers WHERE store_id = $1 AND active = true`, [req.user.store_id]),
  ]);

  const threshold = forecast.vipThresholdFor(all.rows.map((r) => r.total_spent));
  res.json({
    ...forecast.segmentCustomer(customer.rows[0], threshold),
    sales: sales.rows,
    loyalty_events: loyalty.rows,
    favourite_products: favourites.rows,
  });
});

router.post('/', requireAuth, requireManager, async (req, res) => {
  const name = text(req.body?.name, 120);
  const phone = text(req.body?.phone, 40);
  const localId = text(req.body?.local_id, 128) || text(req.headers['x-idempotency-key'], 128);
  if (!name && !phone) return res.status(400).json({ error: 'A name or a phone number is required' });

  if (localId) {
    const existing = await pool.query(
      'SELECT * FROM customers WHERE store_id = $1 AND local_id = $2 LIMIT 1',
      [req.user.store_id, localId]
    );
    if (existing.rows[0]) return res.status(200).json(existing.rows[0]);
  }

  try {
    const { rows } = await pool.query(
      `INSERT INTO customers (store_id, local_id, name, phone, email, notes)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [req.user.store_id, localId, name, phone, text(req.body?.email, 120), text(req.body?.notes, 500)]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    if (err.code === '23505') {
      if (localId) {
        const existing = await pool.query(
          'SELECT * FROM customers WHERE store_id = $1 AND local_id = $2 LIMIT 1',
          [req.user.store_id, localId]
        );
        if (existing.rows[0]) return res.status(200).json(existing.rows[0]);
      }
      return res.status(409).json({ error: 'A customer with that phone number already exists' });
    }
    throw err;
  }
});

router.put('/:id', requireAuth, requireManager, async (req, res) => {
  const custId = parsePositiveInt(req.params.id);
  if (!custId) return res.status(400).json({ error: 'Invalid customer ID' });
  const hasName = req.body?.name !== undefined;
  const hasPhone = req.body?.phone !== undefined;
  const hasEmail = req.body?.email !== undefined;
  const hasNotes = req.body?.notes !== undefined;

  const existingRes = await pool.query('SELECT name, phone FROM customers WHERE id = $1 AND store_id = $2', [
    custId,
    req.user.store_id,
  ]);
  if (!existingRes.rows[0]) return res.status(404).json({ error: 'Customer not found' });
  const nextName = hasName ? text(req.body?.name, 120) : existingRes.rows[0].name;
  const nextPhone = hasPhone ? text(req.body?.phone, 40) : existingRes.rows[0].phone;
  if (!nextName && !nextPhone) {
    return res.status(400).json({ error: 'Customer must have at least a name or a phone number' });
  }

  try {
    const { rows } = await pool.query(
      `UPDATE customers SET
         name = $1,
         phone = $2,
         email = CASE WHEN $3::boolean THEN $4 ELSE email END,
         notes = CASE WHEN $5::boolean THEN $6 ELSE notes END
       WHERE id = $7 AND store_id = $8 RETURNING *`,
      [
        nextName,
        nextPhone,
        hasEmail,
        text(req.body?.email, 120),
        hasNotes,
        text(req.body?.notes, 500),
        custId,
        req.user.store_id,
      ]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Customer not found' });
    res.json(rows[0]);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'A customer with that phone number already exists' });
    throw err;
  }
});

// ---------------------------------------------------------------------------
// LOYALTY
// ---------------------------------------------------------------------------

/**
 * POST /api/customers/:id/loyalty — redeem or adjust points by hand.
 * Earning happens automatically on sync; this is the counter-side override for
 * "the customer wants to spend their points" and for corrections.
 */
router.post('/:id/loyalty', requireAuth, requireManager, async (req, res) => {
  const custId = parsePositiveInt(req.params.id);
  if (!custId) return res.status(400).json({ error: 'Invalid customer ID' });
  const type = ['redeem', 'adjustment'].includes(req.body?.type) ? req.body.type : null;
  if (!type) return res.status(400).json({ error: 'Type must be redeem or adjustment' });
  const rawPts = num(req.body?.points, 0);
  const magnitude = Math.abs(rawPts);
  if (!magnitude || magnitude > 10000000) return res.status(400).json({ error: 'Valid points value is required' });
  // Redeeming always removes; an adjustment may go either way.
  const delta = Math.round((type === 'redeem' ? -magnitude : rawPts) * 100) / 100;
  const loyaltyLocalId =
    text(req.body?.local_id, 128) || text(req.headers['x-idempotency-key'], 128) || null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query(
      `SELECT * FROM customers WHERE id=$1 AND store_id=$2 FOR UPDATE`,
      [custId, req.user.store_id]
    );
    if (!locked.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Customer not found' });
    }

    // Idempotency guard for offline outbox retries / double-clicks
    if (loyaltyLocalId) {
      const dup = await client.query(
        'SELECT 1 FROM loyalty_events WHERE store_id = $1 AND local_id = $2 LIMIT 1',
        [req.user.store_id, loyaltyLocalId]
      );
      if (dup.rows[0]) {
        await client.query('COMMIT');
        return res.json(locked.rows[0]);
      }
    }

    const balance = Number(locked.rows[0].loyalty_points);
    if (delta < 0 && balance + delta < 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Only ${balance} points available` });
    }

    const updated = await client.query(
      `UPDATE customers SET loyalty_points = loyalty_points + $1 WHERE id = $2 AND store_id = $3 RETURNING *`,
      [delta, custId, req.user.store_id]
    );
    await client.query(
      `INSERT INTO loyalty_events (store_id, customer_id, local_id, points, type, note, balance_after, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        req.user.store_id,
        custId,
        loyaltyLocalId,
        delta,
        type,
        text(req.body?.note, 200),
        updated.rows[0].loyalty_points,
        req.user.id,
      ]
    );
    await client.query('COMMIT');
    res.json(updated.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505' && loyaltyLocalId) {
      const latest = await pool.query('SELECT * FROM customers WHERE id = $1 AND store_id = $2', [
        custId,
        req.user.store_id,
      ]);
      if (latest.rows[0]) return res.json(latest.rows[0]);
    }
    console.error('Loyalty error:', err);
    res.status(500).json({ error: 'Could not update loyalty points' });
  } finally {
    client.release();
  }
});

module.exports = wrapRouter(router);
