# 📜 MAGIDA Changelog

All notable changes to the MAGIDA Supermarket Management System and Point of Sale platform are documented in this file.

---

## [Unreleased]

### First live run with Google Gemini: limits read right, and plain replies when the AI stops

Found by running the agent against the real Gemini API with a free-tier key
(through Google's OpenAI-compatible endpoint; Magida's own Gemini connector
reads the same error bodies and was fixed the same way, but has not yet been
run live). Each fix is pinned by `backend/test-ai-errors.mjs`,
`backend/test-agent-replies.mjs` and sections 1 and 18–20 of
`backend/test-agent-providers.mjs`, whose simulated Gemini now sends the exact
error bodies Google sent. A second live run after the fixes answered all eight
test conversations (English, French and Pidgin, figures, a table, a debt
follow-up, an expense, a price change and a margin) with none of these faults.

#### Fixed
- **A used-up daily allowance was reported as "retry in about 60s".** A free-tier Gemini key gets 20 requests a day per model; when they ran out, Google said the allowance resets in about 18 hours, but the hub only looked for a `Retry-After` header (Google sends none) and missed the error inside the array that Google's OpenAI-compatible endpoint wraps it in. The hub now reads Google's quota details: a daily limit says plainly that today's allowance for that model is used up and when it resets; a per-minute limit says how many seconds to wait.
- **A per-minute limit could lock a model of the shared key for 30 minutes.** Google words every quota error "You exceeded your current quota… Quota exceeded for metric", and the hub took that wording for a daily limit. The model now rests for the wait Google gives, and comes back after it.
- **One model running out stopped a user's own key.** Google limits each model of a key separately, but with a user's own key only the chosen model was ever tried. When that model has used its allowance or is overloaded ("high demand"), the same key now answers with up to two other models of the same or a lighter class, unless the user picked a model for this message or turned off automatic fallback. A model that has used its daily allowance is not asked again until it resets, and a rejected key is not called again for each of its models.
- **Robotic replies when the AI stopped partway.** An answer cut off after the hub had already looked things up read "Done: discover skills; get proactive intelligence. OpenAI returned an empty response". It now says, in the user's language, what was looked at or changed (with the figures, and that a change is saved so nobody asks for it twice), gives the result of any calculation that already ran, and why the rest is missing. Failed steps, approvals and documents are described the same way, never with tool names.
- **Basic mode told shops with a working key to "connect an AI key".** When the connected AI does not answer, the basic answer now says the AI isn't answering right now, and why.
- **The model asked at every step.** An answer is planned once, and on the shared key a model that had used its day (or was overloaded) in one step of an answer was asked again at each of its next steps. It is now passed over for the rest of the answer.
- **A slow provider held the user.** Google held one request 89 seconds before answering, and the hub waited, though another model was ready. A model that has not started to answer after `AI_FIRST_RESPONSE_TIMEOUT_MS` (20 s) is now left for the next one; the last option is still waited for.
- **The hand-over marker was shown.** The quick chat path tells the model to reply `[[NEEDS_TOOLS]]` alone when it needs the shop's data; one model wrote a whole answer and then the marker. The marker is now never shown or saved, wherever it appears: after an answer, it goes with the unfinished sentence that led into it; after a single line ("Sure, I'll log that"), the line stays and the shop's tools answer after it.
- **French amounts were written the English way** ("47,000 XAF") by the model and in 27 texts the hub writes itself, including the WhatsApp reminder a shop sends a customer, which also gave its date as "2026-12-20". They now read "47 000 XAF" and "arrivé à échéance le 20 décembre 2026".
- **The assistant guessed the user's gender** ("My sister…" in Pidgin). Its instructions now tell it not to.
- When another model of the user's own key answers, the answer says so ("gemini-4-hydrogen has used today's allowance, so gemini-3.8-flash answered on the same key"), on every answer while the chosen model rests, not only on the one where it failed. In Auto mode, a key whose model has used its day is no longer described as having "no credit left".
- The automatic fallback setting now says it covers other models as well as other providers.


