import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// =============================================================================
//  REGRESSION SUITE — one language per screen
//
//  Most of the app is translated, but a few screens still spoke a fixed
//  language whatever the till was set to:
//    - the receipt a cashier shares by WhatsApp/SMS was always English, even
//      when the printed receipt beside it was French;
//    - the crash screen, the maintenance screen and the cashier's own settings
//      page were hard-coded French, the barcode scanner and PIN pad English.
//
//    - the device-pairing screens, the mobile-money payment sheet and the photo
//      uploader mixed English and French, and showed helper errors verbatim;
//    - the Pidgin dictionary carried about 190 strings copied from French, so
//      an anglophone till showed French on the POS screens.
//
//  These checks run the real receipt builder with both dictionaries, keep
//  hard-coded text out of the screens that have been translated, and keep each
//  regional dictionary on the right fallback language.
// =============================================================================

console.log('====================================================');
console.log(' RUNNING MAGIDA TRANSLATION REGRESSION SUITE');
console.log('====================================================\n');

const FRONTEND = path.resolve('frontend');
const SRC = path.join(FRONTEND, 'src');
const readSrc = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');
const requireFromFrontend = createRequire(path.join(FRONTEND, 'package.json'));
const esbuild = requireFromFrontend('esbuild');
const ts = requireFromFrontend('typescript');

