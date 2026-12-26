import assert from 'node:assert';
import { createRequire } from 'node:module';

// =============================================================================
//  UNIT SUITE: reading the agent's answer while it streams
//
//  An answer that needed the store's tools used to appear all at once, after
//  the whole JSON step had arrived. lib/ai/replyStream.js now follows that
//  JSON as it grows and passes on the text of its "reply" as it is written.
//  These checks feed it real step shapes cut at every possible point, so a
//  chunk boundary inside an escape, a key or an emoji can never garble or leak
//  text, and a tool step never shows anything.
// =============================================================================

const require = createRequire(import.meta.url);
const { createReplyStreamExtractor } = require('./lib/ai/replyStream.js');

let passed = 0;
let failed = 0;
const tests = [];
function test(name, fn) {
  tests.push([name, fn]);
}

/** Feeds text in the given chunk sizes and returns everything passed on. */
function feed(text, sizes) {
  const x = createReplyStreamExtractor();
  let out = '';
  let i = 0;
  let k = 0;
  while (i < text.length) {
    const n = Array.isArray(sizes) ? sizes[k++ % sizes.length] : sizes;
    out += x.push(text.slice(i, i + n));
    i += n;
  }
  return out;
}

/** Every way of cutting the text in two, plus one-character chunks. */
function everySplit(text) {
  const results = [feed(text, 1)];
  for (let cut = 1; cut < text.length; cut++) {
    const x = createReplyStreamExtractor();
    results.push(x.push(text.slice(0, cut)) + x.push(text.slice(cut)));
  }
  return results;
}

console.log('====================================================');
console.log(' RUNNING MAGIDA AGENT REPLY STREAM SUITE');
console.log('====================================================\n');

const REPLY = 'Today you sold **1,454,450 XAF** across 13 sales.\n\n| Product | Sold |\n|---|--:|\n| Riz "Parfumé" 25kg | 12 |\n\nC\'est très bien 👍 — keep \\ going.';
const FINAL = JSON.stringify({
  action: 'final',
  reply: REPLY,
  spoken_reply: 'Today you sold about 1.45 million francs.',
  suggestions: ['Show top products', 'Reorder rice'],
});

test('a final step passes on exactly its reply, however the stream is cut', () => {
  for (const out of everySplit(FINAL)) assert.strictEqual(out, REPLY);
  for (const sizes of [2, 3, 7, [1, 5, 2, 11], 64]) assert.strictEqual(feed(FINAL, sizes), REPLY);
});

test('\\u escapes and surrogate pairs cut in half still decode to the right text', () => {
  const raw = '{"action":"final","reply":"caf\\u00e9 \\ud83d\\ude00 ok"}';
  for (const out of everySplit(raw)) assert.strictEqual(out, 'café 😀 ok');
});

test('a tool step shows nothing, even with a "reply" inside its arguments', () => {
  const step = JSON.stringify({ action: 'tool', tool: 'save_memory', args: { key: 'tone', reply: 'Do not show this' }, thought: 'save it' });
  for (const out of everySplit(step)) assert.strictEqual(out, '');
  const batch = JSON.stringify({ action: 'tools', calls: [{ tool: 'search_products', args: { query: 'rice' } }], reply: 'nope' });
  assert.strictEqual(feed(batch, 3), '');
});

test('a reply written before its action is left for the caller', () => {
  assert.strictEqual(feed('{"reply":"Hello there","action":"final"}', 2), '');
});

test('only the top-level reply counts', () => {
  const step = '{"action":"final","meta":{"reply":"nested"},"reply":"top level"}';
  assert.strictEqual(feed(step, 1), 'top level');
});

test('a code fence or words before the object are skipped', () => {
  assert.strictEqual(feed('```json\n{"action":"final","reply":"Fenced"}\n```', 4), 'Fenced');
  assert.strictEqual(feed('Sure! {"action": "final", "reply": "After words"}', 5), 'After words');
});

test('spacing, line breaks and the action\'s letter case do not matter', () => {
  assert.strictEqual(feed('{\n  "action" : "Final" ,\n  "reply" : "Spaced out"\n}', 3), 'Spaced out');
});

test('text after the object is ignored', () => {
  assert.strictEqual(feed('{"action":"final","reply":"One"} {"action":"final","reply":"Two"}', 6), 'One');
});

