# MAGIDA — Supermarket Management System

Offline-first supermarket POS + admin panel, installable as an Android app and as a PWA on
phone, tablet, laptop and desktop. React/Vite/TS/Tailwind + Dexie frontend, Node/Express +
PostgreSQL backend.

The Android app is `com.tchuekam.magida`, published from
[tchuekam.com](https://tchuekam.com). The PostgreSQL database, its tables and the
`supermarket` database name are **not** part of the rebrand — renaming those would break
every existing install for no visible gain.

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

There is no default login. On first launch the hub opens the setup wizard (`/setup`), where the
owner names the shop and sets their own PIN or password. Databases from earlier releases may still
hold the built-in demo accounts (`admin@store.com` and the others whose passwords were published);
the hub disables them at boot as soon as the store has an administrator with a PIN or password, and
records each one in the audit log. If nobody can sign in, see
[Recovering admin access](#recovering-admin-access).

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
| `CREDENTIALS_ENCRYPTION_KEY` | Encrypts the Mercy Pay key, webhook secret and shops' AI keys at rest. Generate like `JWT_SECRET`, back it up, and set it before anyone saves a key. Without it those secrets hang off `JWT_SECRET`. |
| `CREDENTIALS_ENCRYPTION_KEY_PREVIOUS` | Only when changing the key above (or `JWT_SECRET` while the key above is unset): the old value. The hub re-encrypts every stored secret on restart; remove it once the log reports none left. |
| `PORT`         | Defaults to 4000                                                     |
| `REPORT_TZ`    | The store's IANA timezone, e.g. `Africa/Douala`. Decides what "today" means. |
| `TRUST_PROXY`  | Which proxy may report client addresses for the rate limits. `loopback` (the production default) when phones reach the hub directly or nginx runs on the same machine; `1` for one proxy on another host (the `Dockerfile` sets this for Railway). |
| `SUPER_ADMIN_PASSWORD` / `SUPER_ADMIN_KEY` | Enable the platform Command Center (`/command-center`). With neither set it is disabled. |
| `BACKUP_IMPORT_LIMIT` | Largest backup file a restore accepts. Defaults to `100mb`. |

`REPORT_TZ` matters: without it a shop in Douala sees its trading day roll over at 01:00 local time.

```bash
npm install
pm2 start server.js --name supermarket-api
pm2 save
```

Check it's up: `curl http://localhost:4000/api/health` → `{"ok":true,...}`

### Recovering admin access

If no administrator can sign in (a forgotten PIN, an owner who left), reset one from the machine
that runs the hub, or with `railway run` on a cloud deployment. The script uses the same
`DATABASE_URL` as the server.

```bash
cd backend
node scripts/reset-admin-access.js --list
node scripts/reset-admin-access.js --pin 4821 --email owner@shop.cm
```

`--password <text>` sets a password instead of a PIN. Without `--email` it resets the store's oldest
active administrator, and it refuses to guess when the database holds several stores (pass
`--store <id>`). The account is re-activated, its existing sessions are signed out, and the reset is
written to the audit log.

## 3. Frontend (React/Vite)

The frontend calls `/api` on the same domain, so nginx proxies it to the Node backend — no
`VITE_API_URL` needed in production.

```bash
cd frontend
npm install
npm run build      # outputs to frontend/dist
```

`VITE_API_URL` is only needed when the API is somewhere the app cannot reach at `/api` on its
own origin — during development against a mock, say. `frontend/.env.local` holds that override,
is gitignored, and is currently **commented out on purpose**: the shop server serves this app
and the API from one port, so the default is the correct setting and a build made on the counter
machine is safe to deploy as-is. A stale value here is a live hazard — it gets compiled into
`dist` and points the shop's till at a dead address — so comment it back before building for real.

App icons are generated, not hand-drawn — `node scripts/generate-icons.mjs` re-rasterises
`public/*.png` from the mark in `public/favicon.svg`.

## 4. Running it on one machine, with no internet

A shop does not need a hosting account. One computer on the shop's counter runs
PostgreSQL and the API, the phones reach it over the shop's own wifi, and there is no
domain, no monthly bill and nothing to renew. This is the deployment that is actually
set up on the counter machine; sections 5 and 6 describe the internet-facing
alternative instead.

The backend serves the built frontend itself when `frontend/dist` sits next to it, so
`node server.js` **is** the whole system — app and API on one port, and no nginx to
install or keep alive. Set `SERVE_STATIC=false` to turn that off where nginx does the job.

```
C:\magida-hub\
  pgsql\                  PostgreSQL 16.4, unpacked from the binaries zip (no installer,
                          so no administrator rights were needed)
  data\                   the database itself — this folder IS the shop's records
  logs\                   postgres.log and server.log
  start-shop-server.cmd   starts Postgres, then the API, and restarts the API if it dies
  start-hidden.vbs        the same thing with no console window; the Startup shortcut
                          points here
  stop-shop-server.cmd    stops both
  check-shop-server.cmd   is it up, and what address do the phones need today?
```

Postgres listens on **5433** and on `localhost` only. Phones talk to the API, never to
the database, so the database port has no reason to face the wifi.

A shortcut in the Startup folder runs `start-hidden.vbs` at logon: switch the computer on
and the shop is trading. Nothing needs to be clicked.

### What staff type into the phone app

The address is the counter machine's wifi address with the API port, e.g.
`172.168.81.237:4000`, entered once per phone on the sign-in screen (section 7).

That address comes from the router by DHCP and **can change when the router restarts** —
which is the one thing about this setup that will ever need attention. Two ways to stop
that from being a problem, in order of preference: give the counter machine a fixed
address in the router's admin page (usually "DHCP reservation" against the machine's MAC),
or just run `check-shop-server.cmd`, read the new address off it and retype it on the
phones. Sales already on a phone are never at risk either way — they stay queued on the
device and sync when it finds the server again.

### Windows Firewall

Windows blocks incoming connections by default, so the phones cannot reach port 4000 until
one rule is added. This is the **only** step that needs an administrator, and it is once:

```powershell
New-NetFirewallRule -DisplayName "Supermarket POS API" -Direction Inbound -Protocol TCP -LocalPort 4000 -Action Allow -Profile Any
```

### Backups

**Automatic.** The hub writes a full, gzipped snapshot of every store once a day to
`backups\` next to the project (change it with `AUTO_BACKUP_DIR`) and keeps the newest 14
(`AUTO_BACKUP_KEEP`). Each file is the same snapshot the 1-click export downloads, so
**Admin → Backup & Restore** lists them, downloads any of them and restores it. The same
screen has a **Back up now** button. It is off on Railway, whose disk does not survive a
redeploy, and `AUTO_BACKUP=off` turns it off anywhere.

Those files sit on the same disk as the database. Point `AUTO_BACKUP_MIRROR_DIR` at a
second disk, a USB stick or a folder that OneDrive or Google Drive syncs, and every file is
copied there too. That copy is the one that survives the counter machine dying.

**By hand.** `data\` is the shop's entire trading history and it is on one disk. Copy it somewhere else
regularly — a dump is the safe way to do that while the server is running:

```powershell
$env:PGPASSWORD='<the password in backend\.env>'
C:\magida-hub\pgsql\bin\pg_dump.exe -U postgres -h 127.0.0.1 -p 5433 supermarket > backup.sql
```

## 5. nginx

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
        # Append the real client address. Without this nginx forwards whatever
        # X-Forwarded-For the client sent, and the rate limits key on that.
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # Live sync stream (see "Live sync"): never buffer it. The hub pings it
    # every 25 seconds, well inside nginx's default 60-second read timeout.
    location = /api/live/events {
        proxy_pass http://localhost:4000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_cache off;
    }
}
```

```bash
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d yourstore.example.com
```

**HTTPS is not optional.** The service worker, install-to-homescreen and offline sign-in
(which uses WebCrypto) all require a secure context. Only `localhost` is exempt.

## 6. deploy.sh

```bash
cd /var/www/supermarket && ./deploy.sh
```

## 7. Android app (APK)

The same frontend also ships as an installable Android app, wrapped with Capacitor.
It is the identical build — same offline queue, same receipts, same five languages — so
nothing below changes how the app behaves, only how it gets onto a phone.

```bash
cd frontend
npm run apk
```

The signed APK lands at `frontend/android/app/build/outputs/apk/release/app-release.apk`.
Share that file directly; the phone needs "install from unknown sources" allowed once.

Requirements: a JDK 17+ and the Android SDK (`compileSdk 34`). Point `android/local.properties`
at the SDK (`sdk.dir=...`) and set `JAVA_HOME`. `npm run apk` runs the mobile build, copies it
into the Android project and calls Gradle; `npm run sync:android` does everything but the Gradle
step, which is what you want when opening the project in Android Studio instead.

### The server address

**This is the one thing the APK needs that the website does not.** On the web the app calls
`/api` on its own domain and nginx proxies it. An APK has no domain of its own — its assets are
served by the WebView — so `/api` would point back at the app itself and find nothing.

So the app asks. On first launch the sign-in screen shows a **Server address** field: type
`your-shop.up.railway.app` or `192.168.1.50:4000`, press **Test connection**, and the address is
verified against `/api/health` before it is saved. It is only accepted if a server actually
answers — an address that is merely plausible would turn every later failure into a mystery.
The scheme and the `/api` suffix are filled in for you, and a bare LAN IP is assumed to be plain
HTTP because a box on the shop's wifi has no certificate.

The address is stored per device and can be changed from the same screen. That is deliberate:
one APK works for any shop and any server move, with no rebuild. The field is only reachable
before sign-in, so a seller cannot point a live till at another shop's data mid-shift.

To ship an APK that already knows its server, put the address in `frontend/.env.mobile`:

```
VITE_API_URL=https://your-shop.up.railway.app/api
```

Staff can still override it. Note that `.env.mobile` deliberately outranks `.env.local`, so a
developer's local mock API can never be compiled into an APK that gets shared around.

### Backend requirements for the app

- **CORS.** The app's origin is `https://localhost`. Either leave `CORS_ORIGIN` unset (allow all)
  or include `https://localhost` in the list, or every request from the APK is blocked.
- **HTTPS wherever there is a domain.** The app allows plain HTTP so a shop can run a server on
  its own wifi with no certificate, which is a real deployment here. Over the public internet
  that would put a JWT on the wire in clear text — use HTTPS for anything not on the local network.

### Signing

Release APKs are signed with a key described by `frontend/android/keystore.properties`, which is
gitignored, as is the `.jks` it points at. **Back up both.** Android will not accept an update
signed by a different key — losing the keystore means every future version installs as a separate
app and existing installs are stranded. Without the properties file the build still succeeds and
produces an unsigned APK, so a fresh clone is not blocked.

Launcher icons are generated with everything else: `node scripts/generate-icons.mjs` writes the
web PNGs *and* the Android mipmaps, including the adaptive-icon foreground layer.

### Releasing a new version

**`frontend/package.json`'s `version` is the only release number written by hand.** Android's
`versionName` and `versionCode` are derived from it by `scripts/sync-version.mjs`, which runs
as part of every build, and the running app compares the same number against what is published.
Three numbers kept in step by hand would be three chances to ship an "update" that Android
silently refuses to install because `versionCode` did not go up.

`versionCode` is computed as `major*10000 + minor*100 + patch`, so 1.2.3 becomes 10203. Minor and
patch must stay under 100 or that ordering breaks; the script refuses the build rather than
letting it through.

```bash
# 1. bump "version" in frontend/package.json, then:
cd frontend
npm run release
```

`npm run release` builds the signed APK and stages it into the website checkout — by default
`../../../GIANTEMPIRE`, override with `--site`. It writes three files into
`static/downloads/magida/`: the versioned `MAGIDA-<version>.apk`, a stable `MAGIDA-latest.apk`
for the download page, and `latest.json`. Nothing is deployed; committing and pushing the website
repo is what publishes it, so a release is an ordinary diff you can read first.

**The download URL cannot be changed once an APK is out.** Installed apps poll the exact path
compiled into them, so moving it would strand every shop that does not manually reinstall — they
would simply never be offered another update. It lives under `/downloads/`, beside the desktop
installers and clear of the `/magida` page route.

`latest.json` is written **last**, after the APK is in place. Publishing a version number that
points at a file which is not uploaded yet would put every installed app into a download loop
against a 404.

### How shops get the update

`src/lib/appUpdate.ts` fetches `https://tchuekam.com/downloads/magida/latest.json` and compares it with the
version compiled into the build. If the published one is newer, a strip appears at the bottom of
the screen offering the download; Android then runs its own installer.

The rules it follows are all about not being a nuisance on a till:

- **Android only.** The web app is registered with `autoUpdate`, so a browser tab already has the
  current build. Only the sideloaded APK is stranded.
- **Never blocks.** Every failure — offline, DNS down, malformed JSON — resolves to "no update",
  because a till that cannot reach tchuekam.com is a normal Tuesday.
- **Never nags.** Checked at most once every six hours, 15 seconds after boot rather than on the
  critical path, and one dismissal silences that version permanently.
- **Never lies.** A sideloaded app cannot install silently, so the button says Download, not Install.

Updates install over the existing app and keep its data **only if signed with the same keystore**
— see the warning above.

## 8. Mobile Money numbers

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
   to the foreground. Then it re-pulls the catalog. The device sends the version of the catalog
   it holds (`since_version`); when nothing has changed the hub answers `{ unchanged: true }` and
   the local copy is left alone, so a quiet till costs a few hundred bytes per cycle instead of
   downloading and rewriting every product. API responses are compressed (gzip/brotli).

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

### Live sync between the web app and the Android app

Every device of a store, whether a browser tab, the installed PWA or the
Android app, holds one open stream to the hub (`GET /api/live/events`,
Server-Sent Events). After every successful write the hub sends that stream
the topics that changed (`catalog`, `sales`, `customers`, `dues`...), never the
data itself. Each device then:

1. runs a sync cycle at once: it pushes anything it has queued and pulls the
   catalog into Dexie, so the till updates without being touched;
2. quietly refreshes any open admin screen that shows those topics (dashboard,
   products, inventory, sales, customers, dues, purchasing, reports, staff).

A product edited on the web reaches a phone's till, and a sale rung up on a
phone reaches the web dashboard, in well under a second. A green dot beside
**Synced** in the sync pill means the stream is open.

The stream is read with `fetch`, so the token travels in the `Authorization`
header and never in a URL. Streams close after 15 minutes and reconnect with a
fresh check of the token. A phone whose screen stays off for a minute closes its
stream to save battery and reopens it on wake. The 30-second sync timer still
runs underneath, so if the stream is down (an older hub, or a proxy that buffers
it) devices fall back to it. A missed event costs speed, never data.

The hub's event bus is in-process, so it reaches every device connected to
that one backend. Running more than one backend instance behind a load
balancer would need a shared channel (for example Postgres `LISTEN/NOTIFY`).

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

---

## 9. Zero-Friction Offline-First Retail Platform

Magida includes a **consumer-grade, zero-friction local retail system**:

### A. Consumer First-Run Setup Wizard (`/setup`)
- **Automatic Detection**: When no store profile exists, Magida opens a 4-step onboarding wizard.
- **4 Fast Steps**: Store details $\rightarrow$ Owner account + Master PIN $\rightarrow$ Cashier setup with quick PINs $\rightarrow$ Ready to sell in $< 60$ seconds.
- **Auto-Migrations**: Database schema updates execute automatically on server boot via `backend/lib/migrate.js`.

### B. Hub LAN Discovery & DHCP Auto-Healing
- **UDP Beacon Engine**: Broadcasts discovery beacons on port 4001 every 3 seconds.
- **Subnet Scanner (`/24`)**: Client phones and tablets sweep the local Wi-Fi subnet and auto-detect the Store Hub without typing IP addresses or ports.
- **DHCP Auto-Healing**: If the router assigns a new IP address to the Store Hub PC, client devices auto-detect the new IP and update their connection silently.

### C. Cryptographic QR & 6-Digit Device Pairing (`/admin/connection`)
- **Connection Center**: Displays connected devices, status, and 1-click revocation.
- **Connect New Device**: Generates a live QR code + temporary 6-digit code valid for 10 minutes.
- **Handshake Protocol**: Clients scan the QR code or enter the 6-digit code to receive a 365-day revocable device token.

### D. Cashier Lock Screen with 4–6 Digit Quick PIN (`/login`)
- **Avatar Cards**: Cashiers tap their name on the POS screen.
- **Tactile PIN Pad**: 4-digit PIN for instant access.
- **Multi-User Offline PBKDF2**: Client-side PBKDF2 (150,000 rounds SHA-256) verifiers allow offline PIN verification even when the Hub is unreachable, with a 30s lockout on 5 failed attempts.

### E. 1-Click Data Protection & Snapshots (`/admin/backup`)
- **Export Snapshot**: 1-click full JSON backup download with SHA-256 integrity checksum.
- **Atomic Restore**: Drag-and-drop snapshot restore executed in an ACID transaction.

### F. Windows 1-Click Launchers
- `start-magida-hub.cmd`: Starts the server and opens the browser.
- `start-magida-hidden.vbs`: Launches the server in the background for Windows startup.
- `stop-magida-hub.cmd`: Gracefully shuts down the background processes.

---

## 10. Intelligence: Brain, Purchasing and Customers

Three systems turn the data the shop already generates into decisions. They share
one engine — `backend/lib/forecast.js` holds every piece of demand and
segmentation maths, so the dashboard, the copilot and the purchasing screen can
never quote a merchant different numbers for the same question.

**No AI service is involved.** A hub runs on a counter PC that is frequently
offline and pays for every megabyte, so there is nothing to call out to and no
per-question cost. Everything is SQL over the shop's own sales plus deterministic
rules.

### A. Magida Brain — the proactive briefing

`GET /api/reports/insights`, rendered at the top of the dashboard. Answers "what
should I know this morning?" without being asked: stockout forecasts with a
reorder quantity, dead stock, day-over-average swings, below-floor selling,
customers going quiet, and margin slippage. Each insight carries a one-tap action.

The server returns a translation **key plus variables**, never a finished
sentence — one response serves all five languages and nothing needs re-fetching
when the device switches language. Ranking is by severity, and each problem type
gets a slot before any type repeats, so six identical stockout lines can never
crowd out the one customer problem.

### B. Ask Magida — the copilot (`/admin/copilot`)

`POST /api/copilot/ask { question }`. Questions in plain English or French:

```
"What should I reorder?"          "Que dois-je commander ?"
"What sold the most today?"       "Qu'est-ce qui rapporte le plus ?"
"Why did sales fall this week?"   "Quels clients ne viennent plus ?"
"How much did Marie sell?"        "Combien j'ai gagné ce mois ?"
```

`lib/copilot.js` classifies the question into one of eleven business intents and
extracts the period ("this week", "ce mois"); the route answers it with real SQL.
Only the *class* of question is guessed — the numbers are always queried. Below
~0.25 confidence it returns the daily briefing rather than a confident wrong
answer.

Matching is whole-word with prefix matching from four characters, which matters
in French: a substring test would match "an" (year) inside "dem**ain**".

#### The AI agent: providers, own keys and approvals

The chat panel on the same screen (and the floating widget) is a tool-using agent:
it reads and changes the store through the same checks as the rest of the app
(`backend/lib/agentEngine.js`), never with more rights than the signed-in user.
Sellers cannot use it.

- **Providers.** OpenAI, Anthropic (Claude) and Google Gemini each have their own
  request, streaming and error handling (`backend/lib/ai/adapters.js`); Groq,
  OpenRouter, Cerebras, Mistral and GitHub Models use the OpenAI format.
- **Who pays.** *Magida Managed AI* uses the keys in `backend/.env`
  (`OPENAI_API_KEYS`, `ANTHROPIC_API_KEYS`, `GEMINI_API_KEYS`, …). Each store gets a
  daily allowance of those (`PLATFORM_AI_DAILY_CALLS_PER_STORE`, default 400 calls,
  and `PLATFORM_AI_DAILY_TOKENS_PER_STORE`, default 2,000,000 tokens; 0 turns a
  limit off). Calls a provider never answered are not counted. Platform keys only
  run the models configured or listed in the catalog, never a model a user types in.
- **Own keys (BYOK).** A manager can save their own key per provider in AI
  settings. It is checked with the provider before it is saved, stored encrypted
  with `CREDENTIALS_ENCRYPTION_KEY`, and only ever shown masked. In **BYOK** mode
  the agent never falls back to platform keys. In **Auto** mode it does when the
  user's key fails, and the answer says so.
- **Approvals.** Bigger changes always wait for **Approve**, with a preview of
  what will change: a price moved by more than 20%, hiding a product, bulk price
  changes and imports, receiving a purchase order, staff, store settings and
  devices. After
  the agent has read outside content (an attached file or photo, a web page) or a
  store record containing text addressed to it ("ignore previous instructions…"),
  every change in that turn waits for approval, so planted text cannot act with
  the reader's permissions.
- **Reliability.** Stop and closed connections cancel the provider request; a
  stream that goes silent for `AI_STREAM_IDLE_TIMEOUT_MS` (default 30 s) ends as
  *partial*, never as a complete answer. A model that has not started to answer
  after `AI_FIRST_RESPONSE_TIMEOUT_MS` (default 20 s) is left for the next model
  or key while one remains. Daily and per-minute limits are read from the
  provider's own answer: a model that has used its day rests until it resets,
  and a user's own key answers with another of its models meanwhile (unless
  automatic fallback is off). Retry sends the same turn again: an answer
  that already changed the store is shown again rather than run twice. A user can
  run three answers at once.