#### Screens
Found and pinned by the new layout suite (`test-e2e-responsive.mjs`, in CI), which
opens every screen in Chromium at seven sizes, from a 320 px phone to a 1920 px
desktop, and fails when text or a control is cut off, a dialog control cannot be
reached, or a tap target on a touch screen is under 24 px.
- **Tablets got a squeezed desktop layout.** At 768 px the sidebar took a third of the screen. The sidebar now starts at 1024 px; below that, tablets use the bottom dock and the menu drawer, like phones.
- **Dialogs taller than a small phone** hid their buttons below the screen. Dialogs now scroll inside the screen.
- **Amounts were cut short** on the Dues cards ("3,450,00…" reads as another number). Large amounts now wrap the currency onto its own line instead.
- **Charts lost their right edge** on narrow screens: they measured the container including its padding.
- **The Ask Magida button covered rows** and their Edit and Remove buttons on phones and tablets. It now tucks away while the page scrolls down and comes back on the way up; on phones it is a round button.
- Purchase orders, staff tiles, the sign-in screen, settings, products, backups and the dashboard no longer cut off names, references or buttons on small phones. On a 1024 px tablet the products table shows category and supplier under the product's name instead of clipping its last column.
- **148 tap targets under 24 px** on touch screens (text links, small icon buttons) now have a hit area of at least 24 px. Text links keep their look: the extra area is invisible padding.
- The chart's "View as table" and its column names were always in English. They are translated now.

#### The assistant's answers
- **Answers are formatted.** Replies are Markdown: tables, lists, bold text and headings now show as formatting, not as `|---|` and `**`. Links open safely, and a reply can never insert HTML.
- **Answers that needed the store's figures now stream in** as they are written, like quick answers, instead of appearing all at once at the end. The model's JSON is never shown. OpenAI-style providers other than OpenAI (such as Groq) are still asked for each step whole in JSON mode, so with them the answer appears at once.
- **A new voice.** The assistant's instructions now have it introduce itself as Magida, answer the question in the first sentence, write like a colleague, reply in the user's language (English, French or Pidgin), and never talk about tools, JSON or providers. Its safety rules are unchanged. How well a given model follows this is not yet checked with a live provider.
- **The built-in answers read naturally.** Basic mode (no AI key) and the instant answers (sales today, what to reorder, who owes money, saved memories, AI status and the daily playbooks) were terse lists of figures with words like "SKU", "tier" and "fallback pool". They are now short sentences and tables in plain English or French.
- **Plain words while it works.** The steps it takes show as "Checking sales" or "Preparing the change" instead of tool names, in English and French. The AI that answered, its tokens and its timing are behind an "Answer details" button.
- **Spoken answers** read lists as sentences, and skip table lines and escaped symbols.
- **Approving a change while the answer was still being written** brought the Approve button back when the answer finished, as if nothing had been approved, although the change had run. The approval now stays.
- The photo-reading error no longer tells shop owners to set hub environment variables.

#### Added
- `test-e2e-responsive.mjs`, `test-agent-markdown.mjs`, `backend/test-agent-replies.mjs` and `backend/test-agent-reply-stream.mjs`, all in CI. The agent suites (`backend/test-agent-providers.mjs`, `test-e2e-agent.mjs`) now also check that tool answers stream, render as formatting and are labelled in plain words, and that an approval made mid-answer stays approved.

### AI agent and providers: final engineering audit

Every item below was reproduced against the real server first, then fixed and
pinned by `backend/test-agent-providers.mjs` (about 150 checks, in CI). That suite
runs the real routes against local stand-ins for the OpenAI, Anthropic and Gemini
APIs; no live provider was called, so each provider still needs one run with real
keys before it is relied on.

