# Supermarket Management System

Offline-first supermarket POS + admin panel, installable as a PWA on phone, tablet, laptop
and desktop. React/Vite/TS/Tailwind + Dexie frontend, Node/Express + PostgreSQL backend,
nginx serving the built `dist`.

- **Sellers** run the till: scan or search products, build a cart, take payment, print a receipt.
- **Managers** run operations: products, stock, sales history, reports.
- **Admins** additionally manage staff accounts and permissions.

**The shop never stops selling because the internet went down.** Sellers sign in, sell, discount,
take payment and print receipts entirely offline. Sales queue in IndexedDB and sync automatically
when the connection returns. Sync is **idempotent** — a connection that dies mid-sync can never
double-count a sale, because the server matches on a device-generated `local_id`.

Default admin after loading the schema: **admin@store.com / admin123** — change it immediately.

---

## 1. Database (Postgres)

```bash
sudo -u postgres createdb supermarket
sudo -u postgres psql -d supermarket -f backend/schema.sql
```

`schema.sql` is **idempotent** — every statement is `IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`,
so the same file is both the initial install and the upgrade path. Re-run it after pulling a new
version; it will add any new columns and leave your data alone.

## 2. Backend (Node/Express)

```bash
cd backend
cp .env.example .env
```

Edit `.env`:

| Variable       | Notes                                                              |
| -------------- | ------------------------------------------------------------------ |
| `DATABASE_URL` | `postgresql://USER:PASSWORD@localhost:5432/supermarket`              |
| `JWT_SECRET`   | Generate with `openssl rand -hex 32`. Required.                      |
| `PORT`         | Defaults to 4000                                                     |
| `REPORT_TZ`    | The store's IANA timezone, e.g. `Africa/Douala`. Decides what "today" means. |

`REPORT_TZ` matters: without it a shop in Douala sees its trading day roll over at 01:00 local time.

```bash
npm install
pm2 start server.js --name supermarket-api
pm2 save
```

Check it's up: `curl http://localhost:4000/api/health` → `{"ok":true,...}`

## 3. Frontend (React/Vite)

The frontend calls `/api` on the same domain, so nginx proxies it to the Node backend — no
`VITE_API_URL` needed in production.

```bash
cd frontend
npm install
npm run build      # outputs to frontend/dist
```

For local development against a backend on another port, create `frontend/.env.local` with
`VITE_API_URL=http://localhost:4000/api`. It is gitignored and must not exist on the server.

App icons are generated, not hand-drawn — `node scripts/generate-icons.mjs` re-rasterises
`public/*.png` from the mark in `public/favicon.svg`.

## 4. nginx

```nginx
server {
    listen 80;
    server_name yourstore.example.com;

    root /var/www/supermarket/frontend/dist;   # dist, not the project folder
    index index.html;

    location / {
        try_files $uri $uri/ /index.html;      # SPA fallback
    }

    location /api/ {
        proxy_pass http://localhost:4000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

```bash
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d yourstore.example.com
```

**HTTPS is not optional.** The service worker, install-to-homescreen and offline sign-in
(which uses WebCrypto) all require a secure context. Only `localhost` is exempt.

## 5. deploy.sh

```bash
cd /var/www/supermarket && ./deploy.sh
```

---

## How offline works

### Signing in offline

The first successful online sign-in saves a PBKDF2-SHA256 verifier for that account on the device
— enough to check a password later, never enough to recover one. After that the till can be
power-cycled overnight and still open in the morning with no internet.

Signing out ends the session but **keeps** the verifier, so the next shift can start offline; the
correct password is still required. "Forget this device" on the sign-in screen clears it. The
verifier expires after 30 days, forcing the device to reach the server occasionally, and a
disabled account is rejected on its very next sync.

### Selling offline

1. On sign-in (online) the device pulls the catalog, store details and the seller's discount
   limit into IndexedDB.
2. Sellers work entirely from local data. Each sale is written to `salesQueue` with
   `status: 'pending'`, gets a receipt number generated on-device, and decrements local stock in
   the same transaction — the shelf count and the screen never disagree.
3. The in-progress cart is persisted too, so a crash or a backgrounded tab mid-basket loses nothing.
4. A background loop pushes pending sales every 30s, on reconnect, and whenever the app returns
   to the foreground. Then it re-pulls the catalog.

### Why sales are never lost or duplicated

- **Never duplicated.** The server matches on `local_id`, a UUID minted on the device. Re-sending
  an already-synced sale returns `already_synced` and changes nothing. A race between two pushes
  hits a unique index, which is also treated as success.
- **Never lost.** A sale the server rejects stays `pending` and keeps retrying, with the error
  recorded against it. Money changed hands; the record is not written off because a request failed.
- **Never double-decremented.** After pulling the catalog, quantities from still-pending sales are
  re-applied to local stock. Without that, server counts would silently undo unsynced sales.
- **Attributed correctly.** A sale carries the id of the seller who made it, so a queue that syncs
  after the next shift signs in is still credited to the right person.

The sync pill in the top bar always shows Offline / Syncing / N pending / Synced.

---

## Data integrity

Historical sales are immutable. Each line item stores the product **name, unit price and cost
price as they were at the moment of sale** — changing Coca-Cola's price today cannot rewrite
yesterday's receipt, and profit reporting stays accurate against the cost you actually paid.

Stock is only ever changed through a helper that writes a `stock_movements` row alongside it, so
the ledger explains every quantity: opening stock, restocks, sales, damage, loss, returns and
manual recounts. Editing the stock field on a product records an adjustment rather than silently
overwriting the number.

## Roles

| Role      | Can do                                                          |
| --------- | --------------------------------------------------------------- |
| `admin`   | Everything, including staff accounts, permissions and the store profile |
| `manager` | Products, stock, sales history, reports. No user administration    |
| `seller`  | The till, and their own sales history                              |

Each staff member has a **discount limit** (`max_discount_percent`, default 0). The till caps
what a seller can take off a sale, and refreshes the limit on every sync. Discounts given are
reported per seller so an admin can see them.

Sellers can also open the till on a shared device; the previous shift's queued sales stay in the
queue under their own name, and are hidden from the new seller's history.

## Reports

Day / week / month trends with revenue, transactions, estimated profit and average sale, plus
breakdowns by product, category, seller and payment method, best sellers, discounts given and
low stock. Profit is revenue minus cost of goods computed from the cost snapshot on each line.

## Updating products / prices

Edit anything in Admin → Products. Sellers' devices pick up changes on their next sync (within
30s while online). No redeploy needed — it's all in the database.

## Multi-store later

Every table carries `store_id` and every query filters by it. To go multi-store, add a store
switcher and scope the admin's `store_id`; the data model does not need to change.
