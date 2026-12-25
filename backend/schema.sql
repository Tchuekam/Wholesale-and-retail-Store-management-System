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
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_passwordless BOOLEAN NOT NULL DEFAULT false;

-- Marks the built-in accounts earlier releases seeded with published
-- credentials. Used only to find and retire them (backend/lib/presetAccounts.js);
-- an account stops being a preset as soon as anyone gives it a real credential.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_preset BOOLEAN NOT NULL DEFAULT false;

-- Seller entry model. A cashier opens the till by picking their profile; the
-- shop's protection is that a seller session can only reach the POS, and every
-- action that changes the shop sits behind the Admin PIN. A shop that wants the
-- old behaviour back turns this off and cashiers are asked for their PIN again.
ALTER TABLE stores ADD COLUMN IF NOT EXISTS allow_open_seller_entry BOOLEAN NOT NULL DEFAULT true;

-- When the admin last changed their PIN. Surfaced in Settings; the PIN itself
-- is only ever stored as the bcrypt hash in users.pin_hash.
ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_set_at TIMESTAMPTZ;

-- Monotonic per-user session generation counter. Incrementing this immediately
-- invalidates every previously issued JWT for the user (password/PIN change,
-- deactivation, role downgrade, or "sign out all sessions").
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_users_store_active ON users(store_id, active);

