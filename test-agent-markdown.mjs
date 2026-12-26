import assert from 'node:assert';
import path from 'node:path';
import { createRequire } from 'node:module';

// =============================================================================
//  REGRESSION SUITE: the agent's answers are shown as formatted text
//
//  Models answer in Markdown. The chat used to print it as typed, so a table
//  came out as rows of "|" and "---" and bold text as "**…**". These checks
//  run the real reader (frontend/src/lib/markdown.ts) and the real chat
//  component (MarkdownText) through React's server renderer:
//    - the Markdown that models write becomes paragraphs, lists, tables,
//      headings, code and links;
//    - a reply can never inject HTML or a script, and only web, mail and phone
//      links open;
//    - half of an answer, as it streams in, always renders sensibly.
// =============================================================================

console.log('====================================================');
console.log(' RUNNING MAGIDA AGENT ANSWER FORMATTING SUITE');
console.log('====================================================\n');

const FRONTEND = path.resolve('frontend');
const SRC = path.join(FRONTEND, 'src');
const requireFromFrontend = createRequire(path.join(FRONTEND, 'package.json'));
const esbuild = requireFromFrontend('esbuild');

async function bundle(contents) {
  const { outputFiles } = await esbuild.build({
    stdin: { contents, resolveDir: SRC, loader: 'tsx' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    write: false,
    logLevel: 'silent',
    // React's server renderer requires Node's own modules ("stream", "util").
    banner: {
      js: `import { createRequire as __cr } from 'node:module'; const require = __cr(${JSON.stringify(path.join(FRONTEND, 'package.json'))});`,
    },
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
}

const md = await bundle(`export * from './lib/markdown';`);
const view = await bundle(`
  import React from 'react';
  import { renderToStaticMarkup } from 'react-dom/server';
  import { MarkdownText } from './components/ui/MarkdownText';
  export const render = (text, withLinks = false) =>
    renderToStaticMarkup(React.createElement(MarkdownText, { text, onInternalLink: withLinks ? () => {} : undefined }));
`);

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  \u2713 ${name}`);
  } catch (err) {
    failed++;
    console.log(`  \u2717 ${name}\n      ${String(err?.message || err).split('\n').join('\n      ')}`);
  }
}

const types = (blocks) => blocks.map((b) => b.type);

// --- Blocks ------------------------------------------------------------------
console.log('Blocks');

await test('paragraphs split on blank lines; a single newline is a line break', () => {
  const blocks = md.parseMarkdown('First line\nsecond line\n\nNew paragraph');
  assert.deepStrictEqual(types(blocks), ['paragraph', 'paragraph']);
  assert.deepStrictEqual(blocks[0].children.map((n) => n.type), ['text', 'br', 'text']);
});

await test('bullet and numbered lists, with the starting number kept', () => {
  const blocks = md.parseMarkdown('- Rice\n- Oil\n\n3. Call the supplier\n4. Pay the due');
  assert.deepStrictEqual(types(blocks), ['list', 'list']);
  assert.strictEqual(blocks[0].ordered, false);
  assert.strictEqual(blocks[0].items.length, 2);
  assert.strictEqual(blocks[1].ordered, true);
  assert.strictEqual(blocks[1].start, 3);
});

await test('a nested list stays inside its parent item', () => {
  const blocks = md.parseMarkdown('- Low stock\n  - Rice 25kg\n  - Sugar\n- Overdue dues');
  assert.strictEqual(blocks.length, 1);
  assert.strictEqual(blocks[0].items.length, 2);
  assert.deepStrictEqual(types(blocks[0].items[0]), ['paragraph', 'list']);
  assert.strictEqual(blocks[0].items[0][1].items.length, 2);
});

await test('a loose list (blank lines between items) is still one list', () => {
  const blocks = md.parseMarkdown('1. First\n\n2. Second\n\n3. Third');
  assert.strictEqual(blocks.length, 1);
  assert.strictEqual(blocks[0].items.length, 3);
});

await test('a table with alignment; short rows are padded', () => {
  const blocks = md.parseMarkdown('| Product | Sold | Revenue |\n|:--|:-:|--:|\n| Rice | 12 | 240,000 XAF |\n| Oil | 3 |');
  assert.deepStrictEqual(types(blocks), ['table']);
  const [t] = blocks;
  assert.deepStrictEqual(t.align, ['left', 'center', 'right']);
  assert.strictEqual(t.rows.length, 2);
  assert.strictEqual(t.rows[1].length, 3, 'the short row is padded to three cells');
});

await test('a table right after a sentence, and one without outer pipes', () => {
  const blocks = md.parseMarkdown('Here are the figures:\nDay | Sales\n--- | ---\nMon | 4');
  assert.deepStrictEqual(types(blocks), ['paragraph', 'table']);
});

await test('headings, a rule and a quote', () => {
  const blocks = md.parseMarkdown('## This week\n\n---\n\n> Stock counts are from this morning.');
  assert.deepStrictEqual(types(blocks), ['heading', 'rule', 'quote']);
  assert.strictEqual(blocks[0].level, 2);
});

await test('a fenced code block keeps its text as typed', () => {
  const blocks = md.parseMarkdown('```csv\nname,price\nRice,20000\n```\nAfter');
  assert.deepStrictEqual(types(blocks), ['code', 'paragraph']);
  assert.strictEqual(blocks[0].lang, 'csv');
  assert.strictEqual(blocks[0].text, 'name,price\nRice,20000');
});

await test('an unclosed code fence (still streaming) runs to the end', () => {
  const blocks = md.parseMarkdown('Here:\n```\nline 1\nline 2');
  assert.deepStrictEqual(types(blocks), ['paragraph', 'code']);
  assert.strictEqual(blocks[1].text, 'line 1\nline 2');
});

// --- Inline text --------------------------------------------------------------
console.log('\nInline text');

await test('bold, italic, bold-italic, struck through and code', () => {
  const nodes = md.parseInline('**Rice** is *low*, ***reorder*** ~~today~~ `SKU-1`');
  assert.deepStrictEqual(
    nodes.filter((n) => n.type !== 'text').map((n) => n.type),
    ['strong', 'em', 'strong', 'del', 'code']
  );
});

await test('snake_case_names, "2 * 3" and a lone "*" stay as typed', () => {
  for (const text of ['get_sales_report and total_due', '2 * 3 = 6', 'rating: 5*', 'a ** b']) {
    const nodes = md.parseInline(text);
    assert.deepStrictEqual(nodes, [{ type: 'text', text }], text);
  }
});

await test('an unclosed "**" (still streaming) stays literal', () => {
  const nodes = md.parseInline('Your best seller is **Riz Parf');
  assert.deepStrictEqual(nodes, [{ type: 'text', text: 'Your best seller is **Riz Parf' }]);
});

await test('backslash escapes', () => {
  assert.deepStrictEqual(md.parseInline('\\*not italic\\*'), [{ type: 'text', text: '*not italic*' }]);
});

await test('web links open; javascript: and data: links are plain text', () => {
  const ok = md.parseInline('[Orange Money](https://example.com/pay)');
  assert.strictEqual(ok[0].type, 'link');
  assert.strictEqual(ok[0].href, 'https://example.com/pay');
  for (const bad of ['[click](javascript:alert(1))', '[x](data:text/html;base64,PHNjcmlwdD4=)', '[x](vbscript:msgbox)']) {
    const nodes = md.parseInline(bad);
    assert.ok(!nodes.some((n) => n.type === 'link'), bad);
  }
});

await test('bare web addresses become links; app paths are marked internal', () => {
  const auto = md.parseInline('See https://magida.app/help.');
  const link = auto.find((n) => n.type === 'link');
  assert.ok(link, 'a link is found');
  assert.strictEqual(link.href, 'https://magida.app/help', 'the final full stop is not part of the address');
  const internal = md.parseInline('[Open products](/admin/products)');
  assert.strictEqual(internal[0].internal, true);
});

// --- Rendering ------------------------------------------------------------------
console.log('\nRendering');

const SAMPLE = [
  '**This week** you sold **1,454,450 XAF** across 13 sales.',
  '',
  '| Product | Sold | Revenue |',
  '|---|--:|--:|',
  '| Riz Parfumé 25kg | 12 | 240,000 XAF |',
  '| Huile de palme | 3 | 19,500 XAF |',
  '',
  'Next steps:',
  '1. Reorder **Riz Parfumé 25kg** (38 left).',
  '2. Call *Mama Ngono* about her due.',
].join('\n');

await test('a typical answer renders as a table, a list and bold text, with no Markdown marks left', () => {
  const html = view.render(SAMPLE);
  assert.match(html, /<table/);
  assert.match(html, /<th[^>]*>Product<\/th>/);
  assert.match(html, /<ol/);
  assert.match(html, /<strong[^>]*>This week<\/strong>/);
  assert.match(html, /<em>Mama Ngono<\/em>/);
  const visible = html.replace(/<[^>]+>/g, '');
  assert.ok(!visible.includes('**'), 'no "**" is shown');
  assert.ok(!/\|\s*-{2,}/.test(visible) && !visible.includes('|'), 'no table pipes are shown');
});

await test('amount cells keep to one line', () => {
  const html = view.render(SAMPLE);
  assert.match(html, /<td[^>]*whitespace-nowrap[^>]*>240,000 XAF<\/td>/);
});

await test('HTML in a reply is shown as text, never inserted', () => {
  const html = view.render('Hi <img src=x onerror=alert(1)> <script>alert(2)</script> **ok**');
  assert.ok(!/<img|<script/i.test(html), html);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

await test('links open in a new tab without access to the app', () => {
  const html = view.render('[Help](https://magida.app/help)');
  assert.match(html, /<a href="https:\/\/magida\.app\/help" target="_blank" rel="noopener noreferrer"/);
});

await test('a "javascript:" link renders no anchor at all', () => {
  const html = view.render('[Click me](javascript:alert(document.cookie))');
  assert.ok(!/<a /.test(html), html);
  assert.match(html, /Click me/);
});

await test('an app path is a button when the chat can navigate, plain text otherwise', () => {
  assert.match(view.render('[Open products](/admin/products)', true), /<button type="button"[^>]*>Open products<\/button>/);
  const plain = view.render('[Open products](/admin/products)', false);
  assert.ok(!/<a |<button/.test(plain), plain);
});

await test('every prefix of a streaming answer renders without an error', () => {
  for (let i = 0; i <= SAMPLE.length; i++) {
    const prefix = SAMPLE.slice(0, i);
    try {
      view.render(prefix);
    } catch (err) {
      throw new Error(`failed at ${i} chars (${JSON.stringify(prefix.slice(-20))}): ${err.message}`);
    }
  }
});

await test('markdownToPlainText drops the marks for voice playback', () => {
  const plain = md.markdownToPlainText('**Rice** is low.\n\n- Reorder *today*');
  assert.strictEqual(plain, 'Rice is low.\n\n• Reorder today');
});

// --- Progress labels --------------------------------------------------------
// While the agent works, the chat says what it is doing in plain words
// ("Checking sales") instead of the tool's code name. Every tool the hub can
// run must have such a label, in English and in French.
const activity = await bundle(`export * from './lib/agentActivity';`);
const { en } = await bundle(`export { en } from './lib/locales/en';`);
const { fr } = await bundle(`export { fr } from './lib/locales/fr';`);
const requireFromBackend = createRequire(path.resolve('backend', 'package.json'));
const { SKILL_PACKS } = requireFromBackend('./lib/agentSkillRouter.js');

await test('every tool the hub can run has a plain-language progress label', () => {
  const hubTools = new Set(['discover_skills']);
  // Each pack lists its tools as "name({ args }) — what it does".
  for (const pack of Object.values(SKILL_PACKS)) for (const t of pack.tools || []) hubTools.add(String(t).match(/^[a-z_]+/)[0]);
  const known = new Set(activity.KNOWN_AGENT_TOOLS);
  const missing = [...hubTools].filter((t) => !known.has(t));
  assert.deepStrictEqual(missing, [], `tools with no label: ${missing.join(', ')}`);
});

await test('…and every label exists in English and French, in plain words', () => {
  for (const tool of [...activity.KNOWN_AGENT_TOOLS, 'some_future_tool']) {
    const key = activity.toolActivityKey(tool);
    assert.ok(typeof en[key] === 'string' && en[key].length > 0, `no English label for ${tool} (${key})`);
    assert.ok(typeof fr[key] === 'string' && fr[key].length > 0, `no French label for ${tool} (${key})`);
    assert.ok(!/_/.test(en[key]) && !/_/.test(fr[key]), `label looks like code: ${en[key]} / ${fr[key]}`);
  }
  assert.strictEqual(activity.toolActivity('some_future_tool'), 'working');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
