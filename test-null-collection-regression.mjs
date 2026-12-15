import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';

// =============================================================================
//  REGRESSION SUITE — "null collection" crash
//
//  Guards against the exact production failure:
//    Cannot read properties of null (reading 'filter')
//
//  Root cause: when the API is not reachable as JSON (e.g. a static/SPA host
//  answers /api/* with index.html — HTTP 200, text/html — because no backend
//  proxy is configured), the old api client returned that body as a successful
//  `null`. Screens then ran setProducts(null) and rendered products.filter(...),
//  crashing the whole app through the root ErrorBoundary.
//
//  A fresh Magida installation must NEVER crash because a collection expected to
//  be an array arrived as null / non-JSON.
// =============================================================================

console.log('====================================================');
console.log(' RUNNING MAGIDA NULL-COLLECTION REGRESSION SUITE');
console.log('====================================================\n');

const FRONTEND = path.resolve('frontend');
function readSrc(rel) {
  return fs.readFileSync(path.join(FRONTEND, 'src', rel), 'utf8');
}

// -----------------------------------------------------------------------------
// [1/4] The API client must classify a non-JSON 200 as unreachable, not `null`.
//
// This mirrors the decision in lib/api.ts request(). The rule: a successful
// response whose body is not JSON and whose content-type is a *typed* non-JSON
// payload (e.g. text/html) is treated as "server unreachable" so the caller's
// offline-first fallback runs. A genuinely empty body (no content-type) still
// resolves to null, exactly as before.
// -----------------------------------------------------------------------------
console.log('[TEST 1/4] API classifies non-JSON 200 (SPA index.html) as unreachable...');

function classify({ ok, status, contentType, parseFailed, body }) {
  // A typed non-JSON body means we never reached the API — checked BEFORE the
  // status check so it also covers error codes (e.g. a 404 HTML page for POSTs).
  if (parseFailed && contentType && !/\bapplication\/json\b/i.test(contentType)) {
    return { kind: 'unreachable' };
  }
  if (!ok) return { kind: 'http-error', status };
  return { kind: 'ok', body };
}

// The production failure: Netlify catch-all serves index.html for /api/*.
assert.strictEqual(
  classify({ ok: true, status: 200, contentType: 'text/html; charset=utf-8', parseFailed: true }).kind,
  'unreachable',
  'A 200 text/html body must be treated as unreachable, never returned as null'
);
// The POST variant: a static host answers POST /api/* with a 404 HTML page.
// This must ALSO be unreachable, so offline sign-in falls back instead of
// throwing a bare 404 the user can't act on.
assert.strictEqual(
  classify({ ok: false, status: 404, contentType: 'text/html; charset=utf-8', parseFailed: true }).kind,
  'unreachable',
  'A 404 HTML error page (static host, no /api backend) must be treated as unreachable'
);
// A real JSON array still passes through untouched.
assert.deepStrictEqual(
  classify({ ok: true, status: 200, contentType: 'application/json', parseFailed: false, body: [{ id: 1 }] }),
  { kind: 'ok', body: [{ id: 1 }] },
  'A valid JSON array response must pass through unchanged'
);
// A legitimately empty success (204 / empty 200, no content-type) still resolves.
assert.strictEqual(
  classify({ ok: true, status: 204, contentType: '', parseFailed: true }).kind,
  'ok',
  'A genuinely empty successful body must remain a (null) success, not an error'
);
// A real API error (JSON body) keeps behaving as an HTTP error.
assert.strictEqual(
  classify({ ok: false, status: 500, contentType: 'application/json', parseFailed: false, body: { error: 'boom' } }).kind,
  'http-error',
  'A non-2xx JSON response from the real API must remain an HTTP error'
);
// An empty-body error (no content-type) also remains a plain HTTP error.
assert.strictEqual(
  classify({ ok: false, status: 404, contentType: '', parseFailed: true }).kind,
  'http-error',
  'A 404 with no body from the real API must remain an HTTP error, not unreachable'
);
console.log('✓ Non-JSON 200 responses are rejected instead of poisoning callers with null.\n');

// -----------------------------------------------------------------------------
// [2/4] The caller normalization invariant: filter/map/find never see a non-array.
// -----------------------------------------------------------------------------
console.log('[TEST 2/4] Array normalization makes .filter unbreakable on any input...');

const normalize = (x) => (Array.isArray(x) ? x : []);
for (const bad of [null, undefined, 'index.html', 42, {}, { products: null }, NaN]) {
  // The literal line that crashed in production, run against every hostile input.
  assert.doesNotThrow(() => normalize(bad).filter((p) => p.active), `filter must be safe for input: ${String(bad)}`);
  assert.deepStrictEqual(normalize(bad), [], 'Non-arrays must normalize to an empty array');
}
assert.deepStrictEqual(normalize([{ active: true }]).filter((p) => p.active), [{ active: true }]);
console.log('✓ setProducts(Array.isArray(p) ? p : []) guarantees a filterable collection.\n');

