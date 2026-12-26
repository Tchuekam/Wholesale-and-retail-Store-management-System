/**
 * MAGIDA — MASTER PRODUCTION AUDIT & RELIABILITY TEST SUITE
 *
 * Covers:
 *   Part A: AES-256-GCM Credential Encryption, AAD Tenant Binding & Secret Redaction
 *   Part B: Unified Multi-Provider Abstraction Layer (OpenAI, Gemini, Anthropic Claude,
 *           Groq, OpenRouter, Cerebras, Mistral, GitHub) — Completions, Streaming, Vision,
 *           Capability Guards, Error Normalization & Zero Concurrency Race
 *   Part C: Security & Backend Hardening Regression Checks (SSRF IPv6, Document CSP/CSV/MD,
 *           Context Budget, SQL Outer-Join Fix, Mercy Pay Refund/Webhook, Command Center Hygiene)
 *   Part D: Real Express HTTP End-to-End Verification of ALL 22 Mandatory User Scenarios
 *           (Developer-Managed AI, BYOK OpenAI/Gemini/Claude, Mode & Provider Switching,
 *           SSE Streaming, Dropped Stream Partial Recovery, Cancellation, Tool Execution &
 *           Honest Failure Reporting, Encrypted Confirmations, Cross-User/Cross-Store Isolation,
 *           Concurrent Conversations, Reload Recovery & Turn Deduplication)
 *
 * Note: Uses deterministic in-memory PostgreSQL query router + mocked upstream provider HTTP
 * responses so every scenario runs reliably in CI without live paid API keys or a running DB.
 */

import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'magida_test_jwt_secret_minimum_32_characters_long_001';
process.env.AI_CREDENTIALS_ENCRYPTION_KEY = 'magida_test_dedicated_ai_encryption_master_secret_64_bytes_ok';

const express = require('express');
const dbPool = require('./db');
const { signUserToken } = require('./middleware/auth');
const cryptoSecrets = require('./lib/cryptoSecrets');
const adapters = require('./lib/ai/adapters');
const catalog = require('./lib/ai/catalog');
const aiErrors = require('./lib/ai/errors');
const { AIFallbackPool, aiPool } = require('./lib/aiFallbackPool');
const webResearch = require('./lib/webResearch');
const docGen = require('./lib/documentGenerator');
const agentConv = require('./lib/agentConversations');
const agentRoutes = require('./routes/agent');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  process.stdout.write(`  • ${name} ... `);
  try {
    await fn();
    console.log('PASS');
    passed++;
  } catch (err) {
    console.log('FAIL');
    console.error('    ', err?.stack || err);
    failed++;
  }
}

function makeSseResponse(chunks, { status = 200, dropAfterChunks = null } = {}) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      for (let i = 0; i < chunks.length; i++) {
        if (dropAfterChunks !== null && i >= dropAfterChunks) {
          controller.error(new Error('ECONNRESET: network connection dropped'));
          return;
        }
        controller.enqueue(encoder.encode(chunks[i]));
        await new Promise((r) => setTimeout(r, 5));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });
}

async function withMockFetch(handler, fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const urlStr = String(url);
    if (urlStr.startsWith('http://127.0.0.1:') || urlStr.startsWith('http://localhost:')) {
      return orig(url, init);
    }
    return handler(urlStr, init);
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = orig;
  }
}

console.log('===================================================================');
console.log('  MAGIDA PRODUCTION AUDIT & 22-SCENARIO E2E VERIFICATION SUITE');
console.log('===================================================================\n');

// ============================================================================
// PART A: CRYPTOGRAPHIC SECRET STORAGE & REDACTION
// ============================================================================
console.log('[Part A] Credential Security & AES-256-GCM Encryption');

await test('AES-256-GCM round-trip, purpose isolation, and AAD tenant binding', () => {
  const secret = 'sk-proj-test-super-secret-key-1234567890';
  const enc = cryptoSecrets.encryptSecret(secret, { purpose: 'ai_credentials', aad: 'store:1:user:10:provider:openai' });
  assert.ok(enc.startsWith('enc:v1:'), 'Must produce versioned envelope');
  assert.ok(!enc.includes(secret), 'Ciphertext must never contain plaintext');

  const dec = cryptoSecrets.decryptSecret(enc, { purpose: 'ai_credentials', aad: 'store:1:user:10:provider:openai' });
  assert.strictEqual(dec, secret);

  // Wrong AAD (another user or store) must fail authentication. Decryption tries
  // every configured key, so the error is the key ring's (CREDENTIAL_UNDECRYPTABLE)
  // once all of them fail.
  assert.throws(
    () => cryptoSecrets.decryptSecret(enc, { purpose: 'ai_credentials', aad: 'store:1:user:11:provider:openai' }),
    /could not be decrypted with any configured key|Unable to authenticate|Unsupported state/i
  );

  // Wrong purpose must fail authentication
  assert.throws(
    () => cryptoSecrets.decryptSecret(enc, { purpose: 'payment_secrets', aad: 'store:1:user:10:provider:openai' }),
    /could not be decrypted with any configured key|Unable to authenticate|Unsupported state/i
  );

  // Legacy plaintext compatibility
  assert.strictEqual(cryptoSecrets.decryptSecret('legacy_raw_key_999', { purpose: 'ai_credentials' }), 'legacy_raw_key_999');
});

await test('maskSecret, fingerprintSecret, and redactSecretsFromText sanitize all key formats', () => {
  const masked = cryptoSecrets.maskSecret('sk-ant-api03-abcdefghijklmnop');
  assert.ok(!masked.includes('abcdefghij'), 'Mask must hide key body');
  assert.ok(masked.endsWith('mnop'));
  assert.strictEqual(cryptoSecrets.fingerprintSecret('keyA').length, 16);

  const leaky =
    'Auth failed for sk-proj-1234567890abcdef123456, sk-ant-api03-abcdef1234567890abcd, AIzaSyD1234567890abcdef1234567890, gsk_1234567890abcdef12345678, mp_live_abcdef1234567890';
  const safe = cryptoSecrets.redactSecretsFromText(leaky);
  assert.ok(!safe.includes('sk-proj-1234'));
  assert.ok(!safe.includes('sk-ant-api03'));
  assert.ok(!safe.includes('AIzaSyD1234'));
  assert.ok(!safe.includes('gsk_123456'));
  assert.ok(!safe.includes('mp_live_abc'));
});

// ============================================================================
// PART B: UNIFIED PROVIDER ABSTRACTION LAYER & ADAPTERS
// ============================================================================
console.log('\n[Part B] Multi-Provider Abstraction Layer (OpenAI, Gemini, Claude, OpenAI-Compat)');

await test('OpenAI adapter: completion, streaming deltas, header auth & vision', async () => {
  await withMockFetch(async (url, init) => {
    assert.ok(url.includes('api.openai.com/v1/chat/completions'));
    assert.strictEqual(init.headers.Authorization, 'Bearer sk-openai-test-1111');
    const body = JSON.parse(init.body);
    if (body.stream) {
      return makeSseResponse([
        'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"OpenAI!"}}],"usage":{"prompt_tokens":12,"completion_tokens":4,"total_tokens":16}}\n\n',
        'data: [DONE]\n\n',
      ]);
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: 'OK_OPENAI' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }, async () => {
    const c = await adapters.complete({ provider: 'openai', model: 'gpt-4.1-mini', apiKey: 'sk-openai-test-1111', prompt: 'Hi' });
    assert.strictEqual(c.text, 'OK_OPENAI');
    assert.strictEqual(c.usage.totalTokens, 15);

    const deltas = [];
    const s = await adapters.stream({
      provider: 'openai',
      model: 'gpt-4.1-mini',
      apiKey: 'sk-openai-test-1111',
      prompt: 'Stream',
      onDelta: (d) => deltas.push(d),
    });
    assert.strictEqual(s.text, 'Hello OpenAI!');
    assert.deepStrictEqual(deltas, ['Hello ', 'OpenAI!']);
  });
});

await test('Google Gemini adapter: native systemInstruction, thought filtering & SSE stream', async () => {
  await withMockFetch(async (url, init) => {
    assert.ok(!url.includes('AIza_test_key'), 'Key must NEVER appear in URL');
    assert.strictEqual(init.headers['x-goog-api-key'], 'AIza_test_key_2222');
    const body = JSON.parse(init.body);
    assert.ok(body.systemInstruction?.parts?.[0]?.text.includes('Store helper'), 'Must send native systemInstruction');
    if (url.includes('streamGenerateContent')) {
      return makeSseResponse([
        'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"secret reasoning"},{"text":"Gemini "}]}}]}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":"live!"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":8,"candidatesTokenCount":3,"totalTokenCount":11}}\n\n',
      ]);
    }
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                { thought: true, text: 'INTERNAL_THOUGHT_MUST_NOT_LEAK' },
                { text: 'CLEAN_GEMINI_REPLY' },
              ],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 14, candidatesTokenCount: 6, totalTokenCount: 20 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }, async () => {
    const c = await adapters.complete({
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
      apiKey: 'AIza_test_key_2222',
      systemPrompt: 'Store helper',
      prompt: 'Hello',
    });
    assert.strictEqual(c.text, 'CLEAN_GEMINI_REPLY');
    assert.ok(!c.text.includes('INTERNAL_THOUGHT'));
    assert.strictEqual(c.usage.totalTokens, 20);

    const deltas = [];
    const s = await adapters.stream({
      provider: 'gemini',
      model: 'gemini-3.8-flash',
      apiKey: 'AIza_test_key_2222',
      systemPrompt: 'Store helper',
      prompt: 'Hello',
      onDelta: (d) => deltas.push(d),
    });
    assert.strictEqual(s.text, 'Gemini live!');
    assert.deepStrictEqual(deltas, ['Gemini ', 'live!']);
  });
});

