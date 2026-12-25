const express = require('express');
const crypto = require('crypto');
const pool = require('../db');
const { requireAuth, requireAdmin, timingSafeHexEquals } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');
const { wrapRouter, isSafeImageUrl, isValidIsoDate } = require('../middleware/asyncHandler');

const backupRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: 'Too many backup/restore requests. Please wait before trying again.',
});

const { STORE_TZ: TZ } = require('../lib/storeTime');
const autoBackup = require('../lib/autoBackup');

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
const STOCK_MOVEMENT_TYPES = new Set(['initial', 'sale', 'restock', 'damage', 'loss', 'adjustment', 'return']);
const MAX_MONEY = 999999999.99;
const MAX_QTY = 999999;

/** A money amount from a backup file: a number, never negative, two decimals. */
function backupMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(Math.round(n * 100) / 100, MAX_MONEY));
}

function backupQty(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(Math.round(n * 100) / 100, MAX_QTY));
}

function backupSignedQty(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-MAX_QTY, Math.min(Math.round(n * 100) / 100, MAX_QTY));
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
const STORE_FIELDS_NOT_EXPORTED = [
  'vision_gemini_key',
  'vision_groq_key',
  'mercy_pay_api_key',
  'mercy_pay_webhook_secret',
  'notes',
  'suspended_reason',
];

/**
 * Everything a store owns, as one restorable snapshot: what the 1-click export
 * downloads and what the automatic daily backup (lib/autoBackup.js) writes.
 */
async function buildStoreSnapshot(storeId) {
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
    purchaseOrdersRes,
    purchaseOrderItemsRes,
    loyaltyEventsRes,
    scannedReceiptsRes,
    visualSignaturesRes,
    campaignsRes,
    auditLogsRes,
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
      pool
        .query('SELECT * FROM purchase_orders WHERE store_id = $1 ORDER BY id ASC', [storeId])
        .catch((e) => (e?.code === '42P01' ? { rows: [] } : Promise.reject(e))),
      pool
        .query(
          `SELECT poi.* FROM purchase_order_items poi
           JOIN purchase_orders po ON po.id = poi.purchase_order_id
           WHERE po.store_id = $1 ORDER BY poi.id ASC`,
          [storeId]
        )
        .catch((e) => (e?.code === '42P01' ? { rows: [] } : Promise.reject(e))),
      pool
        .query('SELECT * FROM loyalty_events WHERE store_id = $1 ORDER BY id ASC', [storeId])
        .catch((e) => (e?.code === '42P01' ? { rows: [] } : Promise.reject(e))),
      pool
        .query('SELECT * FROM scanned_receipts WHERE store_id = $1 ORDER BY id ASC', [storeId])
        .catch((e) => (e?.code === '42P01' ? { rows: [] } : Promise.reject(e))),
      pool
        .query('SELECT * FROM product_visual_signatures WHERE store_id = $1 ORDER BY id ASC', [storeId])
        .catch((e) => (e?.code === '42P01' ? { rows: [] } : Promise.reject(e))),
      pool
        .query('SELECT * FROM customer_campaigns WHERE store_id = $1 ORDER BY id ASC', [storeId])
        .catch((e) => (e?.code === '42P01' ? { rows: [] } : Promise.reject(e))),
      pool
        .query('SELECT * FROM audit_logs WHERE store_id = $1 ORDER BY id DESC LIMIT 5000', [storeId])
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
    purchase_orders: purchaseOrdersRes.rows,
    purchase_order_items: purchaseOrderItemsRes.rows,
    loyalty_events: loyaltyEventsRes.rows,
    scanned_receipts: scannedReceiptsRes.rows,
    product_visual_signatures: visualSignaturesRes.rows,
    customer_campaigns: campaignsRes.rows,
    audit_logs: auditLogsRes.rows.reverse(),
    stock_movements: stockRes.rows,
    sales: salesRes.rows,
    sale_items: saleItemsRes.rows,
    staff: usersRes.rows,
  };

  const checksum = computeChecksum(backupData);

  const snapshot = {
    magida_backup_version: '2.0',
    exported_at: new Date().toISOString(),
    store_id: storeId,
    store_name: storeRes.rows[0]?.name || 'Magida Store',
    checksum,
    data: backupData,
  };

  return snapshot;
}

