import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

// =============================================================================
//  REGRESSION SUITE — every class the UI uses must exist
//
//  Tailwind silently drops a class it does not know. Three dialogs (device
//  pairing, the pairing code, renaming a device) used `bg-surface-card`, which
//  the theme never defined, so their cards had no background over a dark
//  overlay. The PIN pad keys used `h-13`, which is not on the spacing scale, so
//  each key was about 30px tall instead of a comfortable touch target. Other
//  dead names (`animate-scale-in`, `shadow-xs`, `backdrop-blur-xs`) did nothing,
//  loading skeletons were invisible (`skeleton`), page subtitles unstyled
//  (`page-subtitle`), and the receipt print rules the code pointed to
//  (`print-hide`) had never been written, so printing a receipt printed the
//  whole till screen.
//
//  This suite collects every class the frontend uses, asks Tailwind (with the
//  project's own config and index.css) to build them, and fails on any class
//  that produces no CSS. It also keeps emoji out of the interface.
// =============================================================================

console.log('====================================================');
console.log(' RUNNING MAGIDA UI INTEGRITY SUITE');
console.log('====================================================\n');

const FRONTEND = path.resolve('frontend');
const SRC = path.join(FRONTEND, 'src');
const requireFromFrontend = createRequire(path.join(FRONTEND, 'package.json'));
const ts = requireFromFrontend('typescript');
const escapeClassName = requireFromFrontend('tailwindcss/lib/util/escapeClassName.js').default;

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

function sourceFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'locales') files.push(...sourceFiles(full));
    } else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      files.push(full);
    }
  }
  return files;
}

// A token that could be a Tailwind utility or one of the classes index.css defines.
const UTILITY =
  /^(?:[a-z0-9-]+:)*!?-?(bg|text|border|ring|shadow|from|via|to|p[xytrbl]?|m[xytrbl]?|w|h|min-w|min-h|max-w|max-h|gap|space-[xy]|rounded|flex|grid|col|row|items|justify|self|place|content|font|leading|tracking|opacity|z|inset|top|left|right|bottom|translate|scale|rotate|transition|duration|ease|animate|overflow|cursor|select|pointer|outline|divide|fill|stroke|object|aspect|backdrop|blur|order|grow|shrink|basis|whitespace|break|truncate|line-clamp|decoration|underline|list|placeholder|accent|caret|tabular|sr|not-sr|hidden|block|inline|table|contents|static|fixed|absolute|relative|sticky|visible|invisible|uppercase|lowercase|capitalize|italic|antialiased|isolate|columns|snap|scroll|touch|will|mix|drop|filter|grayscale|invert|sepia|brightness|contrast|saturate|hue|appearance|resize|indent|align|size|card|btn|chip|badge|input|label|sheet|glass|inset-well|page-title|section-title|meta-label|stat|field|pt-safe|pb-safe|pl-safe|pr-safe)(?:-|$)/;

