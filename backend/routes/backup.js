const express = require('express');
const crypto = require('crypto');
const pool = require('../db');
const { requireAuth, requireAdmin, timingSafeHexEquals } = require('../middleware/auth');
const { wrapRouter, isSafeImageUrl, isValidIsoDate } = require('../middleware/asyncHandler');

const { STORE_TZ: TZ } = require('../lib/storeTime');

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

const DUE_STATUSES = new Set(['unpaid', 'partial', 'paid', 'cancelled']);
const DUE_PAYMENT_METHODS = new Set(['cash', 'momo', 'om', 'card', 'other']);
const MAX_MONEY = 999999999.99;

/** A money amount from a backup file: a number, never negative, two decimals. */
function backupMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(Math.round(n * 100) / 100, MAX_MONEY));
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

/** Store columns that never leave the server in a backup file. */
const STORE_FIELDS_NOT_EXPORTED = ['vision_gemini_key', 'vision_groq_key', 'notes', 'suspended_reason'];

// GET /api/backup/export — Download 1-click full JSON backup
router.get('/export', requireAuth, requireAdmin, async (req, res) => {
  try {
    const storeId = req.user.store_id;

    const [
      storeRes,
      categoriesRes,
      productsRes,
      stockRes,
      salesRes,
      saleItemsRes,
      usersRes,
      suppliersRes,
      customersRes,
      expensesRes,
      duesRes,
      duePaymentsRes,
      proformasRes,
      proformaItemsRes,
      agentMemoriesRes,
    ] =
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
        // What the store owes its suppliers and what customers owe it, with
        // every payment made against each.
        pool.query('SELECT * FROM dues WHERE store_id = $1 ORDER BY id ASC', [storeId]),
        pool.query('SELECT * FROM due_payments WHERE store_id = $1 ORDER BY id ASC', [storeId]),
        pool
          .query('SELECT * FROM proformas WHERE store_id = $1 ORDER BY id ASC', [storeId])
          .catch((e) => (e?.code === '42P01' ? { rows: [] } : Promise.reject(e))),
        pool
          .query(
            `SELECT pi.* FROM proforma_items pi
             JOIN proformas p ON p.id = pi.proforma_id
             WHERE p.store_id = $1 ORDER BY pi.id ASC`,
            [storeId]
          )
          .catch((e) => (e?.code === '42P01' ? { rows: [] } : Promise.reject(e))),
        pool
          .query('SELECT memory_key, memory_value, updated_at FROM agent_memories WHERE store_id = $1 ORDER BY memory_key ASC', [storeId])
          .catch((e) => (e?.code === '42P01' ? { rows: [] } : Promise.reject(e))),
      ]);

    // A backup is a file the owner downloads, emails and leaves on USB sticks.
    // Third-party API keys and the platform operator's own notes about the
    // store do not belong in it.
    const storeRow = storeRes.rows[0] ? { ...storeRes.rows[0] } : null;
    if (storeRow) {
      for (const field of STORE_FIELDS_NOT_EXPORTED) delete storeRow[field];
    }

    const backupData = {
      store: storeRow,
      categories: categoriesRes.rows,
      products: productsRes.rows,
      suppliers: suppliersRes.rows,
      customers: customersRes.rows,
      expenses: expensesRes.rows,
      dues: duesRes.rows,
      due_payments: duePaymentsRes.rows,
      proformas: proformasRes.rows,
      proforma_items: proformaItemsRes.rows,
      agent_memories: agentMemoriesRes.rows,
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
    dues = [],
    due_payments = [],
    proformas = [],
    proforma_items = [],
    agent_memories = [],
  } = snapshot.data;

  if (
    !Array.isArray(categories) ||
    !Array.isArray(products) ||
    !Array.isArray(suppliers) ||
    !Array.isArray(customers) ||
    !Array.isArray(expenses) ||
    !Array.isArray(sales) ||
    !Array.isArray(sale_items) ||
    !Array.isArray(stock_movements) ||
    !Array.isArray(dues) ||
    !Array.isArray(due_payments) ||
    !Array.isArray(proformas) ||
    !Array.isArray(proforma_items) ||
    !Array.isArray(agent_memories)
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
      if (!existingProd && prod.barcode) {
        const byBarcode = await client.query('SELECT id FROM products WHERE store_id = $1 AND barcode = $2 LIMIT 1', [
          storeId,
          String(prod.barcode),
        ]);
        if (byBarcode.rows[0]) existingProd = byBarcode.rows[0];
      }
      // Files from before every product had an id: recognise the product by
      // its name rather than add a copy of it on each restore.
      if (!existingProd && !prod.local_id && prod.name) {
        const byName = await client.query(
          'SELECT id FROM products WHERE store_id = $1 AND lower(name) = lower($2) ORDER BY id LIMIT 1',
          [storeId, prod.name]
        );
        if (byName.rows[0]) existingProd = byName.rows[0];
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
            prod.low_stock_threshold ?? 5,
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
            prod.low_stock_threshold ?? 5,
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

    // Sales and Sale Items.
    //
    // Credit each restored sale to the person who made it when they exist in
    // this store, matched by id and then by the email in the backup's staff
    // list; only sales whose seller cannot be found fall back to the admin
    // running the restore.
    const backupStaff = Array.isArray(snapshot.data.staff) ? snapshot.data.staff : [];
    const backupStaffEmail = new Map(
      backupStaff.filter((u) => u && u.id && u.email).map((u) => [Number(u.id), String(u.email).toLowerCase()])
    );
    const localStaff = await client.query('SELECT id, lower(email) AS email FROM users WHERE store_id = $1', [storeId]);
    const localStaffIds = new Set(localStaff.rows.map((u) => u.id));
    const localStaffByEmail = new Map(localStaff.rows.map((u) => [u.email, u.id]));
    const resolveRestoredSeller = (sellerId) => {
      const id = Number(sellerId);
      if (!Number.isInteger(id) || id <= 0) return req.user.id;
      const email = backupStaffEmail.get(id);
      if (email && localStaffByEmail.has(email)) return localStaffByEmail.get(email);
      if (!email && localStaffIds.has(id)) return id;
      return req.user.id;
    };

    // One pass to index the lines by sale, instead of scanning every line for
    // every sale: a year of trading is tens of thousands of each.
    const itemsBySale = new Map();
    for (const item of sale_items) {
      if (!item || item.sale_id === undefined || item.sale_id === null) continue;
      const key = String(item.sale_id);
      if (!itemsBySale.has(key)) itemsBySale.set(key, []);
      itemsBySale.get(key).push(item);
    }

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
           (local_id, store_id, seller_id, customer_id, subtotal, discount, total, payment_method, amount_paid, payment_reference, payment_verified, status, created_at, receipt_number, device_id, customer_name, customer_phone, synced_at, discount_over_limit)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, now(), $18)
         RETURNING id`,
        [
          targetSaleLocalId,
          storeId,
          resolveRestoredSeller(sale.seller_id),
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
          sale.discount_over_limit === true,
        ]
      );
      const newSaleId = insertedSale.rows[0].id;
      restoredSalesCount++;

      // Insert matching sale items
      const items = itemsBySale.get(String(sale.id)) || [];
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

    // Credit ledger. A due this store already holds (same local id) is left
    // as it is, payments included, so restoring the same file twice changes
    // nothing. Amounts and status are taken from the backup, and so are the
    // payments that explain them.
    const paymentsByDue = new Map();
    for (const payment of due_payments) {
      if (!payment || payment.due_id === undefined || payment.due_id === null) continue;
      const key = String(payment.due_id);
      if (!paymentsByDue.has(key)) paymentsByDue.set(key, []);
      paymentsByDue.get(key).push(payment);
    }

    let restoredDuesCount = 0;
    let restoredDuePaymentsCount = 0;
    for (const due of dues) {
      const partyName = typeof due?.party_name === 'string' ? due.party_name.trim().slice(0, 120) : '';
      if (!partyName) continue;

      const dueType = due.due_type === 'receivable' ? 'receivable' : 'payable';
      const createdAt = safeIsoTimestamp(due.created_at);
      const totalAmount = backupMoney(due.total_amount);
      let dueLocalId = due.local_id ? String(due.local_id) : null;

      if (dueLocalId) {
        const existing = await client.query('SELECT id, store_id FROM dues WHERE local_id = $1', [dueLocalId]);
        if (existing.rows[0]) {
          if (existing.rows[0].store_id === storeId) continue;
          dueLocalId = crypto.randomUUID(); // the same file restored into another store
        }
      } else {
        const existing = await client.query(
          `SELECT id FROM dues
           WHERE store_id = $1 AND due_type = $2 AND party_name = $3 AND total_amount = $4
             AND date_trunc('milliseconds', created_at) = date_trunc('milliseconds', $5::timestamptz)
           LIMIT 1`,
          [storeId, dueType, partyName, totalAmount, createdAt]
        );
        if (existing.rows[0]) continue;
        dueLocalId = crypto.randomUUID();
      }

      const amountPaid = Math.min(backupMoney(due.amount_paid), totalAmount);
      const balanceDue = backupMoney(due.balance_due ?? totalAmount - amountPaid);
      const status = DUE_STATUSES.has(due.status)
        ? due.status
        : balanceDue <= 0
          ? 'paid'
          : amountPaid > 0
            ? 'partial'
            : 'unpaid';

      const insertedDue = await client.query(
        `INSERT INTO dues
           (local_id, store_id, due_type, party_name, party_phone, supplier_id, customer_id,
            reference, total_amount, amount_paid, balance_due, status, due_date, note,
            created_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
         RETURNING id`,
        [
          dueLocalId,
          storeId,
          dueType,
          partyName,
          due.party_phone ? String(due.party_phone).slice(0, 40) : null,
          due.supplier_id ? (supplierMap.get(due.supplier_id) ?? null) : null,
          due.customer_id ? (customerMap.get(due.customer_id) ?? null) : null,
          due.reference ? String(due.reference).slice(0, 80) : null,
          totalAmount,
          amountPaid,
          balanceDue,
          status,
          isValidIsoDate(due.due_date) ? due.due_date.trim() : null,
          due.note ? String(due.note).slice(0, 300) : null,
          resolveRestoredSeller(due.created_by),
          createdAt,
          safeIsoTimestamp(due.updated_at || due.created_at),
        ]
      );
      const newDueId = insertedDue.rows[0].id;
      restoredDuesCount++;

      for (const payment of paymentsByDue.get(String(due.id)) || []) {
        const amount = backupMoney(payment.amount);
        if (amount <= 0) continue;
        await client.query(
          `INSERT INTO due_payments (store_id, due_id, amount, payment_method, reference, note, paid_at, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            storeId,
            newDueId,
            amount,
            DUE_PAYMENT_METHODS.has(payment.payment_method) ? payment.payment_method : 'cash',
            payment.reference ? String(payment.reference).slice(0, 80) : null,
            payment.note ? String(payment.note).slice(0, 240) : null,
            safeIsoTimestamp(payment.paid_at),
            resolveRestoredSeller(payment.created_by),
          ]
        );
        restoredDuePaymentsCount++;
      }
    }

    // Restore saved proformas & items (idempotent on local_id)
    const itemsByProforma = new Map();
    for (const pi of proforma_items) {
      if (!pi || pi.proforma_id === undefined || pi.proforma_id === null) continue;
      const key = String(pi.proforma_id);
      if (!itemsByProforma.has(key)) itemsByProforma.set(key, []);
      itemsByProforma.get(key).push(pi);
    }

    let restoredProformasCount = 0;
    for (const pf of proformas) {
      if (!pf?.proforma_number) continue;
      let pfLocalId = pf.local_id ? String(pf.local_id) : null;
      if (pfLocalId) {
        const existing = await client.query('SELECT id, store_id FROM proformas WHERE local_id = $1', [pfLocalId]);
        if (existing.rows[0]) {
          if (existing.rows[0].store_id === storeId) continue;
          pfLocalId = crypto.randomUUID();
        }
      } else {
        pfLocalId = crypto.randomUUID();
      }
      const pfStatus = ['open', 'converted', 'cancelled'].includes(pf.status) ? pf.status : 'open';
      const insPf = await client.query(
        `INSERT INTO proformas
           (local_id, store_id, proforma_number, seller_id, customer_name, customer_phone,
            subtotal, discount, total, valid_until, note, status, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         RETURNING id`,
        [
          pfLocalId,
          storeId,
          String(pf.proforma_number).slice(0, 64),
          resolveRestoredSeller(pf.seller_id),
          pf.customer_name ? String(pf.customer_name).slice(0, 120) : null,
          pf.customer_phone ? String(pf.customer_phone).slice(0, 40) : null,
          backupMoney(pf.subtotal ?? pf.total),
          backupMoney(pf.discount),
          backupMoney(pf.total),
          pf.valid_until ? safeIsoTimestamp(pf.valid_until) : null,
          pf.note ? String(pf.note).slice(0, 400) : null,
          pfStatus,
          safeIsoTimestamp(pf.created_at),
          pf.updated_at ? safeIsoTimestamp(pf.updated_at) : null,
        ]
      );
      const newPfId = insPf.rows[0].id;
      restoredProformasCount++;
      for (const item of itemsByProforma.get(String(pf.id)) || []) {
        const newProdId = item.product_id ? (productMap.get(item.product_id) ?? null) : null;
        await client.query(
          `INSERT INTO proforma_items
             (proforma_id, product_id, product_name, category_name, quantity, unit_price, subtotal)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [
            newPfId,
            newProdId,
            String(item.product_name || 'Item').slice(0, 200),
            item.category_name ? String(item.category_name).slice(0, 100) : null,
            Math.max(0.01, Number(item.quantity) || 1),
            backupMoney(item.unit_price),
            backupMoney(item.subtotal),
          ]
        );
      }
    }

    // Restore AI agent store memories
    let restoredMemoriesCount = 0;
    for (const mem of agent_memories) {
      const mKey = typeof mem?.memory_key === 'string' ? mem.memory_key.trim().toLowerCase().slice(0, 64) : '';
      const mVal = typeof mem?.memory_value === 'string' ? mem.memory_value.trim().slice(0, 400) : '';
      if (!mKey || !mVal) continue;
      await client.query(
        `INSERT INTO agent_memories (store_id, memory_key, memory_value, updated_by, updated_at)
         VALUES ($1,$2,$3,$4,now())
         ON CONFLICT (store_id, memory_key) DO UPDATE SET memory_value = EXCLUDED.memory_value, updated_at = now()`,
        [storeId, mKey, mVal, req.user.id]
      );
      restoredMemoriesCount++;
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
        dues_count: restoredDuesCount,
        due_payments_count: restoredDuePaymentsCount,
        proformas_count: restoredProformasCount,
        agent_memories_count: restoredMemoriesCount,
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
