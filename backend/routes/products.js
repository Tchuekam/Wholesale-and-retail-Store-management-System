const express = require('express');
const crypto = require('crypto');
const pool = require('../db');
const { requireAuth, requireUserSession, requireAdmin, requireManager } = require('../middleware/auth');
const { applyStockMovement } = require('../lib/stock');
const { wrapRouter, parsePositiveInt, isSafeImageUrl } = require('../middleware/asyncHandler');

const router = express.Router();

const MAX_MONEY = 999999999.99;
const MAX_QUANTITY = 999999;

const PRODUCT_COLUMNS = `p.id, p.local_id, p.store_id, p.name, p.sku, p.barcode, p.category_id,
  p.price, p.min_price, p.cost, p.stock_quantity, p.unit, p.low_stock_threshold, p.supplier, p.image_url,
  p.active, p.updated_at, p.created_at, c.name AS category_name`;

function isManagerRole(user) {
  return user?.role === 'admin' || user?.role === 'manager';
}

function stripWholesaleCost(row) {
  if (!row) return row;
  const { cost: _omit, ...rest } = row;
  return rest;
}

function cleanText(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const text = typeof value === 'string' ? value.trim() : '';
  return text === '' ? null : text;
}

function clampMoney(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(n, MAX_MONEY));
}

// GET /api/products — catalog for this store.
// ?include_inactive=1 gives admins/managers the full list; sellers & devices get active only without wholesale cost.
router.get('/', requireAuth, async (req, res) => {
  const canSeeManagerFields = isManagerRole(req.user);
  const includeInactive = req.query.include_inactive === '1' && canSeeManagerFields;
  const { rows } = await pool.query(
    `SELECT ${PRODUCT_COLUMNS}
     FROM products p LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.store_id = $1 ${includeInactive ? '' : 'AND p.active = true'}
     ORDER BY p.name ASC`,
    [req.user.store_id]
  );
  res.json(canSeeManagerFields ? rows : rows.map(stripWholesaleCost));
});

// ---- Categories (declared before /:id to prevent route collision) ----

