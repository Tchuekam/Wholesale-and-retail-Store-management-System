const express = require('express');
const crypto = require('crypto');
const pool = require('../db');
const { requireAuth, requireAdmin, requireManager } = require('../middleware/auth');
const { applyStockMovement } = require('../lib/stock');

const router = express.Router();

const PRODUCT_COLUMNS = `p.id, p.local_id, p.store_id, p.name, p.sku, p.barcode, p.category_id,
  p.price, p.min_price, p.cost, p.stock_quantity, p.unit, p.low_stock_threshold, p.supplier, p.image_url,
  p.active, p.updated_at, p.created_at, c.name AS category_name`;

function cleanText(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text === '' ? null : text;
}

// GET /api/products — catalog for this store.
// ?include_inactive=1 gives admins the full list; sellers always get active only.
router.get('/', requireAuth, async (req, res) => {
  const includeInactive = req.query.include_inactive === '1' && req.user.role !== 'seller';
  const { rows } = await pool.query(
    `SELECT ${PRODUCT_COLUMNS}
     FROM products p LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.store_id = $1 ${includeInactive ? '' : 'AND p.active = true'}
     ORDER BY p.name ASC`,
    [req.user.store_id]
  );
  res.json(rows);
});

// POST /api/products
router.post('/', requireAuth, requireManager, async (req, res) => {
  const client = await pool.connect();
  try {
    const { name, sku, barcode, category_id, price, min_price, cost, stock_quantity, unit, low_stock_threshold, supplier, image_url } =
      req.body;
    if (!cleanText(name) || price == null || price === '') {
      return res.status(400).json({ error: 'Name and price are required' });
    }

    const openingStock = Number(stock_quantity) || 0;
    const sellPrice = Number(price) || 0;
    // No floor given means the shelf price is the floor: the seller may go up
    // but not down. A floor above the shelf price is nonsense, so clamp it.
    const floor = min_price == null || min_price === '' ? sellPrice : Math.min(Number(min_price) || 0, sellPrice);

    await client.query('BEGIN');

    const { rows } = await client.query(
      `INSERT INTO products
        (local_id, store_id, name, sku, barcode, category_id, price, min_price, cost, stock_quantity,
         unit, low_stock_threshold, supplier, image_url)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       RETURNING *`,
      [
        crypto.randomUUID(),
        req.user.store_id,
        cleanText(name),
        cleanText(sku),
        cleanText(barcode),
        category_id || null,
        sellPrice,
        floor,
        Number(cost) || 0,
        openingStock,
        cleanText(unit) || 'pcs',
        low_stock_threshold ?? 5,
        cleanText(supplier),
        cleanText(image_url),
      ]
    );
    const product = rows[0];

    // Opening stock is a movement too — otherwise the history starts with an
    // unexplained quantity.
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
    if (err.code === '23505') return res.status(409).json({ error: 'That SKU is already used by another product' });
    console.error('Create product error:', err);
    res.status(500).json({ error: 'Server error' });
  } finally {
    client.release();
  }
});

// PATCH /api/products/:id/image — sellers and managers add/edit product image
router.patch('/:id/image', requireAuth, async (req, res) => {
  const { image_url } = req.body;
  const isSeller = req.user.role === 'seller';

  const { rows: current } = await pool.query(
    'SELECT id, image_url FROM products WHERE id = $1 AND store_id = $2',
    [req.params.id, req.user.store_id]
  );
  if (!current[0]) return res.status(404).json({ error: 'Product not found' });

  if (isSeller) {
    if (current[0].image_url) {
      return res.status(403).json({ error: 'Only admins can change or delete an existing product image.' });
    }
    if (!image_url) {
      return res.status(400).json({ error: 'Seller can only add a new image.' });
    }
  }

  const { rows } = await pool.query(
    `UPDATE products SET image_url = $1, updated_at = now() WHERE id = $2 AND store_id = $3 RETURNING *`,
    [image_url || null, req.params.id, req.user.store_id]
  );
  res.json(rows[0]);
});