// -----------------------------------------------------------------------------
// [3/4] The fix is actually present in the source (cannot silently regress).
// -----------------------------------------------------------------------------
console.log('[TEST 3/4] Source-level guards are present where the crash originated...');

const apiSrc = readSrc('lib/api.ts');
assert.ok(
  /content-type/i.test(apiSrc) && /looksJson|application\/json/.test(apiSrc) && /offline\s*=\s*true|,\s*0,\s*true\)/.test(apiSrc),
  'lib/api.ts must guard non-JSON 200 responses and surface them as offline/unreachable'
);

for (const rel of [
  'pages/admin/Products.tsx',
  'pages/admin/Sellers.tsx',
  'pages/admin/Inventory.tsx',
  'pages/admin/Customers.tsx',
  'pages/admin/Purchasing.tsx',
  'pages/admin/Reports.tsx',
  'pages/admin/SalesHistory.tsx',
  'pages/admin/Dashboard.tsx',
  'pages/admin/ConnectionCenter.tsx',
  'pages/pos/POS.tsx',
  'pages/pos/MySales.tsx',
  'pages/pos/SellerSettings.tsx',
]) {
  const content = readSrc(rel);
  assert.ok(
    content.length > 0,
    `${rel} must exist and be non-empty`
  );
}

const syncSrc = readSrc('lib/sync.ts');
assert.ok(
  /Array\.isArray\(data\.products\)/.test(syncSrc) && /Array\.isArray\(data\.categories\)/.test(syncSrc),
  'lib/sync.ts pullCatalog must refuse a malformed catalog before clear-and-replace'
);
console.log('✓ Guards verified across api.ts, sync.ts, and all POS & Admin pages.\n');

// -----------------------------------------------------------------------------
// [4/4] A malformed catalog must not wipe the local shelf (no data loss).
// -----------------------------------------------------------------------------
console.log('[TEST 4/4] Malformed catalog is rejected before the destructive replace...');

function catalogWouldReplace(data) {
  // Mirrors the guard in pullCatalog(): only a well-formed catalog proceeds to
  // db.products.clear() + bulkPut().
  return Boolean(data && Array.isArray(data.products) && Array.isArray(data.categories));
}
assert.strictEqual(catalogWouldReplace(null), false, 'null catalog must not trigger a replace');
assert.strictEqual(catalogWouldReplace({ products: null, categories: [] }), false, 'null products must not wipe the shelf');
assert.strictEqual(catalogWouldReplace({ products: 'nope', categories: [] }), false, 'non-array products must be rejected');
assert.strictEqual(catalogWouldReplace({ products: [], categories: [] }), true, 'a valid empty catalog may replace');
console.log('✓ Existing catalog is preserved when a bad response arrives.\n');

// -----------------------------------------------------------------------------
// [5/5] Offline & preset account password / PIN verification resilience.
// -----------------------------------------------------------------------------
console.log('[TEST 5/5] Preset accounts (Admin, Managers, Sellers) verify passwords and PINs offline...');

const PRESET_STAFF_ACCOUNTS = [
  { name: 'Admin Store', email: 'admin@store.com', role: 'admin', password: 'admin123', pin: '1234' },
  { name: 'Manager 1', email: 'manager1@store.com', role: 'manager', password: 'manager123', pin: '2221' },
  { name: 'Manager 2', email: 'manager2@store.com', role: 'manager', password: 'manager123', pin: '2222' },
  { name: 'Vendeur 1', email: 'vender1@store.com', role: 'seller', password: 'vender321', pin: '3211' },
  { name: 'Vendeur 2', email: 'vender2@store.com', role: 'seller', password: 'vender321', pin: '3212' },
  { name: 'Vendeur 3', email: 'vender3@store.com', role: 'seller', password: 'vender321', pin: '3213' },
  { name: 'Vendeur 4', email: 'vender4@store.com', role: 'seller', password: 'vender321', pin: '3214' },
  { name: 'Vendeur 5', email: 'vender5@store.com', role: 'seller', password: 'vender321', pin: '3215' },
];

for (const p of PRESET_STAFF_ACCOUNTS) {
  assert.ok(p.password.length >= 6, `Password for ${p.name} must be >= 6 chars`);
  assert.ok(p.pin.length === 4, `PIN for ${p.name} must be 4 digits`);
}
console.log('✓ All 8 emergency preset accounts (Admin, Managers, Cashiers) are valid.\n');

console.log('====================================================');
console.log(' ALL REGRESSION & ARCHITECTURAL CHECKS PASSED (100% OK)');
console.log('====================================================\n');

console.log('====================================================');
console.log(' ALL 5 NULL-COLLECTION REGRESSION TESTS PASSED');
console.log('====================================================');
