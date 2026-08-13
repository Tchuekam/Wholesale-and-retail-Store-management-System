-- Removes everything test-sync.mjs creates. Matches on the names it uses, so it
-- cannot touch real shop data.
--
--   psql -U postgres -h 127.0.0.1 -p 5433 -d supermarket -f cleanup-test-sync.sql

BEGIN;

DELETE FROM stock_movements WHERE sale_id IN (SELECT id FROM sales WHERE receipt_number LIKE 'TEST-%');
DELETE FROM sale_items      WHERE sale_id IN (SELECT id FROM sales WHERE receipt_number LIKE 'TEST-%');
DELETE FROM sales           WHERE receipt_number LIKE 'TEST-%';

DELETE FROM stock_movements WHERE product_id IN (SELECT id FROM products WHERE name LIKE 'SyncTest Rice %');
DELETE FROM products        WHERE name LIKE 'SyncTest Rice %';
DELETE FROM categories      WHERE name LIKE 'SyncTest %';
DELETE FROM users           WHERE email LIKE 'synctest+%@store.com';

COMMIT;
