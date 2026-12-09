/**
 * TEST SUITE: AI Copilot Multi-Tier Auto-Fallback Pool
 *
 * Verifies:
 * 1. Zero compiled-in API keys by default (no leaked secrets in source)
 * 2. Tier 1 (Gemini) execution with header-based API key (never in URL query)
 * 3. Rate-limit (429) key rotation and cooldown telemetry across Gemini keys
 * 4. Cascading from Tier 1 (Gemini) to Tier 2 (Groq) when Gemini is exhausted
 * 5. Graceful degradation to Tier 3 (Local Offline Engine) when all providers fail
 * 6. Question classification and grounded summary JSON parsing (with fence stripping)
 * 7. Key masking and health telemetry in getPoolStatus()
 */

import assert from 'node:assert';
import dotenv from 'dotenv';
dotenv.config();

import { AIFallbackPool } from './lib/aiFallbackPool.js';

let passed = 0;
let failed = 0;

async function test(name, fn) {
  process.stdout.write(`• ${name} ... `);
  try {
    await fn();
    console.log('✓ PASS');
    passed++;
  } catch (err) {
    console.log('✗ FAIL');
    console.error('  ', err);
    failed++;
  }
}

function withEnv(vars, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  try {
    const out = fn();
    if (out && typeof out.then === 'function') {
      return out.finally(restore);
    }
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

async function withMockFetch(handler, fn) {
  const origFetch = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    return await fn();
  } finally {
    globalThis.fetch = origFetch;
  }
}

console.log('====================================================');
console.log('  AI COPILOT MULTI-TIER AUTO-FALLBACK TEST SUITE');
console.log('====================================================\n');

// 1. Default security posture: no hardcoded keys compiled into source
await test('No hardcoded AI API keys compiled in; empty env degrades to Tier 3', async () => {
  await withEnv(
    { GEMINI_API_KEYS: undefined, GEMINI_API_KEY: undefined, GROQ_API_KEYS: undefined, GROQ_API_KEY: undefined },
    async () => {
      const pool = new AIFallbackPool();
      assert.strictEqual(pool.geminiState.length, 0, 'Must ship with 0 hardcoded Gemini keys');
      assert.strictEqual(pool.groqState.length, 0, 'Must ship with 0 hardcoded Groq keys');
      const res = await pool.generateCompletion({ prompt: 'Hello' });
      assert.strictEqual(res.success, false);
      assert.strictEqual(res.tier, 3);
      assert.strictEqual(res.provider, 'Local Offline Engine');
    }
  );
});

// 2. Pool parses comma-separated env keys and masks them in diagnostics
await test('Pool initializes from GEMINI_API_KEYS and GROQ_API_KEYS with masked status', () => {
  withEnv(
    {
      GEMINI_API_KEYS: 'gem_test_key_alpha_1111,gem_test_key_beta_2222,gem_test_key_gamma_3333',
      GROQ_API_KEYS: 'gsk_test_key_one_aaaa,gsk_test_key_two_bbbb',
    },
    () => {
      const pool = new AIFallbackPool();
      const status = pool.getPoolStatus();
      assert.strictEqual(status.gemini.totalKeys, 3);
      assert.strictEqual(status.gemini.healthyKeys, 3);
      assert.strictEqual(status.groq.totalKeys, 2);
      assert.strictEqual(status.groq.healthyKeys, 2);
      const serialized = JSON.stringify(status);
      assert.ok(!serialized.includes('gem_test_key_alpha_1111'), 'Raw Gemini key must never appear in status');
      assert.ok(!serialized.includes('gsk_test_key_one_aaaa'), 'Raw Groq key must never appear in status');
    }
  );
});

// 3. Tier 1 Gemini execution sends key via header (not URL query)
await test('Tier 1: Gemini sends x-goog-api-key header and returns completion', async () => {
  await withEnv(
    { GEMINI_API_KEYS: 'gem_valid_key_0001', GROQ_API_KEYS: 'gsk_backup_key_0001' },
    async () => {
      const pool = new AIFallbackPool();
      let seenUrl = '';
      let seenHeaderKey = '';
      const res = await withMockFetch(
        async (url, init) => {
          seenUrl = String(url);
          seenHeaderKey = init?.headers?.['x-goog-api-key'] || '';
          return new Response(
            JSON.stringify({ candidates: [{ content: { parts: [{ text: 'MAGIDA' }] } }] }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        },
        () => pool.generateCompletion({ prompt: 'Reply with MAGIDA', temperature: 0.1, maxTokens: 20 })
      );
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.tier, 1);
      assert.ok(res.provider.includes('Gemini'));
      assert.strictEqual(res.text, 'MAGIDA');
      assert.ok(!seenUrl.includes('gem_valid_key_0001'), 'API key must not be placed in request URL');
      assert.strictEqual(seenHeaderKey, 'gem_valid_key_0001', 'API key must be passed in x-goog-api-key header');
    }
  );
});

// 4. Gemini 429 rate-limit key rotation & cooldown tracking
await test('Gemini key rotation on 429 automatically fails over to next healthy key', async () => {
  await withEnv(
    { GEMINI_API_KEYS: 'gem_key_1111,gem_key_2222,gem_key_3333', GROQ_API_KEYS: '' },
    async () => {
      const pool = new AIFallbackPool();
      const attempted = [];
      const res = await withMockFetch(
        async (_url, init) => {
          const key = init?.headers?.['x-goog-api-key'];
          attempted.push(key);
          if (key === 'gem_key_1111') {
            return new Response(JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded' } }), {
              status: 429,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (key === 'gem_key_2222') {
            return new Response(JSON.stringify({ error: { message: 'Temporary upstream 503' } }), {
              status: 503,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response(
            JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ROTATION_OK' }] } }] }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        },
        () => pool.generateCompletion({ prompt: 'Test rotation' })
      );
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.tier, 1);
      assert.strictEqual(res.text, 'ROTATION_OK');
      assert.deepStrictEqual(attempted, ['gem_key_1111', 'gem_key_2222', 'gem_key_3333']);
      assert.strictEqual(pool.geminiState[0].failures, 1);
      assert.strictEqual(pool.geminiState[1].failures, 1);
      assert.strictEqual(pool.geminiState[2].failures, 0);
      assert.ok(pool.geminiState[0].cooldownUntil > Date.now() + 30000, '429 should trigger 60s cooldown');
      assert.strictEqual(pool.stats.keyRotations, 2);
    }
  );
});

// 5. Tier 1 -> Tier 2 cascade to Groq when all Gemini keys fail
await test('Tier 2: Cascades to Groq when all Gemini keys fail', async () => {
  await withEnv(
    { GEMINI_API_KEYS: 'gem_bad_1,gem_bad_2', GROQ_API_KEYS: 'gsk_good_1' },
    async () => {
      const pool = new AIFallbackPool();
      const res = await withMockFetch(
        async (url) => {
          if (String(url).includes('generativelanguage.googleapis.com')) {
            return new Response(JSON.stringify({ error: { message: 'Invalid key' } }), { status: 401 });
          }
          return new Response(
            JSON.stringify({ choices: [{ message: { content: 'MAGIDA_GROQ' } }] }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        },
        () => pool.generateCompletion({ prompt: 'Reply MAGIDA_GROQ' })
      );
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.tier, 2);
      assert.ok(res.provider.includes('Groq'));
      assert.strictEqual(res.text, 'MAGIDA_GROQ');
      assert.strictEqual(pool.stats.groqSuccess, 1);
    }
  );
});

// 6. Tier 3 graceful degradation when every key fails
await test('Tier 3: Gracefully degrades to Local Offline Engine when all providers fail', async () => {
  await withEnv(
    { GEMINI_API_KEYS: 'gem_fail_1', GROQ_API_KEYS: 'gsk_fail_1' },
    async () => {
      const pool = new AIFallbackPool();
      const res = await withMockFetch(
        async () => new Response(JSON.stringify({ error: { message: 'Service unavailable' } }), { status: 503 }),
        () => pool.generateCompletion({ prompt: 'Test offline' })
      );
      assert.strictEqual(res.success, false);
      assert.strictEqual(res.tier, 3);
      assert.strictEqual(res.provider, 'Local Offline Engine');
      assert.strictEqual(res.errors.length, 2);
    }
  );
});

// 7. Question classification & fenced JSON parsing
await test('aiUnderstandQuestion parses structured JSON even when wrapped in code fences', async () => {
  await withEnv(
    { GEMINI_API_KEYS: 'gem_classify_key', GROQ_API_KEYS: '' },
    async () => {
      const pool = new AIFallbackPool();
      const q1 = await withMockFetch(
        async () =>
          new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: '```json\n{"intent":"top_products","period":"today","subject":null,"confidence":0.95}\n```',
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200 }
          ),
        () => pool.aiUnderstandQuestion('Wetin sell pass for my shop today?')
      );
      assert.ok(q1);
      assert.strictEqual(q1.intent, 'top_products');
      assert.strictEqual(q1.period, 'today');
      assert.strictEqual(q1.confidence, 0.95);
    }
  );
});

// 8. Grounded executive summary generation
await test('aiGenerateSummary parses grounded summary and action tip cleanly', async () => {
  await withEnv(
    { GEMINI_API_KEYS: 'gem_summary_key', GROQ_API_KEYS: '' },
    async () => {
      const pool = new AIFallbackPool();
      const summary = await withMockFetch(
        async () =>
          new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          summary: 'Today revenue reached 154,000 XAF across 42 transactions with 38,500 XAF profit.',
                          action_tip: 'Restock top-selling items before evening rush.',
                        }),
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200 }
          ),
        () =>
          pool.aiGenerateSummary({
            question: 'How are my sales today?',
            intent: 'revenue',
            resultData: { revenue: 154000, count: 42, profit: 38500 },
          })
      );
      assert.ok(summary);
      assert.ok(summary.summary.includes('154,000'));
      assert.ok(summary.action_tip.length > 0);
      assert.ok(summary.provider.includes('Gemini'));
    }
  );
});

console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
if (failed > 0) process.exit(1);