### C. Purchasing (`/admin/purchasing`)

Suppliers, forecast-driven reorder suggestions, purchase orders and receiving.

```
Coca-Cola 50cl — 4 pcs left · runs out in 0.6 days · 7.0/day   [CRITICAL]
Recommended order: 115 pcs · 34,500 XAF · ABC Distribution
```

Reorder point is `velocity × lead time × 1.5`; order quantity covers
`coverDays + leadDays` less stock on hand. A supplier's `lead_time_days` decides
how early the warning fires. Per-product `reorder_point` / `reorder_quantity`
overrides always beat the forecast — a shopkeeper who typed a number knows
something the data does not. Suggestions group by supplier, so the output is a
set of orders that can actually be placed.

Two integrity rules, both tested:

- **Creating an order moves no stock.** Ordered goods are not arrived goods, and
  a count that says otherwise sends somebody to an empty shelf. Stock moves only
  at receiving.
- **Receiving is clamped to what was ordered** and is additive, because partial
  deliveries are normal. It goes through `applyStockMovement` as a `restock`, so
  the stock ledger explains a delivery exactly the way it explains a sale. The
  order row is locked `FOR UPDATE` so two phones receiving one delivery cannot
  both add the stock.

### D. Customers and retention (`/admin/customers`)

The till stays deliberately dumb about customers: it captures a name and a phone
number, so it needs no customer database to sell offline. **Identity is resolved
server-side on sync** (`linkCustomer` in `routes/sync.js`), where the whole
history is — matching on the phone number, which is the identity a Cameroonian
shop actually has. Without a phone there is nothing to match on, so the sale keeps
its text and links to nobody.

