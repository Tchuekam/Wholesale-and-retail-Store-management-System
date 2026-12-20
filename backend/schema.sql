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

-- Marks the eight built-in emergency accounts listed by the Emergency Login
-- Credentials screen. It exists so the seed below can *restore* a preset that
-- was deleted, deactivated or had its hash changed, without ever touching a
-- real account that happens to occupy the same email address.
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
-- BACKFILL — turn the history the shop already has into profiles it can use
-- =============================================================================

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

-- =============================================================================
-- 2. SEED
-- =============================================================================

INSERT INTO stores (id, name, currency) VALUES (1, 'My Supermarket', 'XAF')
  ON CONFLICT (id) DO NOTHING;
-- Keep the SERIAL in step with the explicit id above.
SELECT setval('stores_id_seq', GREATEST((SELECT MAX(id) FROM stores), 1));

-- Backfill `is_preset` for databases that already had these rows before the
-- column existed. A row is only claimed if it still carries the published hash,
-- which is what makes the claim safe: a shop whose owner registered as one of
-- these addresses has overwritten that hash with their own, so their row does
-- not match, is not marked, and is never overwritten by the seed below.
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

-- Default preset accounts: 1 Admin, 2 Managers, 5 Sellers.
--
-- These are the credentials the Emergency Login Credentials screen prints, so
-- the screen is only honest if the rows actually exist and actually carry these
-- hashes. This block therefore self-heals on every Hub boot: a preset that was
-- deleted is re-inserted, and one that was deactivated or re-hashed is restored.
--
-- The ON CONFLICT guard is `users.is_preset` — only a row this seed created is
-- ever overwritten. An owner who signs up as admin@store.com keeps their own
-- password; they are not a preset and the update skips them.
--
-- Keep in step with backend/lib/presetAccounts.js (used by the setup route) and
-- PRESET_STAFF_ACCOUNTS in frontend/src/lib/offlineAuth.ts (used offline).
INSERT INTO users (store_id, name, email, password_hash, pin_hash, role, max_discount_percent, is_preset)
VALUES
  (1, 'Admin Store', 'admin@store.com', '$2a$10$K/gAFa46jrhI0bQV5iwwU.HYeUBhct/5FRl5AfLThDJ0Q5/K.497y', '$2a$10$W9VhgbWsYMfboqbxvZz.9.0wLfyA4jJ4TFNAv0M.IukWA9dhEqaS6', 'admin', 100, true),
  (1, 'Manager 1', 'manager1@store.com', '$2a$10$VmycC9mrsVyRbDxE6JEAx.Qud.WCOSLPNP0Ndoxyyv48zoXH4PYvy', '$2a$10$r2c7kiRZTT1oW0A9eS08T.qvrLtwiMVQgUh6w6DaPdaQ2jMyj6QNm', 'manager', 20, true),
  (1, 'Manager 2', 'manager2@store.com', '$2a$10$VmycC9mrsVyRbDxE6JEAx.Qud.WCOSLPNP0Ndoxyyv48zoXH4PYvy', '$2a$10$LHzRw9PqFoYbKm3LAw6cf.ZB83oyMSYRPAIJgB64yMxifh6wGwzs6', 'manager', 20, true),
  (1, 'Vendeur 1', 'vender1@store.com', '$2a$10$APKsi.EgUZe2T9CuvSlK..CJSi5NOQ/Uk.vpUkU.OhVPH7QqJRgXG', '$2a$10$8Ld0WpedJW4SuMYv6d2tRuFp9NzbjQIy5r2o56MC1bVerKLA8lcNC', 'seller', 10, true),
  (1, 'Vendeur 2', 'vender2@store.com', '$2a$10$APKsi.EgUZe2T9CuvSlK..CJSi5NOQ/Uk.vpUkU.OhVPH7QqJRgXG', '$2a$10$P/enpvlqhsWF1Q2HKX2TeusJMSEqscmjMucKZMutmWrbUEGEzU8Ii', 'seller', 10, true),
  (1, 'Vendeur 3', 'vender3@store.com', '$2a$10$APKsi.EgUZe2T9CuvSlK..CJSi5NOQ/Uk.vpUkU.OhVPH7QqJRgXG', '$2a$10$.74vOUfwNnfNtSkuG8czu.KwhFEveAfgIh8WHmL7j4twM5M8oNj.K', 'seller', 10, true),
  (1, 'Vendeur 4', 'vender4@store.com', '$2a$10$APKsi.EgUZe2T9CuvSlK..CJSi5NOQ/Uk.vpUkU.OhVPH7QqJRgXG', '$2a$10$NglrMMG2EJ9q/FpvpVwC5ejnd3gklVixdY5xjpjt7JblFnYD20eEq', 'seller', 10, true),
  (1, 'Vendeur 5', 'vender5@store.com', '$2a$10$APKsi.EgUZe2T9CuvSlK..CJSi5NOQ/Uk.vpUkU.OhVPH7QqJRgXG', '$2a$10$HM.Qv1kTLUiEP51fEvzwTeLj0VYeDHMfNqaY.sHeZwM4Dmdbgqv76', 'seller', 10, true)
ON CONFLICT (email) DO UPDATE SET
  store_id = EXCLUDED.store_id,
  name = EXCLUDED.name,
  password_hash = EXCLUDED.password_hash,
  pin_hash = EXCLUDED.pin_hash,
  role = EXCLUDED.role,
  max_discount_percent = EXCLUDED.max_discount_percent,
  active = true,
  is_passwordless = false,
  failed_pin_attempts = 0,
  pin_locked_until = NULL
WHERE users.is_preset;

-- The seed writes store_id 1 because that is the store it also seeds, but a Hub
-- whose store row carries a different id would leave the presets pointing at a
-- store that is not the one the till talks to — and /devices/staff-list, the
-- token's store_id and every store-scoped query would disagree about them.
UPDATE users SET store_id = (SELECT id FROM stores ORDER BY id ASC LIMIT 1)
WHERE is_preset AND store_id IS DISTINCT FROM (SELECT id FROM stores ORDER BY id ASC LIMIT 1);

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
CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_store_local_id
  ON customers(store_id, local_id) WHERE local_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_movements_store_local_id
  ON stock_movements(store_id, local_id) WHERE local_id IS NOT NULL;

-- Mobile money / manual payment verification metadata on sales
ALTER TABLE sales ADD COLUMN IF NOT EXISTS payment_reference TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS payment_verified BOOLEAN NOT NULL DEFAULT true;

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



