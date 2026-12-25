/**
 * Real-browser end-to-end suite: clicks through the app the way a shop does.
 *
 *   cd frontend && npm run build      # the server serves frontend/dist
 *   DATABASE_URL=postgresql://... node test-e2e-browser.mjs
 *
 * Creates and drops its own database (the user in DATABASE_URL must be allowed
 * to CREATE DATABASE, as the CI service user is), starts backend/server.js on a
 * free port, and drives Chromium through Playwright:
 *
 *   1. the owner signs in through the sign-in screen
 *   2. a sale is rung up at the till and reaches the server
 *   3. a sale rung up with the network off is kept on the device, shown as
 *      pending, and reaches the server exactly once when the network returns
 *   4. a phone and a desktop stay in step through live sync, with no reload
 *   5. the Backup & Restore screen shows the automatic daily backup
 *   6. unfinished languages are labelled Beta
 *
 * Every other suite reads source or calls the API; this is the one that would
 * notice a screen that no longer works.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const ROOT = path.dirname(new URL(import.meta.url).pathname);
const sourceUrl = process.env.DATABASE_URL;
if (!sourceUrl) {
  console.log('SKIP: DATABASE_URL is not set; this suite needs a PostgreSQL server.');
  process.exit(0);
}
if (!fs.existsSync(path.join(ROOT, 'frontend', 'dist', 'index.html'))) {
  console.error('frontend/dist is missing: run "npm run build" in frontend first.');
  process.exit(2);
}

const requireBackend = createRequire(path.join(ROOT, 'backend', 'package.json'));
const requireFrontend = createRequire(path.join(ROOT, 'frontend', 'package.json'));
let chromium;
let devices;
try {
  ({ chromium, devices } = requireFrontend('playwright'));
} catch {
  ({ chromium, devices } = await import('playwright'));
}
const { Client } = requireBackend('pg');

// ---------------------------------------------------------------------------
let passed = 0;
let failed = 0;
function check(label, ok, detail = '') {
  if (ok) {
    passed++;
    console.log(`  \u2713 ${label}`);
  } else {
    failed++;
    console.log(`  \u2717 ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const dbName = `magida_e2e_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
const dbUrl = new URL(sourceUrl);
dbUrl.pathname = `/${dbName}`;
const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'magida-e2e-backups-'));
const port = await freePort();
const BASE = `http://127.0.0.1:${port}`;
const OWNER = { name: 'E2E Owner', email: 'owner@e2e.test', password: 'e2e-secret-123' };

let server;
let browser;
let serverLog = '';

async function adminQuery(sql) {
  const c = new Client({ connectionString: sourceUrl });
  await c.connect();
  try {
    await c.query(sql);
  } finally {
    await c.end();
  }
}

async function api(p, { method = 'GET', token, body, installId } = {}) {
  const res = await fetch(`${BASE}/api${p}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(installId ? { 'x-install-id': installId } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {}
  return { status: res.status, body: json };
}

async function signIn(context) {
  const page = await context.newPage();
  await page.goto(`${BASE}/login`);
  await page.getByText('Sign in with email and password').click();
  await page.locator('input[type=email], input[type=text]').first().fill(OWNER.email);
  await page.locator('input[type=password]').first().fill(OWNER.password);
  await page.locator('button[type=submit]').first().click();
  await page.waitForURL(/\/admin/, { timeout: 15_000 });
  return page;
}

async function waitForText(page, text, timeout = 8_000) {
  try {
    await page.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout, polling: 100 });
    return true;
  } catch {
    return false;
  }
}

/** Ring up one unit of `productName` at the till, paying exact cash. */
async function ringUpSale(page, productName) {
  await page.getByPlaceholder('Scan barcode or search…').fill(productName);
  await page.getByRole('button', { name: new RegExp(productName) }).first().click();
  // On a phone-sized screen the cart is a sheet; on a desktop it is always open.
  const validate = page.getByRole('button', { name: /Validate sale/ });
  if (!(await validate.isVisible().catch(() => false))) {
    await page.getByRole('button', { name: /\d+ items?/ }).first().click();
  }
  await validate.click();
  // The receipt opens; the cashier closes it to start the next sale.
  const ok = await waitForText(page, 'Sale complete', 8_000);
  await page.getByRole('button', { name: 'New sale' }).click();
  return ok;
}