That resolution runs inside the sale's own transaction and never throws: a profile
is a nicety, and money that changed hands must be recorded even if it fails. Sync
stays idempotent — a replayed sale returns `already_synced` and does not
double-count spend, visits or points.

Segments come from rollups maintained on sync: `new`, `active`, `loyal`,
`at_risk` (quiet 30+ days), `lost` (quiet 90+), plus a VIP flag for the top fifth
by spend — which stays off until there are at least five customers to compare,
because otherwise everybody is a VIP.

**Loyalty is off until a shop turns it on** (`stores.loyalty_enabled`) — points
appearing on receipts nobody asked for would be a surprise, not a feature. Every
points change writes a `loyalty_events` row, for the same reason every stock
change does: a balance nobody can explain is a balance nobody trusts.

**Campaigns prepare, they do not send.** Magida builds the recipient list and a
personalised message per customer with a `wa.me` deep link; the owner sends from
their own WhatsApp. Sending on their behalf would need a Business API account, a
vetted template and a monthly bill — none of which a corner shop has.

### Migrations

All of the above is in `backend/schema.sql`, which runs automatically on boot via
`lib/migrate.js` and stays idempotent. It **backfills from existing data**:
suppliers are seeded from the legacy `products.supplier` text, customers from
sales that already carry a phone number, and the rollups are recomputed, so a
migrated shop opens these screens with its real history already in them. The old
`products.supplier` text column is left untouched.

