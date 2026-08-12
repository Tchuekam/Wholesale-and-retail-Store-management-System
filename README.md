# Supermarket Management System

Offline-first supermarket POS + admin panel, installable as a PWA on phone, tablet, laptop
and desktop. React/Vite/TS/Tailwind + Dexie frontend, Node/Express + PostgreSQL backend,
nginx serving the built `dist`.

- **Sellers** run the till: scan or search products, build a cart, take payment, print a receipt —
  or print a quote and sell nothing.
- **Managers** run operations: products, stock, sales history, reports.
- **Admins** additionally manage staff accounts and permissions.

**The shop never stops selling because the internet went down.** Sellers sign in, sell, discount,
take payment and print receipts entirely offline. Sales queue in IndexedDB and sync automatically
when the connection returns. Sync is **idempotent** — a connection that dies mid-sync can never
double-count a sale, because the server matches on a device-generated `local_id`.

The interface runs in English, French, Cameroonian Pidgin, Fe'efe'e and Fulfulde, chosen per
device. Cash, MTN Mobile Money, Orange Money, card and "other" are distinct payment methods at the
till and stay distinct all the way through to the reports.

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

That re-run is not optional on an existing database. This version adds `stores.momo_number`,
`stores.om_number`, `sales.customer_name` and `sales.customer_phone`; until the file is loaded
again those columns do not exist, and the Mobile Money sheet and customer details below have
nowhere to write.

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

## 6. Mobile Money numbers

One setup step lives in the app rather than on the server. Before the first MoMo or Orange Money
sale, an admin must enter the shop's two merchant numbers in **Settings → Store**; they are stored
as `stores.momo_number` and `stores.om_number` and travel with the store profile that every device
caches, so the payment sheet works offline like everything else. **Set them before going live** —
with the field empty the sheet refuses to take payment at all: it explains which number is missing
and offers only a way out, with no QR, no code and no confirm button, because a sheet that guessed
a number would be quietly sending a customer's money to a stranger.

Choosing MoMo or Orange Money at checkout opens a sheet with the amount due, the merchant number,
a QR code and a USSD string with the number and amount already substituted in —
`*126*1*1*NUMBER*AMOUNT#` for MTN, `*150*47*NUMBER*AMOUNT#` for Orange, copyable in one tap for a
keypad phone. The seller confirms on the sheet and the sale is then queued exactly like any other.

Two things to be clear about, because the sheet looks more official than it is:

- **The USSD paths are unverified.** Operator menus change without notice and differ by contract.
  Dial both on a real handset on each network before a shop depends on them, and correct
  `frontend/src/components/MoMoQRCode.tsx` if they have moved.
- **The QR is not an operator merchant QR.** It encodes the USSD string as a `tel:` link, so a phone
  camera opens the dialler with the code already typed. A real merchant QR is EMVCo TLV and has to be
  issued by MTN or Orange. Some cameras will not offer to dial a `tel:` link at all, which is why the
  merchant number is always printed on the sheet — that is the part that cannot fail.

Nothing here talks to an operator API. No payment is confirmed automatically; the seller is still
the person who checks the money actually arrived before pressing confirm.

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

## Receipts, customers and quotes

A sale can carry the buyer's name and phone number. Both are optional — a walk-in needs neither —
and both are typed into the cart itself, so they survive the same reload and crash the basket
does. The till collapses whitespace and caps the name at 60 characters and the phone at 25; the
sync endpoint applies its own looser caps of 120 and 40 and stores an empty value as `NULL`, so
"no customer given" is one value in the database rather than two. The client limit is the stricter
one and the only one a seller will ever meet. From there the pair rides with the queued sale into
`sales.customer_name` / `sales.customer_phone`, prints on the receipt, and shows against the sale
in admin sales history.

### Pro forma receipts

A customer who wants a written price before committing gets a **pro forma** — a printed quote for
the basket exactly as it stands. Nothing is sold: no queue entry, no stock movement, no receipt
number, and the cart is deliberately left open so the seller can take payment on the same basket
the moment the customer agrees.

Quotes number themselves from a **separate counter** to real sales — `PRO-A7F2-0007` against
`A7F2-0042` — and that separation is the whole point. Receipt numbers are the shop's sequential
record of money taken. If printing a quote consumed one, every quote that was never taken up would
leave a hole in that sequence that nobody could account for later, and a run of quotes on a slow
afternoon would look like a run of missing sales. Both counters are device-scoped and kept locally
(`nextProformaNumber()` in `frontend/src/db/dexie.ts`), so two tills quoting different customers
offline can never issue the same reference and neither has to reach the server to hand one out.

A quote is honoured for 7 days (`PROFORMA_VALID_DAYS` in `frontend/src/lib/receipt.ts`) — prices
and stock move, and a quote cannot bind the shop forever. The printed sheet and the shared text
both show that expiry date, drop the payment and change lines entirely, and carry a disclaimer
that this is a quote and not a proof of payment. The disclaimer is on the document rather than on
the screen around it: once the paper leaves the shop, it has to stay impossible to mistake for a
receipt.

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

## Languages

Five: English, French, Cameroonian Pidgin (Kamtok), Bamiléké Fe'efe'e and Fulfulde. A device uses
the language stored on it if one has ever been chosen, and otherwise reads the browser — any
`fr-*` locale gets French, everything else falls to English. Cameroon is francophone-majority, so
that default matters more than it looks: an English-only till is a real barrier on a shop floor.
The choice is per device rather than per store — one shop can easily have a francophone seller on
the till and an anglophone owner in the back office — and it is made from the language row on the
sign-in screen or in Admin → Settings, then kept in `localStorage`. Dates and money follow it,
`en-GB` for English and `fr-CM` for the rest.

`frontend/src/lib/locales/en.ts` is the source of truth. The other four are declared
`Record<keyof typeof en, string>`, so a dictionary that is missing a key **does not compile** — a
half-translated locale cannot be merged by accident. At runtime a lookup still falls back to
English and then to the key itself, so a bad string shows up as odd text rather than crashing a
till mid-sale.

To add or fix a string, add the key to `en.ts` first, then to `fr.ts`, `pcm.ts`, `nuf.ts` and
`fub.ts`. Keys are named `area.thing`, and `{name}` placeholders are substituted at call time, so
they have to survive translation intact.

One trap, and it bites hardest in French: **values are single-quoted, so a value containing an
apostrophe must be written in double quotes or escaped.** Write `'common.today': "Aujourd'hui"`,
not `'common.today': 'Aujourd'hui'` — the second ends the string early and breaks the build. The
existing files use double quotes for this throughout; follow them.

## Multi-store later

Every table carries `store_id` and every query filters by it. To go multi-store, add a store
switcher and scope the admin's `store_id`; the data model does not need to change.
