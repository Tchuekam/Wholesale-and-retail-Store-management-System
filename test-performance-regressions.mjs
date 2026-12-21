import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// =============================================================================
//  REGRESSION SUITE — rendering cost of large catalogues
//
//  Measured on a 3,000-product store with a phone-class CPU (4x throttle):
//    - formatMoney built a new Intl.NumberFormat per call, and the POS grid
//      called it once per tile: 55% of the CPU time of every grid render.
//    - The POS grid and the admin product list drew every product at once
//      (the admin list twice: phone cards and desktop table), 24,000+ DOM
//      elements. Opening the POS took 3.2 s, each search keystroke ~1 s and
//      each tap on a product ~2.9 s; a catalog refresh took ~2 minutes.
//
//  These checks keep the formatter cached (without changing a single formatted
//  string) and the large lists paged.
// =============================================================================

console.log('====================================================');
console.log(' RUNNING MAGIDA PERFORMANCE REGRESSION SUITE');
console.log('====================================================\n');

const FRONTEND = path.resolve('frontend');
const readSrc = (rel) => fs.readFileSync(path.join(FRONTEND, 'src', rel), 'utf8');

// Compile the real module (it has no imports) with the esbuild that Vite ships.
const requireFromFrontend = createRequire(path.join(FRONTEND, 'package.json'));
const esbuild = requireFromFrontend('esbuild');
const { code } = esbuild.transformSync(readSrc('lib/format.ts'), { loader: 'ts', format: 'esm' });

// Count formatter constructions while the module is in use.
const RealNumberFormat = Intl.NumberFormat;
const RealDateTimeFormat = Intl.DateTimeFormat;
let numberFormatsBuilt = 0;
let dateFormatsBuilt = 0;
Intl.NumberFormat = function (...args) {
  numberFormatsBuilt++;
  return new RealNumberFormat(...args);
};
Intl.DateTimeFormat = function (...args) {
  dateFormatsBuilt++;
  return new RealDateTimeFormat(...args);
};
// Date#toLocale*String with options builds a formatter internally on every call.
const realDateMethods = {};
for (const method of ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']) {
  realDateMethods[method] = Date.prototype[method];
  Date.prototype[method] = function (...args) {
    dateFormatsBuilt++;
    return realDateMethods[method].apply(this, args);
  };
}
const fmt = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

// -----------------------------------------------------------------------------
console.log('[1/3] Number and date formatting');

test('a full grid of prices reuses one formatter instead of building one per price', () => {
  fmt.setLocale('en-GB');
  fmt.setCurrency('XAF');
  const before = numberFormatsBuilt;
  for (let i = 0; i < 3000; i++) fmt.formatMoney(1000 + i);
  assert.ok(numberFormatsBuilt - before <= 1, `built ${numberFormatsBuilt - before} formatters for 3000 prices`);
});

test('a list of timestamps reuses one date formatter', () => {
  const before = dateFormatsBuilt;
  for (let i = 0; i < 500; i++) fmt.formatDateTime(new Date(Date.UTC(2026, 5, 1, 8, i)).toISOString());
  assert.ok(dateFormatsBuilt - before <= 1, `built ${dateFormatsBuilt - before} date formatters for 500 rows`);
});

// French groups thousands with U+202F, which the display font cannot draw
// ("416 180" showed as "416180"); format.ts swaps it for a no-break space.
const grouped = (text) => text.replace(/\u202F/g, '\u00A0');

