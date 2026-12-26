/**
 * Real-browser layout suite: every screen at phone, tablet and desktop sizes.
 *
 *   cd frontend && npm run build      # the server serves frontend/dist
 *   DATABASE_URL=postgresql://... node test-e2e-responsive.mjs
 *
 * Options (environment):
 *   RESPONSIVE_SHOTS=/some/dir   save a screenshot of every screen and size
 *   RESPONSIVE_ONLY=pos,products only these screens (ids below)
 *   RESPONSIVE_SIZES=phone-320   only these sizes
 *   RESPONSIVE_SMALL_TARGETS=1   list every tap target that is too small
 *
 * The app's stylesheet clips anything wider than the screen (html, body
 * { overflow-x: clip }), so a layout that does not fit never shows up as a
 * sideways scroll: what is past the edge is simply gone. So this suite does
 * not look at scroll widths alone. On every screen it measures each piece of
 * visible text and every control, and fails when one is cut off by the edge
 * of the screen or by a container that clips it, or when a control in a
 * dialog sits below the bottom of the screen with no way to scroll to it.
 * Text shortened on purpose (an ellipsis or a line clamp) is not a failure.
 * On touch screens every button and link must also be at least 24 x 24 px
 * (the WCAG 2.2 minimum), so a thumb can hit it.
 *
 * It uses a realistic store: long product, customer and staff names, prices in
 * the millions of francs, a full till, open dues, purchase orders and an agent
 * conversation with lists and tables.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startAgentHub } from './backend/test-support/agentHarness.mjs';

const ROOT = path.dirname(new URL(import.meta.url).pathname);
if (!process.env.DATABASE_URL) {
  console.log('SKIP: DATABASE_URL is not set; this suite needs a PostgreSQL server.');
  process.exit(0);
}
if (!fs.existsSync(path.join(ROOT, 'frontend', 'dist', 'index.html'))) {
  console.error('frontend/dist is missing: run "npm run build" in frontend first.');
  process.exit(2);
}
const requireFrontend = createRequire(path.join(ROOT, 'frontend', 'package.json'));
let chromium;
try {
  ({ chromium } = requireFrontend('playwright'));
} catch {
  ({ chromium } = await import('playwright'));
}

const SHOTS = process.env.RESPONSIVE_SHOTS || '';
const ONLY = new Set(String(process.env.RESPONSIVE_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean));
const ONLY_SIZES = new Set(String(process.env.RESPONSIVE_SIZES || '').split(',').map((s) => s.trim()).filter(Boolean));
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

// Small Android phones are still common in the shops this is for, so 320 px
// is a real size, not a stress test.
const SIZES = [
  { id: 'phone-320', width: 320, height: 640, touch: true },
  { id: 'phone-360', width: 360, height: 740, touch: true },
  { id: 'phone-412', width: 412, height: 915, touch: true },
  { id: 'tablet-768', width: 768, height: 1024, touch: true },
  { id: 'tablet-1024', width: 1024, height: 768, touch: true },
  { id: 'laptop-1280', width: 1280, height: 800, touch: false },
  { id: 'desktop-1920', width: 1920, height: 1080, touch: false },
].filter((s) => ONLY_SIZES.size === 0 || ONLY_SIZES.has(s.id));

let passed = 0;
let failed = 0;
const failures = [];
function check(label, ok, detail = '') {
  if (ok) {
    passed++;
  } else {
    failed++;
    failures.push(`${label}${detail ? `\n${detail}` : ''}`);
    console.log(`  \u2717 ${label}${detail ? `\n${detail}` : ''}`);
  }
}

// ---------------------------------------------------------------------------
// The measurement, run inside the page.
// ---------------------------------------------------------------------------
function measureLayout() {
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  const out = { vw, vh, overflowPx: Math.max(0, document.documentElement.scrollWidth - vw), cut: [], controls: [], unreachable: [], small: [], truncated: 0 };
  const styles = new Map();
  const cs = (el) => {
    let s = styles.get(el);
    if (!s) {
      s = getComputedStyle(el);
      styles.set(el, s);
    }
    return s;
  };
  const shown = new Map();
  const isShown = (el) => {
    if (!el || el === document.body || el === document.documentElement) return true;
    if (shown.has(el)) return shown.get(el);
    const s = cs(el);
    let ok = s.display !== 'none' && s.visibility !== 'hidden' && s.visibility !== 'collapse' && Number(s.opacity) > 0.02 && s.contentVisibility !== 'hidden';
    if (ok && el.getAttribute('aria-hidden') === 'true' && el.closest('[inert]')) ok = false;
    if (ok) ok = isShown(el.parentElement);
    shown.set(el, ok);
    return ok;
  };
  const srOnly = (el) => {
    const s = cs(el);
    const r = el.getBoundingClientRect();
    return (r.width <= 2 && r.height <= 2) || s.clip === 'rect(0px, 0px, 0px, 0px)' || /inset\(50%\)/.test(s.clipPath);
  };
  const describe = (el) => {
    const r = el.getBoundingClientRect();
    const cls = String(el.getAttribute('class') || '').split(/\s+/).filter(Boolean).slice(0, 5).join('.');
    const text = String(el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.value || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 48);
    return `<${el.tagName.toLowerCase()}${cls ? ` .${cls}` : ''}> "${text}" at x=${Math.round(r.left)}..${Math.round(r.right)} y=${Math.round(r.top)} (${Math.round(r.width)}x${Math.round(r.height)})`;
  };
  // What a user can see of a box: the screen, cut down by every ancestor
  // that clips. Stops at the first ancestor that scrolls (whatever is in a
  // scroller can be scrolled to; the scroller itself is measured on its own)
  // and notes whether the box sits in a fixed layer (a dialog, a sheet).
  const clipInfo = (el, includeSelf) => {
    let box = { left: 0, right: vw, top: -Infinity, bottom: Infinity };
    let scroller = null;
    let ellipsis = false;
    let fixed = false;
    let scrollsY = false;
    for (let a = el; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      const s = cs(a);
      if (a !== el || includeSelf) {
        const ox = s.overflowX;
        const oy = s.overflowY;
        if ((oy === 'auto' || oy === 'scroll') && a.scrollHeight > a.clientHeight + 1) scrollsY = true;
        if (ox === 'auto' || ox === 'scroll') {
          scroller = a;
          break;
        }
        if (ox === 'hidden' || ox === 'clip') {
          if (s.textOverflow === 'ellipsis' || (s.webkitLineClamp && s.webkitLineClamp !== 'none')) ellipsis = true;
          const r = a.getBoundingClientRect();
          box = { left: Math.max(box.left, r.left), right: Math.min(box.right, r.right), top: box.top, bottom: box.bottom };
          if (oy === 'hidden' || oy === 'clip') box = { ...box, top: Math.max(box.top, r.top), bottom: Math.min(box.bottom, r.bottom) };
        }
      }
      if (s.position === 'fixed') {
        fixed = true;
        break;
      }
    }
    return { box, scroller, ellipsis, fixed, scrollsY };
  };

  // 1. Text: every visible line of every text node.
  const range = document.createRange();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.nodeValue && n.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
  });
  const reported = new Set();
  const scrollers = new Set();
  // A text node that is only an amount or a count, e.g. "3,450,000 XAF" or "117".
  const PURE_NUMBER = /^\s*[-+]?\s*(?:XAF|FCFA)?\s*\d[\d\s.,\u00a0\u202f]*(?:\s*(?:XAF|FCFA|%))?\s*$/i;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const parent = n.parentElement;
    if (!parent || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|OPTION)$/.test(parent.tagName)) continue;
    if (!isShown(parent) || srOnly(parent)) continue;
    range.selectNodeContents(n);
    const { box, scroller, ellipsis } = clipInfo(parent, true);
    // Text in a scroller can be scrolled to; the scroller itself is measured below.
    if (scroller) {
      scrollers.add(scroller);
      continue;
    }
    for (const r of range.getClientRects()) {
      if (r.width < 1 || r.height < 1) continue;
      const cutX = r.left < box.left - 1 || r.right > box.right + 1;
      const cutY = r.top < box.top - 1 || r.bottom > box.bottom + 1;
      if (!cutX && !cutY) continue;
      // Entirely outside a clipping box that the user cannot scroll: a
      // carousel's other slides or a collapsed panel, not a cut-off line.
      const gone = r.right <= box.left || r.left >= box.right || r.bottom <= box.top || r.top >= box.bottom;
      if (ellipsis) {
        out.truncated++;
        // Shortening a name is fine; shortening an amount or a count is not:
        // "3,450,00…" reads as a different number.
        if (PURE_NUMBER.test(n.nodeValue) && !reported.has(parent)) {
          reported.add(parent);
          out.cut.push(`number cut short: ${describe(parent)}`);
        }
        break;
      }
      if (gone && box.right < vw) continue;
      const owner = parent.closest('button, a, label, td, th, li, p, h1, h2, h3, h4, span, div') || parent;
      if (!reported.has(owner)) {
        reported.add(owner);
        out.cut.push(`${cutX ? 'cut at the side' : 'cut at the top/bottom'}: ${describe(owner)}`);
      }
      break;
    }
  }

  // 2. Controls, scrollers and images.
  const CONTROLS = 'button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=switch], [role=checkbox], [role=menuitem], [role=option]';
  const items = new Set([...document.querySelectorAll(`${CONTROLS}, img, svg, canvas, video, table`), ...scrollers]);
  const touch = matchMedia('(pointer: coarse)').matches;
  for (const el of items) {
    if (!isShown(el) || srOnly(el)) continue;
    if (el.tagName.toLowerCase() === 'svg' && el.closest(CONTROLS)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const { box, fixed, scrollsY, scroller } = clipInfo(el, false);
    if (!scroller) {
      const visibleW = Math.min(r.right, box.right) - Math.max(r.left, box.left);
      if (visibleW < r.width - 2 && !(visibleW <= 0 && box.right < vw)) {
        out.controls.push(`${visibleW <= 0 ? 'off screen' : `only ${Math.max(0, Math.round(visibleW))} of ${Math.round(r.width)} px visible`}: ${describe(el)}`);
        continue;
      }
    }
    if (el.matches(CONTROLS) && fixed && !scrollsY && (r.bottom > vh + 1 || r.top < -1)) {
      out.unreachable.push(`below the screen in a dialog that does not scroll: ${describe(el)}`);
      continue;
    }
    if (touch && el.matches(CONTROLS) && !el.matches('input[type=checkbox], input[type=radio]') && cs(el).display !== 'inline' && (r.width < 24 || r.height < 24)) {
      out.small.push(describe(el));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// The store.
// ---------------------------------------------------------------------------
const STORE_NAME = 'Quincaillerie & Alimentation Générale du Marché Central';
const OWNER = { name: 'Marie-Claire Ngo Bassong Epse Mbarga', email: 'owner@layout.test', password: 'layout-secret-123' };
const SELLER = { name: 'Jean-Baptiste Essomba Tsimi', email: 'seller@layout.test', password: 'seller-secret-123', pin: '4826' };

const PRODUCTS = [
  ['Huile de palme raffinée Mayor bidon jaune 5 litres', 6500, 3, 'Épicerie'],
  ['Riz Parfumé 25kg', 20000, 40, 'Épicerie'],
  ['Ciment Dangote 42.5R sac de 50kg', 5200, 120, 'Construction'],
  ['Groupe électrogène Honda 7.5 kVA démarrage électrique', 1250000, 2, 'Énergie'],
  ['Tôle ondulée galvanisée 3m x 0.9m épaisseur 0.35mm', 7800, 260, 'Construction'],
  ['Savon Azur multi-usages 400g', 350, 900, 'Hygiène'],
  ['Lait en poudre Nido 2.5kg', 18500, 12, 'Épicerie'],
  ['Eau minérale Supermont 1.5L (pack de 12)', 3600, 75, 'Boissons'],
  ['Sucre en morceaux Sosucam 1kg', 1100, 4, 'Épicerie'],
  ['Pagne wax hollandais 6 yards motif Ndop', 32000, 15, 'Textile'],
  ['Téléphone Itel A70 128Go double SIM', 68000, 6, 'Électronique'],
  ['Ampoule LED 12W culot E27', 1500, 140, 'Électricité'],
  ['Câble électrique rigide 2.5mm² rouleau 100m', 42000, 9, 'Électricité'],
  ['Peinture à eau Seigneurie blanc 20L', 54000, 7, 'Construction'],
  ['Biscuits Gâteau Vanille 12 paquets', 2400, 30, 'Épicerie'],
  ['Huile moteur Total Quartz 5W-30 4L', 21500, 11, 'Auto'],
  ['Spaghetti Panzani 500g', 650, 2, 'Épicerie'],
  ['Brosse à dents Signal souple', 500, 300, 'Hygiène'],
  ['Moto Haojue KA150 neuve', 985000, 1, 'Auto'],
  ['Tomate concentrée Dolima 400g', 750, 210, 'Épicerie'],
];

async function seed(hub) {
  const token = hub.ownerToken;
  const products = [];
  for (const [i, [name, price, stock, category]] of PRODUCTS.entries()) {
    const r = await hub.api('/products', {
      method: 'POST',
      token,
      body: { name, price, stock_quantity: stock, category, barcode: `62400${String(1000 + i)}`, low_stock_threshold: 5, cost_price: Math.round(price * 0.8) },
    });
    if (!r.body?.id) throw new Error(`product: ${JSON.stringify(r.body)}`);
    products.push(r.body);
  }
  const customers = [];
  for (const [name, phone] of [
    ['Établissements Fotso & Fils SARL — Dépôt de Mvog-Mbi', '+237 699 99 99 99'],
    ['Mama Ngono (vendeuse de beignets)', '677112233'],
    ['Quincaillerie Le Bâtisseur de Bonabéri', '+237 655 44 33 22'],
  ]) {
    const r = await hub.api('/customers', { method: 'POST', token, body: { name, phone, notes: 'Client fidèle, paie à la fin du mois.' } });
    if (r.body?.id || r.body?.customer?.id) customers.push(r.body.customer || r.body);
  }
  await hub.api('/dues', {
    method: 'POST',
    token,
    body: { due_type: 'receivable', party_name: customers[0]?.name || 'Client', party_phone: '+237 699 99 99 99', total_amount: 1875000, amount_paid: 250000, reference: 'FACT-2026-00042', note: 'Livraison de 30 sacs de ciment et 120 tôles', due_date: '2026-12-31' },
  });
  await hub.api('/dues', {
    method: 'POST',
    token,
    body: { due_type: 'payable', party_name: 'Société Camerounaise de Distribution (SOCADIS)', total_amount: 3450000, amount_paid: 0, reference: 'BL-88410', due_date: '2027-01-15' },
  });
  const supplier = await hub.api('/purchasing/suppliers', { method: 'POST', token, body: { name: 'Grossiste Alimentaire du Littoral (GAL) SARL', phone: '+237 233 42 42 42', address: 'Rue Joss, Akwa, Douala' } });
  const supplierId = supplier.body?.id || supplier.body?.supplier?.id;
  await hub.api('/purchasing/orders', {
    method: 'POST',
    token,
    body: { supplier_id: supplierId, items: [{ product_id: products[1].id, quantity: 50, unit_cost: 17500 }, { product_id: products[0].id, quantity: 120, unit_cost: 5400 }], note: 'Livraison avant le 30' },
  });
  await hub.api('/expenses', { method: 'POST', token, body: { local_id: 'layout-exp-1', category: 'transport', amount: 15000, description: 'Transport marchandises depuis le port de Douala jusqu’au magasin' } });
  await hub.api('/auth/sellers', { method: 'POST', token, body: { name: SELLER.name, email: SELLER.email, password: SELLER.password, role: 'seller', pin: SELLER.pin, max_discount_percent: 10 } });

  const now = Date.now();
  const sales = [];
  for (let i = 0; i < 8; i++) {
    const p = products[i % products.length];
    const q = (i % 3) + 1;
    sales.push({
      local_id: `layout-sale-${i}`,
      receipt_number: `MAG-2026-${String(10450 + i)}`,
      subtotal: p.price * q,
      discount: 0,
      total: p.price * q,
      payment_method: ['cash', 'momo', 'om', 'cash'][i % 4],
      amount_paid: p.price * q,
      created_at: new Date(now - i * 3_600_000).toISOString(),
      customer_name: i % 2 ? customers[1]?.name : undefined,
      items: [{ product_id: p.id, product_name: p.name, quantity: q, unit_price: p.price, line_total: p.price * q }],
    });
  }
  await hub.api('/sync/sales', { method: 'POST', token, headers: { 'x-install-id': 'layout-phone' }, body: { sales } });

  // An agent conversation with the shapes real answers take.
  hub.mock.setBrain(() => ({
    text: JSON.stringify({
      action: 'final',
      reply:
        "Voici le point de la semaine pour **Quincaillerie & Alimentation Générale du Marché Central** :\n\n" +
        '| Produit | Vendus | Chiffre d’affaires |\n|---|---:|---:|\n| Groupe électrogène Honda 7.5 kVA démarrage électrique | 2 | 2 500 000 FCFA |\n| Ciment Dangote 42.5R sac de 50kg | 118 | 613 600 FCFA |\n| Tôle ondulée galvanisée 3m x 0.9m épaisseur 0.35mm | 64 | 499 200 FCFA |\n\n' +
        '1. Réapprovisionner **Huile de palme raffinée Mayor bidon jaune 5 litres** (3 restants).\n2. Relancer Établissements Fotso & Fils SARL pour la facture FACT-2026-00042.\n\n' +
        'Lien du rapport : https://magida.example/reports/semaine-52-2026-quincaillerie-alimentation-generale-du-marche-central',
    }),
  }));
  await hub.api('/agent/chat', { method: 'POST', token, body: { message: 'Fais-moi le point de la semaine et dis-moi quoi réapprovisionner', conversation_id: 'conv_layout_week' } });
  hub.mock.setBrain(null);
  return { products, customers };
}

// ---------------------------------------------------------------------------
// Screens.
// ---------------------------------------------------------------------------
const OWNER_SCREENS = [
  { id: 'dashboard', path: '/admin' },
  { id: 'products', path: '/admin/products', open: [{ id: 'add', clicks: [/^Add product$/] }] },
  { id: 'inventory', path: '/admin/inventory' },
  { id: 'vision', path: '/admin/vision' },
  { id: 'sales', path: '/admin/sales', open: [{ id: 'detail', clicks: [/MAG-2026-10451/] }, { id: 'receipt', clicks: [/MAG-2026-10451/, /View receipt/] }] },
  { id: 'reports', path: '/admin/reports' },
  { id: 'copilot', path: '/admin/copilot' },
  { id: 'purchasing', path: '/admin/purchasing', open: [{ id: 'orders', clicks: [/^Orders$/] }, { id: 'supplier', clicks: [/^Suppliers$/, /^Add supplier$/] }] },
  { id: 'dues', path: '/admin/dues', open: [{ id: 'add', clicks: [/^Add a due$/] }] },
  { id: 'customers', path: '/admin/customers', open: [{ id: 'add', clicks: [/^Add customer$/] }] },
  { id: 'sellers', path: '/admin/sellers', open: [{ id: 'add', clicks: [/^Add staff$/] }] },
  { id: 'connection', path: '/admin/connection' },
  { id: 'backup', path: '/admin/backup' },
  { id: 'settings', path: '/admin/settings' },
  { id: 'agent', path: '/admin', noBase: true, open: [{ id: 'panel', clicks: [/^AI Agent$/] }, { id: 'thread', clicks: [/^AI Agent$/], then: { thread: /point de la semaine/ } }] },
  { id: 'menu', path: '/admin', noBase: true, phoneOnly: true, open: [{ id: 'drawer', clicks: [/^Menu$/] }] },
];
const SELLER_SCREENS = [
  { id: 'pos', path: '/pos', open: [{ id: 'cart', sale: true }] },
  { id: 'my-sales', path: '/pos/my-sales' },
  { id: 'pos-settings', path: '/pos/settings' },
];
const PUBLIC_SCREENS = [
  { id: 'welcome', path: '/welcome' },
  { id: 'login', path: '/login' },
  { id: 'login-password', path: '/login', noBase: true, open: [{ id: 'form', clicks: [/^Sign in with email and password$/] }] },
  { id: 'download', path: '/download' },
];

const NO_MOTION = `*, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important; transition-duration: 0s !important; transition-delay: 0s !important; scroll-behavior: auto !important; caret-color: transparent !important; }`;

async function settle(page) {
  await page.waitForLoadState('domcontentloaded');
  await page.addStyleTag({ content: NO_MOTION }).catch(() => {});
  const started = Date.now();
  while (Date.now() - started < 6000) {
    const busy = await page.evaluate(() => document.querySelectorAll('.animate-pulse, .animate-spin, [aria-busy=true]').length).catch(() => 0);
    if (busy === 0) break;
    await page.waitForTimeout(150);
  }
  await page.waitForTimeout(350);
}

async function signInAs(browser, base, creds) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  await page.goto(`${base}/login`);
  await page.getByText('Sign in with email and password').click();
  await page.locator('input[type=email], input[type=text]').first().fill(creds.email);
  await page.locator('input[type=password]').first().fill(creds.password);
  await page.locator('button[type=submit]').first().click();
  await page.waitForURL(/\/(admin|pos)/, { timeout: 15_000 });
  await page.waitForTimeout(1500);
  const state = await ctx.storageState();
  await ctx.close();
  return state;
}

async function audit(page, size, label) {
  const m = await page.evaluate(measureLayout);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${size.id}--${label}.png`), fullPage: true }).catch(() => {});
  const problems = [...m.cut, ...m.controls, ...m.unreachable];
  if (m.overflowPx > 1) problems.unshift(`the page is ${m.overflowPx}px wider than the screen`);
  check(`${label} fits a ${size.width}x${size.height} screen`, problems.length === 0, problems.slice(0, 8).map((p) => `      - ${p}`).join('\n') + (problems.length > 8 ? `\n      … and ${problems.length - 8} more` : ''));
  return m;
}

async function runScreens(browser, base, state, screens, size, smallTargets) {
  const ctx = await browser.newContext({
    storageState: state || undefined,
    viewport: { width: size.width, height: size.height },
    isMobile: size.touch && size.width < 800,
    hasTouch: size.touch,
    deviceScaleFactor: 1,
  });
  const errors = [];
  ctx.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)));
  const page = await ctx.newPage();
  for (const screen of screens) {
    if (ONLY.size && !ONLY.has(screen.id)) continue;
    if (screen.phoneOnly && size.width >= 768) continue;
    await page.goto(`${base}${screen.path}`);
    await settle(page);
    if (!screen.noBase) {
      const m = await audit(page, size, screen.id);
      if (m.small.length) smallTargets.push(...m.small.map((s) => `${size.id} ${screen.id}: ${s}`));
    }
    for (const step of screen.open || []) {
      if (step !== screen.open[0]) {
        await page.goto(`${base}${screen.path}`);
        await settle(page);
      }
      const label = `${screen.id}+${step.id}`;
      try {
        if (step.sale) {
          const tile = page.locator('[data-testid=product-tile], button').filter({ hasText: /Riz Parfumé 25kg/ }).first();
          await tile.click({ timeout: 5000 });
          const validate = page.getByRole('button', { name: /Validate sale/ });
          if (!(await validate.isVisible().catch(() => false))) await page.getByRole('button', { name: /\d+ items?/ }).first().click({ timeout: 5000 });
          await settle(page);
          await audit(page, size, label);
          await validate.click({ timeout: 5000 });
          await page.getByText('Sale complete').waitFor({ timeout: 8000 });
          await settle(page);
          await audit(page, size, `${screen.id}+receipt`);
          continue;
        }
        for (const name of step.clicks) {
          await page.getByRole('button', { name }).first().click({ timeout: 5000 });
          await settle(page);
        }
        if (step.then?.thread) {
          await page.getByText(step.then.thread).first().click({ timeout: 5000 }).catch(() => {});
          await settle(page);
        }
        const m = await audit(page, size, label);
        if (m.small.length) smallTargets.push(...m.small.map((s) => `${size.id} ${label}: ${s}`));
      } catch (err) {
        check(`${label} opens at ${size.width}x${size.height}`, false, `      - ${String(err.message).split('\n')[0]}`);
      }
    }
  }
  await ctx.close();
  return errors;
}

let hub;
let browser;
try {
  hub = await startAgentHub({ label: 'layout', owner: OWNER, storeName: STORE_NAME, env: { OPENAI_API_KEYS: 'sk-platform-layout-1', OPENAI_MODEL: 'gpt-4.1-mini' } });
  await seed(hub);
  browser = await chromium.launch();
  const ownerState = await signInAs(browser, hub.base, OWNER);
  const sellerState = await signInAs(browser, hub.base, SELLER);
  const pageErrors = [];
  const smallTargets = [];
  for (const size of SIZES) {
    console.log(`\n[${size.id}] ${size.width}x${size.height}`);
    pageErrors.push(...(await runScreens(browser, hub.base, null, PUBLIC_SCREENS, size, smallTargets)));
    pageErrors.push(...(await runScreens(browser, hub.base, ownerState, OWNER_SCREENS, size, smallTargets)));
    pageErrors.push(...(await runScreens(browser, hub.base, sellerState, SELLER_SCREENS, size, smallTargets)));
  }
  check('no uncaught errors on any screen', pageErrors.length === 0, [...new Set(pageErrors)].slice(0, 5).map((e) => `      - ${e}`).join('\n'));
  const smallUnique = [...new Set(smallTargets)];
  check(
    'every button and link on a touch screen is at least 24 x 24 px',
    smallUnique.length === 0,
    smallUnique.slice(0, 15).map((s) => `      - ${s}`).join('\n')
  );
  if (process.env.RESPONSIVE_SMALL_TARGETS) {
    console.log(`\nTap targets under 24 px on touch screens (${smallTargets.length}):`);
    for (const s of [...new Set(smallTargets)].slice(0, 200)) console.log(`  · ${s}`);
  }
} catch (err) {
  failed++;
  console.error('\nSuite aborted:', err?.stack || err);
  if (hub) console.error(`\n--- server log ---\n${hub.log.slice(-3000)}`);
} finally {
  await browser?.close().catch(() => {});
  await hub?.stop().catch(() => {});
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
