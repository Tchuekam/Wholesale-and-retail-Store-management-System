const fs = require('fs');
const path = require('path');
const pool = require('../db');
const { retirePresetAccounts, findStoresWithActivePresets } = require('./presetAccounts');

// Financial COGS invariant: whenever a sale_item is inserted without an explicit
// cost_price (NULL, e.g. from a cashier till that omits wholesale cost),
// populate it from the same store's products.cost so gross/net profit never
// overstates margin while preserving explicit 0-cost promotional/restored lines.
const POST_SCHEMA_INVARIANTS_SQL = `
CREATE OR REPLACE FUNCTION magida_fill_sale_item_cost()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.cost_price IS NULL AND NEW.product_id IS NOT NULL THEN
    SELECT COALESCE(p.cost, 0) INTO NEW.cost_price
    FROM products p
    JOIN sales s ON s.id = NEW.sale_id
    WHERE p.id = NEW.product_id AND p.store_id = s.store_id;
    NEW.cost_price := COALESCE(NEW.cost_price, 0);
  ELSIF NEW.cost_price IS NULL THEN
    NEW.cost_price := 0;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sale_items_fill_cost ON sale_items;
CREATE TRIGGER trg_sale_items_fill_cost
  BEFORE INSERT ON sale_items
  FOR EACH ROW
  EXECUTE FUNCTION magida_fill_sale_item_cost();
`;

/**
 * Retire the built-in accounts earlier releases shipped with published
 * credentials, in every store that now has an administrator able to sign in,
 * and say plainly which stores still have them and why.
 */
async function retireBuiltInAccounts(client) {
  const retired = await retirePresetAccounts(client, null);
  if (retired.length > 0) {
    console.log(`[Migrate] Retired ${retired.length} built-in account(s) with published credentials.`);
  }
  const remaining = await findStoresWithActivePresets(client);
  for (const { store_id, count } of remaining) {
    console.warn(
      `[Migrate] Store ${store_id} still has ${count} active built-in account(s) with published credentials ` +
        'because no administrator there has a PIN or password. Set an Admin PIN to retire them, ' +
        'or run: node scripts/reset-admin-access.js'
    );
  }
}

/**
 * Auto-migration runner on Hub startup.
 * Runs backend/schema.sql and post-schema database invariants idempotently.
 */
async function runMigrations(maxRetries = 10, retryDelayMs = 1500) {
  const schemaPath = path.resolve(__dirname, '../schema.sql');
  if (!fs.existsSync(schemaPath)) {
    console.warn(`[Migrate] Schema file not found at ${schemaPath}`);
    return;
  }

  const sql = fs.readFileSync(schemaPath, 'utf8');

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    let client;
    try {
      client = await pool.connect();
      // Execute the entire schema script and database invariants
      await client.query(sql);
      await client.query(POST_SCHEMA_INVARIANTS_SQL);
      await retireBuiltInAccounts(client);
      console.log('[Migrate] Database schema verified & up to date.');
      return true;
    } catch (err) {
      console.warn(`[Migrate] DB connection/migration attempt ${attempt}/${maxRetries} failed: ${err.message}`);
      if (attempt === maxRetries) {
        console.error('[Migrate] Max retries reached. Server will start, but database operations may fail until DB is accessible.');
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    } finally {
      if (client) client.release();
    }
  }
  return false;
}

module.exports = { runMigrations };