// PUT /api/products/:id — Manager and Admin full catalog editing
// Editing the stock field directly is allowed but is recorded as an adjustment
// movement, so the stock ledger never disagrees with the product row.
router.put('/:id', requireAuth, requireManager, async (req, res) => {
  const client = await pool.connect();
  try {
    const { name, sku, barcode, category_id, price, min_price, cost, stock_quantity, unit, low_stock_threshold, supplier, image_url, active } =
      req.body;

    await client.query('BEGIN');

    const current = await client.query('SELECT * FROM products WHERE id = $1 AND store_id = $2 FOR UPDATE', [
      req.params.id,
      req.user.store_id,
    ]);
    if (!current.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Product not found' });
    }

    const { rows } = await client.query(
      `UPDATE products SET
        name = COALESCE($1, name),
        sku = COALESCE($2, sku),
        barcode = COALESCE($3, barcode),
        category_id = COALESCE($4, category_id),
        price = COALESCE($5, price),
        min_price = LEAST(COALESCE($6, min_price, COALESCE($5, price)), COALESCE($5, price)),
        cost = COALESCE($7, cost),
        unit = COALESCE($8, unit),
        low_stock_threshold = COALESCE($9, low_stock_threshold),
        supplier = COALESCE($10, supplier),
        image_url = COALESCE($11, image_url),
        active = COALESCE($12, active),
        updated_at = now()
       WHERE id = $13 AND store_id = $14
       RETURNING *`,
      [
        cleanText(name),
        sku === undefined ? null : cleanText(sku),
        barcode === undefined ? null : cleanText(barcode),
        category_id || null,
        price === undefined || price === '' ? null : Number(price),
        min_price === undefined || min_price === '' ? null : Number(min_price),
        cost === undefined || cost === '' ? null : Number(cost),
        cleanText(unit),
        low_stock_threshold ?? null,
        supplier === undefined ? null : cleanText(supplier),
        image_url === undefined ? null : cleanText(image_url),
        active ?? null,
        req.params.id,
        req.user.store_id,
      ]
    );

    let product = rows[0];
    if (stock_quantity !== undefined && stock_quantity !== '' && stock_quantity !== null) {
      const delta = Number(stock_quantity) - Number(current.rows[0].stock_quantity);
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
  const { rows } = await pool.query(
    `UPDATE products SET active = false, updated_at = now() WHERE id = $1 AND store_id = $2 RETURNING id`,
    [req.params.id, req.user.store_id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Product not found' });
  res.json({ ok: true });
});

// POST /api/products/:id/restock
router.post('/:id/restock', requireAuth, requireManager, async (req, res) => {
  const { quantity, note } = req.body;
  const qty = Math.abs(Number(quantity) || 0);
  if (!qty) return res.status(400).json({ error: 'Quantity required' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const product = await applyStockMovement(client, {
      productId: req.params.id,
      storeId: req.user.store_id,
      type: 'restock',
      quantity: qty,
      note: cleanText(note),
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

// ---- Categories ----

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
  const name = cleanText(req.body.name);
  if (!name) return res.status(400).json({ error: 'Name required' });
  try {
    const { rows } = await pool.query(
      `UPDATE categories SET name = $1 WHERE id = $2 AND store_id = $3 RETURNING id, name`,
      [name, req.params.id, req.user.store_id]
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
// Products are never deleted with the category — they simply become
// uncategorised, because a category is a label, not an owner.
router.delete('/categories/:id', requireAuth, requireManager, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const moved = await client.query(
      `UPDATE products SET category_id = NULL, updated_at = now()
       WHERE category_id = $1 AND store_id = $2`,
      [req.params.id, req.user.store_id]
    );
    const { rows } = await client.query(
      `DELETE FROM categories WHERE id = $1 AND store_id = $2 RETURNING id`,
      [req.params.id, req.user.store_id]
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

module.exports = router;
