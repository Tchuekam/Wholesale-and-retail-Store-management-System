/**
 * End-to-end check of the live change feed that keeps the web app and the
 * Android app in step.
 *
 *   MAGIDA_ADMIN_EMAIL=owner@shop.cm MAGIDA_ADMIN_PASSWORD=... node test-live-sync.mjs [baseUrl]
 *
 * Opens two streams on /api/live/events as two devices ("web" and "android"),
 * makes changes as one of them and checks the other hears about each within a
 * second, that reads and failed writes stay silent, that the stream is not
 * compressed (compression would hold events back), and that it needs a token.
 *
 * It creates one product and one sale, named so cleanup-test-sync.sql removes them.
 */

const BASE = (process.argv[2] || 'http://127.0.0.1:4000').replace(/\/$/, '');
const ADMIN = { email: process.env.MAGIDA_ADMIN_EMAIL, password: process.env.MAGIDA_ADMIN_PASSWORD };
if (!ADMIN.email || !ADMIN.password) {
  console.error('Set MAGIDA_ADMIN_EMAIL and MAGIDA_ADMIN_PASSWORD to an administrator account on the hub under test.');
  process.exit(2);
}

let pass = 0;
let fail = 0;
function check(label, ok, detail = '') {
  if (ok) {
    pass++;
    console.log(`  PASS  ${label}`);
  } else {
    fail++;
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

async function api(path, { method = 'GET', token, body, installId } = {}) {
  const res = await fetch(`${BASE}/api${path}`, {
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

/** Opens a stream and collects parsed events until close(). */
async function openStream(token, installId) {
  const controller = new AbortController();
  const res = await fetch(`${BASE}/api/live/events`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'text/event-stream',
      'Accept-Encoding': 'gzip, br',
      'x-install-id': installId,
    },
    signal: controller.signal,
  });
  const events = [];
  const waiters = [];
  const stream = {
    res,
    events,
    close: () => controller.abort(),
    /** Resolves with the first event (after `fromIndex`) matching `pred`, or null after `ms`. */
    waitFor(pred, ms = 1500, fromIndex = 0) {
      const found = events.slice(fromIndex).find(pred);
      if (found) return Promise.resolve(found);
      return new Promise((resolve) => {
        const w = { pred, resolve, fromIndex };
        waiters.push(w);
        setTimeout(() => {
          const i = waiters.indexOf(w);
          if (i >= 0) waiters.splice(i, 1);
          resolve(null);
        }, ms);
      });
    },
  };
  if (!res.ok || !res.body) return stream;
  (async () => {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          let event = 'message';
          const data = [];
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('data:')) data.push(line.slice(5).trim());
          }
          if (!data.length) continue;
          const parsed = { event, data: JSON.parse(data.join('\n')), index: events.length };
          events.push(parsed);
          for (const w of [...waiters]) {
            if (parsed.index >= w.fromIndex && w.pred(parsed)) {
              waiters.splice(waiters.indexOf(w), 1);
              w.resolve(parsed);
            }
          }
        }
      }
    } catch {}
  })();
  return stream;
}

console.log(`\nTesting ${BASE}\n`);

const login = await api('/auth/login', { method: 'POST', body: ADMIN });
check('admin can sign in', login.status === 200 && login.body?.token, `status ${login.status}`);
if (!login.body?.token) process.exit(1);
const token = login.body.token;

const WEB = `livetest-web-${Date.now()}`;
const ANDROID = `livetest-android-${Date.now()}`;

const unauth = await fetch(`${BASE}/api/live/events`);
check('the feed refuses a request without a token', unauth.status === 401, `status ${unauth.status}`);

const web = await openStream(token, WEB);
const android = await openStream(token, ANDROID);
check('the feed opens as an event stream', android.res.status === 200 && /text\/event-stream/.test(android.res.headers.get('content-type') || ''));
check('the feed is not compressed', !android.res.headers.get('content-encoding'), android.res.headers.get('content-encoding') || '');
check('the feed tells proxies not to buffer', android.res.headers.get('x-accel-buffering') === 'no');
check('each device gets a ready event', Boolean(await android.waitFor((e) => e.event === 'ready')) && Boolean(await web.waitFor((e) => e.event === 'ready')));

// A read must not wake anyone.
let mark = android.events.length;
await api('/products', { token, installId: WEB });
check('a read publishes nothing', (await android.waitFor((e) => e.event === 'change', 700, mark)) === null);

// A rejected write must not wake anyone.
mark = android.events.length;
const bad = await api('/products', { method: 'POST', token, installId: WEB, body: {} });
check('a rejected write returns an error', bad.status >= 400, `status ${bad.status}`);
check('a rejected write publishes nothing', (await android.waitFor((e) => e.event === 'change', 700, mark)) === null);

// A product created on the web reaches the phone.
mark = android.events.length;
const started = Date.now();
const created = await api('/products', {
  method: 'POST',
  token,
  installId: WEB,
  body: { name: `SyncTest Rice Live ${Date.now()}`, price: 500, stock_quantity: 10, barcode: `LIVE${Date.now()}` },
});
check('the web creates a product', created.status === 201 || created.status === 200, `status ${created.status} ${JSON.stringify(created.body)}`);
const productEvent = await android.waitFor((e) => e.event === 'change' && e.data.topics.includes('catalog'), 1500, mark);
check('the phone hears the catalog change within a second', productEvent && Date.now() - started < 1000, productEvent ? `${Date.now() - started} ms` : 'no event');
check('the change names the web as its origin', productEvent?.data?.origin === WEB, productEvent?.data?.origin);
check('the web hears its own change too (other tabs)', Boolean(await web.waitFor((e) => e.event === 'change' && e.data.topics.includes('catalog'), 1500, 0)));

// A sale rung up on the phone reaches the web.
const productId = created.body?.id ?? created.body?.product?.id;
if (productId) {
  const webMark = web.events.length;
  const androidMark = android.events.length;
  const localId = `livetest-${Date.now()}`;
  const sale = await api('/sync/sales', {
    method: 'POST',
    token,
    installId: ANDROID,
    body: {
      sales: [
        {
          local_id: localId,
          receipt_number: `TEST-LIVE-${Date.now()}`,
          subtotal: 500,
          discount: 0,
          total: 500,
          payment_method: 'cash',
          amount_paid: 500,
          created_at: new Date().toISOString(),
          items: [{ product_id: productId, product_name: 'SyncTest Rice Live', quantity: 1, unit_price: 500, line_total: 500 }],
        },
      ],
    },
  });
  check('the phone pushes a sale', sale.status === 200 && sale.body?.results?.[0]?.status === 'synced', JSON.stringify(sale.body));
  const saleEvent = await web.waitFor((e) => e.event === 'change' && e.data.topics.includes('sales'), 1500, webMark);
  check('the web hears the sale', Boolean(saleEvent));
  check('the sale event also flags stock (catalog)', saleEvent?.data?.topics?.includes('catalog'));
  check('the sale event names the phone as its origin', saleEvent?.data?.origin === ANDROID, saleEvent?.data?.origin);
  // The phone's own echo arrives too; let it land before the next silence check.
  await android.waitFor((e) => e.event === 'change' && e.data.topics.includes('sales'), 1500, androidMark);
} else {
  check('product id returned', false, JSON.stringify(created.body));
}

// Sign-in is not a data change.
mark = android.events.length;
await api('/auth/login', { method: 'POST', body: ADMIN, installId: WEB });
{ const ev = await android.waitFor((e) => e.event === 'change', 700, mark); check('signing in publishes nothing', ev === null, JSON.stringify(ev)); }

web.close();
android.close();

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