### Tests

```bash
node backend/test-intelligence.mjs        # 34 checks: forecast, segmentation,
                                          # copilot parsing, procurement lifecycle,
                                          # loyalty guards, cross-store isolation
node test-auth-onboarding-regression.mjs  # 95 checks: session lifecycle, sign-out,
                                          # guest mode, first launch, seller entry,
                                          # Admin PIN hashing & lockout, protected
                                          # routes, refresh/back, data preservation,
                                          # POS scroll layout at three breakpoints
node test-null-collection-regression.mjs  # non-JSON API responses never crash a view
node test-performance-regressions.mjs     # cached number/date formatters (same output),
                                          # paged POS grid and product lists, no request
                                          # loop after sign-in
node test-i18n-regressions.mjs            # shared receipts in the till's language; no
                                          # hard-coded text on translated screens; Pidgin
                                          # falls back to English, never French
node test-ui-integrity.mjs                # every Tailwind class in the UI exists; no emoji
node test-offline-architecture.mjs        # offline queueing & sync lifecycle
node test-agent-markdown.mjs              # the agent's Markdown answers render as
                                          # formatting, never as HTML; every tool has a
                                          # plain-language step label in EN and FR
node backend/test-agent-replies.mjs       # built-in answers (basic mode, instant answers,
                                          # playbooks) read naturally, with no jargon
node backend/test-agent-reply-stream.mjs  # a streamed JSON step shows only its reply text
```