await test('Gemini adapter: a stream that stops before its finishReason is reported as interrupted, not complete', async () => {
  await withMockFetch(
    async () => makeSseResponse(['data: {"candidates":[{"content":{"parts":[{"text":"Half an ans"}]}}]}\n\n']),
    async () => {
      const deltas = [];
      await assert.rejects(
        adapters.stream({
          provider: 'gemini',
          model: 'gemini-3.8-flash',
          apiKey: 'AIza_test_key_2222',
          systemPrompt: 'Store helper',
          prompt: 'Hello',
          onDelta: (d) => deltas.push(d),
        }),
        (err) => err?.code === 'stream_interrupted'
      );
      assert.deepStrictEqual(deltas, ['Half an ans'], 'what did arrive was still shown as it came');
    }
  );
});

await test('Anthropic Claude adapter: headers, completion, SSE streaming & vision base64', async () => {
  await withMockFetch(async (url, init) => {
    assert.ok(url.includes('api.anthropic.com/v1/messages'));
    assert.strictEqual(init.headers['x-api-key'], 'sk-ant-test-3333');
    assert.strictEqual(init.headers['anthropic-version'], '2023-06-01');
    const body = JSON.parse(init.body);
    if (body.stream) {
      return makeSseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":18}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Bonjour "}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Claude!"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}}\n\n',
      ]);
    }
    return new Response(
      JSON.stringify({
        content: [{ type: 'text', text: 'CLAUDE_OK' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 20, output_tokens: 9 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }, async () => {
    const c = await adapters.complete({
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      apiKey: 'sk-ant-test-3333',
      systemPrompt: 'You are Magida',
      prompt: 'Hello Claude',
    });
    assert.strictEqual(c.text, 'CLAUDE_OK');
    assert.strictEqual(c.usage.totalTokens, 29);

    const deltas = [];
    const s = await adapters.stream({
      provider: 'anthropic',
      model: 'claude-3-5-haiku-latest',
      apiKey: 'sk-ant-test-3333',
      prompt: 'Stream Claude',
      onDelta: (d) => deltas.push(d),
    });
    assert.strictEqual(s.text, 'Bonjour Claude!');
    assert.deepStrictEqual(deltas, ['Bonjour ', 'Claude!']);

    const v = await adapters.completeVision({
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      apiKey: 'sk-ant-test-3333',
      prompt: 'Describe shelf',
      imageBase64: Buffer.from('fakeimg').toString('base64'),
      mimeType: 'image/jpeg',
    });
    assert.strictEqual(v.text, 'CLAUDE_OK');
  });
});

await test('Capability guards: OpenRouter Gemma omits response_format; Cerebras vision fails explicitly', async () => {
  await withMockFetch(async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.strictEqual(body.response_format, undefined, 'Gemma must NOT receive unsupported response_format');
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200 });
  }, async () => {
    const r = await adapters.complete({
      provider: 'openrouter',
      model: 'google/gemma-3-27b-it:free',
      apiKey: 'sk-or-test-4444',
      prompt: 'Return JSON',
      responseJson: true,
    });
    assert.strictEqual(r.text, '{"ok":true}');
  });

  await assert.rejects(
    () =>
      adapters.completeVision({
        provider: 'cerebras',
        model: 'llama-3.3-70b',
        apiKey: 'csk-test-5555',
        prompt: 'Inspect',
        imageBase64: 'AAAA',
      }),
    (err) => err instanceof aiErrors.AIProviderError && err.code === aiErrors.ERROR_CODES.MODEL_UNSUPPORTED
  );
});

await test('Zero concurrency race: parallel multi-provider calls return exact isolated token usage', async () => {
  await withMockFetch(async (url) => {
    if (url.includes('openai')) {
      await new Promise((r) => setTimeout(r, 25));
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'OAI' } }], usage: { prompt_tokens: 100, completion_tokens: 11, total_tokens: 111 } }),
        { status: 200 }
      );
    }
    if (url.includes('anthropic')) {
      await new Promise((r) => setTimeout(r, 5));
      return new Response(
        JSON.stringify({ content: [{ type: 'text', text: 'ANT' }], usage: { input_tokens: 200, output_tokens: 22 } }),
        { status: 200 }
      );
    }
    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'GEM' }] } }],
        usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 33, totalTokenCount: 333 },
      }),
      { status: 200 }
    );
  }, async () => {
    const [r1, r2, r3] = await Promise.all([
      adapters.complete({ provider: 'openai', model: 'gpt-4.1-mini', apiKey: 'sk-1', prompt: '1' }),
      adapters.complete({ provider: 'anthropic', model: 'claude-sonnet-4-5', apiKey: 'sk-ant-2', prompt: '2' }),
      adapters.complete({ provider: 'gemini', model: 'gemini-3.8-flash', apiKey: 'AIza-3', prompt: '3' }),
    ]);
    assert.strictEqual(r1.usage.totalTokens, 111);
    assert.strictEqual(r2.usage.totalTokens, 222);
    assert.strictEqual(r3.usage.totalTokens, 333);
  });
});

// ============================================================================
// PART C: SECURITY & BACKEND HARDENING REGRESSIONS
// ============================================================================
console.log('\n[Part C] Security & Backend Hardening Regressions');

await test('SSRF IPv6 & non-443 port hardening blocks loopback, hex-mapped, NAT64, 6to4, multicast', async () => {
  const blockedIps = [
    '127.0.0.1',
    '10.0.0.1',
    '169.254.169.254',
    '198.18.0.1',
    '::1',
    '0:0:0:0:0:0:0:1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '0:0:0:0:0:ffff:7f00:1',
    '64:ff9b::7f00:1',
    '2002:7f00:0001::1',
    'ff02::1',
    'fe80::1',
    'fd00::1',
  ];
  for (const ip of blockedIps) {
    assert.strictEqual(webResearch.isPrivateIp(ip), true, `Expected private/blocked IP: ${ip}`);
  }
  assert.strictEqual(webResearch.isPrivateIp('8.8.8.8'), false);
  assert.strictEqual(webResearch.isPrivateIp('2606:4700:4700::1111'), false);

  const non443 = await webResearch.assertPublicHttpsUrl('https://example.com:8443/secret');
  assert.strictEqual(non443.ok, false);
});

