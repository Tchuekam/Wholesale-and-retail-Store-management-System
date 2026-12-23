/**
 * MAGIDA — FRONTEND FORENSIC HARDENING REGRESSION SUITE
 *
 * Verifies every confirmed frontend P0/P1/P2 fix across offlineAuth, serverUrl,
 * dexie, auth, sync, offlineData, discovery, POS, Products, Settings, cameras,
 * PWA update lifecycle, Z-Report, and session tracking.
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'));
const FRONTEND = path.join(ROOT, 'frontend');
const SRC = path.join(FRONTEND, 'src');

const requireFromFrontend = createRequire(path.join(FRONTEND, 'package.json'));
const { build } = requireFromFrontend('esbuild');

class MemoryStorage {
  constructor() {
    this.map = new Map();
  }
  getItem(k) {
    return this.map.has(String(k)) ? this.map.get(String(k)) : null;
  }
  setItem(k, v) {
    this.map.set(String(k), String(v));
  }
  removeItem(k) {
    this.map.delete(String(k));
  }
  clear() {
    this.map.clear();
  }
}

globalThis.localStorage = new MemoryStorage();
globalThis.sessionStorage = new MemoryStorage();
if (!globalThis.crypto?.subtle) globalThis.crypto = webcrypto;
globalThis.btoa = (s) => Buffer.from(s, 'binary').toString('base64');
globalThis.atob = (s) => Buffer.from(s, 'base64').toString('binary');
if (typeof globalThis.window === 'undefined') {
  globalThis.window = { location: { protocol: 'http:', origin: 'http://localhost:5173' } };
}

async function loadModule(rel) {
  const file = path.join(SRC, rel);
  const result = await build({
    entryPoints: [file],
    bundle: true,
    write: false,
    format: 'esm',
    target: 'es2022',
    platform: 'neutral',
    logLevel: 'silent',
    define: {
      'import.meta.env': JSON.stringify({ VITE_API_URL: '' }),
      __APP_VERSION__: JSON.stringify('1.6.0'),
      __COMMIT_HASH__: JSON.stringify('test'),
      __BUILD_TIME__: JSON.stringify('2026-01-01T00:00:00.000Z'),
    },
  });
  const code = result.outputFiles[0].text;
  const url = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
  return import(url);
}

function readSrc(rel) {
  return fs.readFileSync(path.join(SRC, rel), 'utf8');
}

let passed = 0;
let failed = 0;

async function check(label, fn) {
  try {
    await fn();
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  } catch (err) {
    failed++;
    console.log(`  \x1b[31m✗\x1b[0m ${label}`);
    console.log(`    \x1b[31m${err.stack || err.message}\x1b[0m`);
  }
}

console.log('=====================================================================');
console.log(' MAGIDA FRONTEND FORENSIC HARDENING REGRESSION SUITE');
console.log('=====================================================================');

const offlineAuth = await loadModule('lib/offlineAuth.ts');
const serverUrl = await loadModule('lib/serverUrl.ts');

await check('offlineAuth: cacheStaffList prunes deactivated staff and offline login returns synthetic offline_jwt', async () => {
  localStorage.clear();
  const activeAdmin = { id: 1, store_id: 1, role: 'admin', name: 'Owner', email: 'owner@shop.cm', max_discount_percent: 100 };
  const doomedSeller = { id: 2, store_id: 1, role: 'seller', name: 'Fired', email: 'fired@shop.cm', max_discount_percent: 5 };

  await offlineAuth.rememberCredential(activeAdmin.email, '8391', 'real.server.jwt.admin', activeAdmin, true);
  await offlineAuth.rememberCredential(doomedSeller.email, '7429', 'real.server.jwt.seller', doomedSeller, true);
  await offlineAuth.rememberCredential(doomedSeller.email, 'SellerPass#1', 'real.server.jwt.seller', doomedSeller, false);

  // Offline login BEFORE deactivation succeeds and returns synthetic offline_jwt_ (never replaying stale server JWT!)
  const beforePin = await offlineAuth.tryOfflinePinLogin(doomedSeller.id, '7429');
  assert.strictEqual(beforePin.ok, true);
  assert.ok(beforePin.token.startsWith('offline_jwt_'), `Expected synthetic offline_jwt_, got ${beforePin.token}`);

  const beforePw = await offlineAuth.tryOfflineLogin(doomedSeller.email, 'SellerPass#1');
  assert.strictEqual(beforePw.ok, true);
  assert.ok(beforePw.token.startsWith('offline_jwt_'), `Expected synthetic offline_jwt_, got ${beforePw.token}`);

  // Authoritative sync returns roster WITHOUT doomedSeller -> their cached credentials must be purged!
  await offlineAuth.cacheStaffList([activeAdmin]);

  const afterPin = await offlineAuth.tryOfflinePinLogin(doomedSeller.id, '7429');
  assert.strictEqual(afterPin.ok, false, 'Deactivated seller must lose offline PIN access after roster sync');

  const afterPw = await offlineAuth.tryOfflineLogin(doomedSeller.email, 'SellerPass#1');
  assert.strictEqual(afterPw.ok, false, 'Deactivated seller must lose offline password access after roster sync');

  // Active owner still works
  const ownerOk = await offlineAuth.tryOfflinePinLogin(activeAdmin.id, '8391');
  assert.strictEqual(ownerOk.ok, true);
});

await check('serverUrl: explicit https:// on private LAN IP is preserved while bare IP defaults to http://...:4000', () => {
  assert.strictEqual(serverUrl.normalizeServerUrl('https://192.168.1.50:8443'), 'https://192.168.1.50:8443/api');
  assert.strictEqual(serverUrl.normalizeServerUrl('https://192.168.1.50'), 'https://192.168.1.50/api');
  assert.strictEqual(serverUrl.normalizeServerUrl('192.168.1.50'), 'http://192.168.1.50:4000/api');
  assert.strictEqual(serverUrl.normalizeServerUrl('myshop.up.railway.app'), 'https://myshop.up.railway.app/api');
  assert.strictEqual(serverUrl.normalizeServerUrl('javascript:alert(1)'), null);
});

await check('dexie.ts: getPendingSyncCount includes parked error rows & clearStoreCacheForSwitch wipes credentials & Admin PIN', () => {
  const src = readSrc('db/dexie.ts');
  const countFn = src.slice(src.indexOf('export async function getPendingSyncCount'), src.indexOf('export async function clearStoreCacheForSwitch'));
  assert.match(countFn, /anyOf\(\['pending', 'error'\]\)/, 'getPendingSyncCount must include error status rows');
  const clearFn = src.slice(src.indexOf('export async function clearStoreCacheForSwitch'));
  assert.match(clearFn, /magida_offline_users/, 'clearStoreCacheForSwitch must clear magida_offline_users');
  assert.match(clearFn, /offline_credentials/, 'clearStoreCacheForSwitch must clear offline_credentials');
  assert.match(clearFn, /magida_admin_pin/, 'clearStoreCacheForSwitch must clear magida_admin_pin');
  assert.match(src, /localStorage\.setItem\('dexie_device_id'/, 'getDeviceId must mirror ID into localStorage for x-device-id');
});

await check('auth.tsx: cross-store login transition guard fails closed & deletes META.permissions on auth transitions', () => {
  const src = readSrc('lib/auth.tsx');
  assert.match(src, /const prepareStoreTransition = useCallback/, 'prepareStoreTransition guard must exist');
  assert.ok(!/getPendingSyncCount\(\)\.catch\(\(\) => 0\)/.test(src), 'getPendingSyncCount must never silently swallow errors as 0');
  assert.match(src, /db\.meta\.delete\(META\.permissions\)/, 'sign-in transitions must clear stale META.permissions');
});

await check('sync.ts & offlineData.ts: synchronous lock, no double-deduction, temp product sale deferral, proforma convert & idempotency', () => {
  const syncSrc = readSrc('lib/sync.ts');
  assert.match(syncSrc, /let activeSyncPromise: Promise<void> \| null = null;/, 'runSync must use synchronous activeSyncPromise lock');
  assert.match(syncSrc, /applyPendingSalesToLocalStock\(alreadyDeductedIds\)/, 'pullCatalog must exclude dirty/local products from re-deduction');
  assert.match(syncSrc, /pendingTempProductIds/, 'pushQueuedSales must defer sales referencing unsynced temp products');
  assert.match(syncSrc, /mark-converted/, 'pushOutboxQueue must sync proforma conversion via /mark-converted');
  assert.match(syncSrc, /local_id: item\.payload\?\.local_id \|\| item\.id/, 'due_payment and loyalty must pass local_id');

  const offSrc = readSrc('lib/offlineData.ts');
  assert.match(offSrc, /queueOutboxAction\('proforma', 'convert'/, 'convertOfflineProformaToSale must queue convert, not delete');
  const cacheFn = offSrc.slice(offSrc.indexOf('export async function cacheOnlineProducts'), offSrc.indexOf('async function resolveCategoryFields'));
  assert.match(cacheFn, /db\.salesQueue/, 'cacheOnlineProducts must subtract unsynced local sales inside rw transaction');
});

await check('discovery.ts & connectionState.ts: paired store never silently re-points to wrong store & background auto-heal uses quickOnly backoff', () => {
  const discSrc = readSrc('lib/discovery.ts');
  assert.ok(!/hubs\.find\(\(h\) => h\.store_id === paired\.id\) \|\| hubs\[0\]/.test(discSrc), 'autoHealConnection must NOT fall back to hubs[0] for a paired device');
  assert.match(discSrc, /quickOnly/, 'discoverLocalHubs must support quickOnly mode');
  const connSrc = readSrc('lib/connectionState.ts');
  assert.match(connSrc, /AUTO_HEAL_COOLDOWNS_MS/, 'connectionState must escalate auto-heal backoff');
  assert.match(connSrc, /autoHealConnection\(\{ quickOnly: true \}\)/, 'connectionState must use quickOnly auto-heal');
});

await check('POS.tsx: priceFloor handles null/undefined, META.permissions checks user_id, handleProforma rethrows server errors, decimal qty supported', () => {
  const posSrc = readSrc('pages/pos/POS.tsx');
  assert.match(posSrc, /if \(minPrice === null \|\| minPrice === undefined \|\| minPrice === ''\) return shelfPrice;/, 'priceFloor must treat null/undefined as shelfPrice');
  assert.match(posSrc, /Number\(perms\.user_id\) === Number\(user\.id\)/, 'POS must bind cached META.permissions to active user_id');
  assert.match(posSrc, /resolveCommittedCart/, 'POS must flush open priceEdit before checkout/proforma');
  assert.match(posSrc, /liveMaxStock/, 'POS must validate live catalog stock');
  const proFn = posSrc.slice(posSrc.indexOf('async function handleProforma'), posSrc.indexOf('async function checkout'));
  assert.match(proFn, /\} else \{\s*throw err;\s*\}/, 'handleProforma must not swallow non-offline server errors');
});

await check('Products.tsx, Settings.tsx, SellerSettings.tsx, Login.tsx: stock preservation, no offline password split-brain, seller PIN fallback', () => {
  const prodSrc = readSrc('pages/admin/Products.tsx');
  assert.match(prodSrc, /stock_quantity: _omitStock/, 'Online product metadata edit must omit unchanged stock_quantity');
  assert.match(prodSrc, /useDeferredValue/, 'Products list must defer search for large catalogs');

  const sellerSetSrc = readSrc('pages/pos/SellerSettings.tsx');
  const pwFn = sellerSetSrc.slice(sellerSetSrc.indexOf('async function handleChangePassword'), sellerSetSrc.indexOf('async function handleAddProductImage'));
  assert.ok(!/offline_jwt_/.test(pwFn), 'SellerSettings must not allow offline password change bypassing current_password verification');

  const loginSrc = readSrc('pages/Login.tsx');
  assert.match(loginSrc, /err\.status === 403 && \/pin\/i\.test/, 'Login must route seller into PIN pad when open seller entry is disabled');
});

await check('PWA & OTA: prompt mode (no forced mid-checkout reload), safe camera guards, Z-Report unsynced merge, session duration fix', () => {
  const viteSrc = readSrc('../vite.config.ts');
  assert.match(viteSrc, /registerType: 'prompt'/, 'VitePWA must use prompt mode to avoid mid-checkout reloads');
  const mainSrc = readSrc('main.tsx');
  assert.match(mainSrc, /magida:sw-update-ready/, 'main.tsx must dispatch update-ready event instead of unconditional reload');

  for (const rel of ['components/ProductDigitalizer.tsx', 'components/ReceiptScanner.tsx', 'pages/admin/VisualCounter.tsx']) {
    const camSrc = readSrc(rel);
    assert.match(camSrc, /cameraReqIdRef/, `${rel} must guard getUserMedia against unmount/switch races`);
  }

  const zSrc = readSrc('components/ZReportExpenses.tsx');
  assert.match(zSrc, /unsyncedToday/, 'ZReportExpenses must merge today unsynced sales in online mode');

  const mySalesSrc = readSrc('pages/pos/MySales.tsx');
  assert.match(mySalesSrc, /const key = localIsoDate\(new Date\(sale\.created_at\)\)/, 'MySales groupByDay must use localIsoDate');
  assert.match(mySalesSrc, /sale\.status === 'error'/, 'MySales SyncBadge must highlight error status');

  const custSrc = readSrc('pages/admin/Customers.tsx');
  assert.match(custSrc, /startCampaign\('at_risk'\)/, 'Customers retention CTA must pass explicit at_risk segment');

  const sessSrc = readSrc('lib/sessionTracker.ts');
  assert.match(sessSrc, /new Date\(session\.started_at\)\.getTime\(\)/, 'sessionTracker must compute duration from started_at');
});

console.log('=====================================================================');
console.log(` FRONTEND FORENSIC REGRESSION RESULTS: ${passed} passed, ${failed} failed`);
console.log('=====================================================================');
if (failed > 0) process.exit(1);