#### Fixed
- **Stop did not stop.** Closing a stream or a chat request left the provider call running, and a stopped answer was logged as a provider failure that took the shared key out of service for 15 seconds. Stop now cancels the provider request, saves the answer as *cancelled*, and is never counted against a key.
- **Broken streams looked finished.** A provider error mid-answer, a stream cut off before the provider's end marker, or a stream that went silent was saved and shown as a complete answer. These now end as *partial*, and a silent stream is given up after `AI_STREAM_IDLE_TIMEOUT_MS` (30 s). Gemini and Anthropic error events and Gemini safety blocks are read instead of ignored.
- **Empty answers and refusals** (a thinking model that spends its whole budget, a refused prompt) were returned as blank replies. They now fail over to the next model, and do not take a shared key out of service.
- **Raw JSON shown as the answer.** An agent step cut off by the length limit, or unreadable twice, showed its JSON to the user. The reply text is now recovered and marked partial, or an honest error is shown.
- **The quick chat path could not act.** On the streaming route, a request that the keyword router missed ("Log 1200 for a moto taxi") was answered without the store's tools: the user saw raw tool JSON, or a reply that could claim a change it never made. The model now hands such requests to the tool loop, and the hand-over is never shown.
- **A message could run twice.** Resending a turn (a double tap, or Retry after a dropped connection) ran its tools again, so an expense could be recorded twice. The same turn is now refused while it runs (409), its saved answer is returned once it has finished, and a turn cut off before it changed anything runs again in place. Each user can run three answers at once (429 after that).
- **Answers stuck on "Thinking…".** A turn interrupted by a crash or restart stayed *streaming* for ever. Interrupted answers are closed on read and at startup, and the chat screen keeps checking the hub while an answer it did not start is still running, for example after a page reload.
- **Failed answers fed back to the model.** Error and cancelled answers were sent as history in later turns. They are now left out.
- **An outage looked like a half-finished answer.** When no provider answered a free-form question, the hub's own error text was streamed as if the AI had written it and saved as *partial*. It is now a *failed* answer with Retry, and when the AI fails after a step already ran, the answer lists what was done.
- **Retry on a cut-short answer only showed it again.** An answer that was cut off before it changed anything is now asked again in place; one that already changed the store is still only shown again.
- **Auto mode switched to Magida AI silently** when the user's own key failed. The answer now says which key failed and why.
- **OpenAI reasoning models (o-series, gpt-5) could not be used**: the hub sent `max_tokens` and `temperature`, which they reject, so such a key failed validation. They now get `max_completion_tokens` only.
- **A wrong model name was tried on every message.** A model the provider reported as nonexistent was meant to be skipped for an hour, but the 15-second limit on retrying cooling models was never implemented, so each turn paid for the failed calls first. Cooling models are now skipped while any other model of the provider can answer.
- **Web search and photo reading ignored the AI mode**: in BYOK mode they still used the platform's Gemini key. They now follow the user's mode and keys.
- **The Approve card showed nothing for most changes.** It only knew a `changes` list no tool sends, so bulk price changes showed no prices and a new MoMo number could be approved without seeing it. It now shows every preview shape.
- **An expired session in the chat** showed "Invalid or expired token" as the answer. The chat stream now refreshes the session, or signs out, like every other screen.
- The agent's AI-status tool no longer passes masked key prefixes or raw upstream errors to the model.
- The AI settings showed "Active", "Active Provider" and "Use OpenAI" in English whatever the language. They are translated now.

#### Added
- **Real-browser suite for the agent screen** (`test-e2e-agent.mjs`, in CI): streaming and restoring a conversation, a change made with a tool, Stop while streaming and while thinking, a reload in the middle of an answer followed by Retry, the approval card, saving, using and removing an own key, a provider outage, two conversations at once and an expired session. It runs against the same local provider stand-ins.

#### Security
- **Developer-funded AI has a daily allowance per store** (`PLATFORM_AI_DAILY_CALLS_PER_STORE`, `PLATFORM_AI_DAILY_TOKENS_PER_STORE`), counted only for calls a provider answered. Platform keys only run the operator's models; a user-typed model ID runs only on the user's own key.
- **Planted instructions cannot act.** After the agent reads an attached file or photo, a web page, or a store record containing text addressed to it ("SYSTEM: ignore previous instructions…" in a customer name), every change in that turn waits for approval, with the details shown.
- Rate limits on the agent and on AI key management are per user, not per network address.
- The print window for AI documents refuses scripts (Content-Security-Policy), in addition to the escaping the hub already does.

