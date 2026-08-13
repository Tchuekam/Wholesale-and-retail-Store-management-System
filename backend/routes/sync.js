const express = require('express');
const pool = require('../db');
const { requireAuth } = require('../middleware/auth');
const { applyStockMovement } = require('../lib/stock');

const router = express.Router();

const num = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

/**
 * Free text arriving from a till. Trimmed, whitespace-collapsed and bounded —
 * the columns are TEXT, so without a cap a broken client could write a sale row
 * of unlimited size. Empty becomes NULL rather than an empty string, so
 * "no customer given" is one value in the database instead of two.
 */
const text = (value, max) => {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/\s+/g, ' ').trim().slice(0, max);
  return cleaned || null;
};

const CUSTOMER_NAME_MAX = 120;
const CUSTOMER_PHONE_MAX = 40;

/**
 * POST /api/sync/sales
 *
 * Body: { sales: [ { local_id, receipt_number, device_id, seller_id, subtotal,
 *                    discount, total, payment_method, amount_paid, created_at,
 *                    items: [ { product_id, product_name, category_name,
 *                               quantity, unit_price, cost_price, subtotal } ] } ] }
 *
 * Idempotent on `local_id` (a UUID minted on the device). Re-sending after a
 * dropped connection returns `already_synced` and changes nothing, so the client
 * can retry forever without risk of double-counting a sale.
 */
