import assert from 'node:assert';
import { createRequire } from 'node:module';

// =============================================================================
//  UNIT SUITE: reading a provider's "too many requests" answer correctly
//
//  Found in a live run against Google Gemini on 26 Dec 2026: a free-tier key
//  that had used its 20 requests of the day for gemini-4-hydrogen got
//  "OpenAI is rate-limiting requests. Please retry in about 60s", when Google
//  had said the allowance resets in about 18 hours. Google words every quota
//  error "You exceeded your current quota", whether the limit is per minute
//  (wait a few seconds) or per day (this model is done until tomorrow; the
//  key's other models are not); only the error's details tell them apart.
//  The per-day body below is the one Google sent; the per-minute one has the
//  same shape with the per-minute quota id.
// =============================================================================

const require = createRequire(import.meta.url);
process.env.DATABASE_URL ||= 'postgresql://unused:unused@127.0.0.1:1/unused';
const E = require('./lib/ai/errors.js');
const { AIFallbackPool } = require('./lib/aiFallbackPool.js');

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  \u2713 ${name}`);
  } catch (err) {
    failed++;
    console.log(`  \u2717 ${name}\n      ${String(err?.message || err).split('\n').join('\n      ')}`);
  }
}

const HOUR = 60 * 60 * 1000;

function googleQuota(scope, model = 'gemini-4-hydrogen') {
  const perDay = scope === 'day';
  const description = perDay
    ? 'Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits.'
    : 'Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits.';
  return {
    error: {
      code: 429,
      message: `You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://aistudio.google.com/rate-limit. \n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: ${perDay ? 20 : 5}, model: ${model}, description: ${description}\nPlease retry in ${perDay ? '18h2m37.466067507s' : '17.2s'}.`,
      status: 'RESOURCE_EXHAUSTED',
      details: [
        { '@type': 'type.googleapis.com/google.rpc.Help', links: [{ description: 'Learn more about Gemini API quotas', url: 'https://aistudio.google.com/docs/rate-limits' }] },
        {
          '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
          violations: [
            {
              description,
              quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests',
              quotaId: perDay ? 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' : 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier',
              quotaDimensions: { model, location: 'global' },
              quotaValue: perDay ? '20' : '5',
            },
          ],
        },
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: perDay ? '64957s' : '17s' },
      ],
    },
  };
}

/** What an adapter does with a non-2xx answer. */
const fromBody = (provider, model, status, body, headers = null) =>
  E.normalizeProviderError(null, { provider, model, status, headers, rawMessage: E.errorBodyMessage(body, `HTTP ${status}`), errorBody: body });

test('Gemini: a used-up daily allowance is a daily quota, with Google’s own wait, in plain words', () => {
  const err = fromBody('gemini', 'gemini-4-hydrogen', 429, googleQuota('day'));
  assert.strictEqual(err.code, E.ERROR_CODES.QUOTA_EXCEEDED);
  assert.strictEqual(err.quotaScope, 'day');
  assert.strictEqual(err.freeTier, true);
  assert.strictEqual(err.retryAfterMs, 64957 * 1000);
  assert.strictEqual(
    err.userMessage,
    "You've used today's free Google Gemini allowance for gemini-4-hydrogen. It resets in about 18 hours. To keep going now, choose another model in AI settings or turn on billing for your Google Gemini account."
  );
  assert.ok(!/rate-limit|60s|billing balance/i.test(err.userMessage));
});

test('…in French too', () => {
  const err = fromBody('gemini', 'gemini-4-hydrogen', 429, googleQuota('day'));
  assert.strictEqual(
    E.userMessageFor(err, 'fr'),
    'Vous avez utilisé l’allocation gratuite du jour de Google Gemini pour gemini-4-hydrogen. Elle se renouvelle dans environ 18 heures. Pour continuer dès maintenant, choisissez un autre modèle dans les Réglages IA ou activez la facturation sur votre compte Google Gemini.'
  );
});

test('…and the same body wrapped in an array, as Google’s OpenAI-compatible endpoint sends it', () => {
  const err = fromBody('openai', 'gemini-4-hydrogen', 429, [googleQuota('day')]);
  assert.strictEqual(err.code, E.ERROR_CODES.QUOTA_EXCEEDED);
  assert.strictEqual(err.quotaScope, 'day');
  assert.strictEqual(err.retryAfterMs, 64957 * 1000);
  assert.ok(err.message.startsWith('You exceeded your current quota'), 'the provider’s text is kept for the logs');
});

test('Gemini: a per-minute limit is a short wait, not a billing problem', () => {
  const err = fromBody('gemini', 'gemini-3.8-flash', 429, googleQuota('minute', 'gemini-3.8-flash'));
  assert.strictEqual(err.code, E.ERROR_CODES.RATE_LIMITED);
  assert.strictEqual(err.quotaScope, 'minute');
  assert.strictEqual(err.retryAfterMs, 17000);
  assert.strictEqual(err.retryable, true);
  assert.strictEqual(err.userMessage, 'Google Gemini is getting more requests than this key allows right now. Try again in 17 seconds.');
});