-- Explicit per-token revocation list (populated by POST /api/auth/logout).
-- Expired rows are pruned opportunistically so the table stays tiny.
CREATE TABLE IF NOT EXISTS revoked_tokens (
  jti TEXT PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_revoked_tokens_expires ON revoked_tokens(expires_at);

-- Backfill for shops that already had a PIN before the column existed, so the
-- Settings screen does not report "never set" for a PIN that plainly works.
UPDATE users SET pin_set_at = COALESCE(created_at, now())
WHERE pin_hash IS NOT NULL AND pin_set_at IS NULL;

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

ALTER TABLE pairing_sessions ADD COLUMN IF NOT EXISTS token_hash TEXT;
ALTER TABLE pairing_sessions ADD COLUMN IF NOT EXISTS token_encrypted TEXT;
ALTER TABLE pairing_sessions ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_pairing_code ON pairing_sessions(pairing_code);
CREATE INDEX IF NOT EXISTS idx_pairing_session_id ON pairing_sessions(session_id);
CREATE INDEX IF NOT EXISTS idx_pairing_sessions_token_hash
  ON pairing_sessions(token_hash) WHERE token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pairing_sessions_store_active
  ON pairing_sessions(store_id, expires_at DESC)
  WHERE claimed_at IS NULL AND revoked_at IS NULL;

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
-- SUPPLIERS & PROCUREMENT
--
-- `products.supplier` was, and remains, a free-text field. Rather than force a
-- migration that could lose data, `supplier_id` is added beside it: the text
-- stays as the legacy value and is used to seed real supplier rows. Nothing
-- reads the text column any more, but nothing breaks that still writes it.
-- =============================================================================

CREATE TABLE IF NOT EXISTS suppliers (
  id SERIAL PRIMARY KEY,
  store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  address TEXT,
  notes TEXT,
  -- Days between placing an order and goods arriving. Drives how early a
  -- stockout warning has to fire to still be actionable.
  lead_time_days INTEGER NOT NULL DEFAULT 3,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_suppliers_store ON suppliers(store_id);
DO $$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS idx_suppliers_store_name ON suppliers(store_id, lower(name));
EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'Skipped unique index on supplier names — duplicates exist. Merge them and re-run this file.';
END $$;

ALTER TABLE products ADD COLUMN IF NOT EXISTS supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL;
-- Optional per-product overrides. NULL means "let the forecast decide", which is
-- the right default: a shop should not have to tune 500 products by hand.
ALTER TABLE products ADD COLUMN IF NOT EXISTS reorder_point NUMERIC(12,2);
ALTER TABLE products ADD COLUMN IF NOT EXISTS reorder_quantity NUMERIC(12,2);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id SERIAL PRIMARY KEY,
  store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
  supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
  reference TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  note TEXT,
  expected_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  sent_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ
);

ALTER TABLE purchase_orders DROP CONSTRAINT IF EXISTS purchase_orders_status_check;
ALTER TABLE purchase_orders ADD CONSTRAINT purchase_orders_status_check
  CHECK (status IN ('draft', 'sent', 'partial', 'received', 'cancelled'));

CREATE INDEX IF NOT EXISTS idx_po_store ON purchase_orders(store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_po_supplier ON purchase_orders(supplier_id);

CREATE TABLE IF NOT EXISTS purchase_order_items (
  id SERIAL PRIMARY KEY,
  purchase_order_id INTEGER REFERENCES purchase_orders(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  -- Snapshot, exactly like sale_items: a renamed product must not rewrite the
  -- order that was sent to the supplier last month.
  product_name TEXT NOT NULL,
  quantity_ordered NUMERIC(12,2) NOT NULL,
  quantity_received NUMERIC(12,2) NOT NULL DEFAULT 0,
  unit_cost NUMERIC(12,2) NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_po_items_po ON purchase_order_items(purchase_order_id);

-- =============================================================================
-- CUSTOMERS, LOYALTY & RETENTION
--
-- Sales already carried customer_name / customer_phone as free text typed at the
-- till. That stays: it is the offline-safe capture path and it prints on the
-- receipt. `customer_id` is resolved server-side on sync by matching the phone
-- number, so a till needs no customer database to keep working offline and the
-- back office still gets a real profile with history.
-- =============================================================================

CREATE TABLE IF NOT EXISTS customers (
  id SERIAL PRIMARY KEY,
  store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
  name TEXT,
  phone TEXT,
  email TEXT,
  notes TEXT,
  loyalty_points NUMERIC(12,2) NOT NULL DEFAULT 0,
  -- Denormalised rollups. Recomputed on every sync rather than derived at read
  -- time: the segment queries below run on every dashboard load and a shop with
  -- three years of history should not pay for a full scan to answer them.
  total_spent NUMERIC(14,2) NOT NULL DEFAULT 0,
  visit_count INTEGER NOT NULL DEFAULT 0,
  first_purchase_at TIMESTAMPTZ,
  last_purchase_at TIMESTAMPTZ,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_customers_store ON customers(store_id);
CREATE INDEX IF NOT EXISTS idx_customers_last_purchase ON customers(store_id, last_purchase_at DESC);
-- A phone number is the identity a Cameroonian shop actually has for a customer.
-- Unique per store, and only when present — plenty of walk-ins never give one.
DO $$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_store_phone
    ON customers(store_id, phone) WHERE phone IS NOT NULL AND phone <> '';
EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'Skipped unique index on customer phones — duplicates exist. Merge them and re-run this file.';
END $$;

ALTER TABLE sales ADD COLUMN IF NOT EXISTS customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_sales_customer ON sales(customer_id, created_at DESC);

-- Every points change leaves a row, for the same reason every stock change does:
-- a balance nobody can explain is a balance nobody trusts.
CREATE TABLE IF NOT EXISTS loyalty_events (
  id SERIAL PRIMARY KEY,
  store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
  customer_id INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  sale_id INTEGER REFERENCES sales(id) ON DELETE SET NULL,
  points NUMERIC(12,2) NOT NULL,
  type TEXT NOT NULL,
  note TEXT,
  balance_after NUMERIC(12,2),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE loyalty_events DROP CONSTRAINT IF EXISTS loyalty_events_type_check;
ALTER TABLE loyalty_events ADD CONSTRAINT loyalty_events_type_check
  CHECK (type IN ('earn', 'redeem', 'adjustment', 'expiry'));

CREATE INDEX IF NOT EXISTS idx_loyalty_customer ON loyalty_events(customer_id, created_at DESC);

-- Loyalty is off until a shop turns it on: points appearing on receipts nobody
-- asked for would be a surprise, not a feature.
ALTER TABLE stores ADD COLUMN IF NOT EXISTS loyalty_enabled BOOLEAN NOT NULL DEFAULT false;
-- Points earned per unit of currency spent (0.01 => 1 point per 100 XAF).
ALTER TABLE stores ADD COLUMN IF NOT EXISTS loyalty_points_per_currency NUMERIC(12,4) NOT NULL DEFAULT 0.01;
-- Currency value of one point when redeemed.
ALTER TABLE stores ADD COLUMN IF NOT EXISTS loyalty_point_value NUMERIC(12,4) NOT NULL DEFAULT 1;

-- A campaign here is a recorded intent to re-engage a segment, plus the list it
-- was aimed at. Magida does not send the WhatsApp message itself — it prepares
-- the text and the numbers, and the owner sends from their own phone.
CREATE TABLE IF NOT EXISTS customer_campaigns (
  id SERIAL PRIMARY KEY,
  store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  segment TEXT NOT NULL,
  message TEXT,
  customer_count INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_campaigns_store ON customer_campaigns(store_id, created_at DESC);

-- =============================================================================
-- ONE-TIME BACKFILLS — tracked in schema_migrations so they run exactly once
-- instead of locking tables or resurrecting soft-deleted rows on every boot.
-- =============================================================================

CREATE TABLE IF NOT EXISTS schema_migrations (
  name TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE name = 'backfill_suppliers_and_customers_v1') THEN
    -- Seed suppliers from the legacy free-text column.
    INSERT INTO suppliers (store_id, name)
    SELECT DISTINCT p.store_id, btrim(p.supplier)
    FROM products p
    WHERE p.supplier IS NOT NULL AND btrim(p.supplier) <> '' AND p.store_id IS NOT NULL
    ON CONFLICT DO NOTHING;

    UPDATE products p SET supplier_id = s.id
    FROM suppliers s
    WHERE p.supplier_id IS NULL AND p.supplier IS NOT NULL
      AND s.store_id = p.store_id AND lower(s.name) = lower(btrim(p.supplier));

    -- Seed customers from sales that already carry a phone number.
    INSERT INTO customers (store_id, name, phone, first_purchase_at, last_purchase_at)
    SELECT s.store_id,
           (ARRAY_AGG(s.customer_name ORDER BY s.created_at DESC))[1],
           s.customer_phone,
           MIN(s.created_at),
           MAX(s.created_at)
    FROM sales s
    WHERE s.customer_phone IS NOT NULL AND btrim(s.customer_phone) <> '' AND s.store_id IS NOT NULL
    GROUP BY s.store_id, s.customer_phone
    ON CONFLICT DO NOTHING;

    UPDATE sales s SET customer_id = c.id
    FROM customers c
    WHERE s.customer_id IS NULL AND s.customer_phone IS NOT NULL
      AND c.store_id = s.store_id AND c.phone = s.customer_phone;

    -- Recompute the rollups from the linked history, so a freshly migrated database
    -- has correct totals rather than zeroes waiting for the next sale.
    UPDATE customers c SET
      total_spent = agg.total_spent,
      visit_count = agg.visit_count,
      first_purchase_at = agg.first_at,
      last_purchase_at = agg.last_at
    FROM (
      SELECT customer_id, SUM(total) AS total_spent, COUNT(*) AS visit_count,
             MIN(created_at) AS first_at, MAX(created_at) AS last_at
      FROM sales WHERE customer_id IS NOT NULL GROUP BY customer_id
    ) agg
    WHERE c.id = agg.customer_id;

    INSERT INTO schema_migrations (name) VALUES ('backfill_suppliers_and_customers_v1')
    ON CONFLICT (name) DO NOTHING;
  END IF;
END $$;

-- =============================================================================
-- 2. SEED
-- =============================================================================

INSERT INTO stores (id, name, currency) VALUES (1, 'My Supermarket', 'XAF')
  ON CONFLICT (id) DO NOTHING;
-- Keep the SERIAL in step with the explicit id above.
SELECT setval('stores_id_seq', GREATEST((SELECT MAX(id) FROM stores), 1));

-- Built-in accounts from earlier releases.
--
-- Earlier versions seeded eight accounts here (admin@store.com, manager1-2@,
-- vender1-5@store.com) whose passwords and PINs were printed on every
-- installation's sign-in screen, and restored them on every boot. They are no
-- longer created. Rows that still carry the published password are marked
-- `is_preset` so backend/lib/presetAccounts.js can retire them once the store
-- has an administrator who can sign in (see runMigrations).
UPDATE users u SET is_preset = true
FROM (VALUES
  ('admin@store.com',    '$2a$10$K/gAFa46jrhI0bQV5iwwU.HYeUBhct/5FRl5AfLThDJ0Q5/K.497y'),
  ('manager1@store.com', '$2a$10$VmycC9mrsVyRbDxE6JEAx.Qud.WCOSLPNP0Ndoxyyv48zoXH4PYvy'),
  ('manager2@store.com', '$2a$10$VmycC9mrsVyRbDxE6JEAx.Qud.WCOSLPNP0Ndoxyyv48zoXH4PYvy'),
  ('vender1@store.com',  '$2a$10$APKsi.EgUZe2T9CuvSlK..CJSi5NOQ/Uk.vpUkU.OhVPH7QqJRgXG'),
  ('vender2@store.com',  '$2a$10$APKsi.EgUZe2T9CuvSlK..CJSi5NOQ/Uk.vpUkU.OhVPH7QqJRgXG'),
  ('vender3@store.com',  '$2a$10$APKsi.EgUZe2T9CuvSlK..CJSi5NOQ/Uk.vpUkU.OhVPH7QqJRgXG'),
  ('vender4@store.com',  '$2a$10$APKsi.EgUZe2T9CuvSlK..CJSi5NOQ/Uk.vpUkU.OhVPH7QqJRgXG'),
  ('vender5@store.com',  '$2a$10$APKsi.EgUZe2T9CuvSlK..CJSi5NOQ/Uk.vpUkU.OhVPH7QqJRgXG')
) AS preset(email, password_hash)
WHERE lower(u.email) = preset.email
  AND u.password_hash = preset.password_hash
  AND NOT u.is_preset;

-- Admins are always allowed to discount, whatever the column defaulted to.
UPDATE users SET max_discount_percent = 100 WHERE role = 'admin' AND max_discount_percent = 0;

-- =============================================================================
-- OPERATIONAL EXPENSES
-- =============================================================================

CREATE TABLE IF NOT EXISTS expenses (
  id SERIAL PRIMARY KEY,
  local_id TEXT UNIQUE,
  store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  amount NUMERIC(12,2) NOT NULL,
  description TEXT,
  seller_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  synced_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_expenses_store ON expenses(store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_expenses_local_id ON expenses(local_id);

-- =============================================================================
-- TELEMETRY & OBSERVABILITY TABLES (added v1.5.0)
-- =============================================================================

-- APK Download tracking
-- Records every APK download routed through /api/downloads/magida.apk.
-- IPs are SHA-256 hashed before storage.
CREATE TABLE IF NOT EXISTS downloads (
  id SERIAL PRIMARY KEY,
  version TEXT NOT NULL DEFAULT 'latest',
  source TEXT NOT NULL DEFAULT 'unknown',
  platform TEXT,
  channel TEXT NOT NULL DEFAULT 'production',
  user_agent TEXT,
  ip_hash TEXT,
  referrer TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_downloads_created ON downloads(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_downloads_version ON downloads(version, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_downloads_channel ON downloads(channel, created_at DESC);

-- Error telemetry mirror
-- Subset of PostHog events mirrored here for fleet-level error analysis
-- without requiring the PostHog API. Stack traces are NOT stored here — only
-- metadata for aggregation.
CREATE TABLE IF NOT EXISTS error_reports (
  id SERIAL PRIMARY KEY,
  error_id TEXT UNIQUE NOT NULL,
  install_id TEXT,
  device_id TEXT,
  store_id INTEGER,
  session_id TEXT,
  app_version TEXT,
  platform TEXT,
  screen TEXT,
  error_type TEXT NOT NULL,
  error_message TEXT,
  fingerprint TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_errors_fingerprint ON error_reports(fingerprint, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_errors_version ON error_reports(app_version, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_errors_install ON error_reports(install_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_errors_created ON error_reports(created_at DESC);

-- Add app_version tracking to devices table (for fleet version distribution)
ALTER TABLE devices ADD COLUMN IF NOT EXISTS app_version TEXT;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS install_id TEXT;

-- Idempotency keys for offline outbox retries (products, customers, stock_movements)
ALTER TABLE customers ADD COLUMN IF NOT EXISTS local_id TEXT;
ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS local_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_products_store_local_id
  ON products(store_id, local_id) WHERE local_id IS NOT NULL;
-- Every product carries a stable id, so a backup restored twice, or onto a new
-- hub, recognises its products instead of adding a second copy of each.
UPDATE products SET local_id = gen_random_uuid()::text WHERE local_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_store_local_id
  ON customers(store_id, local_id) WHERE local_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_movements_store_local_id
  ON stock_movements(store_id, local_id) WHERE local_id IS NOT NULL;

-- Mobile money / manual payment verification metadata on sales
ALTER TABLE sales ADD COLUMN IF NOT EXISTS payment_reference TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS payment_verified BOOLEAN NOT NULL DEFAULT true;

-- Discounts above the seller's limit. The till records what the customer
-- actually paid; the server used to quietly lower such a discount to the limit,
-- which made the books claim money that was never collected and hid the
-- over-limit discount from the owner. The sale is now recorded as it happened
-- and flagged here for review.
ALTER TABLE sales ADD COLUMN IF NOT EXISTS discount_over_limit BOOLEAN NOT NULL DEFAULT false;
-- Who pushed the sale to the server, when that is not the seller it is
-- attributed to (a shared till syncing an earlier shift's queue).
ALTER TABLE sales ADD COLUMN IF NOT EXISTS synced_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_sales_discount_over_limit ON sales(store_id, created_at DESC) WHERE discount_over_limit;

-- =============================================================================
-- PLATFORM COMMAND CENTER & FLEET OBSERVABILITY
-- =============================================================================

-- Store lifecycle & commercial plan metadata for Super-Admin control
ALTER TABLE stores ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE stores ADD COLUMN IF NOT EXISTS suspended_reason TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS plan TEXT NOT NULL DEFAULT 'free';
ALTER TABLE stores ADD COLUMN IF NOT EXISTS notes TEXT;

ALTER TABLE stores DROP CONSTRAINT IF EXISTS stores_status_check;
ALTER TABLE stores ADD CONSTRAINT stores_status_check CHECK (status IN ('active', 'suspended'));

-- Real-time Web & Mobile client installation sessions (covers every user/app
-- instance across desktop_web, mobile_web, and android_native — not only paired tills)
CREATE TABLE IF NOT EXISTS client_sessions (
  id SERIAL PRIMARY KEY,
  install_id TEXT UNIQUE NOT NULL,
  device_id TEXT,
  session_id TEXT,
  store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  user_name TEXT,
  user_role TEXT,
  platform TEXT NOT NULL DEFAULT 'desktop_web',
  app_version TEXT,
  commit_hash TEXT,
  current_screen TEXT,
  language TEXT,
  timezone TEXT,
  screen_resolution TEXT,
  user_agent TEXT,
  ip_address TEXT,
  online BOOLEAN NOT NULL DEFAULT true,
  pending_sync_count INTEGER NOT NULL DEFAULT 0,
  error_count_24h INTEGER NOT NULL DEFAULT 0,
  health_score INTEGER NOT NULL DEFAULT 100,
  blocked BOOLEAN NOT NULL DEFAULT false,
  blocked_reason TEXT,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_client_sessions_last_seen ON client_sessions(last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_client_sessions_store ON client_sessions(store_id, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_client_sessions_platform ON client_sessions(platform, last_seen_at DESC);

-- Global platform configuration (maintenance mode, feature kill-switches, OTA, monetization)
CREATE TABLE IF NOT EXISTS platform_config (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by TEXT
);

INSERT INTO platform_config (key, value, updated_by)
VALUES
  (
    'remote_config',
    '{
      "maintenance_mode": false,
      "maintenance_message": "MAGIDA est en maintenance. Vos données locales sont en sécurité.",
      "maintenance_start": null,
      "maintenance_end": null,
      "maintenance_allowed_roles": ["admin"],
      "force_update_min_version": null,
      "web_bundle_channel": "production",
      "disable_copilot": false,
      "disable_loyalty": false,
      "sync_interval_ms": 30000,
      "api_timeout_ms": 15000,
      "max_offline_days": 30,
      "heartbeat_interval_ms": 60000,
      "allow_new_registrations": true
    }'::jsonb,
    'system'
  ),
  (
    'app_control',
    '{
      "mode": "free",
      "allow_offline_days": 30,
      "paywall_title": "Upgrade to Magida Pro",
      "paywall_message": "Keep selling seamlessly with unlimited cloud sync and advanced intelligence.",
      "paywall_url": "https://tchuekam.com",
      "features": {
        "ai_copilot": true,
        "multi_till_sync": true,
        "cloud_backup": true,
        "unlimited_products": true,
        "unlimited_sales": true,
        "visual_counter": true,
        "loyalty": true
      }
    }'::jsonb,
    'system'
  )
ON CONFLICT (key) DO NOTHING;

-- In-app platform broadcasts pushed natively to Web & Mobile clients
CREATE TABLE IF NOT EXISTS platform_broadcasts (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  badge TEXT NOT NULL DEFAULT 'Announcement',
  type TEXT NOT NULL DEFAULT 'banner',
  target_platform TEXT NOT NULL DEFAULT 'all',
  target_store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
  cta_label TEXT,
  cta_url TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  start_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '30 days'),
  impressions_count INTEGER NOT NULL DEFAULT 0,
  clicks_count INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE platform_broadcasts DROP CONSTRAINT IF EXISTS platform_broadcasts_type_check;
ALTER TABLE platform_broadcasts ADD CONSTRAINT platform_broadcasts_type_check
  CHECK (type IN ('banner', 'modal', 'ticker'));

ALTER TABLE platform_broadcasts DROP CONSTRAINT IF EXISTS platform_broadcasts_platform_check;
ALTER TABLE platform_broadcasts ADD CONSTRAINT platform_broadcasts_platform_check
  CHECK (target_platform IN ('all', 'web', 'mobile'));

CREATE INDEX IF NOT EXISTS idx_platform_broadcasts_active ON platform_broadcasts(is_active, expires_at DESC);

-- Super-admin action audit trail
CREATE TABLE IF NOT EXISTS platform_audit_logs (
  id SERIAL PRIMARY KEY,
  actor_email TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  details JSONB,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_platform_audit_created ON platform_audit_logs(created_at DESC);

-- =============================================================================
-- VISUAL COUNTER NEURAL MEMORY & OPTIONAL PER-STORE CLOUD VISION KEYS (v1.7.0)
-- =============================================================================

ALTER TABLE stores ADD COLUMN IF NOT EXISTS vision_gemini_key TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS vision_groq_key TEXT;

CREATE TABLE IF NOT EXISTS product_visual_signatures (
  id SERIAL PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  embedding JSONB NOT NULL,
  thumbnail_url TEXT,
  label TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_visual_signatures_store_product
  ON product_visual_signatures(store_id, product_id, created_at DESC);

-- =============================================================================
-- PRODUCT DIGITALIZER METADATA, SMART RECEIPT SCANNER & DUES LEDGER (v1.8.0)
-- =============================================================================

-- Optional enriched catalog metadata captured automatically by Camera Product Digitalizer
ALTER TABLE products ADD COLUMN IF NOT EXISTS brand TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS size_label TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS wholesale_price NUMERIC(12,2);
ALTER TABLE products ADD COLUMN IF NOT EXISTS units_per_pack INTEGER NOT NULL DEFAULT 1;

-- Unified Dues Ledger: tracks Supplier Payables (what the store owes suppliers)
-- AND Customer Receivables (what credit customers owe the store).
CREATE TABLE IF NOT EXISTS dues (
  id SERIAL PRIMARY KEY,
  local_id TEXT UNIQUE,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  due_type TEXT NOT NULL DEFAULT 'payable',
  party_name TEXT NOT NULL,
  party_phone TEXT,
  supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  purchase_order_id INTEGER REFERENCES purchase_orders(id) ON DELETE SET NULL,
  sale_id INTEGER REFERENCES sales(id) ON DELETE SET NULL,
  reference TEXT,
  total_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  amount_paid NUMERIC(14,2) NOT NULL DEFAULT 0,
  balance_due NUMERIC(14,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'unpaid',
  due_date DATE,
  note TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE dues DROP CONSTRAINT IF EXISTS dues_type_check;
ALTER TABLE dues ADD CONSTRAINT dues_type_check
  CHECK (due_type IN ('payable', 'receivable'));

ALTER TABLE dues DROP CONSTRAINT IF EXISTS dues_status_check;
ALTER TABLE dues ADD CONSTRAINT dues_status_check
  CHECK (status IN ('unpaid', 'partial', 'paid', 'cancelled'));

CREATE INDEX IF NOT EXISTS idx_dues_store_type_status ON dues(store_id, due_type, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_dues_store_due_date ON dues(store_id, due_date) WHERE status IN ('unpaid', 'partial');
CREATE INDEX IF NOT EXISTS idx_dues_supplier ON dues(supplier_id) WHERE supplier_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_dues_customer ON dues(customer_id) WHERE customer_id IS NOT NULL;

-- Payment settlement ledger for every partial or full payment against a due.
CREATE TABLE IF NOT EXISTS due_payments (
  id SERIAL PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  due_id INTEGER NOT NULL REFERENCES dues(id) ON DELETE CASCADE,
  amount NUMERIC(14,2) NOT NULL,
  payment_method TEXT NOT NULL DEFAULT 'cash',
  reference TEXT,
  note TEXT,
  paid_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_due_payments_due ON due_payments(due_id, paid_at DESC);
CREATE INDEX IF NOT EXISTS idx_due_payments_store ON due_payments(store_id, paid_at DESC);

-- Audit archive & duplicate-detection table for AI-scanned purchase receipts & bills.
CREATE TABLE IF NOT EXISTS scanned_receipts (
  id SERIAL PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  document_type TEXT NOT NULL DEFAULT 'supplier_purchase',
  supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  vendor_name TEXT,
  vendor_phone TEXT,
  receipt_number TEXT,
  receipt_date DATE,
  fingerprint TEXT,
  currency TEXT NOT NULL DEFAULT 'XAF',
  subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax NUMERIC(14,2) NOT NULL DEFAULT 0,
  discount NUMERIC(14,2) NOT NULL DEFAULT 0,
  total_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  amount_paid NUMERIC(14,2) NOT NULL DEFAULT 0,
  balance_due NUMERIC(14,2) NOT NULL DEFAULT 0,
  payment_status TEXT NOT NULL DEFAULT 'paid',
  payment_method TEXT NOT NULL DEFAULT 'cash',
  purchase_order_id INTEGER REFERENCES purchase_orders(id) ON DELETE SET NULL,
  due_id INTEGER REFERENCES dues(id) ON DELETE SET NULL,
  image_thumbnail TEXT,
  extracted_payload JSONB,
  applied_summary JSONB,
  status TEXT NOT NULL DEFAULT 'applied',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE scanned_receipts DROP CONSTRAINT IF EXISTS scanned_receipts_doc_type_check;
ALTER TABLE scanned_receipts ADD CONSTRAINT scanned_receipts_doc_type_check
  CHECK (document_type IN ('supplier_purchase', 'operational_expense', 'mixed', 'customer_credit'));

ALTER TABLE scanned_receipts DROP CONSTRAINT IF EXISTS scanned_receipts_payment_status_check;
ALTER TABLE scanned_receipts ADD CONSTRAINT scanned_receipts_payment_status_check
  CHECK (payment_status IN ('paid', 'partial', 'unpaid'));

CREATE INDEX IF NOT EXISTS idx_scanned_receipts_store ON scanned_receipts(store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scanned_receipts_fingerprint ON scanned_receipts(store_id, fingerprint) WHERE fingerprint IS NOT NULL;

-- =============================================================================
-- GOOGLE SIGN-IN / SIGN-UP & MULTI-STORE MEMBERSHIPS
-- =============================================================================

-- Verified Google subject identifier (`sub`) linked to a user identity row.
-- Unique whenever set, so one Google identity never maps to two accounts.
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub
  ON users(google_sub) WHERE google_sub IS NOT NULL;

-- Maps store owners and managers to every store they can access and switch
-- between. Sellers stay bound to their single till via users.store_id.
CREATE TABLE IF NOT EXISTS store_memberships (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, store_id)
);

ALTER TABLE store_memberships DROP CONSTRAINT IF EXISTS store_memberships_role_check;
ALTER TABLE store_memberships ADD CONSTRAINT store_memberships_role_check
  CHECK (role IN ('admin', 'manager'));

CREATE INDEX IF NOT EXISTS idx_store_memberships_user ON store_memberships(user_id);
CREATE INDEX IF NOT EXISTS idx_store_memberships_store ON store_memberships(store_id);

-- Idempotent backfill: every existing active owner/manager gets membership to
-- their home store so multi-store switching works out of the box.
INSERT INTO store_memberships (user_id, store_id, role)
SELECT id, store_id, role
FROM users
WHERE role IN ('admin', 'manager') AND active = true AND store_id IS NOT NULL
ON CONFLICT (user_id, store_id) DO NOTHING;

-- =============================================================================
-- AI AGENT PERSISTENT STORE MEMORY
-- =============================================================================

-- Per-store owner preferences, supplier notes, target margins, and operating
-- rules remembered by the MAGIDA AI Agent across sessions and devices.
CREATE TABLE IF NOT EXISTS agent_memories (
  id SERIAL PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  memory_key TEXT NOT NULL,
  memory_value TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (store_id, memory_key)
);

CREATE INDEX IF NOT EXISTS idx_agent_memories_store ON agent_memories(store_id, updated_at DESC);

-- =============================================================================
-- SAVED RECEIPT CORRECTIONS & PERSISTENT PROFORMAS (QUOTES)
-- =============================================================================

-- Audit metadata on corrected sales receipts (financial edits always preserve
-- original created_at and write a full before/after diff to audit_logs).
ALTER TABLE sales ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS edited_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS edit_reason TEXT;

-- Persistent proforma quotes that can be saved from POS or Admin, edited anytime
-- if there is a mistake, reprinted/shared, or converted directly into a sale.
CREATE TABLE IF NOT EXISTS proformas (
  id SERIAL PRIMARY KEY,
  local_id TEXT UNIQUE,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  proforma_number TEXT NOT NULL,
  seller_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  customer_name TEXT,
  customer_phone TEXT,
  subtotal NUMERIC(12,2) NOT NULL DEFAULT 0,
  discount NUMERIC(12,2) NOT NULL DEFAULT 0,
  total NUMERIC(12,2) NOT NULL DEFAULT 0,
  valid_until TIMESTAMPTZ,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  converted_sale_id INTEGER REFERENCES sales(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ,
  edited_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

ALTER TABLE proformas DROP CONSTRAINT IF EXISTS proformas_status_check;
ALTER TABLE proformas ADD CONSTRAINT proformas_status_check
  CHECK (status IN ('open', 'converted', 'cancelled'));

CREATE INDEX IF NOT EXISTS idx_proformas_store_date ON proformas(store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_proformas_number ON proformas(store_id, proforma_number);

CREATE TABLE IF NOT EXISTS proforma_items (
  id SERIAL PRIMARY KEY,
  proforma_id INTEGER NOT NULL REFERENCES proformas(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  category_name TEXT,
  quantity NUMERIC(12,2) NOT NULL,
  unit_price NUMERIC(12,2) NOT NULL,
  subtotal NUMERIC(12,2) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_proforma_items_proforma ON proforma_items(proforma_id);

-- =============================================================================
-- PER-STORE IDEMPOTENCY KEYS & MULTI-TENANT LOCAL_ID ISOLATION
--
-- Offline retries on due payments, loyalty adjustments, and purchase orders
-- carry a `local_id` UUID so network timeouts never double-apply mutations.
-- Scoped per store (`(store_id, local_id)`) so one store's client-generated
-- identifier can never collide with or leak existence of another store's record.
-- =============================================================================

ALTER TABLE due_payments ADD COLUMN IF NOT EXISTS local_id TEXT;
ALTER TABLE loyalty_events ADD COLUMN IF NOT EXISTS local_id TEXT;
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS local_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_due_payments_store_local_id
  ON due_payments(store_id, local_id) WHERE local_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_loyalty_events_store_local_id
  ON loyalty_events(store_id, local_id) WHERE local_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_po_store_local_id
  ON purchase_orders(store_id, local_id) WHERE local_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_store_local_id
  ON sales(store_id, local_id) WHERE local_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_store_local_id
  ON expenses(store_id, local_id) WHERE local_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_dues_store_local_id
  ON dues(store_id, local_id) WHERE local_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_proformas_store_local_id
  ON proformas(store_id, local_id) WHERE local_id IS NOT NULL;

-- Replace legacy global UNIQUE(local_id) constraints with the store-scoped
-- unique indexes created above so cross-store restores and multi-tenant
-- client-generated IDs are isolated per store.
DO $$
BEGIN
  ALTER TABLE products DROP CONSTRAINT IF EXISTS products_local_id_key;
  ALTER TABLE sales DROP CONSTRAINT IF EXISTS sales_local_id_key;
  ALTER TABLE expenses DROP CONSTRAINT IF EXISTS expenses_local_id_key;
  ALTER TABLE dues DROP CONSTRAINT IF EXISTS dues_local_id_key;
  ALTER TABLE proformas DROP CONSTRAINT IF EXISTS proformas_local_id_key;
END $$;

-- =============================================================================
-- MERCY PAY PAYMENT GATEWAY (Mobile Money USSD Push, Hosted Checkout, Links,
-- Refunds, Payouts & Cryptographically Signed Webhooks)
-- =============================================================================

ALTER TABLE stores ADD COLUMN IF NOT EXISTS mercy_pay_api_key TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS mercy_pay_webhook_secret TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS mercy_pay_enabled BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS payment_transactions (
  id SERIAL PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  gateway TEXT NOT NULL DEFAULT 'mercy_pay',
  gateway_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'direct_charge',
  livemode BOOLEAN NOT NULL DEFAULT false,
  amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  fee_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  net_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'XAF',
  payment_method TEXT,
  provider TEXT,
  country TEXT DEFAULT 'CMR',
  payer_phone TEXT,
  payer_name TEXT,
  payer_email TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  checkout_url TEXT,
  reference TEXT,
  sale_id INTEGER REFERENCES sales(id) ON DELETE SET NULL,
  due_id INTEGER REFERENCES dues(id) ON DELETE SET NULL,
  proforma_id INTEGER REFERENCES proformas(id) ON DELETE SET NULL,
  idempotency_key TEXT,
  metadata JSONB,
  raw_response JSONB,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (store_id, gateway, gateway_id)
);

CREATE INDEX IF NOT EXISTS idx_payment_tx_store_created ON payment_transactions(store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_tx_due ON payment_transactions(due_id) WHERE due_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payment_tx_sale ON payment_transactions(sale_id) WHERE sale_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payment_tx_idempotency ON payment_transactions(store_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS payment_webhook_events (
  event_id TEXT PRIMARY KEY,
  store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  livemode BOOLEAN NOT NULL DEFAULT false,
  payload JSONB,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_webhooks_store ON payment_webhook_events(store_id, processed_at DESC);

-- =============================================================================
-- MULTI-PROVIDER AI INFRASTRUCTURE, ENCRYPTED BYOK CREDENTIALS & PERSISTENT
-- AGENT CONVERSATIONS (Production Reliability & Security Hardening)
-- =============================================================================

-- Encrypted-at-rest BYOK API credentials.
-- `scope = 'user'`  (user_id IS NOT NULL) = personal key scoped strictly to (store_id, user_id).
-- `scope = 'store'` (user_id IS NULL)     = store-wide shared key managed by a store admin.
-- Ciphertext uses AES-256-GCM (backend/lib/cryptoSecrets.js); raw keys are NEVER
-- stored in plaintext, logged, returned in responses, or exported in backups.
CREATE TABLE IF NOT EXISTS ai_provider_credentials (
  id SERIAL PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL DEFAULT 'user',
  provider TEXT NOT NULL,
  label TEXT,
  encrypted_key TEXT NOT NULL,
  key_masked TEXT,
  key_fingerprint TEXT,
  default_model TEXT,
  validation_status TEXT NOT NULL DEFAULT 'unverified',
  validation_error TEXT,
  last_validated_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE ai_provider_credentials DROP CONSTRAINT IF EXISTS ai_provider_credentials_scope_check;
ALTER TABLE ai_provider_credentials ADD CONSTRAINT ai_provider_credentials_scope_check
  CHECK (scope IN ('user', 'store'));

ALTER TABLE ai_provider_credentials DROP CONSTRAINT IF EXISTS ai_provider_credentials_provider_check;
ALTER TABLE ai_provider_credentials ADD CONSTRAINT ai_provider_credentials_provider_check
  CHECK (provider IN ('openai', 'gemini', 'anthropic', 'groq', 'openrouter', 'cerebras', 'mistral', 'github'));

ALTER TABLE ai_provider_credentials DROP CONSTRAINT IF EXISTS ai_provider_credentials_validation_check;
ALTER TABLE ai_provider_credentials ADD CONSTRAINT ai_provider_credentials_validation_check
  CHECK (validation_status IN ('unverified', 'valid', 'invalid', 'quota_exceeded'));

CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_creds_user_provider
  ON ai_provider_credentials(store_id, user_id, provider) WHERE scope = 'user' AND user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_creds_store_provider
  ON ai_provider_credentials(store_id, provider) WHERE scope = 'store' AND user_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_ai_creds_store ON ai_provider_credentials(store_id, provider);

-- Per-user AI routing preferences inside a store:
--   credential_mode = 'platform' -> Developer-Managed AI infrastructure ONLY
--   credential_mode = 'byok'     -> User/Store BYOK keys ONLY (strictly enforced)
--   credential_mode = 'auto'     -> Prefer active BYOK key, fall back to Developer-Managed
CREATE TABLE IF NOT EXISTS ai_user_preferences (
  id SERIAL PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_mode TEXT NOT NULL DEFAULT 'auto',
  preferred_provider TEXT,
  preferred_model TEXT,
  fallback_enabled BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (store_id, user_id)
);

ALTER TABLE ai_user_preferences DROP CONSTRAINT IF EXISTS ai_user_preferences_mode_check;
ALTER TABLE ai_user_preferences ADD CONSTRAINT ai_user_preferences_mode_check
  CHECK (credential_mode IN ('platform', 'byok', 'auto'));

-- Daily per-store usage of developer-funded (Magida Managed) AI, so one store
-- cannot spend the shared platform budget (see lib/ai/platformUsage.js).
CREATE TABLE IF NOT EXISTS ai_platform_usage (
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  usage_date DATE NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  prompt_tokens BIGINT NOT NULL DEFAULT 0,
  completion_tokens BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, usage_date)
);

-- Persistent, owner-isolated AI Agent conversations.
CREATE TABLE IF NOT EXISTS agent_conversations (
  id TEXT PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'New conversation',
  provider TEXT,
  model TEXT,
  credential_mode TEXT,
  working_context JSONB NOT NULL DEFAULT '{}'::jsonb,
  archived BOOLEAN NOT NULL DEFAULT false,
  summary TEXT,
  message_count INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE agent_conversations ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_agent_conv_store_user
  ON agent_conversations(store_id, user_id, updated_at DESC);

-- Ordered, deduplicated messages for each conversation.
CREATE TABLE IF NOT EXISTS agent_messages (
  id BIGSERIAL PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'completed',
  client_turn_id TEXT,
  provider TEXT,
  model TEXT,
  credential_source TEXT,
  tool_calls JSONB NOT NULL DEFAULT '[]'::jsonb,
  artifacts JSONB NOT NULL DEFAULT '[]'::jsonb,
  usage JSONB,
  error_code TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE agent_messages DROP CONSTRAINT IF EXISTS agent_messages_role_check;
ALTER TABLE agent_messages ADD CONSTRAINT agent_messages_role_check
  CHECK (role IN ('user', 'assistant', 'system'));

ALTER TABLE agent_messages DROP CONSTRAINT IF EXISTS agent_messages_status_check;
ALTER TABLE agent_messages ADD CONSTRAINT agent_messages_status_check
  CHECK (status IN ('streaming', 'completed', 'partial', 'error', 'cancelled'));

CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_msg_turn_role
  ON agent_messages(conversation_id, client_turn_id, role) WHERE client_turn_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_agent_msg_conv_created
  ON agent_messages(conversation_id, created_at ASC, id ASC);

-- Server-side encrypted pending confirmation actions so sensitive arguments
-- (such as hashed staff PINs) never leave the server in browser-readable JWTs.
CREATE TABLE IF NOT EXISTS agent_pending_confirmations (
  token_id TEXT PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL,
  tool TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  encrypted_payload TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_confirm_expires
  ON agent_pending_confirmations(expires_at);







