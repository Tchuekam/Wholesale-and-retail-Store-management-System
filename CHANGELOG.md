# 📜 MAGIDA Changelog

All notable changes to the MAGIDA Supermarket Management System and Point of Sale platform are documented in this file.

---

## [1.4.0] - 2026-08-25

### 🛡️ Forensic Hardening, Route Isolation & Sync Resilience

#### Fixed & Hardened
- **Backend Route Ordering Collisions**:
  - Reordered `/products/categories/*` routes before `/:id` in `backend/routes/products.js`.
  - Reordered `/customers/campaigns/*` routes before `/:id` in `backend/routes/customers.js`.
  - Eliminates Postgres 500 integer parsing crashes (`invalid input syntax for type integer: "categories" / "campaigns"`).

- **Offline Outbox Inventory Sync Contract**:
  - Updated `pushOutboxQueue()` in `frontend/src/lib/sync.ts` to call `POST /api/inventory/adjust` with `{ product_id, type: 'adjustment', quantity, note }`.
  - Resolved local negative product IDs before dispatching outbox sync items.

- **Sales Sync Foreign Key Resilience**:
  - In `backend/routes/sync.js`, validated `item.product_id` against the store product catalog.
  - Offline temporary negative IDs (`-1`, `-2`) and deleted items now safely insert with `product_id = NULL` on `sale_items` while preserving product name, quantity, unit price, and subtotal.
  - Eliminates foreign key violation `23503` (`sale_items_product_id_fkey`) transaction aborts.

- **Sales History & Receipt Data Retention for Deactivated Staff**:
  - Replaced `INNER JOIN users` with `LEFT JOIN users` and `COALESCE(u.name, 'Unknown Seller')` across all reporting and receipt queries in `backend/routes/reports.js` (`sales/list`, `sales/:id`, dashboard metrics, sales breakdown).
  - Deactivating or deleting cashiers no longer causes historical transactions to vanish from reports or 404 on receipt lookups.

- **Store Profile Optional Field Null-Clearing**:
  - Refactored `PUT /api/auth/store` in `backend/routes/auth.js` to use parameterized boolean flags and `CASE WHEN`, allowing optional fields (`phone`, `address`, `email`, `momo_number`, `om_number`, `logo_url`) to be cleanly cleared to `NULL`.

- **Full Backup & Disaster Recovery Coverage**:
  - Extended `GET /api/backup/export` and `POST /api/backup/import` in `backend/routes/backup.js` to fully export and atomically restore `suppliers`, `customers` (with loyalty ledgers), and `stock_movements` with relational foreign key mapping.

- **Partial Update Protection**:
  - Protected `PUT /api/customers/:id` and `PUT /api/purchasing/suppliers/:id` against accidental field wiping on partial payload submissions.

#### Added
- **Automated Deep Forensic Audit Test Suite**:
  - Created `backend/test-forensic-deep-audit.mjs` verifying routing isolation, inventory outbox contracts, foreign key resilience, LEFT JOIN sales history, store null-clearing, and full backup/restore with 100% automated coverage.

---

## [1.3.2] - 2026-08-22

### 🔑 Emergency Access & Preset Auth Repair
- Repaired emergency access for all 8 preset logins (1 Admin, 2 Managers, 5 Sellers) across password and PIN modes.
- Added direct 1-tap sign-in buttons (*Identifiants de secours*) directly on the lock screen.
- Fixed admin login override bug where store onboarding replaced preset admin credentials.
- Ensured emergency credential helper modal is accessible on pristine installs.

---

## [1.3.1] - 2026-08-20

### 🛠️ Null Collection Protection
- Guarded all frontend collections against `Cannot read properties of null (reading 'filter')`.
- Normalized API response handling when receiving non-JSON responses from network proxies.

---

## [1.3.0] - 2026-08-18

### 🚀 Offline Multi-Cashier & Preset Accounts
- Pre-cached PBKDF2 hashing verifiers for instant multi-cashier PIN logins during network outages.
- Added pre-configured emergency login accounts in setup wizard.

---

## [1.2.0] - 2026-08-17

### ⚡ Setup Wizard & LAN Discovery
- 4-Step Setup Wizard for store onboarding in $< 60$ seconds.
- Local Network Discovery via UDP beacon engine and subnet sweep on port 4001.
- Cryptographic QR code & 6-digit handshake device pairing.

---

## [1.1.0] - 2026-08-17

### 🛡️ Offline Sync Engine & Intelligence Copilot
- Conflict-free offline sales queue backed by Dexie (IndexedDB).
- Sales velocity forecasting and automated stock ledger movements.
- Tamper-evident audit logging and role-based cashier discount ceilings.
