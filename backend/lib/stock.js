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
  const delta = Number(quantity);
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

  const { rows } = await client.query(
    `UPDATE products
     SET stock_quantity = GREATEST(stock_quantity + $1, 0),
         updated_at = now()
     WHERE id = $2 AND store_id = $3
     RETURNING *`,
    [delta, productId, storeId]
  );
  const product = rows[0];
  if (!product) {
    throw Object.assign(new Error('Product not found'), { status: 404 });
  }

  await client.query(
    `INSERT INTO stock_movements (store_id, product_id, type, quantity, note, created_by, sale_id, balance_after, local_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [storeId, productId, type, delta, note || null, userId || null, saleId || null, product.stock_quantity, cleanedLocalId]
  );

  return product;
}

/** Normalise a UI intent ("record 3 damaged") into a signed delta. */
function signedQuantity(type, quantity) {
  const magnitude = Math.abs(Number(quantity) || 0);
  return INBOUND.includes(type) ? magnitude : -magnitude;
}

module.exports = { applyStockMovement, signedQuantity, INBOUND };