await test('Document generator: CSP header, negative CSV numbers preserved, formulas neutralized, Markdown sections rendered', () => {
  assert.strictEqual(docGen.csvCell(-500), '-500');
  assert.strictEqual(docGen.csvCell('-42.50'), '-42.50');
  assert.ok(docGen.csvCell('=SUM(A1:A10)').startsWith("'="));
  assert.ok(docGen.csvCell('-cmd|calc').startsWith("'-cmd"));

  const htmlArt = docGen.generateArtifact({
    format: 'html',
    title: '<script>alert(1)</script>Audit',
    bodyText: 'Safe report',
  });
  assert.ok(htmlArt.content.includes('Content-Security-Policy'), 'HTML artifact must carry strict CSP meta tag');
  assert.ok(!htmlArt.content.includes('<script>alert(1)</script>'), 'XSS must be escaped');

  const mdArt = docGen.generateArtifact({
    format: 'markdown',
    title: 'Executive Review',
    sections: [{ title: 'Profit Leaks', body: 'Two SKUs priced below cost.' }],
  });
  assert.ok(mdArt.content.includes('## Profit Leaks'));
  assert.ok(mdArt.content.includes('Two SKUs priced below cost.'));
});

await test('Context assembly deduplicates trailing message, preserves tool info, and respects token budget', () => {
  const msgs = [];
  for (let i = 1; i <= 40; i++) {
    msgs.push({ role: 'user', content: `Turn ${i}: How are beverages performing across my shop this week?` });
    msgs.push({
      role: 'assistant',
      content: `Turn ${i} answer: Beverages generated ${i * 1000} XAF.`,
      tool_calls: [{ name: 'get_store_overview', ok: true }],
    });
  }
  msgs.push({ role: 'user', content: 'Latest duplicate message' });

  const assembled = agentConv.assembleContextHistory({
    messages: msgs,
    currentUserMessage: 'Latest duplicate message',
    maxHistoryTokens: 400,
    maxMessages: 20,
  });
  assert.ok(assembled.truncatedCount > 0, 'Long conversation must truncate oldest turns');
  assert.ok(assembled.estimatedTokens <= 450, 'Must stay within token budget');
  assert.ok(!assembled.formatted.includes('Latest duplicate message'), 'Current user turn must not be duplicated');
  assert.ok(assembled.formatted.includes('[Tools executed: get_store_overview(ok)]'), 'Tool summaries must stay attached');
});

await test('Static security audit assertions on hardened backend files', () => {
  const cc = fs.readFileSync(path.resolve('backend/routes/commandCenter.js'), 'utf8');
  assert.ok(cc.includes('sanitizeStoreForPlatform'), 'Command Center must strip store API keys');
  const pay = fs.readFileSync(path.resolve('backend/routes/payments.js'), 'utf8');
  assert.ok(pay.includes('encryptSecret') && pay.includes('MERCY_PAY_ALLOW_SHARED_ENV_KEY'), 'Payments must encrypt keys & isolate env fallback');
  const brain = fs.readFileSync(path.resolve('backend/lib/agentBusinessBrain.js'), 'utf8');
  assert.ok(!brain.includes('LEFT JOIN sale_items si ON si.product_id = p.id\n       LEFT JOIN sales s'), 'Outer-join bug must stay fixed');
  const tel = fs.readFileSync(path.resolve('backend/routes/telemetry.js'), 'utf8');
  assert.ok(tel.includes('resolveOptionalAuth') && tel.includes('EXCLUDED.store_id IS NOT NULL'), 'Telemetry must not trust unauthenticated identity');
});

// ============================================================================
// PART D: REAL EXPRESS HTTP E2E HARNESS — ALL 22 MANDATORY SCENARIOS
// ============================================================================
console.log('\n[Part D] End-to-End Verification of ALL 22 Mandatory User Scenarios');