router.post('/sales', requireAuth, async (req, res) => {
  const { sales } = req.body;
  if (!Array.isArray(sales) || sales.length === 0) {
    return res.status(400).json({ error: 'sales array required' });
  }
  if (sales.length > 200) {
    return res.status(413).json({ error: 'Too many sales in one batch — send at most 200' });
  }

  // A device can be shared between shifts: a sale queued by one seller may only
  // reach the server after a different seller has signed in. Attribute the sale
  // to whoever actually made it, as long as they belong to this store.
  const storeStaff = await pool.query('SELECT id FROM users WHERE store_id = $1', [req.user.store_id]);
  const validSellerIds = new Set(storeStaff.rows.map((r) => r.id));

  const results = [];
  const client = await pool.connect();
  try {
    for (const sale of sales) {
      try {
        if (!sale?.local_id) {
          results.push({ local_id: sale?.local_id ?? null, status: 'error', error: 'Missing local_id' });
          continue;
        }

        await client.query('BEGIN');

        const existing = await client.query('SELECT id, receipt_number FROM sales WHERE local_id = $1', [
          sale.local_id,
        ]);
        if (existing.rows[0]) {
          await client.query('COMMIT');
          results.push({
            local_id: sale.local_id,
            status: 'already_synced',
            server_id: existing.rows[0].id,
            receipt_number: existing.rows[0].receipt_number,
          });
          continue;
        }

        const items = (sale.items || []).filter((i) => i && i.product_name);
        if (items.length === 0) {
          await client.query('ROLLBACK');
          results.push({ local_id: sale.local_id, status: 'error', error: 'Sale has no items' });
          continue;
        }

        const sellerId = validSellerIds.has(Number(sale.seller_id)) ? Number(sale.seller_id) : req.user.id;

        // Current price floors, to audit any line that came in under one. A
        // device that has been offline may hold a floor the admin has since
        // raised; that sale is still accepted, just flagged.
        const productIds = items.map((i) => i.product_id).filter(Boolean);
        const floors = new Map();
        if (productIds.length) {
          const floorRows = await client.query(
            'SELECT id, min_price FROM products WHERE id = ANY($1::int[]) AND store_id = $2',
            [productIds, req.user.store_id]
          );
          floorRows.rows.forEach((r) => floors.set(r.id, r.min_price == null ? null : Number(r.min_price)));
        }
        const lineTotal = items.reduce((sum, i) => sum + num(i.subtotal, num(i.unit_price) * num(i.quantity)), 0);
        const subtotal = num(sale.subtotal, lineTotal);
        const discount = num(sale.discount, 0);
        const total = num(sale.total, subtotal - discount);

        const saleInsert = await client.query(
          `INSERT INTO sales
             (local_id, store_id, seller_id, subtotal, discount, total, payment_method,
              amount_paid, status, created_at, receipt_number, device_id, customer_name, customer_phone, synced_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'completed',$9,$10,$11,$12,$13, now())
           RETURNING id, receipt_number`,
          [
            sale.local_id,
            req.user.store_id,
            sellerId,
            subtotal,
            discount,
            total,
            sale.payment_method || 'cash',
            sale.amount_paid ?? total,
            sale.created_at || new Date().toISOString(),
            sale.receipt_number || null,
            sale.device_id || null,
            text(sale.customer_name, CUSTOMER_NAME_MAX),
            text(sale.customer_phone, CUSTOMER_PHONE_MAX),
          ]
        );
        const saleId = saleInsert.rows[0].id;

        for (const item of items) {
          const quantity = Math.abs(num(item.quantity, 0));
          if (!quantity) continue;
          const unitPrice = num(item.unit_price, 0);

          const floor = item.product_id ? (floors.get(Number(item.product_id)) ?? null) : null;
          // A hair of tolerance so floating-point noise is not reported as fraud.
          const belowFloor = floor != null && unitPrice < floor - 0.001;

          await client.query(
            `INSERT INTO sale_items
               (sale_id, product_id, product_name, category_name, quantity, unit_price,
                cost_price, subtotal, min_price, below_min_price)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
            [
              saleId,
              item.product_id || null,
              item.product_name,
              item.category_name || null,
              quantity,
              unitPrice,
              num(item.cost_price, 0),
              num(item.subtotal, unitPrice * quantity),
              floor,
              belowFloor,
            ]
          );

          if (belowFloor) {
            console.warn(
              `Sale ${sale.local_id}: "${item.product_name}" sold at ${unitPrice}, below the ${floor} floor`
            );
          }

          if (item.product_id) {
            // The product may have been deactivated or deleted since the device
            // last pulled the catalog — that must not fail an already-made sale.
            try {
              await applyStockMovement(client, {
                productId: item.product_id,
                storeId: req.user.store_id,
                type: 'sale',
                quantity: -quantity,
                note: `Sale ${sale.receipt_number || `#${saleId}`}`,
                userId: sellerId,
                saleId,
              });
            } catch (stockErr) {
              if (stockErr.status !== 404) throw stockErr;
              console.warn(`Sale ${sale.local_id}: product ${item.product_id} no longer in store, stock not adjusted`);
            }
          }
        }

        await client.query('COMMIT');
        results.push({
          local_id: sale.local_id,
          status: 'synced',
          server_id: saleId,
          receipt_number: saleInsert.rows[0].receipt_number,
        });
      } catch (err) {
        await client.query('ROLLBACK');

        // Two devices (or two overlapping pushes) raced on the same sale. The
        // unique index did its job — this is a success, not a failure.
        if (err.code === '23505') {
          const existing = await client.query('SELECT id FROM sales WHERE local_id = $1', [sale.local_id]);
          results.push({
            local_id: sale.local_id,
            status: 'already_synced',
            server_id: existing.rows[0]?.id ?? null,
          });
          continue;
        }

        console.error('Sync sale error for', sale?.local_id, err);
        results.push({ local_id: sale?.local_id ?? null, status: 'error', error: err.message });
      }
    }
    res.json({ results, synced_at: new Date().toISOString() });
  } finally {
    client.release();
  }
});

// GET /api/sync/catalog — everything a device needs to work fully offline
router.get('/catalog', requireAuth, async (req, res) => {
  const [products, categories, store, me] = await Promise.all([
    pool.query(
      `SELECT p.id, p.local_id, p.name, p.sku, p.barcode, p.category_id, p.price, p.min_price, p.cost,
              p.stock_quantity, p.unit, p.low_stock_threshold, p.supplier, p.image_url,
              p.active, p.updated_at, c.name AS category_name
       FROM products p LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.store_id = $1 AND p.active = true ORDER BY p.name ASC`,
      [req.user.store_id]
    ),
    pool.query(`SELECT id, name FROM categories WHERE store_id = $1 ORDER BY name ASC`, [req.user.store_id]),
    // Every column the login response returns, because the client caches this
    // over the profile saved at sign-in. Drop one here and the device loses it
    // 30 seconds after signing in — momo_number/om_number going missing takes
    // the Mobile Money sheet down with them.
    pool.query(
      `SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url
       FROM stores WHERE id = $1`,
      [req.user.store_id]
    ),
    pool.query(`SELECT id, name, role, active, max_discount_percent FROM users WHERE id = $1`, [req.user.id]),
  ]);

  // A deactivated account must stop working on the next sync, not on the next login.
  if (!me.rows[0] || !me.rows[0].active) {
    return res.status(401).json({ error: 'Account is no longer active' });
  }

  res.json({
    products: products.rows,
    categories: categories.rows,
    store: store.rows[0] || null,
    permissions: { max_discount_percent: Number(me.rows[0].max_discount_percent) || 0 },
    synced_at: new Date().toISOString(),
  });
});

module.exports = router;