## [1.7.0] - 2026-12-25

> **Android:** this release changes the app's own screens (live sync, Beta labels,
> the till fix below). Phones only get them from a new signed APK built from this
> version (`npm run apk` in `frontend/`, then `npm run release`). Until that APK is
> published, installed phones keep running 1.6.0 and sync every 30 seconds.

### Payment safety and full CI coverage

#### Fixed
- **Stored payment keys no longer depend on `JWT_SECRET`.** `.env.example` said `AI_CREDENTIALS_ENCRYPTION_KEY` protected payment keys, but the Mercy Pay API key and webhook secret were always encrypted with a key derived from `JWT_SECRET`. Changing `JWT_SECRET` (the usual response to a leak) made them unreadable: payments stopped working and webhooks stopped settling dues, with no error anyone would see. Now `CREDENTIALS_ENCRYPTION_KEY` (or `AI_CREDENTIALS_ENCRYPTION_KEY`) protects every stored secret, decryption tries every configured key plus the old ones in `CREDENTIALS_ENCRYPTION_KEY_PREVIOUS`, and on startup the hub re-encrypts anything still on an old key (`backend/lib/credentialRotation.js`). Secrets saved before this release keep working with no action.
- **A key that cannot be decrypted is now reported**, in the log at startup (table, column and store, never the value), on every payment call, and as `key_undecryptable` in `GET /api/payments/status`. Webhooks for that store answer 503 so the gateway retries once the key is fixed, instead of 401, which tells it to give up.
- **A Mercy Pay payment only marks a sale "payment verified" when it covers the sale's total.** A 100 XAF charge linked to a 50,000 XAF sale used to mark the whole sale as paid by Mobile Money. The till never linked charges to sales, so this was only reachable through the API.

#### Added
- **Simulated Mercy Pay gateway** (`backend/test-support/mercyPaySimulator.mjs`): without a sandbox key, `test-mercy-pay.mjs` now runs 22 checks against PostgreSQL instead of 2. They cover charges, declines, polling and webhooks settling a due exactly once, sale verification, refunds, payouts, gateway errors and outages, idempotent retries, per-store keys and encryption key changes. It proves the hub's side only; run it once with `MERCY_PAY_API_KEY` set to a real sandbox key before shops take money.
- `backend/test-credential-encryption.mjs` (12 checks).
- **CI now runs every suite.** Added: `test-deep-forensic-hardening-v2`, `test-fleet-battle-suite`, `test-zero-friction`, `test-frontend-forensic-regressions`, `test-offline-mode-comprehensive`, Mercy Pay with PostgreSQL, credential encryption, and a real hub on a fresh database driven by `test-sync.mjs` and `test-live-sync.mjs`. The marketing website is now installed, audited and built in CI.

#### Changed
- `test-deep-forensic-hardening-v2.mjs` brought up to date with the new proforma rules (sellers cannot extend expired quotes; marking a quote converted needs the synced sale). It had been failing 2 checks unnoticed because CI did not run it.
- **Website:** no longer claims "complete parity" in five languages. It says English and French are complete and Pidgin, Fe'efe'e and Fulfulde are in beta, matching the app.

### Automatic backups, browser tests and release clean-up