The PostgreSQL suites need `DATABASE_URL` (and run in CI against a Postgres 16 service):

```bash
cd backend
node test-security-regressions.mjs   # creates and drops its own database: built-in account
                                     # retirement, store isolation in setup and guest mode,
                                     # sync integrity, backups, rate limits, catalog versions
node test-auth-qr-production-audit.mjs
node test-v160-live-e2e.mjs
node test-auto-backup.mjs           # daily backup files, rotation, mirror copy, safe downloads
MAGIDA_ADMIN_EMAIL=... MAGIDA_ADMIN_PASSWORD=... node test-live-sync.mjs [baseUrl]
                                     # two devices on the live feed: each change reaches
                                     # the other within a second; reads, rejected writes
                                     # and sign-ins stay silent; stream is uncompressed
```

The AI agent suite starts the real server against local stand-ins for the OpenAI,
Anthropic and Gemini APIs and checks each provider's wire format, streaming,
cancellation, failover, own keys, approvals, the daily allowance, user
isolation, tool answers that stream in, and the assistant's instructions (about
175 checks). It calls no real provider, so run the agent once with real keys
before relying on a provider:

```bash
DATABASE_URL=postgresql://... node backend/test-agent-providers.mjs
```

The agent screen has its own real-browser suite, against the same stand-ins: an answer
streaming in and surviving a reload, a change made with a tool, an answer from the
store's figures streaming in as a real table with plain-language step labels, Stop, a
reload in the middle of an answer followed by Retry, the approval card (also approved
while the answer is still being written), saving, using and removing an own key, a
provider outage, two conversations at once and an expired session:

