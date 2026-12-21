/**
 * End-to-end check of the admin -> seller -> admin round trip.
 *
 *   MAGIDA_ADMIN_EMAIL=owner@shop.cm MAGIDA_ADMIN_PASSWORD=... node test-sync.mjs [baseUrl]
 *
 * Exercises the path a real shop depends on: an admin changes something, the
 * seller's device picks it up on its next catalog pull, the seller sells, and the
 * sale comes back to the admin exactly once.
 *
 * It creates a product, a category, a seller and one sale, named so that
 * cleanup-test-sync.sql can find and remove them. Sales are never deleted
 * through the API, so on a real shop database the test sale counts in that
 * day's reports until the SQL file has been run.
 */

const BASE = (process.argv[2] || 'http://127.0.0.1:4000').replace(/\/$/, '');
const ADMIN = { email: process.env.MAGIDA_ADMIN_EMAIL, password: process.env.MAGIDA_ADMIN_PASSWORD };
if (!ADMIN.email || !ADMIN.password) {
  console.error('Set MAGIDA_ADMIN_EMAIL and MAGIDA_ADMIN_PASSWORD to an administrator account on the hub under test.');
  process.exit(2);
}

let pass = 0;
let fail = 0;
const failures = [];

function check(label, ok, detail = '') {
  if (ok) {
    pass++;
    console.log(`  PASS  ${label}`);
  } else {
    fail++;
    failures.push(label);
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

async function api(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* empty body */
  }
  return { status: res.status, body: json };
}

const stamp = Date.now();
const sellerEmail = `synctest+${stamp}@store.com`;
const created = { productId: null, categoryId: null, sellerId: null, saleLocalId: null };

console.log(`\nTesting ${BASE}\n`);

// ---------------------------------------------------------------- admin setup
console.log('Admin sets the shop up');
const adminLogin = await api('/auth/login', { method: 'POST', body: ADMIN });
check('admin can sign in', adminLogin.status === 200 && !!adminLogin.body?.token, `HTTP ${adminLogin.status}`);
if (!adminLogin.body?.token) {
  console.log('\nCannot continue without an admin token.\n');
  process.exit(1);
}
const adminToken = adminLogin.body.token;

const cat = await api('/products/categories', {
  method: 'POST',
  token: adminToken,
  body: { name: `SyncTest ${stamp}` },
});
check('admin creates a category', cat.status === 201 || cat.status === 200, `HTTP ${cat.status}`);
created.categoryId = cat.body?.id;

const prod = await api('/products', {
  method: 'POST',
  token: adminToken,
  body: {
    name: `SyncTest Rice ${stamp}`,
    category_id: created.categoryId,
    price: 500,
    min_price: 400,
    cost: 300,
    stock_quantity: 100,
    unit: 'kg',
    low_stock_threshold: 5,
  },
});
check('admin creates a product', prod.status === 201 || prod.status === 200, `HTTP ${prod.status}`);
created.productId = prod.body?.id;

const seller = await api('/auth/sellers', {
  method: 'POST',
  token: adminToken,
  body: { name: 'Sync Test Seller', email: sellerEmail, password: 'seller123', role: 'seller', max_discount_percent: 10 },
});
check('admin creates a seller', seller.status === 201, `HTTP ${seller.status} ${JSON.stringify(seller.body)}`);
created.sellerId = seller.body?.id;

// -------------------------------------------------------- admin reaches seller
console.log('\nAdmin changes reach the seller');
const sellerLogin = await api('/auth/login', {
  method: 'POST',
  body: { email: sellerEmail, password: 'seller123' },
});
check('seller can sign in', sellerLogin.status === 200 && !!sellerLogin.body?.token, `HTTP ${sellerLogin.status}`);
const sellerToken = sellerLogin.body?.token;
check('seller signs in as role seller', sellerLogin.body?.user?.role === 'seller', sellerLogin.body?.user?.role);

let catalog = await api('/sync/catalog', { token: sellerToken });
check('seller can pull the catalog', catalog.status === 200, `HTTP ${catalog.status}`);

const seenProduct = catalog.body?.products?.find((p) => p.id === created.productId);
check("the admin's new product is on the seller's device", !!seenProduct);
check('  with the right price', Number(seenProduct?.price) === 500, String(seenProduct?.price));
check('  with the price floor', Number(seenProduct?.min_price) === 400, String(seenProduct?.min_price));
check('  with stock', Number(seenProduct?.stock_quantity) === 100, String(seenProduct?.stock_quantity));
check(
  '  with its category name',
  seenProduct?.category_name === `SyncTest ${stamp}`,
  String(seenProduct?.category_name)
);
check(
  "the seller's discount limit reaches the till",
  Number(catalog.body?.permissions?.max_discount_percent) === 10,
  String(catalog.body?.permissions?.max_discount_percent)
);

// The regression that broke Mobile Money: catalog must carry every store column
// the login response does, because the client caches this over that profile.
const loginStoreKeys = Object.keys(sellerLogin.body?.store || {}).sort();
const catalogStoreKeys = Object.keys(catalog.body?.store || {}).sort();
const missing = loginStoreKeys.filter((k) => !catalogStoreKeys.includes(k));
check(
  'catalog store profile is not thinner than the login one',
  missing.length === 0,
  missing.length ? `missing: ${missing.join(', ')}` : ''
);

// A price change made by the admin must land on the till at the next pull.
await api(`/products/${created.productId}`, {
  method: 'PUT',
  token: adminToken,
  body: { name: `SyncTest Rice ${stamp}`, price: 650, min_price: 400, cost: 300 },
});
catalog = await api('/sync/catalog', { token: sellerToken });
check(
  "an admin's price change reaches the seller",
  Number(catalog.body?.products?.find((p) => p.id === created.productId)?.price) === 650,
  String(catalog.body?.products?.find((p) => p.id === created.productId)?.price)
);

// So must a change to what the seller is allowed to discount.
await api(`/auth/sellers/${created.sellerId}`, {
  method: 'PATCH',
  token: adminToken,
  body: { max_discount_percent: 25 },
});
catalog = await api('/sync/catalog', { token: sellerToken });
check(
  "an admin's discount-limit change reaches the seller",
  Number(catalog.body?.permissions?.max_discount_percent) === 25,
  String(catalog.body?.permissions?.max_discount_percent)
);

// ------------------------------------------------------- seller reaches admin
console.log('\nThe seller sells, and it reaches the admin');
created.saleLocalId = crypto.randomUUID();
const salePayload = {
  sales: [
    {
      local_id: created.saleLocalId,
      receipt_number: `TEST-${stamp}`,
      device_id: 'sync-test-device',
      seller_id: created.sellerId,
      subtotal: 1300,
      discount: 100,
      total: 1200,
      payment_method: 'momo',
      amount_paid: 1200,
      created_at: new Date().toISOString(),
      customer_name: '  Test   Customer  ',
      customer_phone: '699000000',
      items: [
        {
          product_id: created.productId,
          product_name: `SyncTest Rice ${stamp}`,
          category_name: `SyncTest ${stamp}`,
          quantity: 2,
          unit_price: 650,
          cost_price: 300,
          subtotal: 1300,
        },
      ],
    },
  ],
};

const push1 = await api('/sync/sales', { method: 'POST', token: sellerToken, body: salePayload });
check('the sale syncs', push1.body?.results?.[0]?.status === 'synced', JSON.stringify(push1.body?.results?.[0]));
const serverId = push1.body?.results?.[0]?.server_id;

const afterOne = await api('/sync/catalog', { token: sellerToken });
check(
  'stock drops by exactly the quantity sold',
  Number(afterOne.body?.products?.find((p) => p.id === created.productId)?.stock_quantity) === 98,
  String(afterOne.body?.products?.find((p) => p.id === created.productId)?.stock_quantity)
);

// The heart of it: a retry after a dropped connection must not sell the rice twice.
const push2 = await api('/sync/sales', { method: 'POST', token: sellerToken, body: salePayload });
check(
  'resending the same sale is recognised, not duplicated',
  push2.body?.results?.[0]?.status === 'already_synced',
  JSON.stringify(push2.body?.results?.[0])
);
check('  and returns the same server id', push2.body?.results?.[0]?.server_id === serverId);

const afterTwo = await api('/sync/catalog', { token: sellerToken });
check(
  '  and does not decrement stock a second time',
  Number(afterTwo.body?.products?.find((p) => p.id === created.productId)?.stock_quantity) === 98,
  String(afterTwo.body?.products?.find((p) => p.id === created.productId)?.stock_quantity)
);

// Three pushes at once, as a flaky connection would produce.
const racers = await Promise.all([
  api('/sync/sales', { method: 'POST', token: sellerToken, body: salePayload }),
  api('/sync/sales', { method: 'POST', token: sellerToken, body: salePayload }),
  api('/sync/sales', { method: 'POST', token: sellerToken, body: salePayload }),
]);
check(
  'three simultaneous retries all resolve to already_synced',
  racers.every((r) => r.body?.results?.[0]?.status === 'already_synced'),
  racers.map((r) => r.body?.results?.[0]?.status).join(', ')
);

const afterRace = await api('/sync/catalog', { token: sellerToken });
check(
  '  and stock is still 98',
  Number(afterRace.body?.products?.find((p) => p.id === created.productId)?.stock_quantity) === 98,
  String(afterRace.body?.products?.find((p) => p.id === created.productId)?.stock_quantity)
);

// The admin's view
const list = await api('/reports/sales/list?limit=50', { token: adminToken });
const adminSale = (list.body?.sales || list.body || []).find?.((s) => s.receipt_number === `TEST-${stamp}`);
check("the admin sees the seller's sale", !!adminSale, `HTTP ${list.status}`);
// The list endpoint joins users and returns seller_name rather than seller_id,
// so this asserts the join landed on the right person — which is the thing that
// actually matters when a shared device syncs a previous shift's queue.
check(
  '  attributed to the seller who made it',
  adminSale?.seller_name === 'Sync Test Seller',
  String(adminSale?.seller_name)
);
check('  with the customer name whitespace-collapsed', adminSale?.customer_name === 'Test Customer', String(adminSale?.customer_name));

const movements = await api(`/inventory/movements?limit=50`, { token: adminToken });
const rows = movements.body?.movements || movements.body || [];
const saleMove = rows.find?.((m) => Number(m.product_id) === Number(created.productId) && m.type === 'sale');
check('the sale wrote a stock movement', !!saleMove, `HTTP ${movements.status}`);
check('  recording -2', Number(saleMove?.quantity) === -2, String(saleMove?.quantity));
check('  with balance_after 98', Number(saleMove?.balance_after) === 98, String(saleMove?.balance_after));

// ------------------------------------------------- admin control over a seller
console.log('\nThe admin can cut a seller off');
await api(`/auth/sellers/${created.sellerId}`, { method: 'PATCH', token: adminToken, body: { active: false } });
const afterDisable = await api('/sync/catalog', { token: sellerToken });
check(
  'a deactivated seller is rejected on their next sync, not just at next login',
  afterDisable.status === 401,
  `HTTP ${afterDisable.status}`
);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) {
  console.log('\nFailures:');
  failures.forEach((f) => console.log(`  - ${f}`));
}
console.log(
  `\nTest rows left behind (remove with cleanup-test-sync.sql): product ${created.productId}, ` +
    `category ${created.categoryId}, seller ${created.sellerId}, sale ${created.saleLocalId}\n`
);
process.exit(fail ? 1 : 0);