test('a wait given only in the message is read too', () => {
  const err = E.normalizeProviderError(null, { provider: 'gemini', model: 'm', status: 429, rawMessage: 'Resource exhausted. Please retry in 41.62s.' });
  assert.strictEqual(err.code, E.ERROR_CODES.RATE_LIMITED);
  assert.strictEqual(err.retryAfterMs, 41620);
});

test('a Retry-After header still wins over the body', () => {
  const headers = new Headers({ 'retry-after': '3' });
  const err = fromBody('gemini', 'm', 429, googleQuota('minute'), headers);
  assert.strictEqual(err.retryAfterMs, 3000);
});

test('billing exhaustion stays a billing problem (OpenAI insufficient_quota, Claude credit balance)', () => {
  const openai = fromBody('openai', 'gpt-4.1-mini', 429, {
    error: { message: 'You exceeded your current quota, please check your plan and billing details.', type: 'insufficient_quota', param: null, code: 'insufficient_quota' },
  });
  assert.strictEqual(openai.code, E.ERROR_CODES.QUOTA_EXCEEDED);
  assert.strictEqual(openai.quotaScope, null);
  assert.ok(/run out of credit or reached its spending limit/.test(openai.userMessage), openai.userMessage);
  const claude = fromBody('anthropic', 'claude-sonnet-4-5', 400, {
    type: 'error',
    error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.' },
  });
  assert.strictEqual(claude.code, E.ERROR_CODES.QUOTA_EXCEEDED);
  assert.strictEqual(claude.quotaScope, null);
});

test('durations and waits read the way people say them', () => {
  assert.strictEqual(E.parseDurationMs('18h2m37.466067507s'), 64957466);
  assert.strictEqual(E.parseDurationMs('64957s'), 64957000);
  assert.strictEqual(E.parseDurationMs('1m30s'), 90000);
  assert.strictEqual(E.parseDurationMs('2s'), 2000);
  assert.strictEqual(E.parseDurationMs('soon'), null);
  assert.strictEqual(E.humanWait(2000), '2 seconds');
  assert.strictEqual(E.humanWait(17000), '17 seconds');
  assert.strictEqual(E.humanWait(41620), '42 seconds', 'rounded up, so a retry made on time is not refused');
  assert.strictEqual(E.humanWait(5 * 60 * 1000), 'about 5 minutes');
  assert.strictEqual(E.humanWait(64957000), 'about 18 hours');
  assert.strictEqual(E.humanWait(64957000, 'fr'), 'environ 18 heures');
  assert.strictEqual(E.humanWait(1000, 'fr'), '1 seconde');
  assert.strictEqual(E.humanWait(90 * 1000), 'about 2 minutes');
});

test('every error has an English and a French message with no raw provider text', () => {
  for (const code of Object.values(E.ERROR_CODES)) {
    const err = new E.AIProviderError({ code, provider: 'gemini', model: 'gemini-4-hydrogen', message: 'RAW-UPSTREAM-TEXT', retryAfterMs: 30000 });
    const en = E.userMessageFor(err, 'en');
    const fr = E.userMessageFor(err, 'fr');
    assert.ok(en && fr && en !== fr, `${code}: ${en} / ${fr}`);
    assert.ok(!/RAW-UPSTREAM-TEXT/.test(en + fr), code);
  }
});

// --- What the shared (developer-funded) pool does with them -------------------

function poolWithOneGeminiKey() {
  const pool = new AIFallbackPool();
  const state = { provider: 'gemini', index: 1, masked: 'AIza...', fingerprint: 'fp-test', key: 'AIza-test', failures: 0, cooldownUntil: 0, authFailedUntil: 0, lastUsed: 0, lastError: null };
  return { pool, state };
}
const modelCooldownLeft = (pool, state, model) => (pool.modelCooldowns.get(pool._modelSlotKey(state.provider, state, model)) || 0) - Date.now();

test('pool: a per-minute limit rests that model for Google’s wait, not for 30 minutes', () => {
  const { pool, state } = poolWithOneGeminiKey();
  const warn = console.warn;
  console.warn = () => {};
  try {
    pool._recordFailure(state, fromBody('gemini', 'gemini-3.8-flash', 429, googleQuota('minute', 'gemini-3.8-flash')), true, 'gemini-3.8-flash');
  } finally {
    console.warn = warn;
  }
  const left = modelCooldownLeft(pool, state, 'gemini-3.8-flash');
  assert.ok(left > 10_000 && left <= 17_000, `cooldown ${left} ms`);
  assert.strictEqual(state.authFailedUntil, 0, 'the key itself is not out of service');
});