async function salesTotal(token) {
  const r = await api('/reports/sales/list?limit=50', { token });
  return { count: Number(r.body?.total ?? r.body?.sales?.length ?? 0), sales: r.body?.sales || [] };
}

try {
  // --- Database and server -------------------------------------------------
  await adminQuery(`CREATE DATABASE ${dbName}`);
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(ROOT, 'backend'),
    env: {
      ...process.env,
      DATABASE_URL: dbUrl.toString(),
      PORT: String(port),
      NODE_ENV: 'development',
      JWT_SECRET: crypto.randomBytes(32).toString('hex'),
      AUTO_BACKUP: 'on',
      AUTO_BACKUP_DIR: backupDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => (serverLog += d));
  server.stderr.on('data', (d) => (serverLog += d));

  const started = Date.now();
  for (;;) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) break;
    } catch {}
    if (Date.now() - started > 30_000) throw new Error(`Server did not start:\n${serverLog}`);
    await new Promise((r) => setTimeout(r, 300));
  }

  const setup = await api('/setup/init', {
    method: 'POST',
    body: { store: { name: 'E2E Shop' }, owner: OWNER },
  });
  if (setup.status >= 300 || !setup.body?.token) throw new Error(`Setup failed: ${JSON.stringify(setup.body)}`);
  const token = setup.body.token;

  const product = await api('/products', {
    method: 'POST',
    token,
    body: { name: 'E2E Rice 5kg', price: 4500, stock_quantity: 50, barcode: 'E2E0001' },
  });
  if (!product.body?.id) throw new Error(`Product create failed: ${JSON.stringify(product.body)}`);

  browser = await chromium.launch();
  const desktop = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const phone = await browser.newContext({ ...devices['Pixel 7'] });
  const pageErrors = [];
  for (const ctx of [desktop, phone]) {
    ctx.on('page', (p) => p.on('pageerror', (e) => pageErrors.push(e.message)));
  }

  // --- 1. Sign in ------------------------------------------------------------
  console.log('\n[1] Sign in');
  const web = await signIn(desktop);
  check('the owner signs in on a desktop and lands on the admin dashboard', /\/admin/.test(web.url()));
  const mobile = await signIn(phone);
  check('the owner signs in on a phone', /\/admin/.test(mobile.url()));

  // --- 2. A sale at the till -----------------------------------------------
  console.log('\n[2] A sale at the till');
  await mobile.goto(`${BASE}/pos`);
  check('the till lists the product', await waitForText(mobile, 'E2E Rice 5kg', 10_000));
  const before = await salesTotal(token);
  check('the till shows the receipt after the sale', await ringUpSale(mobile, 'E2E Rice 5kg'));
  let reached = false;
  for (let i = 0; i < 40 && !reached; i++) {
    await new Promise((r) => setTimeout(r, 250));
    reached = (await salesTotal(token)).count === before.count + 1;
  }
  check('the sale reaches the server', reached);

  // --- 3. Offline sale --------------------------------------------------------
  console.log('\n[3] Selling with the network off');
  const beforeOffline = (await salesTotal(token)).count;
  await phone.setOffline(true);
  await mobile.waitForTimeout(500);
  check('a sale can be completed with the network off', await ringUpSale(mobile, 'E2E Rice 5kg'));
  // On a phone the sync pill is an icon and a count; its label says what it means.
  const offlinePill = mobile.locator('button[aria-label="Offline"]');
  const shownOffline = await offlinePill.waitFor({ timeout: 8_000 }).then(() => true, () => false);
  const badge = shownOffline ? (await offlinePill.innerText()).trim() : '';
  check('the sync pill shows Offline with 1 unsynced sale', shownOffline && /\b1\b/.test(badge), `pill text: "${badge}"`);
  await mobile.waitForTimeout(1_000);
  check('nothing reached the server while offline', (await salesTotal(token)).count === beforeOffline);
  await phone.setOffline(false);
  // The browser's "online" event starts a sync at once.
  let synced = false;
  for (let i = 0; i < 80 && !synced; i++) {
    await new Promise((r) => setTimeout(r, 250));
    synced = (await salesTotal(token)).count === beforeOffline + 1;
  }
  check('the offline sale reaches the server when the network returns', synced);
  await mobile.waitForTimeout(2_500);
  check('it is recorded exactly once', (await salesTotal(token)).count === beforeOffline + 1);

  // --- 4. Live sync -----------------------------------------------------------
  console.log('\n[4] Live sync between a phone and a desktop');
  await web.goto(`${BASE}/admin/products`);
  await mobile.goto(`${BASE}/admin/products`);
  await waitForText(web, 'E2E Rice 5kg');
  await waitForText(mobile, 'E2E Rice 5kg');
  check('both devices show the live dot', (await web.locator('[data-testid=live-dot]').count()) === 1 && (await mobile.locator('[data-testid=live-dot]').count()) === 1);

  const added = `E2E Palm Oil ${Date.now()}`;
  let t0 = Date.now();
  await api('/products', { method: 'POST', token, installId: 'e2e-phone', body: { name: added, price: 1200, stock_quantity: 8 } });
  check('a product added on one device appears on the desktop without a reload', await waitForText(web, added, 5_000), `${Date.now() - t0} ms`);

  const renamed = `E2E Rice RENAMED ${Date.now()}`;
  t0 = Date.now();
  await api(`/products/${product.body.id}`, { method: 'PUT', token, installId: 'e2e-web', body: { ...product.body, name: renamed } });
  check('a rename on the desktop appears on the phone without a reload', await waitForText(mobile, renamed, 5_000), `${Date.now() - t0} ms`);

  await web.goto(`${BASE}/admin`);
  await web.waitForTimeout(1_500);
  const dashBefore = await web.locator('body').innerText();
  await api('/sync/sales', {
    method: 'POST',
    token,
    installId: 'e2e-phone',
    body: {
      sales: [
        {
          local_id: `e2e-live-${Date.now()}`,
          receipt_number: `TEST-E2E-${Date.now()}`,
          subtotal: 99000,
          discount: 0,
          total: 99000,
          payment_method: 'cash',
          amount_paid: 99000,
          created_at: new Date().toISOString(),
          items: [{ product_id: product.body.id, product_name: renamed, quantity: 22, unit_price: 4500, line_total: 99000 }],
        },
      ],
    },
  });
  let dashChanged = false;
  try {
    await web.waitForFunction((b) => document.body.innerText !== b, dashBefore, { timeout: 5_000, polling: 100 });
    dashChanged = true;
  } catch {}
  check('the desktop dashboard updates when a phone sale arrives', dashChanged);

  // --- 5. Automatic backups -----------------------------------------------------
  console.log('\n[5] Automatic backups');
  await web.goto(`${BASE}/admin/backup`);
  const card = web.locator('[data-testid=auto-backup-card]');
  await card.waitFor({ timeout: 8_000 }).catch(() => {});
  check('Backup & Restore shows the automatic backup card', await card.isVisible().catch(() => false));
  await web.getByRole('button', { name: 'Back up now' }).click();
  check('"Back up now" writes a file the screen lists', await waitForText(web, new Date().getFullYear().toString() + '-', 8_000));
  check('the file is on disk', fs.readdirSync(backupDir).some((f) => /^magida-auto-\d+-\d{4}-\d{2}-\d{2}\.json\.gz$/.test(f)));

  // --- 6. Languages -----------------------------------------------------------
  console.log('\n[6] Languages');
  const anon = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const loginPage = await anon.newPage();
  await loginPage.goto(`${BASE}/login`);
  await loginPage.getByRole('button', { name: /change language|language/i }).first().click();
  check('the three unfinished languages are labelled Beta', (await loginPage.locator('[data-testid=language-beta]').count()) === 3);
  await anon.close();

  check('no uncaught errors in any page', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
} catch (err) {
  failed++;
  console.error('\nSuite aborted:', err?.stack || err);
  if (serverLog) console.error(`\n--- server log ---\n${serverLog.slice(-4000)}`);
} finally {
  await browser?.close().catch(() => {});
  if (server && server.exitCode == null) {
    server.kill('SIGTERM');
    await new Promise((r) => {
      server.once('exit', r);
      setTimeout(r, 5_000);
    });
  }
  await adminQuery(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`).catch((e) => console.warn('drop failed:', e.message));
  fs.rmSync(backupDir, { recursive: true, force: true });
}

console.log(`\n${passed} checks passed${failed ? `, ${failed} failed` : ''}.`);
process.exit(failed ? 1 : 0);