function createInMemoryDbRouter() {
  const db = {
    stores: new Map([
      [1, { id: 1, name: 'Magida Flagship', currency: 'XAF', address: 'Douala', phone: '670000001', status: 'active', vision_gemini_key: null, vision_groq_key: null }],
      [2, { id: 2, name: 'Competitor Mart', currency: 'XAF', address: 'Yaounde', phone: '690000002', status: 'active', vision_gemini_key: null, vision_groq_key: null }],
    ]),
    users: new Map([
      [10, { id: 10, store_id: 1, name: 'Alice Admin', email: 'alice@store1.test', role: 'admin', active: true, token_version: 1, max_discount_percent: 100 }],
      [11, { id: 11, store_id: 1, name: 'Bob Manager', email: 'bob@store1.test', role: 'manager', active: true, token_version: 1, max_discount_percent: 20 }],
      [20, { id: 20, store_id: 2, name: 'Eve OtherStore', email: 'eve@store2.test', role: 'admin', active: true, token_version: 1, max_discount_percent: 100 }],
    ]),
    credentials: [],
    preferences: new Map(),
    conversations: new Map(),
    messages: [],
    confirmations: new Map(),
    revokedTokens: new Set(),
    auditLogs: [],
    platformUsage: new Map(),
    nextId: 100,
  };

  async function query(sqlRaw, params = []) {
    const sql = String(sqlRaw).replace(/\s+/g, ' ').trim();

    // Transaction control no-ops
    if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(sql)) return { rows: [], rowCount: 0 };

    // Auth middleware lookup: users + stores + revoked_tokens
    if (sql.includes('FROM revoked_tokens WHERE jti = $1')) {
      return { rows: db.revokedTokens.has(params[0]) ? [{ '1': 1 }] : [], rowCount: db.revokedTokens.has(params[0]) ? 1 : 0 };
    }
    if (sql.startsWith('INSERT INTO revoked_tokens')) {
      if (db.revokedTokens.has(params[0])) return { rows: [], rowCount: 0 };
      db.revokedTokens.add(params[0]);
      return { rows: [{ jti: params[0] }], rowCount: 1 };
    }
    if (sql.includes('FROM users WHERE id = $1')) {
      const u = db.users.get(Number(params[0]));
      return { rows: u ? [{ ...u }] : [], rowCount: u ? 1 : 0 };
    }
    if (sql.includes('FROM users u') && sql.includes('JOIN stores s ON s.id = u.store_id') && sql.includes('WHERE u.id = $1')) {
      const u = db.users.get(Number(params[0]));
      if (!u) return { rows: [], rowCount: 0 };
      const st = db.stores.get(u.store_id);
      return {
        rows: [{ ...u, store_status: st?.status || 'active', store_name: st?.name }],
        rowCount: 1,
      };
    }

    // Stores profile & legacy vision keys
    if (sql.includes('FROM stores WHERE id = $1')) {
      const st = db.stores.get(Number(params[0]));
      return { rows: st ? [{ ...st }] : [], rowCount: st ? 1 : 0 };
    }
    if (sql.startsWith('UPDATE stores SET')) {
      return { rows: [], rowCount: 1 };
    }

    // AI user preferences
    if (sql.includes('FROM ai_user_preferences WHERE store_id = $1 AND user_id = $2')) {
      const pref = db.preferences.get(`${params[0]}:${params[1]}`);
      return { rows: pref ? [{ ...pref }] : [], rowCount: pref ? 1 : 0 };
    }
    if (sql.startsWith('INSERT INTO ai_user_preferences')) {
      const row = {
        store_id: Number(params[0]),
        user_id: Number(params[1]),
        credential_mode: params[2],
        preferred_provider: params[3],
        preferred_model: params[4],
        fallback_enabled: Boolean(params[5]),
        updated_at: new Date().toISOString(),
      };
      db.preferences.set(`${row.store_id}:${row.user_id}`, row);
      return { rows: [row], rowCount: 1 };
    }

    // AI provider credentials (BYOK)
    if (sql.startsWith('SELECT') && sql.includes('FROM ai_provider_credentials') && sql.includes("scope = 'user' AND user_id = $2 AND provider = $3")) {
      const found = db.credentials.find(
        (c) => c.store_id === Number(params[0]) && c.scope === 'user' && c.user_id === Number(params[1]) && c.provider === params[2]
      );
      return { rows: found ? [{ ...found }] : [], rowCount: found ? 1 : 0 };
    }
    if (sql.startsWith('SELECT') && sql.includes('FROM ai_provider_credentials') && sql.includes("scope = 'store' AND user_id IS NULL AND provider = $2")) {
      const found = db.credentials.find(
        (c) => c.store_id === Number(params[0]) && c.scope === 'store' && c.user_id === null && c.provider === params[1]
      );
      return { rows: found ? [{ ...found }] : [], rowCount: found ? 1 : 0 };
    }
    if (sql.startsWith('SELECT') && sql.includes('FROM ai_provider_credentials') && sql.includes('is_active = true')) {
      const sid = Number(params[0]);
      const uid = Number(params[1]);
      const rows = db.credentials
        .filter((c) => c.store_id === sid && c.is_active && ((c.scope === 'user' && c.user_id === uid) || (c.scope === 'store' && c.user_id === null)))
        .sort((a, b) => (a.scope === 'user' ? -1 : 1) - (b.scope === 'user' ? -1 : 1));
      return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
    }
    if (sql.startsWith('INSERT INTO ai_provider_credentials')) {
      const row = {
        id: ++db.nextId,
        store_id: Number(params[0]),
        user_id: params[1] != null ? Number(params[1]) : null,
        scope: params[2],
        provider: params[3],
        label: params[4],
        encrypted_key: params[5],
        key_masked: params[6],
        key_fingerprint: params[7],
        default_model: params[8],
        validation_status: params[9],
        validation_error: params[10],
        last_validated_at: params[11],
        is_active: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      db.credentials.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE ai_provider_credentials SET label =')) {
      const id = Number(params[8]);
      const row = db.credentials.find((c) => c.id === id);
      if (!row) return { rows: [], rowCount: 0 };
      if (params[0] != null) row.label = params[0];
      row.encrypted_key = params[1];
      row.key_masked = params[2];
      row.key_fingerprint = params[3];
      if (params[4] != null) row.default_model = params[4];
      row.validation_status = params[5];
      row.validation_error = params[6];
      row.last_validated_at = params[7] || row.last_validated_at;
      row.is_active = true;
      row.updated_at = new Date().toISOString();
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (sql.startsWith('DELETE FROM ai_provider_credentials')) {
      const before = db.credentials.length;
      if (sql.includes("scope = 'user'")) {
        db.credentials = db.credentials.filter(
          (c) => !(c.store_id === Number(params[0]) && c.scope === 'user' && c.user_id === Number(params[1]) && c.provider === params[2])
        );
      } else {
        db.credentials = db.credentials.filter(
          (c) => !(c.store_id === Number(params[0]) && c.scope === 'store' && c.user_id === null && c.provider === params[1])
        );
      }
      const deleted = before - db.credentials.length;
      return { rows: deleted ? [{ id: 1 }] : [], rowCount: deleted };
    }

    // Conversations
    if (sql.includes('FROM agent_conversations c WHERE c.store_id = $1 AND c.user_id = $2')) {
      const rows = [...db.conversations.values()]
        .filter((c) => c.store_id === Number(params[0]) && c.user_id === Number(params[1]) && !c.archived)
        .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
        .map((c) => {
          const msgs = db.messages.filter((m) => m.conversation_id === c.id);
          return { ...c, message_count: msgs.length, last_message_preview: msgs[msgs.length - 1]?.content || '' };
        });
      return { rows, rowCount: rows.length };
    }
    if (sql.includes('FROM agent_conversations WHERE id = $1 AND store_id = $2 AND user_id = $3')) {
      const c = db.conversations.get(params[0]);
      if (!c || c.store_id !== Number(params[1]) || c.user_id !== Number(params[2])) return { rows: [], rowCount: 0 };
      return { rows: [{ ...c }], rowCount: 1 };
    }
    if (sql.includes('FROM agent_conversations WHERE id = $1')) {
      const c = db.conversations.get(params[0]);
      return { rows: c ? [{ ...c }] : [], rowCount: c ? 1 : 0 };
    }
    if (sql.startsWith('INSERT INTO agent_conversations')) {
      const existing = db.conversations.get(params[0]);
      if (existing) {
        if (existing.store_id !== Number(params[1]) || existing.user_id !== Number(params[2])) return { rows: [], rowCount: 0 };
        existing.updated_at = new Date().toISOString();
        return { rows: [{ ...existing }], rowCount: 1 };
      }
      const row = {
        id: params[0],
        store_id: Number(params[1]),
        user_id: Number(params[2]),
        title: params[3],
        provider: params[4],
        model: params[5],
        credential_mode: params[6],
        working_context: {},
        archived: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      db.conversations.set(row.id, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE agent_conversations SET updated_at = now() WHERE id = $1')) {
      const c = db.conversations.get(params[0]);
      if (c && c.store_id === Number(params[1])) c.updated_at = new Date().toISOString();
      return { rows: [], rowCount: c ? 1 : 0 };
    }
    if (sql.startsWith('UPDATE agent_conversations SET')) {
      const id = params[params.length - 3];
      const sid = Number(params[params.length - 2]);
      const uid = Number(params[params.length - 1]);
      const c = db.conversations.get(id);
      if (!c || c.store_id !== sid || c.user_id !== uid) return { rows: [], rowCount: 0 };
      if (sql.includes('title =')) {
        const idx = Number(sql.match(/title = \$(\d+)/)[1]) - 1;
        c.title = params[idx];
      }
      if (sql.includes('provider =')) {
        const idx = Number(sql.match(/provider = \$(\d+)/)[1]) - 1;
        c.provider = params[idx];
      }
      if (sql.includes('model =')) {
        const idx = Number(sql.match(/model = \$(\d+)/)[1]) - 1;
        c.model = params[idx];
      }
      if (sql.includes('credential_mode =')) {
        const idx = Number(sql.match(/credential_mode = \$(\d+)/)[1]) - 1;
        c.credential_mode = params[idx];
      }
      c.updated_at = new Date().toISOString();
      return { rows: [{ ...c }], rowCount: 1 };
    }
    if (sql.startsWith('DELETE FROM agent_conversations')) {
      const c = db.conversations.get(params[0]);
      if (!c || c.store_id !== Number(params[1]) || c.user_id !== Number(params[2])) return { rows: [], rowCount: 0 };
      db.conversations.delete(params[0]);
      db.messages = db.messages.filter((m) => m.conversation_id !== params[0]);
      return { rows: [{ id: params[0] }], rowCount: 1 };
    }

    // Daily allowance for developer-funded AI (lib/ai/platformUsage.js), with
    // the same rules as the SQL: a reservation fails once a limit is reached.
    if (sql.startsWith('INSERT INTO ai_platform_usage (store_id, usage_date, calls) VALUES')) {
      const sid = Number(params[0]);
      const limitCalls = Number(params[2]);
      const limitTokens = Number(params[3]);
      const u = db.platformUsage.get(sid);
      if (!u) {
        db.platformUsage.set(sid, { calls: 1, prompt_tokens: 0, completion_tokens: 0 });
        return { rows: [{ calls: 1 }], rowCount: 1 };
      }
      if ((limitCalls === 0 || u.calls < limitCalls) && (limitTokens === 0 || u.prompt_tokens + u.completion_tokens < limitTokens)) {
        u.calls += 1;
        return { rows: [{ calls: u.calls }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('INSERT INTO ai_platform_usage (store_id, usage_date, calls, prompt_tokens, completion_tokens)')) {
      const sid = Number(params[0]);
      if (!db.platformUsage.has(sid)) db.platformUsage.set(sid, { calls: params[4] ? 1 : 0, prompt_tokens: 0, completion_tokens: 0 });
      const u = db.platformUsage.get(sid);
      u.prompt_tokens += Number(params[2]) || 0;
      u.completion_tokens += Number(params[3]) || 0;
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE ai_platform_usage SET calls = GREATEST(calls - 1, 0)')) {
      const u = db.platformUsage.get(Number(params[0]));
      if (u) u.calls = Math.max(0, u.calls - 1);
      return { rows: [], rowCount: u ? 1 : 0 };
    }
    if (sql.includes('FROM ai_platform_usage WHERE store_id = $1')) {
      const u = db.platformUsage.get(Number(params[0]));
      return { rows: u ? [{ calls: u.calls, tokens: u.prompt_tokens + u.completion_tokens }] : [], rowCount: u ? 1 : 0 };
    }

    // Messages
    if (sql.includes("FROM agent_messages WHERE conversation_id = $1 AND store_id = $2 AND client_turn_id = $3 AND role = 'assistant'")) {
      const found = db.messages.find(
        (m) => m.conversation_id === params[0] && m.store_id === Number(params[1]) && m.client_turn_id === params[2] && m.role === 'assistant'
      );
      return { rows: found ? [{ ...found }] : [], rowCount: found ? 1 : 0 };
    }
    if (sql.includes('FROM agent_messages WHERE conversation_id = $1 AND store_id = $2 AND client_turn_id = $3 AND role = $4')) {
      const found = db.messages.find(
        (m) => m.conversation_id === params[0] && m.store_id === Number(params[1]) && m.client_turn_id === params[2] && m.role === params[3]
      );
      return { rows: found ? [{ ...found }] : [], rowCount: found ? 1 : 0 };
    }
    if (sql.includes('FROM ( SELECT * FROM agent_messages WHERE conversation_id = $1 AND store_id = $2')) {
      const rows = db.messages.filter((m) => m.conversation_id === params[0] && m.store_id === Number(params[1]));
      return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
    }
    if (sql.startsWith('INSERT INTO agent_messages')) {
      const row = {
        id: ++db.nextId,
        conversation_id: params[0],
        store_id: Number(params[1]),
        role: params[2],
        content: params[3],
        status: params[4],
        client_turn_id: params[5],
        provider: params[6],
        model: params[7],
        credential_source: params[8],
        tool_calls: JSON.parse(params[9] || '[]'),
        artifacts: JSON.parse(params[10] || '[]'),
        usage: params[11] ? JSON.parse(params[11]) : null,
        error_code: params[12],
        error_message: params[13],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      db.messages.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE agent_messages SET')) {
      const msgId = Number(params[10]);
      const sid = Number(params[11]);
      const row = db.messages.find((m) => m.id === msgId && m.store_id === sid);
      if (!row) return { rows: [], rowCount: 0 };
      row.content = params[0];
      row.status = params[1];
      if (params[2]) row.provider = params[2];
      if (params[3]) row.model = params[3];
      if (params[4]) row.credential_source = params[4];
      row.tool_calls = JSON.parse(params[5] || '[]');
      row.artifacts = JSON.parse(params[6] || '[]');
      if (params[7]) row.usage = JSON.parse(params[7]);
      row.error_code = params[8];
      row.error_message = params[9];
      row.updated_at = new Date().toISOString();
      return { rows: [{ ...row }], rowCount: 1 };
    }

    // Encrypted server confirmations
    if (sql.startsWith('INSERT INTO agent_pending_confirmations')) {
      const row = {
        token_id: params[0],
        store_id: Number(params[1]),
        user_id: Number(params[2]),
        tool: params[3],
        summary: params[4],
        encrypted_payload: params[5],
        expires_at: params[6],
        consumed_at: null,
      };
      db.confirmations.set(row.token_id, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE agent_pending_confirmations SET consumed_at = now()')) {
      const row = db.confirmations.get(params[0]);
      if (
        !row ||
        row.store_id !== Number(params[1]) ||
        row.user_id !== Number(params[2]) ||
        row.consumed_at !== null ||
        new Date(row.expires_at).getTime() <= Date.now()
      ) {
        return { rows: [], rowCount: 0 };
      }
      row.consumed_at = new Date().toISOString();
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (sql.includes('FROM agent_pending_confirmations WHERE token_id = $1')) {
      const row = db.confirmations.get(params[0]);
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }

    // Store operational tools queries (for agent tool execution tests!)
    if (sql.includes('FROM agent_memories')) return { rows: [], rowCount: 0 };
    if (sql.includes('INSERT INTO audit_logs')) {
      db.auditLogs.push({ store_id: params[0], user_id: params[1], details: params[2] });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('FROM sales s WHERE s.store_id = $1') && sql.includes('AS revenue')) {
      return { rows: [{ revenue: 450000, sales_count: 32, discounts: 5000 }], rowCount: 1 };
    }
    if (sql.includes('AS cogs FROM sale_items')) {
      return { rows: [{ cogs: 310000 }], rowCount: 1 };
    }
    if (sql.includes('FROM expenses s WHERE s.store_id = $1')) {
      return { rows: [{ total: 40000, count: 4 }], rowCount: 1 };
    }
    if (sql.includes('FROM dues WHERE store_id = $1')) {
      return { rows: [{ due_type: 'receivable', remaining: 25000, count: 2 }], rowCount: 1 };
    }
    if (sql.includes('AS active_products') && sql.includes('FROM products WHERE store_id = $1')) {
      return {
        rows: [{ active_products: 85, cost_value: 1200000, retail_value: 1650000, low_stock_count: 3, out_of_stock_count: 1 }],
        rowCount: 1,
      };
    }
    if (sql.includes('GROUP BY payment_method')) {
      return { rows: [{ payment_method: 'cash', total: 300000, count: 22 }, { payment_method: 'momo', total: 150000, count: 10 }], rowCount: 2 };
    }
    if (sql.startsWith('INSERT INTO users (')) {
      const id = ++db.nextId;
      const u = { id, store_id: Number(params[0]), name: params[1], email: params[2], role: params[5], active: true, token_version: 1 };
      db.users.set(id, u);
      return { rows: [u], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO store_memberships')) {
      return { rows: [], rowCount: 1 };
    }

    // Default safe empty result for other analytics queries
    return { rows: [], rowCount: 0 };
  }

  return {
    db,
    query,
    connect: async () => ({
      query,
      release: () => {},
    }),
  };
}

// Wire our deterministic in-memory DB router onto dbPool for the HTTP E2E server
const origPoolQuery = dbPool.query.bind(dbPool);
const origPoolConnect = dbPool.connect.bind(dbPool);
const memDb = createInMemoryDbRouter();
dbPool.query = memDb.query;
dbPool.connect = memDb.connect;

// Configure platform developer-managed OpenAI key on server env & reload pool
process.env.OPENAI_API_KEYS = 'sk-platform-dev-managed-key-999999';
process.env.GEMINI_API_KEYS = '';
process.env.ANTHROPIC_API_KEYS = '';
process.env.GROQ_API_KEYS = '';
aiPool.reloadFromEnv();

const app = express();
app.use(express.json({ limit: '5mb' }));
app.use('/api/agent', agentRoutes);

const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const BASE = `http://127.0.0.1:${port}/api/agent`;

const tokenAlice = signUserToken({ id: 10, store_id: 1, role: 'admin', name: 'Alice Admin', email: 'alice@store1.test', token_version: 1 });
const tokenBob = signUserToken({ id: 11, store_id: 1, role: 'manager', name: 'Bob Manager', email: 'bob@store1.test', token_version: 1 });
const tokenEve = signUserToken({ id: 20, store_id: 2, role: 'admin', name: 'Eve OtherStore', email: 'eve@store2.test', token_version: 1 });

async function apiJson(method, relPath, token, body = null) {
  const res = await fetch(`${BASE}${relPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function apiStream(relPath, token, body, signal = null) {
  const res = await fetch(`${BASE}${relPath}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  const text = await res.text();
  const events = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    if (!block.trim() || block.startsWith(':')) continue;
    let event = 'message';
    let data = '';
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data += line.slice(5).trimStart();
    }
    if (data) {
      try {
        events.push({ event, data: JSON.parse(data) });
      } catch {}
    }
  }
  return { status: res.status, events };
}

try {
  // Scenario 1: New user opens Magida & inspects providers (no raw platform keys leaked!)
  await test('Scenario 1: New user opens Magida — provider catalog shows platform ready & zero leaked secrets', async () => {
    const r = await apiJson('GET', '/providers', tokenAlice);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.platform_ai_available, true);
    assert.strictEqual(r.data.byok_ai_available, false);
    const raw = JSON.stringify(r.data);
    assert.ok(!raw.includes('sk-platform-dev-managed'), 'Developer API key must NEVER appear in response');
    const openai = r.data.providers.find((p) => p.id === 'openai');
    const gemini = r.data.providers.find((p) => p.id === 'gemini');
    const claude = r.data.providers.find((p) => p.id === 'anthropic');
    assert.ok(openai?.platform_available && gemini && claude);
  });

  // Scenario 2 & 3 & 4: Developer-managed AI + SSE Streaming + Create & Restore Conversation
  let savedConvId = null;
  await test('Scenarios 2, 3 & 4: Developer-managed SSE stream + conversation persistence & restore', async () => {
    let seenAuth = '';
    await withMockFetch(async (url, init) => {
      seenAuth = init.headers.Authorization || '';
      const body = JSON.parse(init.body);
      assert.strictEqual(body.stream, true, 'Conversational turn must stream live SSE tokens');
      return makeSseResponse([
        'data: {"choices":[{"delta":{"content":"Welcome "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"to Magida AI!"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":" Ready."},"finish_reason":"stop"}],"usage":{"prompt_tokens":25,"completion_tokens":8,"total_tokens":33}}\n\n',
        'data: [DONE]\n\n',
      ]);
    }, async () => {
      const streamRes = await apiStream('/chat/stream', tokenAlice, {
        message: 'Hello Magida, give me a quick greeting for my store!',
        credential_mode: 'platform',
        client_turn_id: 'turn_sc2_001',
      });
      assert.strictEqual(streamRes.status, 200);
      assert.strictEqual(seenAuth, 'Bearer sk-platform-dev-managed-key-999999', 'Must route via developer-managed server key');
      const deltas = streamRes.events.filter((e) => e.event === 'delta').map((e) => e.data.text);
      // The start of a quick-chat reply is held until it shows whether the
      // model asked for the store's tools instead (lib/agentEngine.js); after
      // that, each piece is passed on as it arrives.
      assert.deepStrictEqual(deltas, ['Welcome to Magida AI!', ' Ready.']);
      const doneEvt = streamRes.events.find((e) => e.event === 'done');
      assert.ok(doneEvt, 'Must emit final done event');
      assert.strictEqual(doneEvt.data.response.reply, 'Welcome to Magida AI! Ready.');
      assert.strictEqual(doneEvt.data.response.credential_source, 'platform');
      savedConvId = doneEvt.data.response.conversation_id;
      assert.ok(savedConvId);
    });

    // Restore conversation list & messages
    const listRes = await apiJson('GET', '/conversations', tokenAlice);
    assert.strictEqual(listRes.status, 200);
    assert.ok(listRes.data.conversations.some((c) => c.id === savedConvId));

    const detailRes = await apiJson('GET', `/conversations/${savedConvId}`, tokenAlice);
    assert.strictEqual(detailRes.status, 200);
    assert.strictEqual(detailRes.data.messages.length, 2, 'Must store exactly 1 user + 1 assistant message (no streaming duplication!)');
    assert.strictEqual(detailRes.data.messages[1].status, 'completed');
    assert.strictEqual(detailRes.data.messages[1].content, 'Welcome to Magida AI! Ready.');
  });

  // Scenarios 5, 6, 7: Connect & validate OpenAI, Gemini, and Anthropic Claude BYOK keys
  await test('Scenarios 5, 6 & 7: Connect, validate & encrypt OpenAI, Gemini, and Anthropic Claude BYOK keys', async () => {
    await withMockFetch(async (url) => {
      if (url.includes('openai')) return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), { status: 200 });
      if (url.includes('generativelanguage')) return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }), { status: 200 });
      if (url.includes('anthropic')) return new Response(JSON.stringify({ content: [{ type: 'text', text: 'OK' }] }), { status: 200 });
      return new Response('{}', { status: 404 });
    }, async () => {
      const rOai = await apiJson('PUT', '/credentials/openai', tokenAlice, { api_key: 'sk-alice-byok-openai-key-111111', validate: true });
      const rGem = await apiJson('PUT', '/credentials/gemini', tokenAlice, { api_key: 'AIza-alice-byok-gemini-key-222222', validate: true });
      const rAnt = await apiJson('PUT', '/credentials/anthropic', tokenAlice, { api_key: 'sk-ant-alice-byok-claude-333333', validate: true });
      assert.strictEqual(rOai.status, 200);
      assert.strictEqual(rGem.status, 200);
      assert.strictEqual(rAnt.status, 200);
      assert.strictEqual(rOai.data.credential.validation_status, 'valid');
      assert.strictEqual(rGem.data.credential.validation_status, 'valid');
      assert.strictEqual(rAnt.data.credential.validation_status, 'valid');

      // Verify encrypted at rest in DB and raw keys never returned
      for (const cred of memDb.db.credentials) {
        assert.ok(cred.encrypted_key.startsWith('enc:v1:'), 'Stored credential must be AES-256-GCM encrypted');
        assert.ok(!cred.encrypted_key.includes('alice-byok'));
      }
      const overview = await apiJson('GET', '/providers', tokenAlice);
      const text = JSON.stringify(overview.data);
      assert.ok(!text.includes('sk-alice-byok-openai-key-111111'));
      assert.ok(!text.includes('AIza-alice-byok-gemini-key-222222'));
      assert.ok(!text.includes('sk-ant-alice-byok-claude-333333'));
    });
  });

  // Scenarios 8 & 9: Switch between Developer-Managed & BYOK modes + Select models
  await test('Scenarios 8 & 9: Switch platform vs BYOK modes and select specific models', async () => {
    await apiJson('PUT', '/preferences', tokenAlice, {
      credential_mode: 'byok',
      preferred_provider: 'openai',
      preferred_model: 'gpt-4.1',
    });

    const seenCalls = [];
    await withMockFetch(async (url, init) => {
      const body = JSON.parse(init.body);
      seenCalls.push({ url, auth: init.headers.Authorization || init.headers['x-api-key'] || init.headers['x-goog-api-key'], model: body.model });
      if (url.includes('anthropic')) {
        return new Response(JSON.stringify({ content: [{ type: 'text', text: '{"action":"final","reply":"Claude Haiku answer"}' }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"action":"final","reply":"OpenAI answer"}' } }] }), { status: 200 });
    }, async () => {
      // BYOK OpenAI gpt-4.1
      const byokRes = await apiJson('POST', '/chat', tokenAlice, { message: 'Tell me about store strategy' });
      assert.strictEqual(byokRes.status, 200);
      assert.strictEqual(byokRes.data.credential_source, 'user_byok');
      assert.strictEqual(seenCalls[0].auth, 'Bearer sk-alice-byok-openai-key-111111');
      assert.strictEqual(seenCalls[0].model, 'gpt-4.1');

      // Switch to Developer-Managed platform mode
      await apiJson('PUT', '/preferences', tokenAlice, {
        credential_mode: 'platform',
        preferred_provider: 'openai',
        preferred_model: 'gpt-4o-mini',
      });
      const platRes = await apiJson('POST', '/chat', tokenAlice, { message: 'Tell me about store strategy again' });
      assert.strictEqual(platRes.status, 200);
      assert.strictEqual(platRes.data.credential_source, 'platform');
      assert.strictEqual(seenCalls[1].auth, 'Bearer sk-platform-dev-managed-key-999999');
      assert.strictEqual(seenCalls[1].model, 'gpt-4o-mini');

      // Switch to BYOK Anthropic Claude 3.5 Haiku
      await apiJson('PUT', '/preferences', tokenAlice, {
        credential_mode: 'byok',
        preferred_provider: 'anthropic',
        preferred_model: 'claude-3-5-haiku-latest',
      });
      const claudeRes = await apiJson('POST', '/chat', tokenAlice, { message: 'Tell me about store strategy with Claude' });
      assert.strictEqual(claudeRes.status, 200);
      assert.strictEqual(claudeRes.data.credential_source, 'user_byok');
      assert.strictEqual(seenCalls[2].auth, 'sk-ant-alice-byok-claude-333333');
      assert.strictEqual(seenCalls[2].model, 'claude-3-5-haiku-latest');
    });
  });

  // Scenarios 10 & 11: Tool execution + continuation + honest error reporting + server-encrypted confirmation
  await test('Scenarios 10 & 11: Multi-step tool execution, continuation, honest tool failure & encrypted confirmation', async () => {
    await apiJson('PUT', '/preferences', tokenAlice, {
      credential_mode: 'byok',
      preferred_provider: 'openai',
      preferred_model: 'gpt-4.1-mini',
    });

    let callNum = 0;
    await withMockFetch(async (_url, init) => {
      callNum++;
      const body = JSON.parse(init.body);
      if (callNum === 1) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ action: 'tools', calls: [{ tool: 'get_store_overview', args: { period: 'month' } }] }) } }],
          }),
          { status: 200 }
        );
      }
      // Verify tool output was passed into step 2!
      const promptMsg = body.messages[body.messages.length - 1].content;
      assert.ok(promptMsg.includes('450000'), 'Tool result (450000 revenue) must be injected into continuation prompt');
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ action: 'final', reply: 'Monthly revenue is 450,000 XAF across 32 sales.' }) } }],
        }),
        { status: 200 }
      );
    }, async () => {
      const res = await apiJson('POST', '/chat', tokenAlice, {
        message: 'Analyze my revenue and expenses breakdown for this month carefully',
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.data.status, 'completed');
      assert.ok(res.data.reply.includes('450,000'));
      assert.strictEqual(res.data.executed_tools[0].tool, 'get_store_overview');
      assert.strictEqual(res.data.executed_tools[0].status, 'ok');
    });

    // Server-side encrypted confirmation for create_staff with PIN (zero pin_hash in token!)
    let staffStep = 0;
    let confirmToken = null;
    await withMockFetch(async () => {
      staffStep++;
      if (staffStep === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    action: 'tools',
                    calls: [{ tool: 'create_staff', args: { name: 'Claire Cashier', role: 'seller', pin: '4829' } }],
                  }),
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify({ action: 'final', reply: 'Please approve adding Claire.' }) } }] }),
        { status: 200 }
      );
    }, async () => {
      const res = await apiJson('POST', '/chat', tokenAlice, { message: 'Add new cashier Claire Cashier with PIN 4829' });
      assert.strictEqual(res.status, 200);
      assert.ok(res.data.pending_confirmation?.token?.startsWith('cfm_'), 'Must return opaque server-side confirmation token');
      const rawJson = JSON.stringify(res.data);
      assert.ok(!rawJson.includes('$2a$') && !rawJson.includes('$2b$') && !rawJson.includes('4829'), 'PIN and bcrypt hash must NEVER be sent to client');
      confirmToken = res.data.pending_confirmation.token;
    });

    // Cross-user confirmation hijack attempt (Bob tries to confirm Alice's action -> 403!)
    const hijack = await apiJson('POST', '/confirm', tokenBob, { token: confirmToken });
    assert.strictEqual(hijack.status, 403);

    // Legitimate confirmation by Alice succeeds once, and replay returns 409!
    const okConfirm = await apiJson('POST', '/confirm', tokenAlice, { token: confirmToken });
    assert.strictEqual(okConfirm.status, 200);
    assert.strictEqual(okConfirm.data.ok, true);
    const replayConfirm = await apiJson('POST', '/confirm', tokenAlice, { token: confirmToken });
    assert.strictEqual(replayConfirm.status, 409);

    // Honest tool failure reporting: if tool fails and LLM exhausts, status MUST be 'error' (never 'Done')
    await withMockFetch(async () => {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ action: 'tools', calls: [{ tool: 'unknown_broken_tool_xyz', args: {} }] }) } }],
        }),
        { status: 200 }
      );
    }, async () => {
      const failRes = await apiJson('POST', '/chat', tokenAlice, { message: 'Run broken operation please' });
      assert.strictEqual(failRes.status, 200);
      assert.strictEqual(failRes.data.status, 'error', 'Failed tool run must honestly report status=error');
      assert.ok(!failRes.data.reply.startsWith('Done.'), 'Must NEVER falsely claim Done when tool failed');
    });
  });

  // Scenario 12: Long conversation / long message stays within budget
  await test('Scenario 12: Long message & long conversation handled cleanly within context budget', async () => {
    const longConv = await apiJson('POST', '/conversations', tokenAlice, { title: 'Long Thread' });
    const cid = longConv.data.conversation.id;
    for (let i = 0; i < 25; i++) {
      memDb.db.messages.push({
        id: ++memDb.db.nextId,
        conversation_id: cid,
        store_id: 1,
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `Historical turn ${i}: ${'retail context '.repeat(40)}`,
        status: 'completed',
        tool_calls: [],
        artifacts: [],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
    }
    let observedPromptLen = 0;
    await withMockFetch(async (_url, init) => {
      const body = JSON.parse(init.body);
      observedPromptLen = body.messages.reduce((s, m) => s + String(m.content || '').length, 0);
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"action":"final","reply":"Budget respected."}' } }] }), { status: 200 });
    }, async () => {
      const res = await apiJson('POST', '/chat', tokenAlice, {
        conversation_id: cid,
        message: 'Summarize my store priorities: ' + 'detail '.repeat(300),
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.data.reply, 'Budget respected.');
      assert.ok(observedPromptLen < 28000, 'Long conversation must stay cleanly bounded');
    });
  });

  // Scenarios 13 & 14: Provider error (401) & Rate-limit (429 Retry-After)
  await test('Scenarios 13 & 14: Provider 401 error and 429 rate-limit surface clear normalized feedback', async () => {
    await apiJson('PUT', '/preferences', tokenAlice, {
      credential_mode: 'byok',
      preferred_provider: 'openai',
      preferred_model: 'gpt-4.1-mini',
      fallback_enabled: false,
    });

    await withMockFetch(async () => {
      return new Response(JSON.stringify({ error: { message: 'Incorrect API key provided: sk-alice-byok-openai-key-111111' } }), { status: 401 });
    }, async () => {
      const res = await apiJson('POST', '/chat', tokenAlice, { message: 'Explain retail gross margin' });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.data.status, 'error');
      assert.strictEqual(res.data.error_code, 'invalid_key');
      assert.ok(!res.data.reply.includes('sk-alice-byok'), 'Error reply must NEVER leak raw key');
    });

    await withMockFetch(async () => {
      return new Response(JSON.stringify({ error: { message: 'Rate limit reached' } }), {
        status: 429,
        headers: { 'retry-after': '42' },
      });
    }, async () => {
      const res = await apiJson('POST', '/chat', tokenAlice, { message: 'Explain retail markup' });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.data.status, 'error');
      assert.strictEqual(res.data.error_code, 'rate_limited');
      assert.ok(/\b42 seconds\b/.test(res.data.reply), 'Should surface parsed Retry-After duration to user');
    });
  });

  // Scenario 15: Network connection drops during streaming
  await test('Scenario 15: Dropped SSE stream preserves partial output and marks status=partial', async () => {
    await withMockFetch(async () => {
      return makeSseResponse(
        [
          'data: {"choices":[{"delta":{"content":"Partial answer "}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"before drop"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":" never sent"}}]}\n\n',
        ],
        { dropAfterChunks: 2 }
      );
    }, async () => {
      const res = await apiStream('/chat/stream', tokenAlice, {
        message: 'Give me general retail display advice',
        credential_mode: 'byok',
        provider: 'openai',
      });
      const deltas = res.events.filter((e) => e.event === 'delta').map((e) => e.data.text);
      assert.deepStrictEqual(deltas, ['Partial answer ', 'before drop']);
      const doneOrErr = res.events.find((e) => e.event === 'done' || e.event === 'error');
      assert.ok(doneOrErr);
      assert.strictEqual(doneOrErr.data.response.status, 'partial');
      assert.strictEqual(doneOrErr.data.response.reply, 'Partial answer before drop');
    });
  });

  // Scenario 16: User cancels ongoing response mid-stream
  await test('Scenario 16: User cancels ongoing SSE stream cleanly via AbortController', async () => {
    await withMockFetch(async (_url, init) => {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"First chunk "}}]}\n\n'));
          const timer = setTimeout(() => {
            try {
              controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"late chunk"}}]}\n\n'));
              controller.close();
            } catch {}
          }, 2000);
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            try {
              controller.error(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
            } catch {}
          });
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }, async () => {
      const ctrl = new AbortController();
      setTimeout(() => ctrl.abort(), 80);
      let aborted = false;
      try {
        await apiStream('/chat/stream', tokenAlice, { message: 'Tell me a long story about retail' }, ctrl.signal);
      } catch (err) {
        aborted = err?.name === 'AbortError' || ctrl.signal.aborted;
      }
      assert.strictEqual(aborted, true, 'Client abort must cleanly terminate stream request');
    });
  });

  // Scenario 17: User switches provider mid-conversation without losing history
  await test('Scenario 17: Provider switching mid-conversation (OpenAI -> Claude -> Gemini) preserves history', async () => {
    await apiJson('PUT', '/preferences', tokenAlice, { fallback_enabled: true });
    const conv = await apiJson('POST', '/conversations', tokenAlice, { title: 'Provider Switch Thread' });
    const cid = conv.data.conversation.id;

    let lastSeenHistory = '';
    await withMockFetch(async (url, init) => {
      const body = JSON.parse(init.body);
      if (url.includes('openai')) {
        return new Response(JSON.stringify({ choices: [{ message: { content: '{"action":"final","reply":"OpenAI remembered keyword ALPHA"}' } }] }), { status: 200 });
      }
      if (url.includes('anthropic')) {
        lastSeenHistory = body.messages.map((m) => m.content).join('\n');
        return new Response(JSON.stringify({ content: [{ type: 'text', text: '{"action":"final","reply":"Claude saw ALPHA and adds BETA"}' }] }), { status: 200 });
      }
      lastSeenHistory = body.contents.map((c) => c.parts[0].text).join('\n');
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"action":"final","reply":"Gemini saw ALPHA and BETA"}' }] } }] }), { status: 200 });
    }, async () => {
      const t1 = await apiJson('POST', '/chat', tokenAlice, { conversation_id: cid, credential_mode: 'byok', provider: 'openai', message: 'Remember codeword ALPHA for our chat' });
      assert.strictEqual(t1.status, 200);
      const t2 = await apiJson('POST', '/chat', tokenAlice, { conversation_id: cid, credential_mode: 'byok', provider: 'anthropic', message: 'What codeword did I share?' });
      assert.strictEqual(t2.status, 200);
      assert.ok(lastSeenHistory.includes('ALPHA'), 'Claude must receive prior OpenAI conversation history');
      const t3 = await apiJson('POST', '/chat', tokenAlice, { conversation_id: cid, credential_mode: 'byok', provider: 'gemini', message: 'Summarize both codewords now' });
      assert.strictEqual(t3.status, 200);
      assert.ok(lastSeenHistory.includes('BETA'), 'Gemini must receive prior Claude conversation history');
    });

    const restored = await apiJson('GET', `/conversations/${cid}`, tokenAlice);
    assert.strictEqual(restored.data.messages.length, 6);
  });

  // Scenario 18: User removes API key
  await test('Scenario 18: Removing BYOK API key deletes it and strict BYOK mode refuses cleanly', async () => {
    const delOai = await apiJson('DELETE', '/credentials/openai?scope=user', tokenAlice);
    assert.strictEqual(delOai.status, 200);
    assert.strictEqual(delOai.data.deleted, true);
    assert.strictEqual(memDb.db.credentials.some((c) => c.user_id === 10 && c.provider === 'openai'), false, 'OpenAI row must actually be deleted from DB');

    await apiJson('PUT', '/preferences', tokenAlice, {
      credential_mode: 'byok',
      preferred_provider: 'openai',
      fallback_enabled: false,
    });
    await withMockFetch(async () => {
      throw new Error('Should never hit upstream network when BYOK key is removed');
    }, async () => {
      const res = await apiJson('POST', '/chat', tokenAlice, { message: 'Hello after key removal' });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.data.status, 'error');
      assert.strictEqual(res.data.error_code, 'byok_not_configured');
    });
  });

  // Scenario 19: User logs out and logs back in
  await test('Scenario 19: Logout & re-login restores saved conversations, prefs, and encrypted keys', async () => {
    const freshTokenAlice = signUserToken({ id: 10, store_id: 1, role: 'admin', name: 'Alice Admin', email: 'alice@store1.test', token_version: 1 });
    const convs = await apiJson('GET', '/conversations', freshTokenAlice);
    assert.strictEqual(convs.status, 200);
    assert.ok(convs.data.conversations.some((c) => c.id === savedConvId));

    const prov = await apiJson('GET', '/providers', freshTokenAlice);
    assert.strictEqual(prov.status, 200);
    assert.ok(prov.data.providers.find((p) => p.id === 'anthropic')?.user_byok, 'Encrypted Anthropic BYOK key must persist across sessions');
  });

  // Scenario 20: Cross-user & cross-store access control (IDOR / BOLA protection)
  await test('Scenario 20: Cross-user (same store) & cross-store isolation blocks conversations, keys & admin scopes', async () => {
    // Bob (same store) tries to read, patch, or delete Alice's conversation -> 404!
    assert.strictEqual((await apiJson('GET', `/conversations/${savedConvId}`, tokenBob)).status, 404);
    assert.strictEqual((await apiJson('PATCH', `/conversations/${savedConvId}`, tokenBob, { title: 'Hacked' })).status, 404);
    assert.strictEqual((await apiJson('DELETE', `/conversations/${savedConvId}`, tokenBob)).status, 404);

    // Eve (different store) tries to access Alice's conversation -> 404!
    assert.strictEqual((await apiJson('GET', `/conversations/${savedConvId}`, tokenEve)).status, 404);

    // Bob tries to chat using Alice's conversation_id -> 404!
    const hijackChat = await apiJson('POST', '/chat', tokenBob, { conversation_id: savedConvId, message: 'Inject into Alice thread' });
    assert.strictEqual(hijackChat.status, 404);

    // Bob cannot see Alice's personal BYOK keys (Gemini/Anthropic)!
    const bobProv = await apiJson('GET', '/providers', tokenBob);
    assert.strictEqual(bobProv.data.byok_ai_available, false, 'User B must NEVER see User A personal BYOK keys');

    // Manager (Bob) cannot save store-wide key -> 403!
    const mgrStoreKey = await apiJson('PUT', '/credentials/openai', tokenBob, { api_key: 'sk-bob-store-attempt', scope: 'store', validate: false });
    assert.strictEqual(mgrStoreKey.status, 403);
  });

  // Scenario 21: Concurrent conversations
  await test('Scenario 21: Concurrent conversations run in parallel without state corruption', async () => {
    const cA = (await apiJson('POST', '/conversations', tokenAlice, { title: 'Concurrent A' })).data.conversation.id;
    const cB = (await apiJson('POST', '/conversations', tokenAlice, { title: 'Concurrent B' })).data.conversation.id;

    await withMockFetch(async (_url, init) => {
      const body = JSON.parse(init.body);
      const text = JSON.stringify(body);
      if (text.includes('TOPIC_A')) {
        await new Promise((r) => setTimeout(r, 30));
        return new Response(JSON.stringify({ choices: [{ message: { content: '{"action":"final","reply":"Reply for A only"}' } }] }), { status: 200 });
      }
      await new Promise((r) => setTimeout(r, 5));
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"action":"final","reply":"Reply for B only"}' } }] }), { status: 200 });
    }, async () => {
      const [rA, rB] = await Promise.all([
        apiJson('POST', '/chat', tokenAlice, { conversation_id: cA, credential_mode: 'platform', message: 'Discuss TOPIC_A' }),
        apiJson('POST', '/chat', tokenAlice, { conversation_id: cB, credential_mode: 'platform', message: 'Discuss TOPIC_B' }),
      ]);
      assert.strictEqual(rA.data.reply, 'Reply for A only');
      assert.strictEqual(rB.data.reply, 'Reply for B only');
    });

    const dA = await apiJson('GET', `/conversations/${cA}`, tokenAlice);
    const dB = await apiJson('GET', `/conversations/${cB}`, tokenAlice);
    assert.strictEqual(dA.data.messages.length, 2);
    assert.strictEqual(dB.data.messages.length, 2);
    assert.ok(dA.data.messages[1].content.includes('A only'));
    assert.ok(dB.data.messages[1].content.includes('B only'));
  });

  // Scenario 22: Reload recovery & client_turn_id deduplication
  await test('Scenario 22: Reload recovery & client_turn_id retry prevents duplicate messages', async () => {
    const conv = await apiJson('POST', '/conversations', tokenAlice, { title: 'Reload Test' });
    const cid = conv.data.conversation.id;

    await withMockFetch(async () => {
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"action":"final","reply":"Idempotent reply"}' } }] }), { status: 200 });
    }, async () => {
      await apiJson('POST', '/chat', tokenAlice, {
        conversation_id: cid,
        credential_mode: 'platform',
        client_turn_id: 'turn_dup_guard_001',
        message: 'Check reload idempotency',
      });
      await apiJson('POST', '/chat', tokenAlice, {
        conversation_id: cid,
        credential_mode: 'platform',
        client_turn_id: 'turn_dup_guard_001',
        message: 'Check reload idempotency',
      });
    });

    const restored = await apiJson('GET', `/conversations/${cid}`, tokenAlice);
    assert.strictEqual(restored.data.messages.length, 2, 'Duplicate retry with same client_turn_id must NOT create duplicate rows');
  });
} finally {
  server.close();
  dbPool.query = origPoolQuery;
  dbPool.connect = origPoolConnect;
}

console.log(`\n===================================================================`);
console.log(`  RESULTS: ${passed} passed, ${failed} failed`);
console.log(`===================================================================\n`);

if (failed > 0) process.exit(1);