test('reset() starts a new attempt (another provider after a failure)', () => {
  const x = createReplyStreamExtractor();
  x.push('{"action":"final","reply":"Half of the fir');
  x.reset();
  assert.strictEqual(x.shown, '');
  assert.strictEqual(x.push('{"action":"final","reply":"Second try"}'), 'Second try');
  assert.strictEqual(x.shown, 'Second try');
});

test('the action is known as soon as it has been read', () => {
  const x = createReplyStreamExtractor();
  x.push('{"action":"tool","to');
  assert.strictEqual(x.action, 'tool');
});

// --- How each provider is asked for a streamed JSON step --------------------
// fetch is replaced for these checks, so nothing leaves the machine.
const adapters = require('./lib/ai/adapters.js');
const STEP = '{"action":"final","reply":"Hello from the shop","suggestions":[]}';

function sse(events) {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const e of events) controller.enqueue(enc.encode(`data: ${e}\n\n`));
      controller.close();
    },
  });
}

async function withFetch(handler, fn) {
  const real = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init?.body || '{}');
    seen.push({ url: String(url), body });
    return handler(body);
  };
  try {
    return await fn(seen);
  } finally {
    globalThis.fetch = real;
  }
}

const openAiStyleReply = (body) => {
  if (!body.stream) {
    return new Response(JSON.stringify({ choices: [{ message: { content: STEP }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 9, total_tokens: 14 } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  const parts = [STEP.slice(0, 20), STEP.slice(20, 41), STEP.slice(41)];
  const events = parts.map((c) => JSON.stringify({ choices: [{ delta: { content: c } }] }));
  events.push(JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }), '[DONE]');
  return new Response(sse(events), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
};

test('OpenAI streams a JSON step and keeps JSON mode on', async () => {
  await withFetch(openAiStyleReply, async (seen) => {
    const x = createReplyStreamExtractor();
    let shown = '';
    const res = await adapters.stream({
      provider: 'openai',
      model: 'gpt-4.1-mini',
      apiKey: 'placeholder-not-a-key',
      systemPrompt: 'Respond in STRICT JSON ONLY.',
      prompt: 'Say hello',
      responseJson: true,
      onDelta: (c) => (shown += x.push(c)),
    });
    assert.strictEqual(seen.length, 1);
    assert.strictEqual(seen[0].body.stream, true);
    assert.strictEqual(seen[0].body.response_format?.type, 'json_object');
    assert.strictEqual(res.text, STEP);
    assert.strictEqual(shown, 'Hello from the shop');
  });
});

test('Groq, whose JSON mode may not stream, is asked for the whole step in JSON mode', async () => {
  await withFetch(openAiStyleReply, async (seen) => {
    const chunks = [];
    const res = await adapters.stream({
      provider: 'groq',
      model: 'llama-3.3-70b-versatile',
      apiKey: 'placeholder-not-a-key',
      systemPrompt: 'Respond in STRICT JSON ONLY.',
      prompt: 'Say hello',
      responseJson: true,
      onDelta: (c) => chunks.push(c),
    });
    assert.strictEqual(seen.length, 1);
    assert.ok(!seen[0].body.stream, 'the request must not ask for a stream');
    assert.strictEqual(seen[0].body.response_format?.type, 'json_object');
    assert.deepStrictEqual(chunks, [STEP], 'the whole step is passed on in one piece');
    assert.strictEqual(res.text, STEP);
  });
});

test('a plain (non-JSON) answer from Groq still streams', async () => {
  await withFetch(openAiStyleReply, async (seen) => {
    const chunks = [];
    await adapters.stream({ provider: 'groq', model: 'llama-3.3-70b-versatile', apiKey: 'placeholder-not-a-key', prompt: 'Tell a story', onDelta: (c) => chunks.push(c) });
    assert.strictEqual(seen[0].body.stream, true);
    assert.ok(!seen[0].body.response_format);
    assert.ok(chunks.length >= 2);
  });
});

for (const [name, fn] of tests) {
  try {
    await fn();
    passed++;
    console.log(`  \u2713 ${name}`);
  } catch (err) {
    failed++;
    console.log(`  \u2717 ${name}\n      ${String(err?.stack || err?.message || err).split('\n').slice(0, 6).join('\n      ')}`);
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