test('formatted strings are what a fresh Intl formatter produces, in every locale and currency', () => {
  const amounts = [0, 1, 999.5, 1000, 12345.678, 999999, 2500000.55, -15000, '1500', 'abc'];
  for (const locale of ['en-GB', 'fr-CM']) {
    for (const currency of ['XAF', 'EUR']) {
      fmt.setLocale(locale);
      fmt.setCurrency(currency);
      const digits = currency === 'XAF' ? 0 : 2;
      const plain = new RealNumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
      for (const amount of amounts) {
        const value = Number(amount) || 0;
        const expected = grouped(`${plain.format(digits === 0 ? Math.round(value) : value)} ${currency}`);
        assert.strictEqual(fmt.formatMoney(amount), expected, `${locale} ${currency} ${amount}`);
        assert.strictEqual(fmt.formatAmount(amount), grouped(plain.format(value)), `amount ${locale} ${currency} ${amount}`);
        assert.ok(!/\u202F/.test(fmt.formatMoney(amount)), `no narrow no-break space in ${locale} ${amount}`);
      }
      assert.strictEqual(
        fmt.formatMoney(2500000, { compact: true }),
        grouped(`${new RealNumberFormat(locale, { maximumFractionDigits: 1 }).format(2.5)}M ${currency}`)
      );
      assert.strictEqual(
        fmt.formatMoney(45600, { compact: true }),
        `${new RealNumberFormat(locale, { maximumFractionDigits: 0 }).format(46)}k ${currency}`
      );
    }
  }
});

test('switching language switches the cached formatters too', () => {
  fmt.setCurrency('XAF');
  fmt.setLocale('en-GB');
  const english = fmt.formatMoney(1234567);
  fmt.setLocale('fr-CM');
  const french = fmt.formatMoney(1234567);
  assert.notStrictEqual(english, french);
  assert.strictEqual(french, grouped(`${new RealNumberFormat('fr-CM', { maximumFractionDigits: 0 }).format(1234567)} XAF`));
  const iso = '2026-06-01T08:05:00Z';
  assert.strictEqual(
    fmt.formatDate(iso),
    new Date(iso).toLocaleDateString('fr-CM', { day: '2-digit', month: 'short', year: 'numeric' })
  );
});