```bash
cd frontend && npm run build && cd ..
DATABASE_URL=postgresql://... node test-e2e-agent.mjs
```

The layout suite opens every screen (owner, seller and signed-out) with a realistic
store, long names and amounts in the millions, at seven sizes from a 320 px phone to a
1920 px desktop. It fails when text or a control is cut off, a dialog control is below
the screen with no way to scroll to it, or a button or link on a touch screen is under
24 x 24 px. It takes about six minutes:

```bash
cd frontend && npm run build && cd ..
DATABASE_URL=postgresql://... node test-e2e-responsive.mjs
RESPONSIVE_ONLY=pos,dues RESPONSIVE_SIZES=phone-320 DATABASE_URL=... node test-e2e-responsive.mjs
RESPONSIVE_SHOTS=/tmp/shots DATABASE_URL=... node test-e2e-responsive.mjs   # screenshots
```

The Mercy Pay suite runs against a local simulated gateway unless `MERCY_PAY_API_KEY` is set
to a real sandbox key, in which case it talks to the Mercy Pay sandbox. The simulator proves the
hub's side; do one real sandbox run before a shop takes money:

```bash
DATABASE_URL=postgresql://... node backend/test-mercy-pay.mjs                       # simulated
DATABASE_URL=postgresql://... MERCY_PAY_API_KEY=mp_sandbox_... node backend/test-mercy-pay.mjs
```