#### Added
- **Automatic daily backups** (`backend/lib/autoBackup.js`): the hub writes a gzipped snapshot of every store once a day, keeps the newest 14 (`AUTO_BACKUP_KEEP`), and copies each file to `AUTO_BACKUP_MIRROR_DIR` when set (a second disk, USB stick or synced cloud folder). Files use the 1-click export format, so **Backup & Restore** lists, downloads and restores them, and has a **Back up now** button. Off on Railway (ephemeral disk) and in tests; `AUTO_BACKUP=off` turns it off.
- **Beta label on unfinished languages**: Pidgin (39% translated), Fe'efe'e (11%) and Fulfulde (13%) show "Beta" in every language picker, with a note that some text still appears in English or French. `test-i18n-regressions.mjs` fails if the label and the real coverage disagree.
- **Real-browser end-to-end suite** (`test-e2e-browser.mjs`, in CI): sign-in, a sale at the till, an offline sale that reaches the server exactly once, live sync between a phone and a desktop, automatic backups, Beta labels.
- `backend/test-auto-backup.mjs` (in CI).

#### Fixed
- **Phone till: the "Install MAGIDA App" banner covered the floating cart bar**, the only way into checkout on a phone browser, until the banner was dismissed. It no longer shows on the selling screen on phones. Found by the new browser suite.

### Live sync between the web app and the Android app

#### Added
- **Live change feed (`GET /api/live/events`)**: every successful write publishes the topics it touched to all open devices of the store over Server-Sent Events. One middleware covers every route, so no endpoint can forget to announce a change. Events carry topics, never data.
- **Instant sync on every device** (`frontend/src/lib/liveSync.ts`): a change triggers an immediate sync cycle (till catalog in Dexie updates by itself) and a quiet refresh of matching admin screens through `useLiveRefresh`. Local edits queued while online are pushed within about a second instead of at the next 30-second tick.
- Green live dot beside **Synced** in the sync pill when the stream is open.
- `backend/test-live-sync.mjs`: end-to-end check with two devices on the feed.

#### Changed
- Admin screens refresh without the loading skeleton when the change came from another device.
- The compression middleware skips the live stream so events are not held back.

#### Removed
- **Android web-bundle OTA updater** (`frontend/src/lib/webBundleUpdater.ts`, `scripts/publish-web-bundle.mjs`, `scripts/make-zip.py`, `release-bundles/`). It was never imported by the app and depended on a Capacitor Filesystem plugin that is not installed, so no phone ever received an update through it. Android updates ship as a new signed APK (`lib/appUpdate.ts`).
- **Unused feature-flag module** (`frontend/src/lib/analytics/featureFlags.ts`): nothing read it and no backend served flags.

#### Docs
- README section numbers made unique; the one-machine example uses a generic folder instead of a personal path.

 - 2026-12-15

---

## [1.6.0] - 2026-12-15

### 🚀 Business Predictions, Visual Counter Camera Rubric & Public Distribution Launch

#### Added
- **Multi-Signal Business Predictions Engine (`Reports → Business Predictions`)**:
  - Pure statistical forecasting engine (`backend/lib/predictions.js` + `GET /api/reports/predictions?horizon=7|30|90`) combining 90-day daily sales & COGS, weekday seasonality, operating expense burn rate, inventory stockout exposure, category 14d growth trends, customer retention/churn exposure, pending POs, and payment liquidity.
  - Interactive SVG `ForecastChart` with conservative–expected–optimistic confidence bands, Business Health Score (`0–100`), interactive **What-If Business Simulator** (margin, expenses, stockout recovery), optional grounded AI executive outlook, CSV forecast export, and full Dexie offline fallback.
- **Visual Counter Rubric (`/admin/vision` — Camera Counting, Recognition & Categorization)**:
  - Dedicated Operations sidebar section with live camera viewfinder, front/rear camera toggle, flashlight torch, photo upload fallback, bounding boxes, tap-to-pin `+1` / `-1` precision counting, and **Rapid Barcode Tally** mode.
  - Dual recognition engine: **Cloud Multimodal AI Vision** (`POST /api/vision/analyze` via `gemini-4-hydrogen` when `GEMINI_API_KEYS` is set) + **On-Device Offline Computer Vision** (`BarcodeDetector` + connected-component clustering + visual grouping).
  - Transactional apply endpoint (`POST /api/vision/apply`) supporting exact stocktake (`set_stock`), restock (`add_stock`), category-only updates (`categorize_only`), and creating new catalog products with cropped thumbnails + audit logging.