function collectClassTokens() {
  const uses = new Map();
  // Inside className every token is meant as a class; elsewhere only tokens that look like one count.
  const add = (text, where, everyToken = false) => {
    for (const token of text.split(/\s+/)) {
      if (!token || /[${}]/.test(token) || (!everyToken && !UTILITY.test(token))) continue;
      if (!uses.has(token)) uses.set(token, new Set());
      uses.get(token).add(where);
    }
  };
  for (const file of sourceFiles(SRC)) {
    const rel = path.relative(FRONTEND, file);
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true,
      file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const where = (node) => `${rel}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
    const isComparedValue = (node) =>
      ts.isBinaryExpression(node.parent) &&
      [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
        ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken].includes(node.parent.operatorToken.kind);
    // Everything literal inside a className={...} expression.
    const collectClassName = (node) => {
      if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && !isComparedValue(node)) {
        add(node.text, where(node), true);
      } else if (ts.isTemplateExpression(node)) {
        add(node.head.text, where(node), true);
        for (const span of node.templateSpans) {
          collectClassName(span.expression);
          add(span.literal.text, where(node), true);
        }
        return;
      }
      ts.forEachChild(node, collectClassName);
    };
    // Class lists kept in constants, e.g. const tone = { success: 'bg-success-soft text-success' }.
    const looksLikeClassList = (text) => {
      const tokens = text.trim().split(/\s+/).filter(Boolean);
      return tokens.length >= 2 && tokens.filter((t) => UTILITY.test(t)).length / tokens.length >= 0.6;
    };
    (function visit(node) {
      if (ts.isJsxAttribute(node) && node.name.getText(source) === 'className' && node.initializer) {
        collectClassName(node.initializer);
        return;
      }
      if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && looksLikeClassList(node.text)) {
        add(node.text, where(node));
      }
      ts.forEachChild(node, visit);
    })(source);
  }
  return uses;
}

// Classes that are selectors for code, not styles: Tailwind's group/peer markers,
// and the receipt sheet that lib/receipt.ts finds to print.
const HOOKS = new Set(['group', 'peer', 'print-area']);

// -----------------------------------------------------------------------------
console.log('[1] Every class the interface uses produces CSS');
// -----------------------------------------------------------------------------
test('Tailwind generates CSS for every class name in the frontend', () => {
  const uses = collectClassTokens();
  const tokens = [...uses.keys()];
  assert.ok(tokens.length > 500, `expected to find the app's classes, found ${tokens.length}`);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'magida-ui-classes-'));
  try {
    const content = path.join(work, 'content.html');
    const output = path.join(work, 'out.css');
    fs.writeFileSync(content, `<div class="${tokens.join(' ')}"></div>\n`);
    execFileSync(
      path.join(FRONTEND, 'node_modules', '.bin', process.platform === 'win32' ? 'tailwindcss.cmd' : 'tailwindcss'),
      ['-c', path.join(FRONTEND, 'tailwind.config.js'), '-i', path.join(SRC, 'index.css'), '--content', content, '-o', output],
      { cwd: FRONTEND, stdio: 'pipe' }
    );
    const css = fs.readFileSync(output, 'utf8');
    const generated = (token) => {
      const selector = `.${escapeClassName(token)}`;
      for (let i = css.indexOf(selector); i >= 0; i = css.indexOf(selector, i + 1)) {
        const next = css[i + selector.length];
        if (next === undefined || !/[A-Za-z0-9_\-\\]/.test(next)) return true;
      }
      return false;
    };
    const dead = tokens
      .filter((token) => !HOOKS.has(token) && !generated(token))
      .map((token) => `${token}  (${[...uses.get(token)].slice(0, 3).join(', ')})`);
    assert.deepStrictEqual(dead, [], `classes Tailwind does not know, so they do nothing:\n${dead.join('\n')}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test('printing a receipt or the Z report prints only that part of the screen', () => {
  const css = fs.readFileSync(path.join(SRC, 'index.css'), 'utf8');
  assert.match(css, /@media print\s*\{[^}]*html\.print-isolated #root\s*\{\s*display:\s*none/);
  assert.match(css, /html\.print-isolated \.print-holder\s*\{\s*display:\s*block/);
  const print = fs.readFileSync(path.join(SRC, 'lib', 'print.ts'), 'utf8');
  assert.match(print, /classList\.add\('print-isolated'\)/);
  assert.match(print, /className = 'print-holder'/);
  const receipt = fs.readFileSync(path.join(SRC, 'components', 'Receipt.tsx'), 'utf8');
  assert.ok(!/onClick=\{printReceipt\}/.test(receipt), 'printReceipt must get the sheet, not the click event');
  const zreport = fs.readFileSync(path.join(SRC, 'components', 'ZReportExpenses.tsx'), 'utf8');
  assert.match(zreport, /printElement\(reportRef\.current\)/);
  assert.ok(!/window\.print\(\)/.test(zreport), 'the Z report must not print the whole admin page');
});

// -----------------------------------------------------------------------------
console.log('\n[2] No emoji in the interface');
// -----------------------------------------------------------------------------
test('UI source carries no emoji', () => {
  const emoji = /\p{Extended_Pictographic}/u;
  const found = [];
  for (const file of [...sourceFiles(SRC), ...sourceFiles(path.join(SRC, 'lib', 'locales'))]) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      const code = line.trim();
      if (/^(\/\/|\*|\/\*|\{\/\*)/.test(code)) return; // comments are not shown to anyone
      if (emoji.test(line)) found.push(`${path.relative(FRONTEND, file)}:${i + 1}: ${code.slice(0, 90)}`);
    });
  }
  assert.deepStrictEqual(found, []);
});

console.log(`\n${passed} checks passed${failed ? `, ${failed} failed` : ''}.`);
if (failed) process.exit(1);
