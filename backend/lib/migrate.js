const fs = require('fs');
const path = require('path');
const pool = require('../db');

/**
 * Auto-migration runner on Hub startup.
 * Runs backend/schema.sql idempotently.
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
      // Execute the entire schema script
      await client.query(sql);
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