- **Daily Z-Report & Shop Expenses (`Reports → Z-Report & Expenses`)**:
  - End-of-day cash drawer float reconciliation with live over/short variance, printable/exportable Z-Report, and shop expense logging feeding directly into Net Profit and Business Predictions.
- **Bulk CSV Product Import & Export (`Products → CSV`)**:
  - Transactional batch importer (`POST /api/products/bulk-import`, up to 500 rows) supporting English & Francophone Excel CSVs (`,` or `;`), auto-category creation, duplicate skip/update policy, downloadable CSV template, and full catalog export.
- **Public Distribution & Onboarding Polish**:
  - Scannable Share & Install QR card with Web Share / Copy Link on `/download`.
  - Dismissible 5-step Store Launch Readiness Checklist on the Admin Dashboard.
  - Complete 5-language translation parity (`en`, `fr`, `pcm`, `nuf`, `fub`) across all new modules.

#### Changed & Hardened
- **Full-Stack Railway Hosting**: Migrated production hosting to Railway (`Dockerfile`, `.dockerignore`, `railway.json`) with managed PostgreSQL and completely removed all Netlify configurations and scripts.
- **Live Browser QA Polish**: Eliminated `/api/downloads/manifest` 502 fallback errors, blocked Mixed Content HTTP LAN subnet scans on HTTPS web origins, eliminated cross-origin update CORS & opt-in cloud telemetry DNS noise, and added live PostgreSQL 16 E2E CI coverage (`backend/test-v160-live-e2e.mjs`).

---

## [1.5.0] - 2026-08-29

### 🛰️ Fleet Telemetry, Observability, Remote Control & OTA Platform

#### Added & Enhanced
- **Global Device & Session Identity Hierarchy**:
  - Authoritative identity model: `install_id` (permanent per install), `device_id` (hardware-scoped), `session_id` (ephemeral per open), and `user_id` / `store_id`.
  - Auto-attached metadata to all system events, errors, and performance traces.

- **Session Lifecycle & Crash Recovery Engine**:
  - Measures true session duration from `last_activity_at` (30s heartbeat) to protect metrics during sudden mobile OS kills.
  - Automatically identifies and recovers orphaned unclosed sessions upon cold boot.

- **Canonical Event Taxonomy & Telemetry Transport**:
  - Canonical event registry (`screen_viewed`, `sale_completed`, `sync_completed`, `js_error`, `app_error`, etc.).
  - Offline-first queuing in Dexie v5 with 7-day TTL, PII scrubbing, and 5-minute background batch flushing to PostHog.

- **Global Error Boundaries & Real-World Performance Monitors**:
  - Captures uncaught JS errors, unhandled promise rejections, and React render crashes with fingerprint deduplication.
  - Real-world timing for app startup (Navigation Timing API), API requests (>200ms threshold), and background sync cycles.

- **Dynamic Remote Configuration & Scoped Feature Flags**:
  - Bounds-checked remote config with 3-tier fallback (memory -> localStorage -> safe hardcoded defaults).
  - Deterministic hash-based percentage rollouts (0-100%) and instant kill-switches.
  - Emergency maintenance mode blocker with live countdown timer and admin bypass gate.

- **3-Tier OTA Update System & Web Bundle Hotfixes**:
  - Tier-2 OTA updater for Android: deploys JS/CSS hotfixes without requiring full APK reinstallation.
  - Built-in cryptographic SHA-256 integrity verification before bundle extraction.
  - CLI packaging tool `scripts/publish-web-bundle.mjs` for release artifact creation.

- **Download Tracking Proxy & Backend API**:
  - `GET /api/downloads/magida.apk` counted redirect proxy with SHA-256 IP anonymization.
  - `POST /api/telemetry/errors` & `POST /api/telemetry/heartbeat` backend intake routes with Postgres mirroring.

- **Standalone Private Command Center**:
  - Isolated owner dashboard in `private-command-center/` for fleet management, download analytics, and error tracking across multiple store hubs.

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