The real-browser suite clicks through the built app in Chromium. It creates and drops
its own database, starts the server on a free port, and covers sign-in, a sale at the
till, a sale made with the network off that reaches the server exactly once, live sync
between a phone and a desktop, automatic backups and the Beta language labels:

```bash
cd frontend && npm run build && cd ..
DATABASE_URL=postgresql://... node test-e2e-browser.mjs
```

The auth suite transpiles and executes the real `lib/session.ts`, `lib/adminPin.ts`,
`lib/api.ts` and `lib/offlineAuth.ts` against a small storage/crypto shim, so the
security-critical logic is tested as it ships rather than re-implemented in the
test. Layout assertions read the JSX and CSS directly, because there is no
runtime to interrogate for "does this pane scroll".

## 11. Authentication model

Access is decided by what someone is trying to do, not only by who they are:

| | Credential | Reaches |
|---|---|---|
| **Cashier** | none — taps their profile | the till only |
| **Manager** | PIN or password | the hub, minus the sensitive screens |
| **Admin** | PIN or password | everything, with the Admin PIN for sensitive screens |

**Selling never asks for a credential.** A queue of customers is not the moment
for a PIN prompt, and a seller session can only reach `/pos` anyway.

**The Admin PIN guards what changes the shop**, not what records a sale: store
configuration, staff management, security settings, backup/restore, deleting
business data, changing admin credentials. It is stored as a PBKDF2-SHA256
verifier (210,000 iterations, random 16-byte salt), compared in constant time,
and throttled with an escalating lockout that is persisted so quitting the app
does not hand an attacker a fresh budget. One correct entry opens a ten-minute
window held in `sessionStorage`, which dies with the tab and with sign-out.

