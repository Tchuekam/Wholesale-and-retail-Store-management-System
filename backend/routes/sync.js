const express = require('express');
const pool = require('../db');
const { requireAuth } = require('../middleware/auth');
const { applyStockMovement } = require('../lib/stock');
const { pointsForSale } = require('../lib/forecast');
const { wrapRouter } = require('../middleware/asyncHandler');

const router = express.Router();

const MAX_MONEY = 999999999.99;
const MAX_QUANTITY = 1000000;
const VALID_PAYMENT_METHODS = ['cash', 'momo', 'om', 'card', 'credit', 'other'];

const num = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const clampMoney = (value, fallback = 0) => {
  const n = num(value, fallback);
  return Math.max(0, Math.min(n, MAX_MONEY));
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
 * Resolve the free-text customer on a synced sale into a real profile, and keep
 * that profile's rollups current.
 *
 * The till stays deliberately dumb about customers: it captures a name and a
 * phone number and nothing else, so it needs no customer database to sell
 * offline. Identity is resolved here, on the server, where the whole history is.
 *
 * A phone number is the identity a shop actually has. Without one there is
 * nothing to match on — a walk-in called "Jean" is not necessarily last week's
 * "Jean" — so the sale keeps its text and links to nobody.
 *
 * Runs inside the caller's transaction. Never throws: a customer profile is a
 * nicety, and money that changed hands must be recorded even if this fails.
 */
async function linkCustomer(client, { storeId, saleId, name, phone, total, store, saleCreatedAt }) {
  if (!phone) return null;
  const purchaseTime = saleCreatedAt || new Date().toISOString();
  try {
    // ON CONFLICT makes this safe against two tills syncing the same new
    // customer at the same moment.
    const upsert = await client.query(
      `INSERT INTO customers (store_id, name, phone, first_purchase_at, last_purchase_at)
       VALUES ($1,$2,$3,$4::timestamptz,$4::timestamptz)
       ON CONFLICT (store_id, phone) WHERE phone IS NOT NULL AND phone <> ''
       DO UPDATE SET name = COALESCE(EXCLUDED.name, customers.name)
       RETURNING id`,
      [storeId, name, phone, purchaseTime]
    );
    const customerId = upsert.rows[0].id;

    await client.query(
      `UPDATE customers
       SET total_spent = total_spent + $1,
           visit_count = visit_count + 1,
           last_purchase_at = GREATEST(COALESCE(last_purchase_at, $2::timestamptz), $2::timestamptz),
           first_purchase_at = LEAST(COALESCE(first_purchase_at, $2::timestamptz), $2::timestamptz)
       WHERE id = $3`,
      [total, purchaseTime, customerId]
    );
    await client.query('UPDATE sales SET customer_id = $1 WHERE id = $2', [customerId, saleId]);

    // Loyalty, when the shop has switched it on.
    const points = pointsForSale(total, store);
    if (points > 0) {
      const bal = await client.query(
        `UPDATE customers SET loyalty_points = loyalty_points + $1 WHERE id = $2 RETURNING loyalty_points`,
        [points, customerId]
      );
      await client.query(
        `INSERT INTO loyalty_events (store_id, customer_id, sale_id, points, type, balance_after)
         VALUES ($1,$2,$3,$4,'earn',$5)`,
        [storeId, customerId, saleId, points, bal.rows[0].loyalty_points]
      );
    }
    return customerId;
  } catch (err) {
    console.warn(`[sync] could not link customer for sale ${saleId}:`, err.message);
    return null;
  }
}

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
  const storeStaff = await pool.query('SELECT id, role, max_discount_percent FROM users WHERE store_id = $1', [
    req.user.store_id,
  ]);
  const staffMap = new Map(storeStaff.rows.map((r) => [r.id, r]));

  // Loyalty settings are read once per batch rather than per sale — a till
  // pushing a day's backlog should not re-read them 200 times.
  const storeRow = await pool.query(
    'SELECT loyalty_enabled, loyalty_points_per_currency FROM stores WHERE id = $1',
    [req.user.store_id]
  );
  const storeSettings = storeRow.rows[0] || null;

  const results = [];
  const client = await pool.connect();
  try {
    for (const sale of sales) {
      try {
        if (!sale?.local_id) {
          results.push({ local_id: sale?.local_id ?? null, status: 'error', permanent: true, error: 'Missing local_id' });
          continue;
        }

        await client.query('BEGIN');

        const existing = await client.query(
          'SELECT id, receipt_number FROM sales WHERE local_id = $1 AND store_id = $2',
          [sale.local_id, req.user.store_id]
        );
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

        const rawItems = (sale.items || []).filter((i) => i && i.product_name);
        if (rawItems.length === 0) {
          await client.query('ROLLBACK');
          results.push({ local_id: sale.local_id, status: 'error', permanent: true, error: 'Sale has no items' });
          continue;
        }

        // Sanitized and mathematically validated line items
        const items = [];
        for (const raw of rawItems) {
          const qty = Math.min(Math.abs(num(raw.quantity, 0)), MAX_QUANTITY);
          if (qty <= 0) continue;
          const uPrice = clampMoney(raw.unit_price, 0);
          const cPrice = clampMoney(raw.cost_price, 0);
          const computedSub = Math.round(uPrice * qty * 100) / 100;
          const sub = uPrice > 0 ? clampMoney(computedSub, 0) : clampMoney(raw.subtotal, 0);
          items.push({
            ...raw,
            quantity: qty,
            unit_price: uPrice,
            cost_price: cPrice,
            subtotal: sub,
          });
        }

        if (items.length === 0) {
          await client.query('ROLLBACK');
          results.push({ local_id: sale.local_id, status: 'error', permanent: true, error: 'All items had 0 quantity' });
          continue;
        }

        // Prevent a seller from spoofing an admin/manager seller_id to bypass
        // their own max_discount_percent authorization. Only managers/admins or
        // shared paired devices may attribute queued shift sales to another staff id.
        const canAttributeOtherSeller =
          req.user.role === 'admin' || req.user.role === 'manager' || req.user.type === 'magida_device';
        const requestedSeller = canAttributeOtherSeller ? staffMap.get(Number(sale.seller_id)) : null;
        const actingUser = req.user?.id ? staffMap.get(req.user.id) : null;
        const sellerUser = requestedSeller || actingUser;
        const sellerId = sellerUser ? sellerUser.id : req.user.id || null;
        const maxAllowedDiscountPct =
          sellerUser?.role === 'admin' || sellerUser?.role === 'manager'
            ? 100
            : Number(sellerUser?.max_discount_percent ?? 0);

        // Current price floors & valid product IDs in this store
        const rawProductIds = items
          .map((i) => (Number.isInteger(Number(i.product_id)) && Number(i.product_id) > 0 ? Number(i.product_id) : null))
          .filter(Boolean);
        const validProductIds = new Set();
        const floors = new Map();
        if (rawProductIds.length) {
          const floorRows = await client.query(
            'SELECT id, min_price FROM products WHERE id = ANY($1::int[]) AND store_id = $2',
            [rawProductIds, req.user.store_id]
          );
          floorRows.rows.forEach((r) => {
            validProductIds.add(r.id);
            floors.set(r.id, r.min_price == null ? null : Number(r.min_price));
          });
        }

        const lineTotal = Math.round(items.reduce((sum, i) => sum + i.subtotal, 0) * 100) / 100;
        const subtotal = lineTotal > 0 ? clampMoney(lineTotal, 0) : clampMoney(sale.subtotal, 0);
        
        // Calculate max authorized discount based on seller permissions
        const maxAuthorizedDiscount = (subtotal * maxAllowedDiscountPct) / 100;
        const requestedDiscount = clampMoney(sale.discount, 0);
        // Cap discount so unauthorized client manipulation cannot bypass permissions
        const discount = Math.min(requestedDiscount, maxAuthorizedDiscount, subtotal);
        const total = Math.max(0, Math.round((subtotal - discount) * 100) / 100);
        const amountPaid = clampMoney(sale.amount_paid, total);
        const paymentMethod = VALID_PAYMENT_METHODS.includes(sale.payment_method) ? sale.payment_method : 'cash';
        const paymentReference = text(sale.payment_reference, 120);
        const paymentVerified = sale.payment_verified === undefined ? true : Boolean(sale.payment_verified);

        // Validate created_at upfront so a malformed client timestamp cannot trigger PG 22007 rollback
        const parsedCreatedAt = sale.created_at ? new Date(sale.created_at) : new Date();
        const createdAtIso = Number.isFinite(parsedCreatedAt.getTime())
          ? parsedCreatedAt.toISOString()
          : new Date().toISOString();

        const saleInsert = await client.query(
          `INSERT INTO sales
             (local_id, store_id, seller_id, subtotal, discount, total, payment_method,
              amount_paid, payment_reference, payment_verified, status, created_at,
              receipt_number, device_id, customer_name, customer_phone, synced_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'completed',$11,$12,$13,$14,$15, now())
           RETURNING id, receipt_number`,
          [
            sale.local_id,
            req.user.store_id,
            sellerId,
            subtotal,
            discount,
            total,
            paymentMethod,
            amountPaid,
            paymentReference,
            paymentVerified,
            createdAtIso,
            sale.receipt_number || null,
            sale.device_id || null,
            text(sale.customer_name, CUSTOMER_NAME_MAX),
            text(sale.customer_phone, CUSTOMER_PHONE_MAX),
          ]
        );
        const saleId = saleInsert.rows[0].id;

        for (const item of items) {
          const numericId =
            Number.isInteger(Number(item.product_id)) && Number(item.product_id) > 0 ? Number(item.product_id) : null;
          const resolvedProductId = numericId && validProductIds.has(numericId) ? numericId : null;
          const floor = resolvedProductId ? (floors.get(resolvedProductId) ?? null) : null;
          const belowFloor = floor != null && item.unit_price < floor - 0.001;

          if (resolvedProductId) {
            try {
              await applyStockMovement(client, {
                productId: resolvedProductId,
                storeId: req.user.store_id,
                type: 'sale',
                quantity: -item.quantity,
                note: `Sale ${sale.receipt_number || `#${saleId}`}`,
                userId: sellerId,
                saleId,
              });
            } catch (stockErr) {
              if (stockErr.status !== 404) throw stockErr;
              console.warn(`Sale ${sale.local_id}: product ${resolvedProductId} no longer in store, stock not adjusted`);
            }
          }

          await client.query(
            `INSERT INTO sale_items
               (sale_id, product_id, product_name, category_name, quantity, unit_price,
                cost_price, subtotal, min_price, below_min_price)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
            [
              saleId,
              resolvedProductId,
              text(item.product_name, 200) || 'Unknown item',
              text(item.category_name, 100),
              item.quantity,
              item.unit_price,
              item.cost_price,
              item.subtotal,
              floor,
              belowFloor,
            ]
          );
        }

        // Turn the typed customer details into a profile with history, and award
        // loyalty points if the shop uses them. Inside the same transaction, so
        // a sale and its customer record can never disagree.
        await linkCustomer(client, {
          storeId: req.user.store_id,
          saleId,
          name: text(sale.customer_name, CUSTOMER_NAME_MAX),
          phone: text(sale.customer_phone, CUSTOMER_PHONE_MAX),
          total,
          store: storeSettings,
          saleCreatedAt: createdAtIso,
        });

        await client.query('COMMIT');
        results.push({
          local_id: sale.local_id,
          status: 'synced',
          server_id: saleId,
          receipt_number: saleInsert.rows[0].receipt_number,
        });
      } catch (err) {
        await client.query('ROLLBACK');

        if (err.code === '23505') {
          const existing = await client.query(
            'SELECT id, receipt_number FROM sales WHERE local_id = $1 AND store_id = $2',
            [sale.local_id, req.user.store_id]
          );
          if (!existing.rows[0]) {
            results.push({ local_id: sale.local_id, status: 'error', error: 'Duplicate sale identifier conflict' });
            continue;
          }
          results.push({
            local_id: sale.local_id,
            status: 'already_synced',
            server_id: existing.rows[0]?.id ?? null,
            receipt_number: existing.rows[0]?.receipt_number ?? null,
          });
          continue;
        }

        console.error('Sync sale error for', sale?.local_id, err);
        results.push({ local_id: sale?.local_id ?? null, status: 'error', error: 'Failed to sync sale' });
      }
    }
    res.json({ results, synced_at: new Date().toISOString() });
  } finally {
    client.release();
  }
});

// GET /api/sync/catalog — everything a device needs to work fully offline
router.get('/catalog', requireAuth, async (req, res) => {
  const isDeviceToken = req.user.type === 'magida_device';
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
    pool.query(
      `SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, logo_url
       FROM stores WHERE id = $1`,
      [req.user.store_id]
    ),
    isDeviceToken
      ? Promise.resolve({ rows: [{ active: true, max_discount_percent: 0 }] })
      : pool.query(`SELECT id, name, role, active, max_discount_percent FROM users WHERE id = $1`, [req.user.id]),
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

module.exports = wrapRouter(router);
