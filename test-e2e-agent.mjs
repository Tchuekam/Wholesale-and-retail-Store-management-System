/**
 * Real-browser suite for the AI agent screen (Ask Magida, /admin/copilot).
 *
 *   cd frontend && npm run build      # the server serves frontend/dist
 *   DATABASE_URL=postgresql://... node test-e2e-agent.mjs
 *
 * Starts the real server on a database of its own, with the OpenAI, Anthropic
 * and Gemini APIs replaced by the local stand-ins in backend/test-support,
 * signs in through the sign-in screen and drives the chat screen in Chromium:
 *
 *   1. an answer streams in piece by piece, and is still there after a reload
 *   2. a request that changes the store runs its tool once and says what it did;
 *      an answer that needed a tool streams in too, shows as a real table and
 *      bold text, and its steps are labelled in plain words
 *   3. Stop ends the answer as Cancelled and closes the provider request
 *   4. a reload in the middle of an answer never leaves it on "Thinking…", and
 *      Retry then answers in place without the question appearing twice
 *   5. a change that needs approval shows what will change; Approve runs it once
 *   6. the user's own key (BYOK): a refused key is not saved; a good one is
 *      validated, saved, only ever shown masked, used for the next answer, and
 *      removed
 *   7. a provider outage ends as Failed with Retry, and Retry answers in place
 *   8. two conversations answered at the same time stay apart
 *   9. deleting a conversation removes it from the hub; a delete that cannot
 *      reach the hub puts it back and says so
 *  10. an expired session sends the user to sign in instead of failing silently
 *
 * No real provider is called: this proves the screen and the hub, not that a
 * live provider accepts today's request.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
if (!process.env.DATABASE_URL) {
  console.log('SKIP: DATABASE_URL is not set; this suite needs a PostgreSQL server.');
  process.exit(0);
}
if (!fs.existsSync(path.join(ROOT, 'frontend', 'dist', 'index.html'))) {
  console.error('frontend/dist is missing: run "npm run build" in frontend first.');
  process.exit(2);
}

const { startAgentHub } = await import('./backend/test-support/agentHarness.mjs');
const { defaultBrain } = await import('./backend/test-support/mockAiProviders.mjs');
const requireFrontend = createRequire(path.join(ROOT, 'frontend', 'package.json'));
const requireBackend = createRequire(path.join(ROOT, 'backend', 'package.json'));
let chromium;
try {
  ({ chromium } = requireFrontend('playwright'));
} catch {
  ({ chromium } = await import('playwright'));
}
const jwt = requireBackend('jsonwebtoken');

// ---------------------------------------------------------------------------
let passed = 0;
let failed = 0;
function check(label, ok, detail = '') {
  if (ok) {
    passed++;
    console.log(`  \u2713 ${label}`);
  } else {
    failed++;
    const d = typeof detail === 'string' ? detail : JSON.stringify(detail);
    console.log(`  \u2717 ${label}${d ? ` — ${d.slice(0, 600)}` : ''}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PLATFORM_KEY = 'sk-platform-e2e-agent-1';
const USER_KEY = 'sk-ant-api03-e2e-user-key-7Q2x';

const hub = await startAgentHub({
  label: 'e2e_agent',
  env: { OPENAI_API_KEYS: PLATFORM_KEY, OPENAI_MODEL: 'gpt-4.1-mini', OPENAI_BACKUP_MODELS: 'gpt-4o-mini' },
});

// One brain for the whole run: each flow registers what the model says to
// its own question, everything else gets the stand-in's default behaviour.
const scripts = [];
const script = (match, turn) => scripts.push({ match, turn });
hub.mock.setBrain((ctx) => {
  const request = (ctx.promptText.split('USER REQUEST:').pop() || '').split('\n\n')[0];
  const obs = ctx.promptText.includes('TOOL OBSERVATIONS:') ? ctx.promptText.split('TOOL OBSERVATIONS:').pop() : '';
  for (const s of scripts) {
    if (s.match.test(request)) {
      const t = s.turn({ ...ctx, request, obs });
      if (t) return t;
    }
  }
  return defaultBrain(ctx);
});
const final = (reply) => ({ text: JSON.stringify({ action: 'final', reply, spoken_reply: reply, suggestions: [] }) });
// A plain (not JSON) call is either the quick-chat path, which offers the
// hand-over token, or the summary written after tools ran, which does not.
const plain = ({ promptText }, summary) => ({ text: promptText.includes('[[NEEDS_TOOLS]]') ? '[[NEEDS_TOOLS]]' : summary });
const tool = (name, args) => ({ text: JSON.stringify({ action: 'tool', tool: name, args, thought: 'needed' }) });
const logSince = (mark, filter = () => true) => hub.mock.log.slice(mark).filter(filter);

const db = async (sql, params = []) => (await hub.db(sql, params)).rows;
const turnRows = (question) =>
  db(
    `SELECT m.role, m.status, m.content, m.client_turn_id, m.conversation_id
       FROM agent_messages m
      WHERE m.conversation_id IN (SELECT conversation_id FROM agent_messages WHERE role = 'user' AND content = $1)
      ORDER BY m.created_at, m.id`,
    [question]
  );

let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e?.message || e)));

  // --- sign in through the real screen --------------------------------------
  await page.goto(`${hub.base}/login`);
  await page.getByText('Sign in with email and password').click();
  await page.locator('input[type=email], input[type=text]').first().fill(hub.owner.email);
  await page.locator('input[type=password]').first().fill(hub.owner.password);
  await page.locator('button[type=submit]').first().click();
  await page.waitForURL(/\/admin/, { timeout: 15_000 });

  const composer = () => page.getByPlaceholder('Ask me anything or delegate a business task…');
  async function openAgent(p = page) {
    await p.goto(`${hub.base}/admin/copilot`);
    await p.getByPlaceholder('Ask me anything or delegate a business task…').waitFor({ timeout: 15_000 });
  }
  async function ask(text, p = page) {
    await p.getByPlaceholder('Ask me anything or delegate a business task…').fill(text);
    await p.getByRole('button', { name: 'Send', exact: true }).click();
  }
  const assistantBubbles = (p = page) => p.locator('[data-message-role="assistant"]');
  const lastAnswer = (p = page) => assistantBubbles(p).last();
  async function waitForAnswerStatus(status, { p = page, timeout = 20_000 } = {}) {
    try {
      await p.waitForFunction(
        (s) => {
          const all = document.querySelectorAll('[data-message-role="assistant"]');
          const last = all[all.length - 1];
          return Boolean(last && last.getAttribute('data-message-status') === s);
        },
        status,
        { timeout, polling: 100 }
      );
      return true;
    } catch {
      return false;
    }
  }
  async function openThread(title) {
    const item = page.locator('[role="button"]', { hasText: title }).first();
    if (!(await item.isVisible().catch(() => false))) {
      await page.getByRole('button', { name: 'Toggle chat history' }).first().click();
    }
    await item.click();
  }

  await openAgent();

  // --- 1. streaming, then the saved conversation after a reload ---------------
  console.log('\n[1] Streaming and restoring a conversation');
  const q1 = 'What is the capital of Cameroon?';
  const a1 = 'Yaoundé is the capital of Cameroon. Douala is its largest city and its main port, on the Wouri estuary, and most imports arrive there.';
  script(/capital of Cameroon/i, ({ json }) => (json ? final(a1) : { text: a1, gapMs: 350 }));
  await ask(q1);
  const seen = new Set();
  const streamStarted = Date.now();
  while (Date.now() - streamStarted < 15_000) {
    const txt = ((await lastAnswer().innerText().catch(() => '')) || '').trim();
    if (txt.includes('Yaound')) seen.add(txt.slice(0, 400));
    if (txt.includes('most imports arrive there')) break;
    await sleep(60);
  }
  const partials = [...seen].filter((t) => !t.includes('most imports arrive there'));
  check('the answer appears piece by piece while it streams', partials.length >= 2, `distinct partial renders: ${partials.length}`);
  check('the whole answer arrives', await waitForAnswerStatus('completed'), await lastAnswer().innerText().catch(() => ''));
  const rows1 = await turnRows(q1);
  check(
    'the hub saved the question and the completed answer',
    rows1.length === 2 && rows1[0].role === 'user' && rows1[1].role === 'assistant' && rows1[1].status === 'completed' && rows1[1].content.includes('most imports arrive there'),
    rows1.map((r) => `${r.role}:${r.status}`)
  );
  await page.reload();
  await composer().waitFor({ timeout: 15_000 });
  await openThread(q1);
  let restored = false;
  try {
    await page.waitForFunction((t) => document.body.innerText.includes(t), 'most imports arrive there', { timeout: 8000 });
    restored = true;
  } catch {}
  check('after a reload, opening the conversation shows the question and the answer', restored && (await page.getByText(q1).count()) >= 1);

  // --- 2. a request that changes the store -------------------------------------
  console.log('\n[2] A request that changes the store');
  await page.getByRole('button', { name: 'New chat' }).first().click();
  const q2 = 'Log 1200 for a moto taxi to the market';
  script(/moto taxi to the market/i, (ctx) => {
    const { json, obs } = ctx;
    if (!json) return plain(ctx, 'Recorded 1200 XAF for the moto taxi to the market.');
    if (!obs) return tool('create_expense', { amount: 1200, category: 'Transport', description: 'Moto taxi to the market' });
    return final(/"error"/.test(obs) ? 'I could not record that expense.' : 'Recorded 1200 XAF for the moto taxi to the market.');
  });
  const mark2 = hub.mock.log.length;
  await ask(q2);
  const done2 = await waitForAnswerStatus('completed');
  const text2 = await lastAnswer().innerText().catch(() => '');
  check('the answer says what was recorded', done2 && text2.includes('Recorded 1200 XAF'), text2.slice(0, 300));
  check('the hand-over to the tools is never shown', !/NEEDS_TOOLS|"action"/.test(text2), text2.slice(0, 300));
  const exp2 = await db("SELECT count(*)::int AS n FROM expenses WHERE description = 'Moto taxi to the market'");
  check('the expense exists exactly once', exp2[0].n === 1, exp2[0]);
  check('the model was asked for the tool step in JSON mode', logSince(mark2).some((e) => e.provider === 'openai' && /response_format/.test(JSON.stringify(e.body || {}))), logSince(mark2).length);

  // An answer written from a tool's figures streams in as well, and its
  // Markdown shows as formatting, not as "**" and "|---|".
  await page.getByRole('button', { name: 'New chat' }).first().click();
  const q2b = 'Compare my best sellers this week for the review';
  const a2b =
    'Your best seller this week is **Riz Parfumé 25kg**, well ahead of the rest.\n\n| Product | Sold | Revenue |\n|---|--:|--:|\n| Riz Parfumé 25kg | 12 | 300,000 XAF |\n| Huile 5L | 7 | 49,000 XAF |\n\n- Reorder rice before Friday, when the market is busiest.';
  script(/best sellers this week for the review/i, (ctx) => {
    const { json, obs } = ctx;
    if (!json) return plain(ctx, a2b);
    if (!obs) return tool('get_sales_report', { period: 'week' });
    // A short spoken version, as models write it, so the reply itself spans
    // the stand-in's chunks and arrives in several pieces.
    return {
      text: JSON.stringify({ action: 'final', reply: a2b, spoken_reply: 'Rice is your best seller this week.', suggestions: [] }),
      gapMs: 300,
    };
  });
  await ask(q2b);
  const seen2b = new Set();
  const started2b = Date.now();
  while (Date.now() - started2b < 15_000) {
    const txt = ((await lastAnswer().innerText().catch(() => '')) || '').trim();
    if (txt.includes('Your best seller')) seen2b.add(txt.slice(0, 400));
    if (txt.includes('market is busiest')) break;
    await sleep(60);
  }
  check(
    'an answer that needed a tool appears piece by piece too',
    [...seen2b].filter((t) => !t.includes('market is busiest')).length >= 2,
    `distinct partial renders: ${seen2b.size}`
  );
  check('…and finishes as completed', await waitForAnswerStatus('completed'));
  const shown2b = await lastAnswer().innerText().catch(() => '');
  check('…without any of the JSON the model wrote', !/"action"|"reply"|\{|\}/.test(shown2b), shown2b.slice(0, 300));
  const md2b = lastAnswer().locator('[data-markdown]');
  check(
    'the table is a real table',
    (await md2b.locator('table').count()) === 1 && (await md2b.locator('th').first().innerText()).trim() === 'Product' && (await md2b.locator('tbody tr').count()) === 2
  );
  check('bold text is bold, and no Markdown marks are left', (await md2b.locator('strong', { hasText: 'Riz Parfumé 25kg' }).count()) === 1 && !/\*\*|\|---|--:/.test(shown2b), shown2b.slice(0, 300));
  check('the list is a real list', (await md2b.locator('li', { hasText: 'Reorder rice before Friday' }).count()) === 1);
  const step2b = lastAnswer().locator('[data-agent-step="sales"]');
  check(
    'the step it took is labelled in plain words, not by its code name',
    (await step2b.count()) === 1 && /Checking sales/.test(await step2b.innerText()) && !/get_sales_report/.test(shown2b),
    { steps: await lastAnswer().locator('[data-agent-step]').allInnerTexts().catch(() => []) }
  );
  check(
    'the technical details (model, tokens, time) stay out of the way until asked for',
    (await lastAnswer().locator('[data-answer-details]').count()) === 0 && !/\d+ms\b|\btokens?\b|\btok\b|gpt-/.test(shown2b),
    shown2b.slice(-200)
  );
  await lastAnswer().locator('[data-answer-details-toggle]').click();
  check('…and the details button shows which AI answered', /gpt-4\.1-mini/.test(await lastAnswer().locator('[data-answer-details]').innerText().catch(() => '')));

  // --- 3. Stop ------------------------------------------------------------------
  console.log('\n[3] Stop');
  await page.getByRole('button', { name: 'New chat' }).first().click();
  // A free-form question is streamed straight from the provider.
  const q3 = 'Tell me a long story about a clever tortoise and a drum';
  const story = Array.from({ length: 14 }, (_, i) => `Part ${i + 1} of the story goes on about the tortoise, the drum and the village.`).join(' ');
  script(/clever tortoise and a drum/i, ({ json }) => (json ? final(story) : { text: story, gapMs: 700 }));
  const mark3 = hub.mock.log.length;
  await ask(q3);
  await page.waitForFunction(() => {
    const all = document.querySelectorAll('[data-message-role="assistant"]');
    return all.length && all[all.length - 1].innerText.includes('Part 1');
  }, null, { timeout: 15_000 });
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  check('the answer is marked Cancelled', await waitForAnswerStatus('cancelled', { timeout: 8000 }), await lastAnswer().getAttribute('data-message-status'));
  check('the screen says Cancelled', (await lastAnswer().innerText()).includes('Cancelled'));
  let upstreamClosed = false;
  for (let i = 0; i < 40 && !upstreamClosed; i++) {
    upstreamClosed = logSince(mark3).some((e) => e.clientClosed);
    if (!upstreamClosed) await sleep(100);
  }
  check('the provider request was closed, not left running', upstreamClosed, logSince(mark3).map((e) => ({ completed: e.completed, clientClosed: e.clientClosed })));
  let rows3 = [];
  for (let i = 0; i < 30; i++) {
    rows3 = await turnRows(q3);
    if (rows3.find((r) => r.role === 'assistant')?.status === 'cancelled') break;
    await sleep(100);
  }
  check('the hub saved the answer as cancelled', rows3.find((r) => r.role === 'assistant')?.status === 'cancelled', rows3.map((r) => `${r.role}:${r.status}`));
  check('the composer is ready again', await page.getByRole('button', { name: 'Send', exact: true }).isVisible());

  // A question about the store goes through the tool loop: Stop while it is still thinking.
  await page.getByRole('button', { name: 'New chat' }).first().click();
  const q3b = 'Explain how to count the stock at closing time';
  script(/count the stock at closing time/i, ({ json }) => (json ? { ...final('Count one shelf at a time.'), delayMs: 15_000 } : { text: 'Count one shelf at a time.', delayMs: 15_000 }));
  const mark3b = hub.mock.log.length;
  await ask(q3b);
  let thinkingStop = false;
  try {
    await page.getByRole('button', { name: 'Stop', exact: true }).waitFor({ timeout: 8000 });
    for (let i = 0; i < 40 && logSince(mark3b).length === 0; i++) await sleep(100);
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    thinkingStop = true;
  } catch {}
  check('Stop is offered while the answer is still being worked out', thinkingStop);
  check('…and ends it as Cancelled', await waitForAnswerStatus('cancelled', { timeout: 8000 }), await lastAnswer().getAttribute('data-message-status').catch(() => null));
  let thinkingClosed = false;
  for (let i = 0; i < 40 && !thinkingClosed; i++) {
    thinkingClosed = logSince(mark3b).length > 0 && logSince(mark3b).every((e) => e.clientClosed || e.completed);
    if (!thinkingClosed) await sleep(100);
  }
  check('…closing the provider request', thinkingClosed && logSince(mark3b).some((e) => e.clientClosed), logSince(mark3b).map((e) => ({ completed: e.completed, clientClosed: e.clientClosed })));

  // --- 4. reload in the middle of an answer, then Retry ---------------------------
  console.log('\n[4] Reload during an answer, then Retry');
  await page.getByRole('button', { name: 'New chat' }).first().click();
  const q4 = 'Tell me a folk tale about the hare and the elephant';
  const a4 = Array.from({ length: 10 }, (_, i) => `Step ${i + 1}: the hare runs ahead and the elephant follows slowly.`).join(' ');
  let q4Calls = 0;
  script(/hare and the elephant/i, ({ json }) => {
    q4Calls += 1;
    if (json) return final(a4);
    // The first attempt is slow, so the page can be reloaded in the middle of it.
    return q4Calls === 1 ? { text: a4, gapMs: 900 } : { text: a4, gapMs: 20 };
  });
  await ask(q4);
  await page.waitForFunction(() => {
    const all = document.querySelectorAll('[data-message-role="assistant"]');
    return all.length && all[all.length - 1].innerText.includes('Step 1');
  }, null, { timeout: 15_000 });
  await page.reload();
  await composer().waitFor({ timeout: 15_000 });
  await openThread(q4);
  const settled = await page
    .waitForFunction(() => {
      const all = document.querySelectorAll('[data-message-role="assistant"]');
      const last = all[all.length - 1];
      return Boolean(last && last.getAttribute('data-message-status') !== 'streaming');
    }, null, { timeout: 15_000, polling: 200 })
    .then(() => true)
    .catch(() => false);
  const status4 = await lastAnswer().getAttribute('data-message-status').catch(() => null);
  check('after the reload the answer is not left on "Thinking…"', settled && status4 !== 'streaming', status4);
  const retry4 = lastAnswer().getByRole('button', { name: 'Retry' });
  check('the interrupted answer offers Retry', await retry4.isVisible().catch(() => false), status4);
  if (await retry4.isVisible().catch(() => false)) {
    await retry4.click();
    check('Retry answers in place', await waitForAnswerStatus('completed'), await lastAnswer().getAttribute('data-message-status'));
    check('the full answer is shown', (await lastAnswer().innerText()).includes('Step 10'));
    const rows4 = await turnRows(q4);
    check(
      'the question is saved once, with one answer',
      rows4.filter((r) => r.role === 'user').length === 1 && rows4.filter((r) => r.role === 'assistant').length === 1 && rows4.at(-1).status === 'completed',
      rows4.map((r) => `${r.role}:${r.status}`)
    );
    check('the screen shows the question once', (await page.locator('[data-message-role="user"]', { hasText: q4 }).count()) === 1);
  }

  // --- 5. approval ------------------------------------------------------------------
  console.log('\n[5] A change that needs approval');
  const created = await hub.api('/products', { method: 'POST', token: hub.ownerToken, body: { name: 'Riz Parfumé 25kg', price: 20000, cost: 16000, stock_quantity: 12 } });
  check('test product created', created.status < 300, created.body);
  await page.getByRole('button', { name: 'New chat' }).first().click();
  const q5 = 'Set the price of Riz Parfumé to 30000';
  script(/price of Riz Parfumé/i, (ctx) => {
    const { json, obs } = ctx;
    // The answer is written slowly, so Approve is pressed while it is still
    // being written: the finished answer must not bring the buttons back.
    if (!json) {
      return ctx.promptText.includes('[[NEEDS_TOOLS]]')
        ? { text: '[[NEEDS_TOOLS]]' }
        : { text: 'The new price is waiting for your approval. Check the change below, then approve it.', gapMs: 400 };
    }
    if (!obs) return tool('update_product', { name_match: 'Riz Parfumé', price: 30000 });
    return final('The new price is waiting for your approval.');
  });
  await ask(q5);
  let cardShown = false;
  try {
    await page.getByText('Approval required').first().waitFor({ timeout: 20_000 });
    cardShown = true;
  } catch {}
  check('the approval card is shown', cardShown);
  const cardText = cardShown ? await lastAnswer().innerText() : '';
  check('the hand-over token is never shown', !/NEEDS_TOOLS/.test(cardText), cardText.slice(0, 200));
  check('the card shows the old and the new price', /20[\s,.\u202f]?000/.test(cardText) && /30[\s,.\u202f]?000/.test(cardText), cardText.slice(0, 400));
  const before5 = await db("SELECT price::numeric AS price FROM products WHERE name = 'Riz Parfumé 25kg'");
  check('nothing changes before approval', Number(before5[0]?.price) === 20000, before5[0]);
  const approve = page.getByRole('button', { name: /Approve & Run/ }).first();
  if (cardShown) {
    const statusAtApproval = await lastAnswer().getAttribute('data-message-status');
    await approve.click();
    let after5 = [];
    for (let i = 0; i < 50; i++) {
      after5 = await db("SELECT price::numeric AS price FROM products WHERE name = 'Riz Parfumé 25kg'");
      if (Number(after5[0]?.price) === 30000) break;
      await sleep(100);
    }
    check('Approve changes the price', Number(after5[0]?.price) === 30000, after5[0]);
    let buttonsLeft = 1;
    for (let i = 0; i < 50 && buttonsLeft > 0; i++) {
      buttonsLeft = await page.getByRole('button', { name: /Approve & Run/ }).count();
      if (buttonsLeft > 0) await sleep(100);
    }
    check('the approval card is gone once the change has run', buttonsLeft === 0, await lastAnswer().innerText());
    check('the answer says it was done', /Action executed/i.test(await lastAnswer().innerText()));
    check('Approve was pressed while the answer was still being written', statusAtApproval === 'streaming', statusAtApproval);
    const finished5 = await waitForAnswerStatus('completed');
    const after5Text = await lastAnswer().innerText().catch(() => '');
    check(
      '…and once the answer is finished, the card still says it was done, with no buttons',
      finished5 && (await page.getByRole('button', { name: /Approve & Run/ }).count()) === 0 && /Action executed/i.test(after5Text),
      after5Text.slice(0, 400)
    );
    const audit = await db("SELECT count(*)::int AS n FROM products WHERE name = 'Riz Parfumé 25kg' AND price = 30000");
    check('the change ran once', audit[0].n === 1);
  }

  // --- 6. own key (BYOK) --------------------------------------------------------------
  console.log('\n[6] Own key (BYOK)');
  await page.getByRole('button', { name: 'AI settings', exact: true }).first().click();
  await page.getByText('AI providers & your own keys').waitFor({ timeout: 10_000 });
  await page.locator('[role="dialog"] button', { hasText: /Anthropic/ }).first().click();
  const keyInput = page.locator('[role="dialog"] input[type="password"]').first();
  await keyInput.fill('sk-ant-api03-revoked-e2e-key');
  await page.getByRole('button', { name: 'Validate' }).click();
  let refusedShown = false;
  try {
    await page.waitForFunction(() => /refused|invalid|rejected|not valid|unauthor/i.test(document.querySelector('[role="dialog"]')?.innerText || ''), null, { timeout: 10_000 });
    refusedShown = true;
  } catch {}
  check('a refused key is reported as refused', refusedShown, (await page.locator('[role="dialog"]').innerText()).slice(-500));
  const savedAfterRefusal = await db("SELECT count(*)::int AS n FROM ai_provider_credentials WHERE provider = 'anthropic'");
  check('a refused key is not saved', savedAfterRefusal[0].n === 0, savedAfterRefusal[0]);

  await keyInput.fill(USER_KEY);
  await page.getByRole('button', { name: 'Validate' }).click();
  let verified = false;
  try {
    await page.getByText(/Verified with/).first().waitFor({ timeout: 10_000 });
    verified = true;
  } catch {}
  check('a good key is verified with the provider', verified);
  const markSave = hub.mock.log.length;
  await page.getByRole('button', { name: /Save Key|Replace Key/ }).first().click();
  let savedRow = [];
  for (let i = 0; i < 50; i++) {
    savedRow = await db("SELECT * FROM ai_provider_credentials WHERE provider = 'anthropic'");
    if (savedRow.length) break;
    await sleep(100);
  }
  check('the key is saved', savedRow.length === 1, savedRow.length);
  check('the key is stored encrypted, never in plain text', savedRow.length === 1 && !JSON.stringify(savedRow[0]).includes(USER_KEY));
  await sleep(500);
  const dialogText = await page.locator('[role="dialog"]').innerText();
  check('the screen never shows the whole key again', !dialogText.includes(USER_KEY) && !(await page.content()).includes(USER_KEY));
  const storage = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  check('the key is not kept in the browser', !storage.includes(USER_KEY));
  check('saving does not need a second provider call beyond validation', logSince(markSave).filter((e) => e.provider === 'anthropic').length <= 1, logSince(markSave).length);

  // Use it: own key only, Anthropic.
  await page.getByRole('button', { name: 'My own API key' }).click();
  await sleep(400);
  const useBtn = page.getByRole('button', { name: /Use Anthropic|Active provider/ }).first();
  await useBtn.click();
  await sleep(600);
  await page.getByRole('button', { name: 'Close' }).first().click();
  await page.getByRole('button', { name: 'New chat' }).first().click();
  const q6 = 'Which day of the week is busiest for a corner shop?';
  const mark6 = hub.mock.log.length;
  script(/busiest for a corner shop/i, ({ json }) => (json ? final('Saturday is usually the busiest day.') : { text: 'Saturday is usually the busiest day.' }));
  await ask(q6);
  check('the answer arrives on the own key', await waitForAnswerStatus('completed'), await lastAnswer().innerText().catch(() => ''));
  const used6 = logSince(mark6, (e) => e.provider === 'anthropic' || e.provider === 'openai');
  check(
    'it went to Anthropic with the user\u2019s key, not to the platform key',
    used6.length > 0 && used6.every((e) => e.provider === 'anthropic' && e.headers['x-api-key'] === USER_KEY),
    used6.map((e) => `${e.provider}:${e.model}`)
  );

  // Remove it again.
  await page.getByRole('button', { name: 'AI settings', exact: true }).first().click();
  await page.getByText('AI providers & your own keys').waitFor({ timeout: 10_000 });
  await page.locator('[role="dialog"] button', { hasText: /Anthropic/ }).first().click();
  await page.getByRole('button', { name: 'Remove' }).first().click();
  let removed = [];
  for (let i = 0; i < 50; i++) {
    removed = await db("SELECT count(*)::int AS n FROM ai_provider_credentials WHERE provider = 'anthropic'");
    if (removed[0].n === 0) break;
    await sleep(100);
  }
  check('Remove deletes the key on the hub', removed[0].n === 0, removed[0]);
  // Back to developer-managed AI for the rest of the run.
  await page.getByRole('button', { name: 'Magida Managed' }).click();
  await sleep(500);
  await page.getByRole('button', { name: 'Close' }).first().click();
  const prefs = await hub.api('/agent/preferences', { token: hub.ownerToken });
  check('the mode is back to Magida Managed', prefs.body?.preferences?.credential_mode === 'platform' || prefs.body?.credential_mode === 'platform', prefs.body);

  // --- 7. provider outage, then Retry ----------------------------------------------------
  console.log('\n[7] Provider outage, then Retry');
  await page.getByRole('button', { name: 'New chat' }).first().click();
  const q7 = 'Suggest a name for a new bakery corner';
  let outage = true;
  script(/name for a new bakery corner/i, ({ json }) => {
    if (outage) return { status: 503, body: { error: { message: 'The server is overloaded or not ready yet.', type: 'server_error', param: null, code: null } } };
    return json ? final('How about "Pain Doré"?') : { text: 'How about "Pain Doré"?' };
  });
  await ask(q7);
  check('the outage ends as Failed', await waitForAnswerStatus('error'), await lastAnswer().getAttribute('data-message-status'));
  const text7 = await lastAnswer().innerText();
  check('the message is in plain words, with no upstream error text', !/server_error|overloaded or not ready|stack|undefined/i.test(text7), text7.slice(0, 300));
  const retry7 = lastAnswer().getByRole('button', { name: 'Retry' });
  check('a failed answer offers Retry', await retry7.isVisible().catch(() => false));
  outage = false;
  if (await retry7.isVisible().catch(() => false)) {
    await retry7.click();
    check('Retry answers in place', await waitForAnswerStatus('completed'), await lastAnswer().getAttribute('data-message-status'));
    check('the answer is shown', (await lastAnswer().innerText()).includes('Pain Doré'));
    const rows7 = await turnRows(q7);
    check(
      'one question, one answer saved',
      rows7.filter((r) => r.role === 'user').length === 1 && rows7.filter((r) => r.role === 'assistant').length === 1,
      rows7.map((r) => `${r.role}:${r.status}`)
    );
    check('the screen shows the question once', (await page.locator('[data-message-role="user"]', { hasText: q7 }).count()) === 1);
  }

  // --- 8. two conversations at once ----------------------------------------------------------
  console.log('\n[8] Two conversations at the same time');
  const page2 = await context.newPage();
  page2.on('pageerror', (e) => pageErrors.push(String(e?.message || e)));
  await openAgent(page2);
  await page.getByRole('button', { name: 'New chat' }).first().click();
  await page2.getByRole('button', { name: 'New chat' }).first().click();
  const qa = 'Describe the yams aisle in two sentences';
  const qb = 'Describe the cooking oil shelf in two sentences';
  script(/yams aisle/i, ({ json }) => (json ? final('YAMS ANSWER: the yams sit in crates by the door.') : { text: 'YAMS ANSWER: the yams sit in crates by the door. They sell fastest on Saturday.', gapMs: 250 }));
  script(/cooking oil shelf/i, ({ json }) => (json ? final('OIL ANSWER: the oil is on the second shelf.') : { text: 'OIL ANSWER: the oil is on the second shelf. Five-litre cans go first.', gapMs: 250 }));
  await Promise.all([ask(qa, page), ask(qb, page2)]);
  const [doneA, doneB] = await Promise.all([waitForAnswerStatus('completed', { p: page }), waitForAnswerStatus('completed', { p: page2 })]);
  const ta = await lastAnswer(page).innerText();
  const tb = await lastAnswer(page2).innerText();
  check('both answers finish', doneA && doneB);
  check('each answer is in its own conversation', ta.includes('YAMS ANSWER') && !ta.includes('OIL ANSWER') && tb.includes('OIL ANSWER') && !tb.includes('YAMS ANSWER'), { ta: ta.slice(0, 120), tb: tb.slice(0, 120) });
  const ra = await turnRows(qa);
  const rb = await turnRows(qb);
  check(
    'and saved in its own conversation on the hub',
    ra.length === 2 && rb.length === 2 && ra[0].conversation_id !== rb[0].conversation_id && ra[1].content.includes('YAMS') && rb[1].content.includes('OIL'),
    { ra: ra.map((r) => r.role), rb: rb.map((r) => r.role) }
  );
  await page2.close();

  // --- 9. deleting a conversation ----------------------------------------------------------------
  console.log('\n[9] Deleting a conversation');
  const convOf = async (q) => (await turnRows(q))[0]?.conversation_id;
  async function deleteFromSidebar(title) {
    const item = page.locator('[role="button"]', { hasText: title }).first();
    if (!(await item.isVisible().catch(() => false))) await page.getByRole('button', { name: 'Toggle chat history' }).first().click();
    await item.hover();
    await item.getByRole('button', { name: 'Delete chat' }).click();
  }
  const conv1 = await convOf(q1);
  // The hub cannot be reached: the conversation stays, and the screen says so.
  await page.route('**/api/agent/conversations/**', (route) => (route.request().method() === 'DELETE' ? route.abort('internetdisconnected') : route.continue()));
  await deleteFromSidebar(q1);
  let putBack = false;
  try {
    await page.getByText('The chat could not be deleted').first().waitFor({ timeout: 8000 });
    putBack = await page.locator('[role="button"]', { hasText: q1 }).first().isVisible();
  } catch {}
  check('a delete that cannot reach the hub puts the conversation back and says so', putBack);
  check('…and it is still on the hub', (await db('SELECT count(*)::int AS n FROM agent_conversations WHERE id = $1', [conv1]))[0].n === 1);
  await page.unroute('**/api/agent/conversations/**');
  await deleteFromSidebar(q1);
  let goneFromHub = false;
  for (let i = 0; i < 50 && !goneFromHub; i++) {
    goneFromHub = (await db('SELECT count(*)::int AS n FROM agent_conversations WHERE id = $1', [conv1]))[0].n === 0;
    if (!goneFromHub) await sleep(100);
  }
  check('deleting a conversation removes it from the hub, with its messages', goneFromHub && (await db('SELECT count(*)::int AS n FROM agent_messages WHERE conversation_id = $1', [conv1]))[0].n === 0);
  await page.reload();
  await composer().waitFor({ timeout: 15_000 });
  await sleep(1500);
  check('…and it does not come back after a reload', (await page.locator('[role="button"]', { hasText: q1 }).count()) === 0);

  // --- 10. expired session ---------------------------------------------------------------------
  console.log('\n[10] Expired session');
  const claims = jwt.decode(hub.ownerToken);
  const { exp, iat, ...rest } = claims;
  const expired = jwt.sign({ ...rest, iat: Math.floor(Date.now() / 1000) - 7200, exp: Math.floor(Date.now() / 1000) - 60 }, hub.jwtSecret, { algorithm: 'HS256' });
  await page.evaluate((tok) => localStorage.setItem('auth_token', tok), expired);
  const mark9 = hub.mock.log.length;
  await page.getByRole('button', { name: 'New chat' }).first().click();
  await ask('What is the weather like in Limbe today?').catch(() => {});
  let signedOut = false;
  try {
    await page.waitForURL(/\/login|\/welcome|\/$/, { timeout: 10_000 });
    signedOut = true;
  } catch {}
  check('an expired session ends at the sign-in screen', signedOut, page.url());
  check('no provider was called with the expired session', logSince(mark9).length === 0, logSince(mark9).length);

  check('no uncaught errors on the page', pageErrors.length === 0, pageErrors.slice(0, 3));
} catch (err) {
  failed++;
  console.log(`  \u2717 suite threw: ${err.stack}`);
  console.log(`--- server log (tail) ---\n${hub.log.slice(-4000)}`);
} finally {
  await browser?.close().catch(() => {});
  await hub.stop();
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