test('pool: a daily limit rests that model until Google’s reset (at most a day), the key stays usable', () => {
  const { pool, state } = poolWithOneGeminiKey();
  const warn = console.warn;
  console.warn = () => {};
  try {
    pool._recordFailure(state, fromBody('gemini', 'gemini-4-hydrogen', 429, googleQuota('day')), true, 'gemini-4-hydrogen');
  } finally {
    console.warn = warn;
  }
  const left = modelCooldownLeft(pool, state, 'gemini-4-hydrogen');
  assert.ok(left > 17 * HOUR && left <= 24 * HOUR, `cooldown ${left} ms`);
  assert.strictEqual(state.authFailedUntil, 0);
  assert.strictEqual(pool._isSlotAvailable('gemini', state, 'gemini-3.8-flash'), true, 'another model of the key can still be chosen');
  assert.strictEqual(pool._isSlotAvailable('gemini', state, 'gemini-4-hydrogen'), false);
});

test('pool: within one request, a rejected or out-of-credit key is not called again for its other models', () => {
  const pool = new AIFallbackPool();
  const stepState = { deadKeys: new Set() };
  const step = (model) => ({ provider: 'openai', model, fingerprint: 'fp-user', source: 'user_byok' });
  const warn = console.warn;
  console.warn = () => {};
  try {
    pool._recordStepFailure(step('gpt-4.1-mini'), new E.AIProviderError({ code: E.ERROR_CODES.INVALID_KEY, provider: 'openai', status: 401 }), stepState);
  } finally {
    console.warn = warn;
  }
  assert.deepStrictEqual(pool._skipPlanStep(step('gpt-4o-mini'), stepState, false), { recorded: true }, 'passed over: the failure that says why is already recorded');
  assert.deepStrictEqual(pool._skipPlanStep(step('gpt-4o-mini'), stepState, true), { recorded: true }, 'even as the last step: its answer is already known');
  assert.strictEqual(pool._skipPlanStep({ ...step('gpt-4o-mini'), fingerprint: 'fp-other' }, stepState, false), null, 'another key is still tried');
});

test('pool: a model of a user’s key that used its daily allowance is passed over while others remain', () => {
  const pool = new AIFallbackPool();
  const s = (model) => ({ provider: 'gemini', model, fingerprint: 'fp-user', source: 'user_byok' });
  pool._recordByokFailure('gemini', 'fp-user', 'gemini-4-hydrogen', fromBody('gemini', 'gemini-4-hydrogen', 429, googleQuota('day')));
  const stepState = { deadKeys: new Set() };
  assert.deepStrictEqual(
    pool._skipPlanStep(s('gemini-4-hydrogen'), stepState, false),
    { code: 'quota_exceeded', quotaScope: 'day' },
    'passed over, with the reason the answer gives for the switch'
  );
  assert.strictEqual(pool._skipPlanStep(s('gemini-4-hydrogen'), stepState, true), null, 'the last option is still tried');
  assert.strictEqual(pool._skipPlanStep(s('gemini-3.8-flash'), stepState, false), null);
  const left = pool.byokCooldowns.get('gemini:fp-user:gemini-4-hydrogen') - Date.now();
  assert.ok(left > 17 * HOUR && left <= 24 * HOUR, `cooldown ${left} ms`);
});

test('pool: a shared-key model is passed over only once it failed in the same answer', () => {
  const { pool, state } = poolWithOneGeminiKey();
  const step = (model) => ({ provider: 'gemini', model, source: 'platform', keyState: state, keyId: 'platform:gemini:1', fingerprint: state.fingerprint });
  const planBefore = { steps: [] };
  const warn = console.warn;
  console.warn = () => {};
  try {
    pool._recordFailure(state, fromBody('gemini', 'gemini-4-hydrogen', 429, googleQuota('day')), true, 'gemini-4-hydrogen');
  } finally {
    console.warn = warn;
  }
  // Resting when the plan was made: the plan holds it on purpose, as its
  // provider's last resort, so it is still tried.
  assert.strictEqual(pool._skipPlanStep(step('gemini-4-hydrogen'), { deadKeys: new Set() }, false, planBefore), null);
  // Failed in an earlier step of this answer, and still resting: passed over.
  const plan = { steps: [] };
  console.warn = () => {};
  try {
    pool._recordStepFailure(step('gemini-4-hydrogen'), fromBody('gemini', 'gemini-4-hydrogen', 429, googleQuota('day')), { deadKeys: new Set() }, plan);
  } finally {
    console.warn = warn;
  }
  assert.deepStrictEqual(pool._skipPlanStep(step('gemini-4-hydrogen'), { deadKeys: new Set() }, false, plan), { recorded: true });
  assert.strictEqual(pool._skipPlanStep(step('gemini-4-hydrogen'), { deadKeys: new Set() }, true, plan), null, 'the last option is still tried');
  assert.strictEqual(pool._skipPlanStep(step('gemini-3.8-flash'), { deadKeys: new Set() }, false, plan), null, 'other models of the key are not affected');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
