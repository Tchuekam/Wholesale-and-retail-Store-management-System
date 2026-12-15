const express = require('express');
const crypto = require('crypto');
const pool = require('../db');
const { requireAuth, requireAdmin, timingSafeHexEquals } = require('../middleware/auth');
const { wrapRouter, isSafeImageUrl } = require('../middleware/asyncHandler');

const RAW_TZ = process.env.REPORT_TZ || 'Africa/Douala';
const TZ = /^[A-Za-z0-9_+\-/]{1,64}$/.test(RAW_TZ) ? RAW_TZ : 'UTC';

function localBackupDate() {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function safeIsoTimestamp(value) {
  if (!value) return new Date().toISOString();
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

const router = express.Router();

function computeChecksum(data) {
  return crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

// GET /api/backup/status
router.get('/status', requireAuth, requireAdmin, async (req, res) => {
  try {
    const storeId = req.user.store_id;
    const [products, sales, movements, staff, suppliers, customers] = await Promise.all([
      pool.query('SELECT COUNT(*) FROM products WHERE store_id = $1', [storeId]),
      pool.query('SELECT COUNT(*), MAX(created_at) as last_sale FROM sales WHERE store_id = $1', [storeId]),
      pool.query('SELECT COUNT(*) FROM stock_movements WHERE store_id = $1', [storeId]),
      pool.query('SELECT COUNT(*) FROM users WHERE store_id = $1', [storeId]),
      pool.query('SELECT COUNT(*) FROM suppliers WHERE store_id = $1', [storeId]),
      pool.query('SELECT COUNT(*) FROM customers WHERE store_id = $1', [storeId]),
    ]);

    res.json({
      store_id: storeId,
      product_count: parseInt(products.rows[0].count, 10),
      sales_count: parseInt(sales.rows[0].count, 10),
      last_sale_at: sales.rows[0].last_sale,
      stock_movements_count: parseInt(movements.rows[0].count, 10),
      staff_count: parseInt(staff.rows[0].count, 10),
      suppliers_count: parseInt(suppliers.rows[0].count, 10),
      customers_count: parseInt(customers.rows[0].count, 10),
      system_time: new Date().toISOString(),
    });
  } catch (err) {
    console.error('Backup status error:', err);
    res.status(500).json({ error: 'Failed to retrieve backup status' });
  }
});

// GET /api/backup/export — Download 1-click full JSON backup
router.get('/export', requireAuth, requireAdmin, async (req, res) => {
  try {
    const storeId = req.user.store_id;

    const [storeRes, categoriesRes, productsRes, stockRes, salesRes, saleItemsRes, usersRes, suppliersRes, customersRes, expensesRes] =
      await Promise.all([
        pool.query('SELECT * FROM stores WHERE id = $1', [storeId]),
        pool.query('SELECT * FROM categories WHERE store_id = $1 ORDER BY id ASC', [storeId]),
        pool.query('SELECT * FROM products WHERE store_id = $1 ORDER BY id ASC', [storeId]),
        pool.query('SELECT * FROM stock_movements WHERE store_id = $1 ORDER BY id ASC', [storeId]),
        pool.query('SELECT * FROM sales WHERE store_id = $1 ORDER BY id ASC', [storeId]),
        pool.query(
          `SELECT si.* FROM sale_items si
           JOIN sales s ON s.id = si.sale_id
           WHERE s.store_id = $1 ORDER BY si.id ASC`,
          [storeId]
        ),
        pool.query('SELECT id, name, email, role, active, max_discount_percent FROM users WHERE store_id = $1', [
          storeId,
        ]),
        pool.query('SELECT * FROM suppliers WHERE store_id = $1 ORDER BY id ASC', [storeId]),
        pool.query('SELECT * FROM customers WHERE store_id = $1 ORDER BY id ASC', [storeId]),
        pool.query('SELECT * FROM expenses WHERE store_id = $1 ORDER BY id ASC', [storeId]),
      ]);

    const backupData = {
      store: storeRes.rows[0],
      categories: categoriesRes.rows,
      products: productsRes.rows,
      suppliers: suppliersRes.rows,
      customers: customersRes.rows,
      expenses: expensesRes.rows,
      stock_movements: stockRes.rows,
      sales: salesRes.rows,
      sale_items: saleItemsRes.rows,
      staff: usersRes.rows,
    };

    const checksum = computeChecksum(backupData);

    const snapshot = {
      magida_backup_version: '1.0',
      exported_at: new Date().toISOString(),
      store_id: storeId,
      store_name: storeRes.rows[0]?.name || 'Magida Store',
      checksum,
      data: backupData,
    };

    res.setHeader('Content-Type', 'application/json');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="magida-backup-${storeId}-${localBackupDate()}.json"`
    );
    res.json(snapshot);
  } catch (err) {
    console.error('Backup export error:', err);
    res.status(500).json({ error: 'Failed to generate backup export' });
  }
});

// POST /api/backup/import — Restore from JSON backup file
router.post('/import', requireAuth, requireAdmin, async (req, res) => {
  const snapshot = req.body?.snapshot || req.body;
  if (!snapshot?.data || typeof snapshot.data !== 'object' || !snapshot?.magida_backup_version) {
    return res.status(400).json({ error: 'Invalid Magida backup format' });
  }

  // Verify SHA-256 integrity checksum whenever supplied so corrupted or tampered
  // backup files cannot silently pollute store data.
  if (snapshot.checksum !== undefined && snapshot.checksum !== null) {
    const expected = computeChecksum(snapshot.data);
    if (!timingSafeHexEquals(String(snapshot.checksum), expected)) {
      return res.status(400).json({ error: 'Backup integrity check failed (checksum mismatch). File may be corrupted.' });
    }
  }

  const {
    store,
    categories = [],
    products = [],
    suppliers = [],
    customers = [],
    expenses = [],
    sales = [],
    sale_items = [],
    stock_movements = [],
  } = snapshot.data;

  if (
    !Array.isArray(categories) ||
    !Array.isArray(products) ||
    !Array.isArray(suppliers) ||
    !Array.isArray(customers) ||
    !Array.isArray(expenses) ||
    !Array.isArray(sales) ||
    !Array.isArray(sale_items) ||
    !Array.isArray(stock_movements)
  ) {
    return res.status(400).json({ error: 'Malformed backup data collections' });
  }
  const storeId = req.user.store_id;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Update store details if present (including payment numbers & safe logo)
    if (store) {
      const safeLogo =
        store.logo_url !== undefined && isSafeImageUrl(store.logo_url) ? store.logo_url : null;
      await client.query(
        `UPDATE stores SET
           name = COALESCE($1, name),
           phone = COALESCE($2, phone),
           address = COALESCE($3, address),
           currency = COALESCE($4, currency),
           receipt_footer = COALESCE($5, receipt_footer),
           email = COALESCE($6, email),
           momo_number = COALESCE($7, momo_number),
           om_number = COALESCE($8, om_number),
           logo_url = COALESCE($9, logo_url)
         WHERE id = $10`,
        [
          store.name ?? null,
          store.phone ?? null,
          store.address ?? null,
          store.currency ?? null,
          store.receipt_footer ?? null,
          store.email ?? null,
          store.momo_number ?? null,
          store.om_number ?? null,
          safeLogo,
          storeId,
        ]
      );
    }

    // Suppliers map (old id -> new id)
    const supplierMap = new Map();
    for (const sup of suppliers) {
      const existing = await client.query(
        'SELECT id FROM suppliers WHERE store_id = $1 AND lower(name) = lower($2)',
        [storeId, sup.name]
      );
      if (existing.rows[0]) {
        supplierMap.set(sup.id, existing.rows[0].id);
      } else {
        const inserted = await client.query(
          `INSERT INTO suppliers (store_id, name, phone, email, address, notes, lead_time_days, active)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [
            storeId,
            sup.name,
            sup.phone || null,
            sup.email || null,
            sup.address || null,
            sup.notes || null,
            sup.lead_time_days || 3,
            sup.active !== false,
          ]
        );
        supplierMap.set(sup.id, inserted.rows[0].id);
      }
    }

    // Customers map (old id -> new id), deduplicated by local_id, phone, or exact name
    const customerMap = new Map();
    for (const cust of customers) {
      let existingCustId = null;
      if (cust.local_id) {
        const byLocal = await client.query(
          'SELECT id FROM customers WHERE store_id = $1 AND local_id = $2',
          [storeId, String(cust.local_id)]
        );
        if (byLocal.rows[0]) existingCustId = byLocal.rows[0].id;
      }
      if (!existingCustId && cust.phone) {
        const existing = await client.query('SELECT id FROM customers WHERE store_id = $1 AND phone = $2', [
          storeId,
          cust.phone,
        ]);
        if (existing.rows[0]) existingCustId = existing.rows[0].id;
      }
      if (!existingCustId && !cust.phone && cust.name) {
        const byName = await client.query(
          'SELECT id FROM customers WHERE store_id = $1 AND phone IS NULL AND lower(name) = lower($2) LIMIT 1',
          [storeId, cust.name]
        );
        if (byName.rows[0]) existingCustId = byName.rows[0].id;
      }
      if (existingCustId) {
        customerMap.set(cust.id, existingCustId);
        continue;
      }

      const custLocalId = cust.local_id ? String(cust.local_id) : null;
      const inserted = await client.query(
        `INSERT INTO customers
           (store_id, local_id, name, phone, email, total_spent, visit_count, loyalty_points, notes, active, created_at, last_purchase_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
        [
          storeId,
          custLocalId,
          cust.name || null,
          cust.phone || null,
          cust.email || null,
          cust.total_spent || 0,
          cust.visit_count || 0,
          cust.loyalty_points || 0,
          cust.notes || null,
          cust.active !== false,
          safeIsoTimestamp(cust.created_at),
          cust.last_purchase_at ? safeIsoTimestamp(cust.last_purchase_at) : null,
        ]
      );
      customerMap.set(cust.id, inserted.rows[0].id);
    }

    // Categories map (old id -> new id)
    const categoryMap = new Map();
    for (const cat of categories) {
      const existing = await client.query(
        'SELECT id FROM categories WHERE store_id = $1 AND lower(name) = lower($2)',
        [storeId, cat.name]
      );
      if (existing.rows[0]) {
        categoryMap.set(cat.id, existing.rows[0].id);
      } else {
        const inserted = await client.query(
          'INSERT INTO categories (store_id, name) VALUES ($1, $2) RETURNING id',
          [storeId, cat.name]
        );
        categoryMap.set(cat.id, inserted.rows[0].id);
      }
    }

    // Products map (old id -> new id)
    const productMap = new Map();
    for (const prod of products) {
      const catId = prod.category_id ? (categoryMap.get(prod.category_id) ?? null) : null;

      // Check if product already exists in this store by local_id or SKU
      let existingProd = null;
      if (prod.local_id) {
        const byLocalId = await client.query('SELECT id FROM products WHERE store_id = $1 AND local_id = $2', [
          storeId,
          prod.local_id,
        ]);
        if (byLocalId.rows[0]) existingProd = byLocalId.rows[0];
      }
      if (!existingProd && prod.sku) {
        const bySku = await client.query('SELECT id FROM products WHERE store_id = $1 AND lower(sku) = lower($2)', [
          storeId,
          prod.sku,
        ]);
        if (bySku.rows[0]) existingProd = bySku.rows[0];
      }

      if (existingProd) {
        await client.query(
          `UPDATE products SET
             name = $1,
             barcode = $2,
             sku = $3,
             category_id = $4,
             price = $5,
             min_price = $6,
             cost = $7,
             stock_quantity = $8,
             unit = $9,
             low_stock_threshold = $10,
             supplier = $11,
             active = $12,
             updated_at = now()
           WHERE id = $13 AND store_id = $14`,
          [
            prod.name,
            prod.barcode || null,
            prod.sku || null,
            catId,
            prod.price || 0,
            prod.min_price || prod.price || 0,
            prod.cost || 0,
            prod.stock_quantity || 0,
            prod.unit || 'pcs',
            prod.low_stock_threshold || 5,
            prod.supplier || null,
            prod.active !== false,
            existingProd.id,
            storeId,
          ]
        );
        productMap.set(prod.id, existingProd.id);
      } else {
        let targetLocalId = prod.local_id || crypto.randomUUID();
        const conflictCheck = await client.query('SELECT id FROM products WHERE local_id = $1', [targetLocalId]);
        if (conflictCheck.rows[0]) {
          targetLocalId = crypto.randomUUID();
        }

        const inserted = await client.query(
          `INSERT INTO products
             (local_id, store_id, name, barcode, sku, category_id, price, min_price, cost, stock_quantity, unit, low_stock_threshold, supplier, active)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
           RETURNING id`,
          [
            targetLocalId,
            storeId,
            prod.name,
            prod.barcode || null,
            prod.sku || null,
            catId,
            prod.price || 0,
            prod.min_price || prod.price || 0,
            prod.cost || 0,
            prod.stock_quantity || 0,
            prod.unit || 'pcs',
            prod.low_stock_threshold || 5,
            prod.supplier || null,
            prod.active !== false,
          ]
        );
        if (inserted.rows[0]) {
          productMap.set(prod.id, inserted.rows[0].id);
        }
      }
    }

    // Restore stock movements (idempotent: never duplicate movements on re-import)
    let restoredMovementsCount = 0;
    let processedMovementsCount = 0;
    for (const mov of stock_movements) {
      const mappedProdId = mov.product_id ? (productMap.get(mov.product_id) ?? null) : null;
      if (!mappedProdId) continue;
      processedMovementsCount++;

      const movType = mov.type || 'adjustment';
      const movQty = Number(mov.quantity) || 0;
      const movCreatedAt = safeIsoTimestamp(mov.created_at);
      const movLocalId = mov.local_id ? String(mov.local_id) : null;

      if (movLocalId) {
        const existingByLocal = await client.query(
          'SELECT id FROM stock_movements WHERE store_id = $1 AND local_id = $2 LIMIT 1',
          [storeId, movLocalId]
        );
        if (existingByLocal.rows[0]) continue;
      } else {
        const existingByFingerprint = await client.query(
          `SELECT id FROM stock_movements
           WHERE store_id = $1 AND product_id = $2 AND type = $3 AND quantity = $4
             AND date_trunc('milliseconds', created_at) = date_trunc('milliseconds', $5::timestamptz)
           LIMIT 1`,
          [storeId, mappedProdId, movType, movQty, movCreatedAt]
        );
        if (existingByFingerprint.rows[0]) continue;
      }

      await client.query(
        `INSERT INTO stock_movements
           (store_id, local_id, product_id, type, quantity, note, created_by, created_at, balance_after)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          storeId,
          movLocalId,
          mappedProdId,
          movType,
          movQty,
          mov.note || 'Restored from backup',
          req.user.id,
          movCreatedAt,
          mov.balance_after ?? null,
        ]
      );
      restoredMovementsCount++;
    }

    // Sales and Sale Items
    let restoredSalesCount = 0;
    for (const sale of sales) {
      if (!sale.local_id) continue;
      let targetSaleLocalId = sale.local_id;
      const existingSale = await client.query('SELECT id, store_id FROM sales WHERE local_id = $1', [targetSaleLocalId]);
      if (existingSale.rows[0]) {
        if (existingSale.rows[0].store_id === storeId) {
          continue; // Already restored for this store
        } else {
          targetSaleLocalId = crypto.randomUUID(); // Fresh local_id for imported store
        }
      }

      const mappedCustId = sale.customer_id ? (customerMap.get(sale.customer_id) ?? null) : null;

      const insertedSale = await client.query(
        `INSERT INTO sales
           (local_id, store_id, seller_id, customer_id, subtotal, discount, total, payment_method, amount_paid, payment_reference, payment_verified, status, created_at, receipt_number, device_id, customer_name, customer_phone, synced_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, now())
         RETURNING id`,
        [
          targetSaleLocalId,
          storeId,
          req.user.id,
          mappedCustId,
          sale.subtotal ?? sale.total,
          sale.discount || 0,
          sale.total,
          sale.payment_method || 'cash',
          sale.amount_paid ?? sale.total,
          sale.payment_reference || null,
          sale.payment_verified !== false,
          sale.status || 'completed',
          safeIsoTimestamp(sale.created_at),
          sale.receipt_number || null,
          sale.device_id || null,
          sale.customer_name || null,
          sale.customer_phone || null,
        ]
      );
      const newSaleId = insertedSale.rows[0].id;
      restoredSalesCount++;

      // Insert matching sale items
      const items = sale_items.filter((i) => i.sale_id === sale.id);
      for (const item of items) {
        const newProductId = item.product_id ? (productMap.get(item.product_id) ?? null) : null;
        await client.query(
          `INSERT INTO sale_items
             (sale_id, product_id, product_name, category_name, quantity, unit_price, cost_price, subtotal)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            newSaleId,
            newProductId,
            item.product_name,
            item.category_name || null,
            item.quantity,
            item.unit_price,
            item.cost_price || 0,
            item.subtotal,
          ]
        );
      }
    }

    // Restore expenses
    let restoredExpensesCount = 0;
    for (const exp of expenses) {
      let expLocalId = exp.local_id || crypto.randomUUID();
      const expCheck = await client.query('SELECT id, store_id FROM expenses WHERE local_id = $1', [expLocalId]);
      if (expCheck.rows[0] && expCheck.rows[0].store_id !== storeId) {
        expLocalId = crypto.randomUUID();
      }
      await client.query(
        `INSERT INTO expenses
           (local_id, store_id, category, amount, description, seller_id, created_at, synced_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now())
         ON CONFLICT (local_id) DO UPDATE SET
           category = EXCLUDED.category,
           amount = EXCLUDED.amount,
           description = EXCLUDED.description
         WHERE expenses.store_id = EXCLUDED.store_id`,
        [
          expLocalId,
          storeId,
          exp.category || 'General',
          exp.amount || 0,
          exp.description || null,
          req.user.id,
          safeIsoTimestamp(exp.created_at),
        ]
      );
      restoredExpensesCount++;
    }

    await client.query('COMMIT');

    res.json({
      ok: true,
      restored: {
        categories_count: categories.length,
        products_count: products.length,
        suppliers_count: suppliers.length,
        customers_count: customers.length,
        expenses_count: restoredExpensesCount,
        stock_movements_count: processedMovementsCount,
        stock_movements_inserted: restoredMovementsCount,
        sales_count: restoredSalesCount,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Backup restore error:', err);
    res.status(500).json({ error: 'Backup restore failed' });
  } finally {
    client.release();
  }
});

module.exports = wrapRouter(router);