test('a calendar day such as a due date shows as that day wherever the reader is', () => {
  const previousTz = process.env.TZ;
  try {
    // A page never changes zone while open, so formatters are cached per
    // locale; a different English locale per zone gets each zone a fresh one.
    for (const [zone, locale] of [
      ['America/New_York', 'en-IE'],
      ['Africa/Douala', 'en-NZ'],
      ['Pacific/Kiritimati', 'en-ZA'],
    ]) {
      process.env.TZ = zone;
      fmt.setLocale(locale);
      assert.match(fmt.formatDate('2027-03-15'), /^15 Mar/, `${zone}: ${fmt.formatDate('2027-03-15')}`);
    }
  } finally {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
});

test('an unparseable timestamp renders a dash instead of throwing', () => {
  for (const bad of ['', 'garbage', 'not-a-date']) {
    assert.strictEqual(fmt.formatDateTime(bad), '—');
    assert.strictEqual(fmt.formatDate(bad), '—');
    assert.strictEqual(fmt.formatTime(bad), '—');
    assert.strictEqual(fmt.formatFullDateTime(bad), '—');
  }
  assert.strictEqual(fmt.formatBucket('bad', 'day'), '—');
});

Intl.NumberFormat = RealNumberFormat;
Intl.DateTimeFormat = RealDateTimeFormat;
Object.assign(Date.prototype, realDateMethods);

// -----------------------------------------------------------------------------
console.log('\n[2/4] Large lists are drawn a page at a time');

const pos = readSrc('pages/pos/POS.tsx');
const products = readSrc('pages/admin/Products.tsx');
const sellerSettings = readSrc('pages/pos/SellerSettings.tsx');

test('the POS grid renders one page of tiles, not the whole filtered catalogue', () => {
  assert.match(pos, /useIncrementalList\(filtered, GRID_PAGE_SIZE/);
  assert.match(pos, /grid\.visible\.map\(/);
  assert.doesNotMatch(pos, /\(filtered \|\| \[\]\)\.map\(/);
});

test('the admin product list pages both its phone cards and its desktop table', () => {
  assert.match(products, /useIncrementalList\(\s*filtered,/);
  assert.strictEqual((products.match(/rows\.visible\.map\(/g) || []).length, 2);
  assert.doesNotMatch(products, /\{filtered\.map\(/);
});

test('the seller photo list does not mount an uploader for every product at once', () => {
  assert.match(sellerSettings, /useIncrementalList\(productsWithoutImage/);
  assert.doesNotMatch(sellerSettings, /productsWithoutImage\.map\(/);
});

// -----------------------------------------------------------------------------
console.log('\n[3/4] POS search stays correct while the grid catches up');

test('Enter decides on the query as typed, not on the deferred grid', () => {
  const handler = pos.slice(pos.indexOf('function handleSearchKeyDown'), pos.indexOf('const handleScan'));
  assert.match(handler, /matchingProducts\(q, 2\)/);
  assert.doesNotMatch(handler, /filtered\.length/);
});

test('several matches are reported as several matches, not as "no product matches"', () => {
  assert.match(pos, /textMatches\.length === 0 \? 'pos\.noProductMatches' : 'pos\.severalProductsMatch'/);
  for (const locale of ['en', 'fr']) {
    assert.match(readSrc(`lib/locales/${locale}.ts`), /'pos\.severalProductsMatch':/);
  }
});

test('tiles are memoised and receive a stable add handler', () => {
  assert.match(readSrc('pages/pos/ProductTile.tsx'), /export const ProductTile = memo\(/);
  assert.match(pos, /const addToCart = useCallback\(/);
});

// -----------------------------------------------------------------------------
console.log('\n[4/4] A signed-in device does not flood the server');
//
// Measured in a browser, 10 s after a cashier signed in: 1,403 heartbeats,
// 1,138 GET /auth/me, 266 full catalog syncs and ~800 other calls, about 360
// requests a second from one device, until the rate limiter answered 429 to
// everything. The session check re-ran whenever its callbacks changed, each
// check stored a fresh profile, and the fresh profile re-created the callbacks.
// After the fix the same 10 s make 7 requests.

const auth = readSrc('lib/auth.tsx');
const app = readSrc('App.tsx');

function effectContaining(source, marker) {
  const at = source.indexOf(marker);
  assert.ok(at > 0, `cannot find ${marker}`);
  const start = source.lastIndexOf('useEffect(', at);
  // The effect ends at the first dependency list that closes it.
  const end = source.indexOf('}, [', at);
  return { body: source.slice(start, end), deps: source.slice(end + 3, source.indexOf(']', end + 3) + 1) };
}

test('the session check registers once and reads the current callbacks from a ref', () => {
  const { body, deps } = effectContaining(auth, 'const checkActiveSession = () => {');
  assert.strictEqual(deps, '[]', `session check effect must not depend on callbacks (deps ${deps})`);
  assert.match(body, /sessionChecks\.current/);
});

test('an unchanged profile from /auth/me keeps its object identity', () => {
  assert.match(auth, /setStore\(\(prev\) => \(prev && JSON\.stringify\(prev\) === serialized \? prev : nextStore\)\)/);
  assert.match(auth, /setUser\(\(prev\) => \(prev && JSON\.stringify\(prev\) === serialized \? prev : nextUser\)\)/);
  const refresh = auth.slice(auth.indexOf('const refreshStore = useCallback'), auth.indexOf('const sessionChecks'));
  assert.doesNotMatch(refresh, /setUser\(res\.user\)/);
});

test('sync, heartbeat and remote control follow who is signed in, not each new profile object', () => {
  const effects = app.slice(app.indexOf('function SessionEffects()'), app.indexOf('function MaintenanceGate'));
  assert.doesNotMatch(effects, /\}, \[user, store\]\)/);
  assert.doesNotMatch(effects, /\}, \[user\]\)/);
  assert.match(effectContaining(effects, 'startAutoSync();').deps, /^\[userId\]$/);
});

console.log(`\n${passed} checks passed.`);
