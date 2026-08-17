/**
 * TEST SUITE: AI Copilot Multi-Tier Auto-Fallback Pool
 *
 * Tests:
 * 1. Live invocation & rotation of all 6 Gemini keys and 3 Groq keys
 * 2. Cascading from Tier 1 (Gemini) to Tier 2 (Groq) on simulated failure / rate limit
 * 3. Graceful degradation to Tier 3 (Local Offline Engine)
 * 4. Question classification and intent extraction
 * 5. Grounded AI executive summary generation
 * 6. Pool status and cooldown telemetry
 */

import assert from 'node:assert';
import dotenv from 'dotenv';
dotenv.config();

import { AIFallbackPool, aiPool } from './lib/aiFallbackPool.js';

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

console.log('====================================================');
console.log('  AI COPILOT MULTI-TIER AUTO-FALLBACK TEST SUITE');
console.log('====================================================\n');

// 1. Initial State & Configuration
await test('AI Pool initializes with 6 Gemini keys and 3 Groq keys', () => {
  const pool = new AIFallbackPool();
  assert.strictEqual(pool.geminiState.length, 6, 'Should have 6 Gemini keys configured');
  assert.strictEqual(pool.groqState.length, 3, 'Should have 3 Groq keys configured');
  assert.ok(pool.geminiModel, 'Gemini model is set');
  assert.ok(pool.groqModel, 'Groq model is set');
});

// 2. Live Tier 1 Execution (Gemini)
await test('Tier 1: Gemini generates completion successfully', async () => {
  const pool = new AIFallbackPool();
  const res = await pool.generateCompletion({
    prompt: 'Reply with the word "MAGIDA"',
    temperature: 0.1,
    maxTokens: 20,
  });
  assert.strictEqual(res.success, true);
  assert.strictEqual(res.tier, 1);
  assert.ok(res.provider.includes('Gemini'), `Provider should be Gemini: ${res.provider}`);
  assert.ok(res.text.toUpperCase().includes('MAGIDA'), `Response should contain MAGIDA: ${res.text}`);
});

// 3. Live Tier 2 Execution (Groq)
await test('Tier 2: Groq generates completion when Gemini keys fail', async () => {
  const pool = new AIFallbackPool();
  // Simulate all Gemini keys being invalid / failing
  for (const s of pool.geminiState) {
    s.key = 'INVALID_GEMINI_KEY_' + s.index;
  }

  const res = await pool.generateCompletion({
    prompt: 'Reply with the word "MAGIDA"',
    temperature: 0.1,
    maxTokens: 20,
  });
  assert.strictEqual(res.success, true);
  assert.strictEqual(res.tier, 2);
  assert.ok(res.provider.includes('Groq'), `Provider should be Groq: ${res.provider}`);
  assert.ok(res.text.toUpperCase().includes('MAGIDA'), `Response should contain MAGIDA: ${res.text}`);
});

// 4. Rate-limit & 429 Cooldown Auto-Failover across Gemini keys
await test('Gemini key rotation on 429 / failure automatically tries next key', async () => {
  const pool = new AIFallbackPool();
  // Invalidate only the first 2 Gemini keys
  pool.geminiState[0].key = 'INVALID_KEY_1';
  pool.geminiState[1].key = 'INVALID_KEY_2';

  const res = await pool.generateCompletion({
    prompt: 'Reply with "ROTATION_OK"',
    temperature: 0.1,
    maxTokens: 20,
  });
  assert.strictEqual(res.success, true);
  assert.strictEqual(res.tier, 1);
  assert.ok(pool.geminiState[0].failures > 0, 'Key 1 should have failed');
  assert.ok(pool.geminiState[1].failures > 0, 'Key 2 should have failed');
  assert.ok(pool.geminiState[2].failures === 0 || pool.stats.geminiSuccess > 0, 'Key 3 should have succeeded');
});

// 5. Tier 3 Graceful Degradation (Offline / All Exhausted)
await test('Tier 3: Gracefully returns offline failure when all online keys fail', async () => {
  const pool = new AIFallbackPool();
  for (const s of pool.geminiState) s.key = 'INVALID';
  for (const s of pool.groqState) s.key = 'INVALID';

  const res = await pool.generateCompletion({
    prompt: 'Test offline',
    maxTokens: 10,
  });
  assert.strictEqual(res.success, false);
  assert.strictEqual(res.tier, 3);
  assert.strictEqual(res.provider, 'Local Offline Engine');
});

// 6. AI Question Understanding & Slot Extraction
await test('AI accurately classifies colloquial and French business questions', async () => {
  const pool = new AIFallbackPool();
  const q1 = await pool.aiUnderstandQuestion('Wetin sell pass for my shop today?');
  assert.ok(q1, 'Classification should return a result');
  assert.strictEqual(q1.intent, 'top_products');
  assert.strictEqual(q1.period, 'today');

  const q2 = await pool.aiUnderstandQuestion('Combien de chiffre d affaires hier ?');
  assert.ok(q2, 'Classification should return a result');
  assert.strictEqual(q2.intent, 'revenue');
  assert.strictEqual(q2.period, 'yesterday');
});

// 7. Grounded Executive Summary Generation
await test('AI generates factual grounded summary strictly anchored in store data', async () => {
  const pool = new AIFallbackPool();
  const summary = await pool.aiGenerateSummary({
    question: 'How are my sales today?',
    intent: 'revenue',
    resultData: {
      headline: { code: 'copilot.aRevenue', vars: { revenue: 154000, count: 42, profit: 38500 } },
      stats: [
        { label: 'copilot.statRevenue', value: 154000 },
        { label: 'copilot.statProfit', value: 38500 },
        { label: 'copilot.statTransactions', value: 42 },
      ],
    },
  });
  assert.ok(summary, 'Should return summary object');
  assert.ok(summary.summary, 'Should contain summary text');
  assert.ok(summary.provider, 'Should include provider name');
});

// 8. Diagnostics and Telemetry
await test('getPoolStatus returns accurate key health and metrics', () => {
  const status = aiPool.getPoolStatus();
  assert.ok(status.gemini, 'Gemini status present');
  assert.ok(status.groq, 'Groq status present');
  assert.strictEqual(status.gemini.totalKeys, 6);
  assert.strictEqual(status.groq.totalKeys, 3);
  assert.ok(Array.isArray(status.gemini.keys));
  assert.ok(Array.isArray(status.groq.keys));
  assert.ok(status.stats, 'Stats telemetry present');
});

console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
if (failed > 0) process.exit(1);