// GET /api/backup/export — Download 1-click full JSON backup
router.get('/export', requireAuth, requireAdmin, backupRateLimiter, async (req, res) => {
  try {
    const storeId = req.user.store_id;
    const snapshot = await buildStoreSnapshot(storeId);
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

// --- Automatic daily backups (lib/autoBackup.js) ---------------------------

// GET /api/backup/auto — is it on, where does it write, which files exist
router.get('/auto', requireAuth, requireAdmin, async (req, res) => {
  res.json(await autoBackup.getStatus(req.user.store_id));
});

// POST /api/backup/auto/run — write today's file now ("Back up now")
router.post('/auto/run', requireAuth, requireAdmin, backupRateLimiter, async (req, res) => {
  if (!autoBackup.isEnabled()) {
    return res.status(409).json({ error: 'Automatic backups are turned off on this hub (AUTO_BACKUP=off).' });
  }
  const result = await autoBackup.runOnce({ force: true, storeIds: [req.user.store_id] });
  if (result.errors.length) return res.status(500).json({ error: result.errors.join('; ') });
  res.json(await autoBackup.getStatus(req.user.store_id));
});

// GET /api/backup/auto/:name — download one of this store's files, as plain
// JSON so the restore form below accepts it unchanged
router.get('/auto/:name', requireAuth, requireAdmin, backupRateLimiter, async (req, res) => {
  const json = await autoBackup.readBackup(req.user.store_id, req.params.name);
  if (!json) return res.status(404).json({ error: 'Backup not found' });
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="${req.params.name.replace(/\.gz$/, '')}"`);
  res.send(json);
});

// POST /api/backup/import — Restore from JSON backup file
router.post('/import', requireAuth, requireAdmin, backupRateLimiter, async (req, res) => {
  const snapshot = req.body?.snapshot || req.body;
  if (!snapshot?.data || typeof snapshot.data !== 'object' || !snapshot?.magida_backup_version) {
    return res.status(400).json({ error: 'Invalid Magida backup format' });
  }

  // Verify SHA-256 integrity checksum whenever supplied (and require it on v2.0+ snapshots)
  const backupVer = String(snapshot.magida_backup_version || '');
  if (snapshot.checksum !== undefined && snapshot.checksum !== null) {
    const expected = computeChecksum(snapshot.data);
    if (!timingSafeHexEquals(String(snapshot.checksum), expected)) {
      return res.status(400).json({ error: 'Backup integrity check failed (checksum mismatch). File may be corrupted.' });
    }
  } else if (backupVer.startsWith('2.')) {
    return res.status(400).json({ error: 'Backup checksum is required for v2 snapshots' });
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
    purchase_orders = [],
    purchase_order_items = [],
    loyalty_events = [],
    scanned_receipts = [],
    product_visual_signatures = [],
    customer_campaigns = [],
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
    !Array.isArray(agent_memories) ||
    !Array.isArray(purchase_orders) ||
    !Array.isArray(purchase_order_items) ||
    !Array.isArray(loyalty_events) ||
    !Array.isArray(scanned_receipts) ||
    !Array.isArray(product_visual_signatures) ||
    !Array.isArray(customer_campaigns)
  ) {
    return res.status(400).json({ error: 'Malformed backup data collections' });
  }
  const storeId = req.user.store_id;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Update store details if present (including payment numbers, safe logo & loyalty settings)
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
           logo_url = COALESCE($9, logo_url),
           loyalty_enabled = COALESCE($10, loyalty_enabled),
           loyalty_points_per_currency = COALESCE($11, loyalty_points_per_currency),
           loyalty_point_value = COALESCE($12, loyalty_point_value)
         WHERE id = $13`,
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
          typeof store.loyalty_enabled === 'boolean' ? store.loyalty_enabled : null,
          store.loyalty_points_per_currency != null && Number.isFinite(Number(store.loyalty_points_per_currency))
            ? Number(store.loyalty_points_per_currency)
            : null,
          store.loyalty_point_value != null && Number.isFinite(Number(store.loyalty_point_value))
            ? Number(store.loyalty_point_value)
            : null,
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
           (store_id, local_id, name, phone, email, total_spent, visit_count, loyalty_points, notes, active, created_at, first_purchase_at, last_purchase_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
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
          cust.first_purchase_at ? safeIsoTimestamp(cust.first_purchase_at) : null,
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

      const mappedSupplierId = prod.supplier_id ? (supplierMap.get(prod.supplier_id) ?? null) : null;
      const safeProdImage =
        prod.image_url !== undefined && isSafeImageUrl(prod.image_url) ? prod.image_url || null : null;
      const safePrice = backupMoney(prod.price);
      const safeCost = backupMoney(prod.cost);
      const resolvedMinPrice = Math.min(backupMoney(prod.min_price ?? safePrice), safePrice);
      const safeStockQty = backupQty(prod.stock_quantity, 0);
      const safeLowStock = Math.max(0, Math.min(Math.round(Number(prod.low_stock_threshold ?? 5) || 0), 999999999));
      const safeWholesale = prod.wholesale_price != null ? backupMoney(prod.wholesale_price) : null;
      const resolvedUnitsPerPack = Math.max(1, Math.min(10000, Math.round(Number(prod.units_per_pack) || 1)));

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
             supplier_id = $12,
             image_url = COALESCE($13, image_url),
             reorder_point = $14,
             reorder_quantity = $15,
             brand = $16,
             size_label = $17,
             description = $18,
             wholesale_price = $19,
             units_per_pack = $20,
             active = $21,
             updated_at = now()
           WHERE id = $22 AND store_id = $23`,
          [
            prod.name,
            prod.barcode || null,
            prod.sku || null,
            catId,
            safePrice,
            resolvedMinPrice,
            safeCost,
            safeStockQty,
            prod.unit || 'pcs',
            safeLowStock,
            prod.supplier || null,
            mappedSupplierId,
            safeProdImage,
            prod.reorder_point != null ? backupQty(prod.reorder_point, 0) : null,
            prod.reorder_quantity != null ? backupQty(prod.reorder_quantity, 0) : null,
            prod.brand || null,
            prod.size_label || null,
            prod.description || null,
            safeWholesale,
            resolvedUnitsPerPack,
            prod.active !== false,
            existingProd.id,
            storeId,
          ]
        );
        productMap.set(prod.id, existingProd.id);
      } else {
        const targetLocalId = prod.local_id ? String(prod.local_id) : crypto.randomUUID();
        const inserted = await client.query(
          `INSERT INTO products
             (local_id, store_id, name, barcode, sku, category_id, price, min_price, cost, stock_quantity, unit,
              low_stock_threshold, supplier, supplier_id, image_url, reorder_point, reorder_quantity,
              brand, size_label, description, wholesale_price, units_per_pack, active)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
           RETURNING id`,
          [
            targetLocalId,
            storeId,
            prod.name,
            prod.barcode || null,
            prod.sku || null,
            catId,
            safePrice,
            resolvedMinPrice,
            safeCost,
            safeStockQty,
            prod.unit || 'pcs',
            safeLowStock,
            prod.supplier || null,
            mappedSupplierId,
            safeProdImage,
            prod.reorder_point != null ? backupQty(prod.reorder_point, 0) : null,
            prod.reorder_quantity != null ? backupQty(prod.reorder_quantity, 0) : null,
            prod.brand || null,
            prod.size_label || null,
            prod.description || null,
            safeWholesale,
            resolvedUnitsPerPack,
            prod.active !== false,
          ]
        );
        if (inserted.rows[0]) {
          productMap.set(prod.id, inserted.rows[0].id);
        }
      }
    }

    // Staff resolver used by sales, movements, POs, dues, proformas, and loyalty events.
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

    // Sales and Sale Items (restored BEFORE stock_movements, proformas, and loyalty_events
    // so `saleMap` preserves every foreign key link across restores).
    const itemsBySale = new Map();
    for (const item of sale_items) {
      if (!item || item.sale_id === undefined || item.sale_id === null) continue;
      const key = String(item.sale_id);
      if (!itemsBySale.has(key)) itemsBySale.set(key, []);
      itemsBySale.get(key).push(item);
    }

    const saleMap = new Map();
    let restoredSalesCount = 0;
    for (const sale of sales) {
      if (!sale.local_id) continue;
      const targetSaleLocalId = String(sale.local_id);
      const existingSale = await client.query(
        'SELECT id FROM sales WHERE store_id = $1 AND local_id = $2',
        [storeId, targetSaleLocalId]
      );
      if (existingSale.rows[0]) {
        saleMap.set(sale.id, existingSale.rows[0].id);
        continue; // Already restored for this store
      }

      const mappedCustId = sale.customer_id ? (customerMap.get(sale.customer_id) ?? null) : null;

      const insertedSale = await client.query(
        `INSERT INTO sales
           (local_id, store_id, seller_id, customer_id, subtotal, discount, total, payment_method, amount_paid,
            payment_reference, payment_verified, status, created_at, receipt_number, device_id, customer_name,
            customer_phone, synced_at, discount_over_limit, synced_by, updated_at, edited_by, edit_reason)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,now(),$18,$19,$20,$21,$22)
         RETURNING id`,
        [
          targetSaleLocalId,
          storeId,
          resolveRestoredSeller(sale.seller_id),
          mappedCustId,
          backupMoney(sale.subtotal ?? sale.total),
          backupMoney(sale.discount),
          backupMoney(sale.total),
          sale.payment_method || 'cash',
          backupMoney(sale.amount_paid ?? sale.total),
          sale.payment_reference || null,
          sale.payment_verified !== false,
          ['completed', 'voided', 'pending'].includes(sale.status) ? sale.status : 'completed',
          safeIsoTimestamp(sale.created_at),
          sale.receipt_number || null,
          sale.device_id || null,
          sale.customer_name || null,
          sale.customer_phone || null,
          sale.discount_over_limit === true,
          sale.synced_by ? resolveRestoredSeller(sale.synced_by) : null,
          sale.updated_at ? safeIsoTimestamp(sale.updated_at) : null,
          sale.edited_by ? resolveRestoredSeller(sale.edited_by) : null,
          sale.edit_reason || null,
        ]
      );
      const newSaleId = insertedSale.rows[0].id;
      saleMap.set(sale.id, newSaleId);
      restoredSalesCount++;

      // Insert matching sale items (preserving explicit 0 cost_price and price-floor metadata)
      const items = itemsBySale.get(String(sale.id)) || [];
      for (const item of items) {
        const newProductId = item.product_id ? (productMap.get(item.product_id) ?? null) : null;
        await client.query(
          `INSERT INTO sale_items
             (sale_id, product_id, product_name, category_name, quantity, unit_price, cost_price, subtotal, min_price, below_min_price)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            newSaleId,
            newProductId,
            String(item.product_name || 'Item').slice(0, 200),
            item.category_name ? String(item.category_name).slice(0, 100) : null,
            Math.max(0.01, backupQty(item.quantity, 1)),
            backupMoney(item.unit_price),
            backupMoney(item.cost_price),
            backupMoney(item.subtotal),
            item.min_price != null ? backupMoney(item.min_price) : null,
            item.below_min_price === true,
          ]
        );
      }
    }

    // Restore stock movements (preserving sale_id and created_by links; idempotent on re-import)
    let restoredMovementsCount = 0;
    let processedMovementsCount = 0;
    for (const mov of stock_movements) {
      const mappedProdId = mov.product_id ? (productMap.get(mov.product_id) ?? null) : null;
      if (!mappedProdId) continue;
      processedMovementsCount++;

      const movType = STOCK_MOVEMENT_TYPES.has(mov.type) ? mov.type : 'adjustment';
      const movQty = backupSignedQty(mov.quantity);
      const movCreatedAt = safeIsoTimestamp(mov.created_at);
      const movLocalId = mov.local_id ? String(mov.local_id) : null;
      const mappedSaleId = mov.sale_id ? (saleMap.get(mov.sale_id) ?? null) : null;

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
           (store_id, local_id, product_id, sale_id, type, quantity, note, created_by, created_at, balance_after)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          storeId,
          movLocalId,
          mappedProdId,
          mappedSaleId,
          movType,
          movQty,
          mov.note || 'Restored from backup',
          resolveRestoredSeller(mov.created_by),
          movCreatedAt,
          mov.balance_after ?? null,
        ]
      );
      restoredMovementsCount++;
    }

    // Restore Purchase Orders & Items (preserving supplier/product links; idempotent on reference/timestamp)
    const poItemsByPo = new Map();
    for (const poi of purchase_order_items) {
      if (!poi || poi.purchase_order_id === undefined || poi.purchase_order_id === null) continue;
      const key = String(poi.purchase_order_id);
      if (!poItemsByPo.has(key)) poItemsByPo.set(key, []);
      poItemsByPo.get(key).push(poi);
    }

    const poMap = new Map();
    let restoredPoCount = 0;
    for (const po of purchase_orders) {
      const poCreatedAt = safeIsoTimestamp(po.created_at);
      const poLocalId = po.local_id ? String(po.local_id) : null;
      const poRef = po.reference ? String(po.reference).slice(0, 80) : null;
      let existingPo = null;
      if (poLocalId) {
        const r = await client.query('SELECT id FROM purchase_orders WHERE store_id = $1 AND local_id = $2 LIMIT 1', [
          storeId,
          poLocalId,
        ]);
        existingPo = r.rows[0] || null;
      }
      if (!existingPo && poRef) {
        const r = await client.query(
          `SELECT id FROM purchase_orders
           WHERE store_id = $1 AND reference = $2
             AND date_trunc('milliseconds', created_at) = date_trunc('milliseconds', $3::timestamptz)
           LIMIT 1`,
          [storeId, poRef, poCreatedAt]
        );
        existingPo = r.rows[0] || null;
      }
      if (existingPo) {
        poMap.set(po.id, existingPo.id);
        continue;
      }
      const poStatus = ['draft', 'sent', 'partial', 'received', 'cancelled'].includes(po.status) ? po.status : 'draft';
      const insPo = await client.query(
        `INSERT INTO purchase_orders
           (store_id, local_id, supplier_id, reference, status, note, expected_total, created_by, created_at, sent_at, received_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         RETURNING id`,
        [
          storeId,
          poLocalId,
          po.supplier_id ? (supplierMap.get(po.supplier_id) ?? null) : null,
          poRef,
          poStatus,
          po.note || null,
          backupMoney(po.expected_total),
          resolveRestoredSeller(po.created_by),
          poCreatedAt,
          po.sent_at ? safeIsoTimestamp(po.sent_at) : null,
          po.received_at ? safeIsoTimestamp(po.received_at) : null,
        ]
      );
      const newPoId = insPo.rows[0].id;
      poMap.set(po.id, newPoId);
      restoredPoCount++;
      for (const poi of poItemsByPo.get(String(po.id)) || []) {
        await client.query(
          `INSERT INTO purchase_order_items (purchase_order_id, product_id, product_name, quantity_ordered, quantity_received, unit_cost)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [
            newPoId,
            poi.product_id ? (productMap.get(poi.product_id) ?? null) : null,
            String(poi.product_name || 'Item').slice(0, 200),
            Math.max(0, Number(poi.quantity_ordered) || 0),
            Math.max(0, Number(poi.quantity_received) || 0),
            backupMoney(poi.unit_cost),
          ]
        );
      }
    }

    // Restore expenses (store-scoped local_id; legacy backups without local_id deduplicated by fingerprint)
    let restoredExpensesCount = 0;
    for (const exp of expenses) {
      const expCategory = String(exp.category || 'General').slice(0, 80);
      const expAmount = backupMoney(exp.amount);
      const expCreatedAt = safeIsoTimestamp(exp.created_at);
      const expDesc = exp.description ? String(exp.description).slice(0, 300) : null;
      let expLocalId = exp.local_id ? String(exp.local_id) : null;
      if (!expLocalId) {
        const dup = await client.query(
          `SELECT id FROM expenses
           WHERE store_id = $1 AND category = $2 AND amount = $3
             AND COALESCE(description, '') = COALESCE($4, '')
             AND date_trunc('milliseconds', created_at) = date_trunc('milliseconds', $5::timestamptz)
           LIMIT 1`,
          [storeId, expCategory, expAmount, expDesc, expCreatedAt]
        );
        if (dup.rows[0]) continue;
        expLocalId = crypto.randomUUID();
      }
      await client.query(
        `INSERT INTO expenses
           (local_id, store_id, category, amount, description, seller_id, created_at, synced_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now())
         ON CONFLICT (store_id, local_id) WHERE local_id IS NOT NULL DO UPDATE SET
           category = EXCLUDED.category,
           amount = EXCLUDED.amount,
           description = EXCLUDED.description`,
        [
          expLocalId,
          storeId,
          expCategory,
          expAmount,
          expDesc,
          resolveRestoredSeller(exp.seller_id),
          expCreatedAt,
        ]
      );
      restoredExpensesCount++;
    }

    // Credit ledger (store-scoped local_id; preserves purchase_order_id and sale_id)
    const paymentsByDue = new Map();
    for (const payment of due_payments) {
      if (!payment || payment.due_id === undefined || payment.due_id === null) continue;
      const key = String(payment.due_id);
      if (!paymentsByDue.has(key)) paymentsByDue.set(key, []);
      paymentsByDue.get(key).push(payment);
    }

    const dueMap = new Map();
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
        const existing = await client.query('SELECT id FROM dues WHERE store_id = $1 AND local_id = $2', [
          storeId,
          dueLocalId,
        ]);
        if (existing.rows[0]) {
          dueMap.set(due.id, existing.rows[0].id);
          continue;
        }
      } else {
        const existing = await client.query(
          `SELECT id FROM dues
           WHERE store_id = $1 AND due_type = $2 AND party_name = $3 AND total_amount = $4
             AND date_trunc('milliseconds', created_at) = date_trunc('milliseconds', $5::timestamptz)
           LIMIT 1`,
          [storeId, dueType, partyName, totalAmount, createdAt]
        );
        if (existing.rows[0]) {
          dueMap.set(due.id, existing.rows[0].id);
          continue;
        }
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
            purchase_order_id, sale_id, reference, total_amount, amount_paid, balance_due, status,
            due_date, note, created_by, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
         RETURNING id`,
        [
          dueLocalId,
          storeId,
          dueType,
          partyName,
          due.party_phone ? String(due.party_phone).slice(0, 40) : null,
          due.supplier_id ? (supplierMap.get(due.supplier_id) ?? null) : null,
          due.customer_id ? (customerMap.get(due.customer_id) ?? null) : null,
          due.purchase_order_id ? (poMap.get(due.purchase_order_id) ?? null) : null,
          due.sale_id ? (saleMap.get(due.sale_id) ?? null) : null,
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
      dueMap.set(due.id, newDueId);
      restoredDuesCount++;

      for (const payment of paymentsByDue.get(String(due.id)) || []) {
        const amount = backupMoney(payment.amount);
        if (amount <= 0) continue;
        await client.query(
          `INSERT INTO due_payments (store_id, due_id, local_id, amount, payment_method, reference, note, paid_at, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (store_id, local_id) WHERE local_id IS NOT NULL DO NOTHING`,
          [
            storeId,
            newDueId,
            payment.local_id ? String(payment.local_id) : null,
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

    // Restore saved proformas & items (store-scoped local_id; preserves converted_sale_id)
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
      const pfNumber = String(pf.proforma_number).slice(0, 64);
      const pfCreatedAt = safeIsoTimestamp(pf.created_at);
      let pfLocalId = pf.local_id ? String(pf.local_id) : null;
      if (pfLocalId) {
        const existing = await client.query('SELECT id FROM proformas WHERE store_id = $1 AND local_id = $2', [
          storeId,
          pfLocalId,
        ]);
        if (existing.rows[0]) continue;
      } else {
        const existingByNum = await client.query(
          `SELECT id FROM proformas
           WHERE store_id = $1 AND proforma_number = $2
             AND date_trunc('milliseconds', created_at) = date_trunc('milliseconds', $3::timestamptz)
           LIMIT 1`,
          [storeId, pfNumber, pfCreatedAt]
        );
        if (existingByNum.rows[0]) continue;
        pfLocalId = crypto.randomUUID();
      }
      const pfStatus = ['open', 'converted', 'cancelled'].includes(pf.status) ? pf.status : 'open';
      const insPf = await client.query(
        `INSERT INTO proformas
           (local_id, store_id, proforma_number, seller_id, customer_name, customer_phone,
            subtotal, discount, total, valid_until, note, status, converted_sale_id, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         RETURNING id`,
        [
          pfLocalId,
          storeId,
          pfNumber,
          resolveRestoredSeller(pf.seller_id),
          pf.customer_name ? String(pf.customer_name).slice(0, 120) : null,
          pf.customer_phone ? String(pf.customer_phone).slice(0, 40) : null,
          backupMoney(pf.subtotal ?? pf.total),
          backupMoney(pf.discount),
          backupMoney(pf.total),
          pf.valid_until ? safeIsoTimestamp(pf.valid_until) : null,
          pf.note ? String(pf.note).slice(0, 400) : null,
          pfStatus,
          pf.converted_sale_id ? (saleMap.get(pf.converted_sale_id) ?? null) : null,
          pfCreatedAt,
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

    // Restore loyalty_events (idempotent)
    let restoredLoyaltyCount = 0;
    for (const le of loyalty_events) {
      const mappedCustId = le.customer_id ? (customerMap.get(le.customer_id) ?? null) : null;
      if (!mappedCustId) continue;
      const leType = ['earn', 'redeem', 'adjustment', 'expiry'].includes(le.type) ? le.type : 'adjustment';
      const lePts = Number(le.points) || 0;
      const leCreatedAt = safeIsoTimestamp(le.created_at);
      const leLocalId = le.local_id ? String(le.local_id) : null;
      if (leLocalId) {
        const dup = await client.query('SELECT id FROM loyalty_events WHERE store_id = $1 AND local_id = $2 LIMIT 1', [
          storeId,
          leLocalId,
        ]);
        if (dup.rows[0]) continue;
      } else {
        const dup = await client.query(
          `SELECT id FROM loyalty_events
           WHERE store_id = $1 AND customer_id = $2 AND type = $3 AND points = $4
             AND date_trunc('milliseconds', created_at) = date_trunc('milliseconds', $5::timestamptz)
           LIMIT 1`,
          [storeId, mappedCustId, leType, lePts, leCreatedAt]
        );
        if (dup.rows[0]) continue;
      }
      await client.query(
        `INSERT INTO loyalty_events (store_id, customer_id, sale_id, local_id, points, type, note, balance_after, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          storeId,
          mappedCustId,
          le.sale_id ? (saleMap.get(le.sale_id) ?? null) : null,
          leLocalId,
          lePts,
          leType,
          le.note || null,
          le.balance_after ?? null,
          resolveRestoredSeller(le.created_by),
          leCreatedAt,
        ]
      );
      restoredLoyaltyCount++;
    }

    // Restore scanned_receipts archive (idempotent by fingerprint/created_at)
    let restoredScannedCount = 0;
    for (const sr of scanned_receipts) {
      const srCreatedAt = safeIsoTimestamp(sr.created_at);
      const fp = sr.fingerprint ? String(sr.fingerprint) : null;
      if (fp) {
        const dup = await client.query(
          `SELECT id FROM scanned_receipts
           WHERE store_id = $1 AND fingerprint = $2
             AND date_trunc('milliseconds', created_at) = date_trunc('milliseconds', $3::timestamptz)
           LIMIT 1`,
          [storeId, fp, srCreatedAt]
        );
        if (dup.rows[0]) continue;
      }
      const docType = ['supplier_purchase', 'operational_expense', 'mixed', 'customer_credit'].includes(sr.document_type)
        ? sr.document_type
        : 'supplier_purchase';
      const payStatus = ['paid', 'partial', 'unpaid'].includes(sr.payment_status) ? sr.payment_status : 'paid';
      const safeThumb = sr.image_thumbnail && isSafeImageUrl(sr.image_thumbnail) ? sr.image_thumbnail : null;
      await client.query(
        `INSERT INTO scanned_receipts
           (store_id, document_type, supplier_id, customer_id, vendor_name, vendor_phone, receipt_number,
            receipt_date, fingerprint, currency, subtotal, tax, discount, total_amount, amount_paid,
            balance_due, payment_status, payment_method, purchase_order_id, due_id, image_thumbnail,
            extracted_payload, applied_summary, status, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22::jsonb,$23::jsonb,$24,$25,$26)`,
        [
          storeId,
          docType,
          sr.supplier_id ? (supplierMap.get(sr.supplier_id) ?? null) : null,
          sr.customer_id ? (customerMap.get(sr.customer_id) ?? null) : null,
          sr.vendor_name || null,
          sr.vendor_phone || null,
          sr.receipt_number || null,
          isValidIsoDate(sr.receipt_date) ? sr.receipt_date.trim() : null,
          fp,
          sr.currency || 'XAF',
          backupMoney(sr.subtotal),
          backupMoney(sr.tax),
          backupMoney(sr.discount),
          backupMoney(sr.total_amount),
          backupMoney(sr.amount_paid),
          backupMoney(sr.balance_due),
          payStatus,
          sr.payment_method || 'cash',
          sr.purchase_order_id ? (poMap.get(sr.purchase_order_id) ?? null) : null,
          sr.due_id ? (dueMap.get(sr.due_id) ?? null) : null,
          safeThumb,
          sr.extracted_payload ? JSON.stringify(sr.extracted_payload) : null,
          sr.applied_summary ? JSON.stringify(sr.applied_summary) : null,
          sr.status || 'applied',
          resolveRestoredSeller(sr.created_by),
          srCreatedAt,
        ]
      );
      restoredScannedCount++;
    }

    // Restore visual signatures (idempotent by product_id + created_at)
    let restoredSignaturesCount = 0;
    for (const sig of product_visual_signatures) {
      const mappedProdId = sig.product_id ? (productMap.get(sig.product_id) ?? null) : null;
      if (!mappedProdId || !Array.isArray(sig.embedding)) continue;
      const sigCreatedAt = safeIsoTimestamp(sig.created_at);
      const dup = await client.query(
        `SELECT id FROM product_visual_signatures
         WHERE store_id = $1 AND product_id = $2
           AND date_trunc('milliseconds', created_at) = date_trunc('milliseconds', $3::timestamptz)
         LIMIT 1`,
        [storeId, mappedProdId, sigCreatedAt]
      );
      if (dup.rows[0]) continue;
      const safeThumb = sig.thumbnail_url && isSafeImageUrl(sig.thumbnail_url) ? sig.thumbnail_url : null;
      await client.query(
        `INSERT INTO product_visual_signatures (store_id, product_id, embedding, thumbnail_url, label, created_by, created_at)
         VALUES ($1,$2,$3::jsonb,$4,$5,$6,$7)`,
        [
          storeId,
          mappedProdId,
          JSON.stringify(sig.embedding),
          safeThumb,
          sig.label ? String(sig.label).slice(0, 120) : null,
          resolveRestoredSeller(sig.created_by),
          sigCreatedAt,
        ]
      );
      restoredSignaturesCount++;
    }

    // Restore customer_campaigns (idempotent by name + created_at)
    let restoredCampaignsCount = 0;
    for (const camp of customer_campaigns) {
      if (!camp?.name) continue;
      const cCreatedAt = safeIsoTimestamp(camp.created_at);
      const dup = await client.query(
        `SELECT id FROM customer_campaigns
         WHERE store_id = $1 AND name = $2
           AND date_trunc('milliseconds', created_at) = date_trunc('milliseconds', $3::timestamptz)
         LIMIT 1`,
        [storeId, String(camp.name).slice(0, 120), cCreatedAt]
      );
      if (dup.rows[0]) continue;
      await client.query(
        `INSERT INTO customer_campaigns (store_id, name, segment, message, customer_count, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          storeId,
          String(camp.name).slice(0, 120),
          String(camp.segment || 'all').slice(0, 40),
          camp.message ? String(camp.message).slice(0, 1000) : null,
          Math.max(0, Math.round(Number(camp.customer_count) || 0)),
          resolveRestoredSeller(camp.created_by),
          cCreatedAt,
        ]
      );
      restoredCampaignsCount++;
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

    await client.query(
      `INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, 'backup_restored', $3)`,
      [
        storeId,
        req.user.id,
        JSON.stringify({
          backup_version: snapshot.magida_backup_version,
          source_store_id: snapshot.store_id ?? null,
          products_count: products.length,
          sales_restored: restoredSalesCount,
          purchase_orders_restored: restoredPoCount,
          dues_restored: restoredDuesCount,
        }),
      ]
    );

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
        purchase_orders_count: restoredPoCount,
        dues_count: restoredDuesCount,
        due_payments_count: restoredDuePaymentsCount,
        proformas_count: restoredProformasCount,
        loyalty_events_count: restoredLoyaltyCount,
        scanned_receipts_count: restoredScannedCount,
        visual_signatures_count: restoredSignaturesCount,
        campaigns_count: restoredCampaignsCount,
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

autoBackup.setSnapshotBuilder(buildStoreSnapshot);

const wrappedRouter = wrapRouter(router);
wrappedRouter.buildStoreSnapshot = buildStoreSnapshot;
module.exports = wrappedRouter;
