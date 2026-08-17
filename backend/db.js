const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // If your Postgres requires SSL (e.g. managed cloud DB), set PGSSL=true in .env
  // Defaults to strict certificate validation (rejectUnauthorized: true) unless PGSSL_REJECT_UNAUTHORIZED=false is explicitly set.
  ssl:
    process.env.PGSSL === 'true'
      ? { rejectUnauthorized: process.env.PGSSL_REJECT_UNAUTHORIZED === 'false' ? false : true }
      : false,
});

pool.on('error', (err) => {
  console.error('Unexpected error on idle Postgres client', err);
});

module.exports = pool;