**A device with no PIN configured is never locked out.** The gate passes through
and invites the admin to set one — an upgrade must not bar an existing shop from
its own settings with a credential nobody has.

Unit sections are pure and always run; integration sections skip cleanly if the
Hub is not up, and clean up after themselves.

---

## 12. Deployment Guide (GitHub & Railway)

### Continuous Integration & Source Control
- Repository: `https://github.com/Tchuekam/Wholesale-and-retail-Store-management-System.git`
- Pushing to `main` automatically runs GitHub Actions CI (security audits, production builds, unit/regression suites, and PostgreSQL 16 integration tests).

### Railway Full-Stack Deployment
MAGIDA ships with a multi-stage `Dockerfile` and `railway.json` at the repository root that build the React/PWA frontend and serve both `/api/*` and the web app on one Railway origin alongside Railway PostgreSQL:
- **Builder**: `Dockerfile` (auto-detected via `railway.json`)
- **Health Check**: `/api/health`
- **Required Railway Environment Variables**:
  - `DATABASE_URL` — auto-injected when you attach a Railway PostgreSQL service
  - `JWT_SECRET` — strong random 32+ character signing secret
  - `CREDENTIALS_ENCRYPTION_KEY` — strong random secret for stored payment and AI keys (recommended; see the variables table)
  - `NODE_ENV=production`
  - `REPORT_TZ=Africa/Douala` (optional; defaults to `Africa/Douala`)
  - `SUPER_ADMIN_PASSWORD` or `SUPER_ADMIN_KEY` (optional; the Command Center stays disabled without one)
  - `TRUST_PROXY=1` is already set by the `Dockerfile`

#### Deploy via Railway CLI
```bash
railway login
railway init
railway add --database postgres
railway up
```
Or connect the GitHub repository in the Railway dashboard for automatic deploys on every push to `main`.

---

## 13. Release Notes & Forensic Hardening (v1.4.0)

Version **1.4.0** delivers exhaustive forensic hardening, routing isolation, synchronization resilience, data integrity, and disaster recovery:

1. **Route Ordering Collisions Fixed**:
   - Explicit routes (`/products/categories/all` and `/customers/campaigns/list`) are declared before generic `/:id` handlers, eliminating Postgres 500 type conversion errors.
2. **Offline Outbox Inventory Sync**:
   - `pushOutboxQueue()` accurately points to `/api/inventory/adjust` with resolved product IDs so offline stock movements sync cleanly.
3. **Sales Sync Foreign Key Resilience**:
   - Sales sync resolves product IDs against the store catalog. Unmapped or negative offline IDs insert `product_id = null` in `sale_items`, preventing FK violation `23503` rollbacks and ensuring zero transaction drops.
4. **Sales History Retention for Deactivated Sellers**:
   - Queries use `LEFT JOIN users` so sales made by former or deactivated cashiers remain permanently accessible in history, dashboard analytics, and receipt lookups.
5. **Store Profile Null-Clearing**:
   - `PUT /api/auth/store` allows clearing optional store profile fields (`phone`, `address`, `email`, `momo_number`, `om_number`, `logo_url`) via conditional updates.
6. **Full Backup & Disaster Recovery Coverage**:
   - JSON export and atomic restore include `suppliers`, `customers` (with loyalty points/segments), and `stock_movements` with mapped relational IDs.
7. **Comprehensive Test Suite**:
   - Added `backend/test-forensic-deep-audit.mjs` verifying all 7 critical areas with 100% automated test coverage.