async function loadModule(rel) {
  const { outputFiles } = esbuild.buildSync({
    entryPoints: [path.join(SRC, rel)],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    write: false,
    logLevel: 'silent',
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
}

const { en } = await loadModule('lib/locales/en.ts');
const { fr } = await loadModule('lib/locales/fr.ts');
const { pcm } = await loadModule('lib/locales/pcm.ts');
const { nuf } = await loadModule('lib/locales/nuf.ts');
const { fub } = await loadModule('lib/locales/fub.ts');
const receipts = await loadModule('lib/receipt.ts');
const format = await loadModule('lib/format.ts');

function translator(dictionary) {
  return (key, vars) => {
    let text = dictionary[key] ?? en[key] ?? String(key);
    for (const [name, value] of Object.entries(vars || {})) text = text.replaceAll(`{${name}}`, String(value));
    return text;
  };
}

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  \u2713 ${name}`);
  } catch (err) {
    failed++;
    console.log(`  \u2717 ${name}\n      ${err.message.split('\n').join('\n      ')}`);
  }
}

const store = { name: 'Superette Mireille', phone: '+237 6 99 00 11 22', address: 'Rue 1.234, Douala' };
const sale = {
  receipt_number: 'R-0042',
  created_at: '2026-12-01T09:30:00Z',
  seller_name: 'Awa',
  customer_name: 'Paul',
  customer_phone: '677000000',
  items: [{ product_name: 'Riz 5 kg', quantity: 2, unit_price: 4500, subtotal: 9000 }],
  subtotal: 9000,
  discount: 500,
  total: 8500,
  payment_method: 'cash',
  amount_paid: 10000,
  change: 1500,
};

// -----------------------------------------------------------------------------
console.log('[1] The shared receipt is in the till\'s language');
// -----------------------------------------------------------------------------
test('a French till shares a French receipt', () => {
  format.setLocale('fr-CM');
  const text = receipts.receiptToText(sale, store, translator(fr));
  for (const label of ['Reçu: R-0042', 'Servi par: Awa', 'Client: Paul', 'Sous-total:', 'Remise:', 'Payé par Espèces:', 'Monnaie:', 'Merci de votre visite']) {
    assert.ok(text.includes(label), `missing "${label}" in:\n${text}`);
  }
  for (const english of ['Receipt', 'Served by', 'Customer', 'Subtotal', 'Discount', 'Paid by', 'Change', 'Tel:']) {
    assert.ok(!text.includes(english), `English "${english}" in a French receipt:\n${text}`);
  }
});

test('an English till still shares an English receipt', () => {
  format.setLocale('en-GB');
  const text = receipts.receiptToText(sale, store, translator(en));
  for (const label of ['Receipt: R-0042', 'Served by: Awa', 'Customer: Paul', 'Paid by Cash:', 'Change:']) {
    assert.ok(text.includes(label), `missing "${label}" in:\n${text}`);
  }
});

test('a shared French quote carries its disclaimer and no payment line', () => {
  const quote = { ...sale, is_proforma: true, valid_until: '2026-12-08T09:30:00Z', amount_paid: undefined, change: undefined };
  const text = receipts.receiptToText(quote, store, translator(fr));
  assert.ok(text.includes(fr['receipt.proformaHeader']), text);
  assert.ok(text.includes(fr['receipt.proformaNotice']), text);
  assert.ok(text.includes(`${fr['receipt.validUntil']}:`), text);
  assert.ok(!text.includes('Payé par') && !text.includes('Monnaie'), `a quote must not show a payment:\n${text}`);
});

// -----------------------------------------------------------------------------
console.log('\n[2] Translated screens stay translated');
// -----------------------------------------------------------------------------

// Screens whose every visible string goes through t(). A literal left in one of
// these shows the same words whatever language the till is set to.
const TRANSLATED = [
  'components/ErrorBoundary.tsx',
  'components/MaintenanceScreen.tsx',
  'components/BarcodeScanner.tsx',
  'components/PinPad.tsx',
  'components/PromoBanner.tsx',
  'components/ProtectedRoute.tsx',
  'components/Receipt.tsx',
  'components/ui/Toast.tsx',
  'components/MoMoQRCode.tsx',
  'components/ImageUploader.tsx',
  'components/QRScannerModal.tsx',
  'components/PairingModal.tsx',
  'pages/admin/ConnectionCenter.tsx',
  'pages/SetupWizard.tsx',
  'pages/pos/POS.tsx',
  'pages/pos/POSLayout.tsx',
  'pages/pos/ProductTile.tsx',
  'pages/pos/MySales.tsx',
  'pages/pos/SellerSettings.tsx',
  'pages/admin/Dashboard.tsx',
  'pages/admin/Products.tsx',
  'pages/admin/Sellers.tsx',
  'pages/admin/SalesHistory.tsx',
  'pages/admin/Inventory.tsx',
  'pages/admin/Dues.tsx',
  'pages/admin/BackupRestore.tsx',
];
// Words that are the same in every language the app ships.
const ALLOWED = new Set(['MAGIDA', 'MTN Mobile Money', 'Orange Money', 'USSD', 'QR', 'PNG', 'SVG', 'CSV', 'pcs', 'FCFA (XAF)', 'Euro (€)', 'Dollar ($)', 'GNF', 'CDF']);
// Calls whose string argument reaches the screen: toasts and error/notice setters.
const MESSAGE_SETTER = /^set(Error|Message|Notice|Status|Info|Success|Warning)$/;
const TOAST_METHOD = /^(success|error|info|warning|show)$/;
const VISIBLE_ATTRIBUTES = new Set(['placeholder', 'title', 'aria-label', 'alt', 'label']);

function hardCodedText(rel) {
  const file = path.join(SRC, rel);
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = [];
  const lineOf = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const visible = (text) => /[A-Za-zÀ-ÿ]{2,}/.test(text) && !ALLOWED.has(text.trim());
  (function visit(node) {
    if (ts.isJsxText(node)) {
      const text = node.text.replace(/\s+/g, ' ').trim();
      if (visible(text)) found.push(`${rel}:${lineOf(node)} text "${text}"`);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
      const owner =
        ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) ? callee.expression.text : '';
      if (MESSAGE_SETTER.test(name) || (owner === 'toast' && TOAST_METHOD.test(name))) {
        for (const arg of node.arguments) {
          if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg) || ts.isTemplateExpression(arg)) {
            const text = arg.getText(source).slice(1, -1);
            if (visible(text.replace(/\$\{[^}]*\}/g, ''))) found.push(`${rel}:${lineOf(arg)} ${name}("${text}")`);
          }
        }
      }
    } else if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.BarBarToken || node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) &&
      /\.message\b/.test(node.left.getText(source)) &&
      (ts.isStringLiteral(node.right) || ts.isNoSubstitutionTemplateLiteral(node.right)) &&
      visible(node.right.text)
    ) {
      // `err.message || 'Could not …'`: the fallback is what people read when the error has no text.
      found.push(`${rel}:${lineOf(node.right)} fallback "${node.right.text}"`);
    }
    if (ts.isJsxAttribute(node) && node.initializer && VISIBLE_ATTRIBUTES.has(node.name.getText(source))) {
      const init = ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
      if (init && (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init) || ts.isTemplateExpression(init))) {
        const text = init.getText(source).slice(1, -1);
        if (visible(text.replace(/\$\{[^}]*\}/g, ''))) found.push(`${rel}:${lineOf(node)} ${node.name.getText(source)}="${text}"`);
      }
    }
    ts.forEachChild(node, visit);
  })(source);
  return found;
}

test('no hard-coded visible text in the translated screens', () => {
  const found = TRANSLATED.flatMap(hardCodedText);
  assert.deepStrictEqual(found, [], `hard-coded text:\n${found.join('\n')}`);
});

test('the crash screen reads the same dictionaries, though it sits above the language provider', () => {
  const boundary = readSrc('components/ErrorBoundary.tsx');
  assert.match(boundary, /translateOutsideProvider\('crash\.title'\)/);
  assert.match(readSrc('lib/i18n.tsx'), /export function translateOutsideProvider/);
});

test('every key used by the translated screens exists in English and French', () => {
  const missing = [];
  for (const rel of TRANSLATED) {
    for (const match of readSrc(rel).matchAll(/\bt(?:ranslateOutsideProvider)?\(\s*'([a-zA-Z]+\.[A-Za-z0-9_.]+)'/g)) {
      if (!(match[1] in en)) missing.push(`${rel}: ${match[1]} (en)`);
      if (!(match[1] in fr)) missing.push(`${rel}: ${match[1]} (fr)`);
    }
  }
  assert.deepStrictEqual(missing, []);
});

test('pairing and photo errors are shown in the till language, never as raw helper text', () => {
  const scanner = readSrc('components/QRScannerModal.tsx');
  assert.ok(!/setError\((parsed|res)\.error/.test(scanner), 'QRScannerModal must map error codes to translated messages');
  assert.match(scanner, /qrProblemMessage\(parsed\.code, t\)/);
  assert.match(scanner, /pairingFailureMessage\(res, t\)/);
  const uploader = readSrc('components/ImageUploader.tsx');
  assert.ok(!/setError\(err\.message/.test(uploader), 'ImageUploader must not show helper error text');
  assert.ok(!/[éèàç]/.test(readSrc('lib/imageUtils.ts')), 'imageUtils must not carry French UI text');
});

test('a failed pairing never replaces the saved server address', () => {
  const pairing = readSrc('lib/devicePairing.ts');
  const start = pairing.indexOf('export async function completePairing');
  const end = pairing.indexOf('\nexport ', start + 1);
  const body = pairing.slice(start, end > start ? end : undefined);
  const rejected = body.indexOf('if (!res.ok || !data?.ok)');
  const saved = body.indexOf('setServerUrl(');
  assert.ok(rejected > 0 && saved > rejected, 'setServerUrl must run only after the hub accepted the device');
  assert.strictEqual(body.split('setServerUrl(').length - 1, 1, 'completePairing must save the address in one place');
});

// -----------------------------------------------------------------------------
console.log('\n[3] Regional dictionaries fall back to the right language');
// -----------------------------------------------------------------------------
test('Pidgin falls back to English, never French', () => {
  const french = Object.keys(en).filter((key) => pcm[key] === fr[key] && fr[key] !== en[key]);
  assert.deepStrictEqual(french.slice(0, 20), [], `${french.length} Pidgin strings are French copies`);
  // Example names such as "Supérette du Marché" come from English itself; only Pidgin's own strings are checked.
  const accented = Object.entries(pcm)
    .filter(([key, value]) => value !== en[key] && /[éèêàçùûôî]/.test(value))
    .map(([key]) => key);
  assert.deepStrictEqual(accented, [], 'French accents in the Pidgin dictionary');
});

// -----------------------------------------------------------------------------
console.log('\n[4] The "Beta" label matches how much of each language is translated');
// -----------------------------------------------------------------------------
test('a language is marked Beta exactly when its translation is unfinished', () => {
  // A language counts as complete at 98%: a handful of strings (brand names,
  // codes) are legitimately the same in every language.
  const COMPLETE = 0.98;
  const dictionaries = { en, fr, pcm, nuf, fub };
  const source = readSrc('lib/i18n.tsx');
  const block = source.slice(source.indexOf('export const LANGUAGES'), source.indexOf('];', source.indexOf('export const LANGUAGES')));
  const entries = [...block.matchAll(/\{\s*code:\s*'(\w+)'[^}]*\}/g)].map((m) => ({ code: m[1], beta: /beta:\s*true/.test(m[0]) }));
  assert.strictEqual(entries.length, Object.keys(dictionaries).length, 'every language in LANGUAGES has a dictionary here');
  const total = Object.keys(en).length;
  const wrong = [];
  for (const { code, beta } of entries) {
    const dict = dictionaries[code];
    // pcm spreads English and nuf/fub spread French underneath their own
    // strings, so every key is present at runtime. Count only the keys each
    // file writes itself, and not those whose text is a copy of the French
    // (placeholders left for a translator).
    const own = new Set([...readSrc(`lib/locales/${code}.ts`).matchAll(/^\s+'([\w.]+)':/gm)].map((m) => m[1]));
    const translated = Object.keys(en).filter(
      (key) =>
        own.has(key) &&
        (code === 'en' || code === 'fr' || dict[key] !== fr[key] || fr[key] === en[key])
    ).length;
    const coverage = translated / total;
    const complete = coverage >= COMPLETE;
    if (beta === complete) {
      wrong.push(`${code}: ${(coverage * 100).toFixed(0)}% translated but ${beta ? 'marked' : 'not marked'} Beta`);
    }
    console.log(`      ${code}: ${(coverage * 100).toFixed(0)}% translated${beta ? ' (Beta)' : ''}`);
  }
  assert.deepStrictEqual(wrong, [], wrong.join('; '));
});

console.log(`\n${passed} checks passed${failed ? `, ${failed} failed` : ''}.`);
if (failed) process.exit(1);
