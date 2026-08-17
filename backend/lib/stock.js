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
 * Uses FOR UPDATE row locking to prevent concurrent lost updates.
 *
 * @returns the updated product row
 */
async function applyStockMovement(client, { productId, storeId, type, quantity, note, userId, saleId }) {
  const delta = Number(quantity);
  if (!Number.isFinite(delta) || delta === 0) {
    throw Object.assign(new Error('Movement quantity must be a non-zero number'), { status: 400 });
  }

  // Row lock on product to prevent concurrent lost updates
  const currentRes = await client.query(
    'SELECT stock_quantity FROM products WHERE id = $1 AND store_id = $2 FOR UPDATE',
    [productId, storeId]
  );
  const productRow = currentRes.rows[0];
  if (!productRow) {
    throw Object.assign(new Error('Product not found'), { status: 404 });
  }

  const currentStock = Number(productRow.stock_quantity) || 0;
  const newStock = Math.max(0, currentStock + delta);

  const { rows } = await client.query(
    `UPDATE products SET stock_quantity = $1, updated_at = now()
     WHERE id = $2 AND store_id = $3
     RETURNING *`,
    [newStock, productId, storeId]
  );
  const product = rows[0];

  await client.query(
    `INSERT INTO stock_movements (store_id, product_id, type, quantity, note, created_by, sale_id, balance_after)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [storeId, productId, type, delta, note || null, userId || null, saleId || null, newStock]
  );

  return product;
}

/** Normalise a UI intent ("record 3 damaged") into a signed delta. */
function signedQuantity(type, quantity) {
  const magnitude = Math.abs(Number(quantity) || 0);
  return INBOUND.includes(type) ? magnitude : -magnitude;
}

module.exports = { applyStockMovement, signedQuantity, INBOUND };
