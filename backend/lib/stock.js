/**
 * Stock is always changed through these helpers so that every movement leaves a
 * traceable row behind. Reading stock_movements for a product must be enough to
 * explain how it arrived at its current quantity.
 */

/** Movement types that add stock. Everything else removes it. */
const INBOUND = ['initial', 'restock', 'return'];

/**
 * Apply a signed quantity delta to a product and record the movement.
 * Must be called inside an open transaction on `client`.
 * Uses atomic UPDATE ... RETURNING to ensure deadlock-free serialization.
 *
 * @returns the updated product row
 */
async function applyStockMovement(client, { productId, storeId, type, quantity, note, userId, saleId, localId = null }) {
  const delta = Math.round(Number(quantity) * 100) / 100;
  if (!Number.isFinite(delta) || delta === 0) {
    throw Object.assign(new Error('Movement quantity must be a non-zero number'), { status: 400 });
  }

  const cleanedLocalId = typeof localId === 'string' && localId.trim() ? localId.trim().slice(0, 128) : null;
  if (cleanedLocalId) {
    const dup = await client.query(
      'SELECT product_id FROM stock_movements WHERE store_id = $1 AND local_id = $2 LIMIT 1',
      [storeId, cleanedLocalId]
    );
    if (dup.rows[0]) {
      const existingProd = await client.query('SELECT * FROM products WHERE id = $1 AND store_id = $2', [
        dup.rows[0].product_id,
        storeId,
      ]);
      if (existingProd.rows[0]) return existingProd.rows[0];
    }
  }

  // Wrap idempotent movements in a savepoint so a concurrent duplicate local_id
  // race (PG 23505) rolls back both the duplicate stock UPDATE and INSERT cleanly.
  if (cleanedLocalId) {
    await client.query('SAVEPOINT stock_mv_idemp');
  }

  try {
    // Lock the row and compute the exact applied delta (new_stock - old_stock)
    // so the stock_movements ledger always reconciles 1:1 with products.stock_quantity,
    // even when a negative delta is clamped at 0.
    const { rows } = await client.query(
      `WITH prev AS (
         SELECT id, stock_quantity AS old_stock
         FROM products
         WHERE id = $2 AND store_id = $3
         FOR UPDATE
       ),
       upd AS (
         UPDATE products p
         SET stock_quantity = GREATEST(p.stock_quantity + $1, 0),
             updated_at = now()
         FROM prev
         WHERE p.id = prev.id
         RETURNING p.*, (p.stock_quantity - prev.old_stock) AS applied_delta
       )
       SELECT * FROM upd`,
      [delta, productId, storeId]
    );
    const row = rows[0];
    if (!row) {
      if (cleanedLocalId) await client.query('RELEASE SAVEPOINT stock_mv_idemp');
      throw Object.assign(new Error('Product not found'), { status: 404 });
    }

    const appliedDelta = Number(row.applied_delta);
    const { applied_delta: _omit, ...product } = row;
    const clampedNote =
      Math.abs(appliedDelta - delta) > 0.005
        ? `${note ? `${note} ` : ''}(requested ${delta}, clamped to ${appliedDelta})`
        : note || null;

    await client.query(
      `INSERT INTO stock_movements (store_id, product_id, type, quantity, note, created_by, sale_id, balance_after, local_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        storeId,
        productId,
        type,
        appliedDelta,
        clampedNote,
        userId || null,
        saleId || null,
        product.stock_quantity,
        cleanedLocalId,
      ]
    );

    if (cleanedLocalId) {
      await client.query('RELEASE SAVEPOINT stock_mv_idemp');
    }
    return product;
  } catch (err) {
    if (cleanedLocalId && err.code === '23505') {
      await client.query('ROLLBACK TO SAVEPOINT stock_mv_idemp');
      await client.query('RELEASE SAVEPOINT stock_mv_idemp');
      const existingProd = await client.query('SELECT * FROM products WHERE id = $1 AND store_id = $2', [
        productId,
        storeId,
      ]);
      if (existingProd.rows[0]) return existingProd.rows[0];
    } else if (cleanedLocalId) {
      await client.query('ROLLBACK TO SAVEPOINT stock_mv_idemp').catch(() => {});
    }
    throw err;
  }
}

/** Normalise a UI intent ("record 3 damaged") into a signed delta. */
function signedQuantity(type, quantity) {
  const magnitude = Math.abs(Number(quantity) || 0);
  return INBOUND.includes(type) ? magnitude : -magnitude;
}

module.exports = { applyStockMovement, signedQuantity, INBOUND };
