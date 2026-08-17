-- Supermarket Management System schema
--
-- Safe to run repeatedly. Every statement is idempotent, so this file doubles as
-- the initial install AND the migration for an existing database:
--
--   sudo -u postgres psql -d supermarket -f backend/schema.sql
--
-- =============================================================================
-- 1. TABLES
-- =============================================================================

CREATE TABLE IF NOT EXISTS stores (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  address TEXT,
  phone TEXT,
  currency TEXT NOT NULL DEFAULT 'XAF',
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Store contact details print on every receipt.
ALTER TABLE stores ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS receipt_footer TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS momo_number TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS om_number TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS logo_url TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS setup_completed BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 'manager' sits between admin and seller: full operational access, no user admin.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'manager', 'seller'));

-- How much discount this user may apply at the till. 0 = none allowed.
ALTER TABLE users ADD COLUMN IF NOT EXISTS max_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_pin_attempts INT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_locked_until TIMESTAMPTZ;

-- =============================================================================
-- DEVICE MANAGEMENT & SECURE PAIRING
-- =============================================================================

CREATE TABLE IF NOT EXISTS devices (
  id SERIAL PRIMARY KEY,
  device_id TEXT UNIQUE NOT NULL,
  store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
  device_name TEXT NOT NULL,
  device_type TEXT NOT NULL DEFAULT 'pos',
  device_token_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  ip_address TEXT,
  paired_at TIMESTAMPTZ DEFAULT now(),
  last_seen_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE devices DROP CONSTRAINT IF EXISTS devices_status_check;
ALTER TABLE devices ADD CONSTRAINT devices_status_check CHECK (status IN ('active', 'revoked'));

CREATE INDEX IF NOT EXISTS idx_devices_store ON devices(store_id);
CREATE INDEX IF NOT EXISTS idx_devices_device_id ON devices(device_id);

CREATE TABLE IF NOT EXISTS pairing_sessions (
  id SERIAL PRIMARY KEY,
  session_id TEXT UNIQUE NOT NULL,
  store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
  pairing_code TEXT NOT NULL,
  token TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  claimed_at TIMESTAMPTZ,
  claimed_by_device_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_pairing_code ON pairing_sessions(pairing_code);
CREATE INDEX IF NOT EXISTS idx_pairing_session_id ON pairing_sessions(session_id);

CREATE TABLE IF NOT EXISTS audit_logs (
  id SERIAL PRIMARY KEY,
  store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  device_id TEXT,
  action TEXT NOT NULL,
  details JSONB,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_store ON audit_logs(store_id, created_at DESC);

CREATE TABLE IF NOT EXISTS categories (
  id SERIAL PRIMARY KEY,
  store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Category names were not unique before. An existing database may already have
-- duplicates, and refusing to add an index is far better than refusing to
-- migrate, so this is advisory: clean the duplicates up and re-run to get it.
DO $$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS idx_categories_store_name ON categories(store_id, lower(name));
EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'Skipped unique index on category names — duplicates exist. Merge them and re-run this file.';
END $$;

CREATE TABLE IF NOT EXISTS products (
  id SERIAL PRIMARY KEY,
  local_id TEXT UNIQUE,
  store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  barcode TEXT,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  price NUMERIC(12,2) NOT NULL DEFAULT 0,
  cost NUMERIC(12,2) DEFAULT 0,
  stock_quantity NUMERIC(12,2) NOT NULL DEFAULT 0,
  unit TEXT NOT NULL DEFAULT 'pcs',
  low_stock_threshold NUMERIC(12,2) NOT NULL DEFAULT 5,
  active BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ DEFAULT now(),
  created_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE products ADD COLUMN IF NOT EXISTS sku TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS supplier TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS image_url TEXT;

-- The floor a seller may never go under. `price` is the normal shelf price and
-- the default; a seller may negotiate UPWARDS freely but never below min_price.
-- Defaults to the shelf price so existing products behave exactly as before.
ALTER TABLE products ADD COLUMN IF NOT EXISTS min_price NUMERIC(12,2);
UPDATE products SET min_price = price WHERE min_price IS NULL;

CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(store_id, barcode);
CREATE INDEX IF NOT EXISTS idx_products_store ON products(store_id);
-- SKU is optional, but must be unique within a store when present.
DO $$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS idx_products_store_sku
    ON products(store_id, lower(sku)) WHERE sku IS NOT NULL AND sku <> '';
EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'Skipped unique index on product SKUs — duplicates exist. Fix them and re-run this file.';
END $$;

CREATE TABLE IF NOT EXISTS sales (
  id SERIAL PRIMARY KEY,
  local_id TEXT UNIQUE NOT NULL,
  store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
  seller_id INTEGER REFERENCES users(id),
  total NUMERIC(12,2) NOT NULL,
  payment_method TEXT NOT NULL DEFAULT 'cash',
  amount_paid NUMERIC(12,2),
  status TEXT NOT NULL DEFAULT 'completed',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  synced_at TIMESTAMPTZ DEFAULT now()
);

-- subtotal = sum of line totals before discount; total = what the customer paid.
ALTER TABLE sales ADD COLUMN IF NOT EXISTS subtotal NUMERIC(12,2);
ALTER TABLE sales ADD COLUMN IF NOT EXISTS discount NUMERIC(12,2) NOT NULL DEFAULT 0;
-- Human-readable reference generated on the device, so an offline receipt can
-- still be quoted by the customer before the sale ever reaches the server.
ALTER TABLE sales ADD COLUMN IF NOT EXISTS receipt_number TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS device_id TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS customer_name TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS customer_phone TEXT;
UPDATE sales SET subtotal = total WHERE subtotal IS NULL;

CREATE INDEX IF NOT EXISTS idx_sales_store_date ON sales(store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_seller ON sales(seller_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_store_seller ON sales(store_id, seller_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_store_payment ON sales(store_id, payment_method, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_receipt ON sales(store_id, receipt_number);

CREATE TABLE IF NOT EXISTS sale_items (
  id SERIAL PRIMARY KEY,
  sale_id INTEGER REFERENCES sales(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id),
  product_name TEXT NOT NULL,
  quantity NUMERIC(12,2) NOT NULL,
  unit_price NUMERIC(12,2) NOT NULL,
  subtotal NUMERIC(12,2) NOT NULL
);

-- Snapshots taken at the moment of sale. Changing a product later must never
-- rewrite history, so name/price/cost/category all live on the line item.
ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS cost_price NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS category_name TEXT;
-- The floor in force when the line synced, plus a flag if the line came in under
-- it. A sale is never rejected for this — an offline till can legitimately hold a
-- stale floor, and the goods have already left the shop — so it is recorded for
-- the admin to review rather than refused.
ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS min_price NUMERIC(12,2);
ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS below_min_price BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items(sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_items_product ON sale_items(product_id);

CREATE TABLE IF NOT EXISTS stock_movements (
  id SERIAL PRIMARY KEY,
  product_id INTEGER REFERENCES products(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  quantity NUMERIC(12,2) NOT NULL, -- positive = added, negative = removed
  note TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE;
ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS sale_id INTEGER REFERENCES sales(id) ON DELETE SET NULL;
ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS balance_after NUMERIC(12,2);

-- Backfill store_id for rows written before the column existed.
UPDATE stock_movements m SET store_id = p.store_id
  FROM products p WHERE p.id = m.product_id AND m.store_id IS NULL;

ALTER TABLE stock_movements DROP CONSTRAINT IF EXISTS stock_movements_type_check;
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_type_check
  CHECK (type IN ('initial', 'restock', 'sale', 'damage', 'loss', 'adjustment', 'return'));

CREATE INDEX IF NOT EXISTS idx_stock_movements_store ON stock_movements(store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movements_product ON stock_movements(product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movements_store_prod ON stock_movements(store_id, product_id, created_at DESC);

-- =============================================================================
-- 2. SEED
-- =============================================================================

INSERT INTO stores (id, name, currency) VALUES (1, 'My Supermarket', 'XAF')
  ON CONFLICT (id) DO NOTHING;
-- Keep the SERIAL in step with the explicit id above.
SELECT setval('stores_id_seq', GREATEST((SELECT MAX(id) FROM stores), 1));

-- Default admin — password 'admin123'. CHANGE THIS IMMEDIATELY.
INSERT INTO users (store_id, name, email, password_hash, role, max_discount_percent)
VALUES (1, 'Admin', 'admin@store.com', '$2a$10$VXdqxqYHSJlERCi2D6w7uOBMNpyntocmdNUia/L87KJxAcVkk.Xfa', 'admin', 100)
ON CONFLICT (email) DO NOTHING;

-- Admins are always allowed to discount, whatever the column defaulted to.
UPDATE users SET max_discount_percent = 100 WHERE role = 'admin' AND max_discount_percent = 0;