router.get('/categories/all', requireAuth, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT c.id, c.name, COUNT(p.id) FILTER (WHERE p.active) AS product_count
     FROM categories c LEFT JOIN products p ON p.category_id = c.id
     WHERE c.store_id = $1 GROUP BY c.id ORDER BY c.name ASC`,
    [req.user.store_id]
  );
  res.json(rows);
});

router.post('/categories', requireAuth, requireManager, async (req, res) => {
  const name = cleanText(req.body.name);
  if (!name) return res.status(400).json({ error: 'Name required' });
  try {
    const { rows } = await pool.query(
      `INSERT INTO categories (store_id, name) VALUES ($1, $2) RETURNING id, name`,
      [req.user.store_id, name]
    );
    res.status(201).json({ ...rows[0], product_count: '0' });
  } catch (err) {
    if (err.code === '23505') {
      const existing = await pool.query(
        `SELECT id, name FROM categories WHERE store_id = $1 AND lower(name) = lower($2)`,
        [req.user.store_id, name]
      );
      return res.status(200).json({ ...existing.rows[0], product_count: '0' });
    }
    console.error('Create category error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// PUT /api/products/categories/:id — rename
router.put('/categories/:id', requireAuth, requireManager, async (req, res) => {
  const catId = parsePositiveInt(req.params.id);
  if (!catId) return res.status(400).json({ error: 'Invalid category ID' });
  const name = cleanText(req.body.name);
  if (!name) return res.status(400).json({ error: 'Name required' });
  try {
    const { rows } = await pool.query(
      `UPDATE categories SET name = $1 WHERE id = $2 AND store_id = $3 RETURNING id, name`,
      [name, catId, req.user.store_id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Category not found' });
    res.json(rows[0]);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'A category with that name already exists' });
    console.error('Rename category error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// DELETE /api/products/categories/:id
router.delete('/categories/:id', requireAuth, requireManager, async (req, res) => {
  const catId = parsePositiveInt(req.params.id);
  if (!catId) return res.status(400).json({ error: 'Invalid category ID' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const moved = await client.query(
      `UPDATE products SET category_id = NULL, updated_at = now()
       WHERE category_id = $1 AND store_id = $2`,
      [catId, req.user.store_id]
    );
    const { rows } = await client.query(
      `DELETE FROM categories WHERE id = $1 AND store_id = $2 RETURNING id`,
      [catId, req.user.store_id]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Category not found' });
    }
    await client.query('COMMIT');
    res.json({ ok: true, products_uncategorised: moved.rowCount });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Delete category error:', err);
    res.status(500).json({ error: 'Server error' });
  } finally {
    client.release();
  }
});

// POST /api/products/bulk-import — Transactional CSV/batch product import
router.post('/bulk-import', requireAuth, requireManager, async (req, res) => {
  const { rows, on_duplicate = 'skip' } = req.body || {};
  if (!Array.isArray(rows) || rows.length === 0) {
    return res.status(400).json({ error: 'Provide at least one product row to import' });
  }
  if (rows.length > 500) {
    return res.status(400).json({ error: 'Maximum 500 products per CSV import batch' });
  }
  const dupMode = on_duplicate === 'update' ? 'update' : 'skip';
  const storeId = req.user.store_id;
  const userId = req.user.id;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const catRes = await client.query(`SELECT id, name FROM categories WHERE store_id = $1`, [storeId]);
    const catMap = new Map(catRes.rows.map((c) => [c.name.toLowerCase(), Number(c.id)]));

    async function resolveCategory(name) {
      const clean = cleanText(name);
      if (!clean) return null;
      const lower = clean.toLowerCase();
      if (catMap.has(lower)) return catMap.get(lower);
      const ins = await client.query(
        `INSERT INTO categories (store_id, name) VALUES ($1, $2)
         ON CONFLICT (store_id, lower(name)) DO NOTHING
         RETURNING id`,
        [storeId, clean.slice(0, 60)]
      );
      let id = ins.rows[0]?.id;
      if (!id) {
        const sel = await client.query(`SELECT id FROM categories WHERE store_id = $1 AND lower(name) = lower($2)`, [
          storeId,
          clean.slice(0, 60),
        ]);
        id = sel.rows[0]?.id;
      }
      if (id) catMap.set(lower, Number(id));
      return id ? Number(id) : null;
    }

    const existingRes = await client.query(
      `SELECT id, lower(name) AS lname, lower(COALESCE(sku, '')) AS lsku, lower(COALESCE(barcode, '')) AS lbc
       FROM products WHERE store_id = $1`,
      [storeId]
    );
    const bySku = new Map();
    const byBarcode = new Map();
    const byName = new Map();
    for (const r of existingRes.rows) {
      if (r.lsku) bySku.set(r.lsku, Number(r.id));
      if (r.lbc) byBarcode.set(r.lbc, Number(r.id));
      byName.set(r.lname, Number(r.id));
    }

    let created = 0;
    let updated = 0;
    let skipped = 0;
    const errors = [];

    for (let i = 0; i < rows.length; i++) {
      const raw = rows[i] || {};
      const name = cleanText(raw.name);
      if (!name) {
        errors.push({ row: i + 1, error: 'Missing product name' });
        skipped++;
        continue;
      }
      const price = clampMoney(raw.price, 0);
      const cost = clampMoney(raw.cost, 0);
      const minPrice = raw.min_price !== undefined && raw.min_price !== '' && raw.min_price !== null
        ? Math.min(clampMoney(raw.min_price, price), price)
        : price;
      const stockProvided = raw.stock_quantity !== undefined && raw.stock_quantity !== '' && raw.stock_quantity !== null;
      const stock = stockProvided ? Math.max(0, Math.min(Number(raw.stock_quantity) || 0, MAX_QUANTITY)) : 0;
      const thresholdProvided =
        raw.low_stock_threshold !== undefined && raw.low_stock_threshold !== '' && raw.low_stock_threshold !== null;
      const threshold = thresholdProvided
        ? Math.max(0, Math.min(Number(raw.low_stock_threshold) || 0, MAX_QUANTITY))
        : 5;
      const unit = cleanText(raw.unit) || 'pcs';
      const sku = cleanText(raw.sku);
      const barcode = cleanText(raw.barcode);
      const supplier = cleanText(raw.supplier);
      const categoryId = await resolveCategory(raw.category || raw.category_name);

      const matchId =
        (sku && bySku.get(sku.toLowerCase())) ||
        (barcode && byBarcode.get(barcode.toLowerCase())) ||
        byName.get(name.toLowerCase()) ||
        null;

      if (matchId) {
        if (dupMode === 'skip') {
          skipped++;
          continue;
        }
        await client.query('SAVEPOINT bulk_row');
        try {
          const curRes = await client.query(
            'SELECT stock_quantity, sku FROM products WHERE id = $1 AND store_id = $2 FOR UPDATE',
            [matchId, storeId]
          );
          const curRow = curRes.rows[0];
          await client.query(
            `UPDATE products
             SET name = $1, price = $2, min_price = $3, cost = $4, unit = $5,
                 low_stock_threshold = $6, category_id = COALESCE($7, category_id),
                 supplier = COALESCE($8, supplier), barcode = COALESCE($9, barcode),
                 sku = COALESCE($10, sku), active = true, updated_at = now()
             WHERE id = $11 AND store_id = $12`,
            [name, price, minPrice, cost, unit, threshold, categoryId, supplier, barcode, sku, matchId, storeId]
          );
          if (stockProvided && curRow) {
            const delta = stock - Number(curRow.stock_quantity || 0);
            if (delta !== 0) {
              await applyStockMovement(client, {
                productId: matchId,
                storeId,
                type: 'adjustment',
                quantity: delta,
                note: 'CSV bulk import update',
                userId,
              });
            }
          }
          await client.query('RELEASE SAVEPOINT bulk_row');
          if (sku) bySku.set(sku.toLowerCase(), matchId);
          if (barcode) byBarcode.set(barcode.toLowerCase(), matchId);
          byName.set(name.toLowerCase(), matchId);
          updated++;
        } catch (rowErr) {
          await client.query('ROLLBACK TO SAVEPOINT bulk_row');
          errors.push({
            row: i + 1,
            error: rowErr.code === '23505' ? 'Duplicate SKU conflict on update' : 'Failed to update row',
          });
          skipped++;
        }
        continue;
      }

      const localId = crypto.randomUUID();
      await client.query('SAVEPOINT bulk_row');
      try {
        const ins = await client.query(
          `INSERT INTO products (local_id, store_id, name, sku, barcode, category_id, price, min_price, cost, stock_quantity, unit, low_stock_threshold, supplier)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, $10, $11, $12)
           RETURNING id`,
          [localId, storeId, name, sku, barcode, categoryId, price, minPrice, cost, unit, threshold, supplier]
        );
        const newId = Number(ins.rows[0].id);
        if (stock > 0) {
          await applyStockMovement(client, {
            productId: newId,
            storeId,
            type: 'initial',
            quantity: stock,
            note: 'CSV bulk import',
            userId,
          });
        }
        await client.query('RELEASE SAVEPOINT bulk_row');
        if (sku) bySku.set(sku.toLowerCase(), newId);
        if (barcode) byBarcode.set(barcode.toLowerCase(), newId);
        byName.set(name.toLowerCase(), newId);
        created++;
      } catch (rowErr) {
        await client.query('ROLLBACK TO SAVEPOINT bulk_row');
        errors.push({
          row: i + 1,
          error: rowErr.code === '23505' ? 'Duplicate SKU conflict' : 'Failed to insert row',
        });
        skipped++;
      }
    }

    await client.query(
      `INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, $3, $4)`,
      [storeId, userId, 'products_bulk_import', JSON.stringify({ created, updated, skipped, total: rows.length })]
    );

    await client.query('COMMIT');
    res.status(201).json({ ok: true, created, updated, skipped, errors });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Bulk import error:', err);
    res.status(500).json({ error: 'Bulk product import failed' });
  } finally {
    client.release();
  }
});

// GET /api/products/:id — single product details
router.get('/:id', requireAuth, async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid product ID' });
  const canSeeManagerFields = isManagerRole(req.user);
  const { rows } = await pool.query(
    `SELECT ${PRODUCT_COLUMNS}
     FROM products p LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.id = $1 AND p.store_id = $2 ${canSeeManagerFields ? '' : 'AND p.active = true'}`,
    [id, req.user.store_id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Product not found' });
  res.json(canSeeManagerFields ? rows[0] : stripWholesaleCost(rows[0]));
});

// POST /api/products
router.post('/', requireAuth, requireManager, async (req, res) => {
  const client = await pool.connect();
  try {
    const {
      local_id,
      name,
      sku,
      barcode,
      category_id,
      price,
      min_price,
      cost,
      stock_quantity,
      unit,
      low_stock_threshold,
      supplier,
      image_url,
    } = req.body;
    const cleanedName = cleanText(name);
    if (!cleanedName || price == null || price === '') {
      return res.status(400).json({ error: 'Name and price are required' });
    }
    if (image_url !== undefined && !isSafeImageUrl(image_url)) {
      return res.status(400).json({ error: 'Invalid product image format or size' });
    }

    const clientLocalId =
      cleanText(local_id) ||
      cleanText(req.headers['x-idempotency-key']) ||
      null;

    const openingStock = Math.max(0, Math.min(Number(stock_quantity) || 0, MAX_QUANTITY));
    const sellPrice = clampMoney(price, 0);
    const floor = min_price == null || min_price === '' ? sellPrice : Math.min(clampMoney(min_price, sellPrice), sellPrice);
    const parsedThreshold =
      low_stock_threshold !== undefined && low_stock_threshold !== null && low_stock_threshold !== ''
        ? Math.max(0, Math.min(Number(low_stock_threshold) || 0, MAX_QUANTITY))
        : 5;

    await client.query('BEGIN');

    // Idempotency guard for offline outbox retries
    if (clientLocalId) {
      const existing = await client.query(
        'SELECT * FROM products WHERE store_id = $1 AND local_id = $2 LIMIT 1',
        [req.user.store_id, clientLocalId]
      );
      if (existing.rows[0]) {
        await client.query('COMMIT');
        return res.status(200).json(existing.rows[0]);
      }
    }

    // Tenant isolation: verify category belongs to this store.
    // Fallback: if category_id was an offline negative ID or missing while category_name
    // was supplied (e.g. offline product synced with a locally-created category),
    // resolve or create the category by name so the product never loses its category.
    let verifiedCategoryId = null;
    if (category_id && Number(category_id) > 0) {
      const catCheck = await client.query('SELECT id FROM categories WHERE id = $1 AND store_id = $2', [
        Number(category_id),
        req.user.store_id,
      ]);
      if (catCheck.rows[0]) verifiedCategoryId = catCheck.rows[0].id;
    }
    const fallbackCatName = cleanText(req.body?.category_name);
    if (!verifiedCategoryId && fallbackCatName) {
      const existingCat = await client.query(
        'SELECT id FROM categories WHERE store_id = $1 AND lower(name) = lower($2) LIMIT 1',
        [req.user.store_id, fallbackCatName.slice(0, 60)]
      );
      if (existingCat.rows[0]) {
        verifiedCategoryId = existingCat.rows[0].id;
      } else {
        const createdCat = await client.query(
          'INSERT INTO categories (store_id, name) VALUES ($1, $2) RETURNING id',
          [req.user.store_id, fallbackCatName.slice(0, 60)]
        );
        verifiedCategoryId = createdCat.rows[0]?.id ?? null;
      }
    }

    const { rows } = await client.query(
      `INSERT INTO products
        (local_id, store_id, name, sku, barcode, category_id, price, min_price, cost, stock_quantity,
         unit, low_stock_threshold, supplier, image_url)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       RETURNING *`,
      [
        clientLocalId || crypto.randomUUID(),
        req.user.store_id,
        cleanedName,
        cleanText(sku) || null,
        cleanText(barcode) || null,
        verifiedCategoryId,
        sellPrice,
        floor,
        clampMoney(cost, 0),
        openingStock,
        cleanText(unit) || 'pcs',
        parsedThreshold,
        cleanText(supplier) || null,
        cleanText(image_url) || null,
      ]
    );
    const product = rows[0];

    if (openingStock > 0) {
      await client.query(
        `INSERT INTO stock_movements (store_id, product_id, type, quantity, note, created_by, balance_after)
         VALUES ($1, $2, 'initial', $3, 'Opening stock', $4, $3)`,
        [req.user.store_id, product.id, openingStock, req.user.id]
      );
    }

    await client.query('COMMIT');
    res.status(201).json(product);
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') {
      const retryLocalId = cleanText(req.body?.local_id) || cleanText(req.headers['x-idempotency-key']);
      if (retryLocalId) {
        const existing = await pool.query(
          'SELECT * FROM products WHERE store_id = $1 AND local_id = $2 LIMIT 1',
          [req.user.store_id, retryLocalId]
        );
        if (existing.rows[0]) return res.status(200).json(existing.rows[0]);
      }
      if (err.constraint && !String(err.constraint).includes('sku')) {
        return res.status(409).json({ error: 'A duplicate product record already exists' });
      }
      return res.status(409).json({ error: 'That SKU is already used by another product' });
    }
    console.error('Create product error:', err);
    res.status(500).json({ error: 'Server error' });
  } finally {
    client.release();
  }
});

// PATCH /api/products/:id/image — sellers and managers add/edit product image
router.patch('/:id/image', requireAuth, requireUserSession, async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid product ID' });
  const { image_url } = req.body;
  if (!isSafeImageUrl(image_url)) {
    return res.status(400).json({ error: 'Invalid product image format or size' });
  }
  const canOverwriteImage = isManagerRole(req.user);

  const { rows: current } = await pool.query(
    'SELECT id, image_url FROM products WHERE id = $1 AND store_id = $2',
    [id, req.user.store_id]
  );
  if (!current[0]) return res.status(404).json({ error: 'Product not found' });

  if (!canOverwriteImage) {
    if (current[0].image_url) {
      return res.status(403).json({ error: 'Only admins can change or delete an existing product image.' });
    }
    if (!image_url) {
      return res.status(400).json({ error: 'Seller can only add a new image.' });
    }
  }

  const { rows } = await pool.query(
    `UPDATE products SET image_url = $1, updated_at = now() WHERE id = $2 AND store_id = $3 RETURNING *`,
    [image_url || null, id, req.user.store_id]
  );
  res.json(canOverwriteImage ? rows[0] : stripWholesaleCost(rows[0]));
});

// PUT /api/products/:id — Manager and Admin full catalog editing
router.put('/:id', requireAuth, requireManager, async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid product ID' });
  if (req.body?.image_url !== undefined && !isSafeImageUrl(req.body.image_url)) {
    return res.status(400).json({ error: 'Invalid product image format or size' });
  }
  const client = await pool.connect();
  try {
    const { name, sku, barcode, category_id, price, min_price, cost, stock_quantity, unit, low_stock_threshold, supplier, image_url, active } =
      req.body;

    await client.query('BEGIN');

    const current = await client.query('SELECT * FROM products WHERE id = $1 AND store_id = $2 FOR UPDATE', [
      id,
      req.user.store_id,
    ]);
    if (!current.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Product not found' });
    }
    const currentProd = current.rows[0];

    const newName = name !== undefined ? cleanText(name)?.slice(0, 120) : currentProd.name;
    if (!newName) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Product name cannot be empty' });
    }

    const newSku = sku !== undefined ? (cleanText(sku)?.slice(0, 60) || null) : currentProd.sku;
    const newBarcode = barcode !== undefined ? (cleanText(barcode)?.slice(0, 80) || null) : currentProd.barcode;
    
    let newCatId = currentProd.category_id;
    if (category_id !== undefined) {
      if (category_id && Number(category_id) > 0) {
        const catCheck = await client.query('SELECT id FROM categories WHERE id = $1 AND store_id = $2', [
          Number(category_id),
          req.user.store_id,
        ]);
        newCatId = catCheck.rows[0] ? catCheck.rows[0].id : null;
      } else if (category_id && Number(category_id) < 0 && cleanText(req.body?.category_name)) {
        const fallbackCatName = cleanText(req.body.category_name).slice(0, 60);
        const existingCat = await client.query(
          'SELECT id FROM categories WHERE store_id = $1 AND lower(name) = lower($2) LIMIT 1',
          [req.user.store_id, fallbackCatName]
        );
        if (existingCat.rows[0]) {
          newCatId = existingCat.rows[0].id;
        } else {
          const createdCat = await client.query(
            'INSERT INTO categories (store_id, name) VALUES ($1, $2) RETURNING id',
            [req.user.store_id, fallbackCatName]
          );
          newCatId = createdCat.rows[0]?.id ?? null;
        }
      } else {
        newCatId = null;
      }
    }

    const newPrice = price !== undefined && price !== '' ? clampMoney(price, currentProd.price) : Number(currentProd.price);
    const newCost = cost !== undefined && cost !== '' ? clampMoney(cost, currentProd.cost) : Number(currentProd.cost);
    
    let newMinPrice = currentProd.min_price != null ? Number(currentProd.min_price) : newPrice;
    if (min_price !== undefined && min_price !== '') {
      newMinPrice = clampMoney(min_price, newPrice);
    }
    newMinPrice = Math.min(newMinPrice, newPrice);

    const newUnit = unit !== undefined ? ((cleanText(unit) || 'pcs').slice(0, 20)) : currentProd.unit;
    const rawThreshold = low_stock_threshold !== undefined ? Number(low_stock_threshold) : Number(currentProd.low_stock_threshold);
    const newThreshold = Number.isFinite(rawThreshold) ? Math.max(0, Math.min(Math.round(rawThreshold), 999999999)) : 0;
    const newSupplier = supplier !== undefined ? (cleanText(supplier)?.slice(0, 120) || null) : currentProd.supplier;
    const newImage = image_url !== undefined ? (cleanText(image_url)?.slice(0, 500000) || null) : currentProd.image_url;
    const newActive = active !== undefined ? Boolean(active) : currentProd.active;

    const { rows } = await client.query(
      `UPDATE products SET
        name = $1,
        sku = $2,
        barcode = $3,
        category_id = $4,
        price = $5,
        min_price = $6,
        cost = $7,
        unit = $8,
        low_stock_threshold = $9,
        supplier = $10,
        image_url = $11,
        active = $12,
        updated_at = now()
       WHERE id = $13 AND store_id = $14
       RETURNING *`,
      [
        newName,
        newSku,
        newBarcode,
        newCatId,
        newPrice,
        newMinPrice,
        newCost,
        newUnit,
        newThreshold,
        newSupplier,
        newImage,
        newActive,
        id,
        req.user.store_id,
      ]
    );

    let product = rows[0];
    if (stock_quantity !== undefined && stock_quantity !== '' && stock_quantity !== null) {
      const parsedStock = Number(stock_quantity);
      if (!Number.isFinite(parsedStock) || parsedStock < 0 || parsedStock > MAX_QUANTITY) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Invalid stock quantity' });
      }
      const targetStock = Math.round(parsedStock * 100) / 100;
      const delta = targetStock - Number(currentProd.stock_quantity);
      if (delta !== 0) {
        product = await applyStockMovement(client, {
          productId: product.id,
          storeId: req.user.store_id,
          type: 'adjustment',
          quantity: delta,
          note: 'Corrected while editing the product',
          userId: req.user.id,
        });
      }
    }

    await client.query('COMMIT');
    res.json(product);
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') return res.status(409).json({ error: 'That SKU is already used by another product' });
    console.error('Update product error:', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error' });
  } finally {
    client.release();
  }
});

// DELETE /api/products/:id — soft delete, so historical sale lines keep resolving.
router.delete('/:id', requireAuth, requireAdmin, async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid product ID' });
  const { rows } = await pool.query(
    `UPDATE products SET active = false, updated_at = now() WHERE id = $1 AND store_id = $2 RETURNING id`,
    [id, req.user.store_id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Product not found' });
  res.json({ ok: true });
});

// POST /api/products/:id/restock
router.post('/:id/restock', requireAuth, requireManager, async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid product ID' });
  const { quantity, note } = req.body;
  const rawQty = Number(quantity);
  if (!Number.isFinite(rawQty) || rawQty <= 0 || rawQty > MAX_QUANTITY) {
    return res.status(400).json({ error: 'Restock quantity must be a positive number' });
  }
  const qty = Math.round(rawQty * 100) / 100;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const product = await applyStockMovement(client, {
      productId: id,
      storeId: req.user.store_id,
      type: 'restock',
      quantity: qty,
      note: cleanText(note) || null,
      userId: req.user.id,
    });
    await client.query('COMMIT');
    res.json(product);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Restock error:', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error' });
  } finally {
    client.release();
  }
});

module.exports = wrapRouter(router);
