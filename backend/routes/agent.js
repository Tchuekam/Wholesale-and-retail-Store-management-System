const express = require('express');
const pool = require('../db');
const { requireAuth, requireAdmin, requireManager } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');
const { wrapRouter } = require('../middleware/asyncHandler');
const { aiPool } = require('../lib/aiFallbackPool');
const { runAgentTurn, confirmAgentAction, SKILLS_CATALOG } = require('../lib/agentEngine');
const { listStoreMemories } = require('../lib/agentAdvancedTools');
const { scanProactiveIntelligence, buildBusinessContextSnapshot } = require('../lib/agentBusinessBrain');
const { encryptSecret, decryptSecret } = require('../lib/cryptoSecrets');
const { normalizeProviderId, getProviderMeta } = require('../lib/ai/catalog');
const { validateKey } = require('../lib/ai/adapters');
const { getPlatformUsage } = require('../lib/ai/platformUsage');
const {
  getUserPreferences,
  saveUserPreferences,
  upsertCredential,
  deleteCredential,
  loadDecryptedByokCredentials,
  getProviderOverviewForUser,
} = require('../lib/ai/credentialStore');
const {
  listConversations,
  getConversation,
  ensureConversation,
  updateConversation,
  deleteConversation,
} = require('../lib/agentConversations');

const router = express.Router();

// Signed-in routes count per user (see createRateLimiter on shared addresses).
const perUserKey = (req) => (req.user?.id ? `user:${req.user.store_id}:${req.user.id}` : null);

const agentRateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 60,
  message: 'AI Agent rate limit reached. Please wait a moment and try again.',
  keyGenerator: perUserKey,
});

const credentialRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 40,
  message: 'Too many AI credential requests. Please wait a moment before trying again.',
  keyGenerator: perUserKey,
});

// How many agent turns one user may have running at once. Each holds a provider
// connection and a database client for its tools; a stuck client retrying in a
// loop must not be able to starve the hub.
const MAX_CONCURRENT_TURNS_PER_USER = 3;
const runningTurns = new Map();

function acquireTurnSlot(req, res, next) {
  const key = perUserKey(req) || 'anonymous';
  const running = runningTurns.get(key) || 0;
  if (running >= MAX_CONCURRENT_TURNS_PER_USER) {
    res.setHeader('Retry-After', '5');
    return res.status(429).json({
      error: 'You already have several AI requests running. Wait for one to finish, or stop it, and try again.',
      code: 'too_many_concurrent_turns',
    });
  }
  runningTurns.set(key, running + 1);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    const left = (runningTurns.get(key) || 1) - 1;
    if (left <= 0) runningTurns.delete(key);
    else runningTurns.set(key, left);
  };
  // 'close' fires once the response is finished or the client went away.
  res.on('close', release);
  next();
}

function sanitizeAttachment(attachment) {
  if (!attachment || typeof attachment !== 'object') return null;
  if (attachment.kind === 'image' && typeof attachment.data === 'string' && attachment.data.length <= 6 * 1024 * 1024) {
    return {
      kind: 'image',
      name: String(attachment.name || 'image.jpg').slice(0, 120),
      mimeType: /^image\/(jpeg|png|webp|gif)$/i.test(String(attachment.mimeType || '')) ? String(attachment.mimeType) : 'image/jpeg',
      data: attachment.data,
    };
  }
  if (attachment.kind === 'file' && typeof attachment.text === 'string' && attachment.text.length <= 120_000) {
    return {
      kind: 'file',
      name: String(attachment.name || 'document.txt').slice(0, 120),
      text: attachment.text,
    };
  }
  return null;
}

// ============================================================================
// CHAT & STREAMING AGENT EXECUTION
// ============================================================================

// POST /api/agent/chat — Autonomous omnipresent AI agent turn (JSON response)
router.post('/chat', requireAuth, requireManager, agentRateLimiter, acquireTurnSlot, async (req, res) => {
  const {
    message,
    history,
    current_route,
    language,
    attachment,
    thread_id,
    conversation_id,
    client_turn_id,
    credential_mode,
    provider,
    model,
    voice_mode,
  } = req.body || {};

  const abortCtrl = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) abortCtrl.abort(new Error('Client disconnected'));
  });

  const result = await runAgentTurn({
    message,
    history,
    currentRoute: typeof current_route === 'string' ? current_route.slice(0, 120) : '/admin',
    language: typeof language === 'string' ? language.slice(0, 8) : 'en',
    attachment: sanitizeAttachment(attachment),
    threadId: typeof thread_id === 'string' ? thread_id.slice(0, 64) : 'default',
    conversationId: typeof conversation_id === 'string' ? conversation_id.slice(0, 64) : null,
    clientTurnId: typeof client_turn_id === 'string' ? client_turn_id.slice(0, 80) : null,
    credentialMode: typeof credential_mode === 'string' ? credential_mode.trim().toLowerCase() : null,
    provider: typeof provider === 'string' ? provider.trim().toLowerCase() : null,
    model: typeof model === 'string' ? model.trim().slice(0, 120) : null,
    voiceMode: Boolean(voice_mode),
    storeId: req.user.store_id,
    userId: req.user.id,
    role: req.user.role,
    stream: false,
    signal: abortCtrl.signal,
  });

  if (result?.error && result?.status) {
    return res.status(result.status).json({ error: result.error, ...(result.code ? { code: result.code } : {}) });
  }
  res.json(result);
});

// POST /api/agent/chat/stream — Real-time Server-Sent Events (SSE) agent execution
router.post('/chat/stream', requireAuth, requireManager, agentRateLimiter, acquireTurnSlot, async (req, res) => {
  const {
    message,
    history,
    current_route,
    language,
    attachment,
    thread_id,
    conversation_id,
    client_turn_id,
    credential_mode,
    provider,
    model,
    voice_mode,
  } = req.body || {};

  const safeAttachment = sanitizeAttachment(attachment);
  if (!String(message || '').trim() && !safeAttachment) {
    return res.status(400).json({ error: 'Message is required' });
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const abortCtrl = new AbortController();
  let closed = false;

  const sendSse = (eventType, payload) => {
    if (closed || res.writableEnded) return;
    try {
      res.write(`event: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`);
      res.flush?.();
    } catch {
      closed = true;
    }
  };

  // Listen on the response, not the request: by the time this handler runs the
  // JSON body has been read and the request stream has already closed, so
  // req 'close' never fires on a disconnect and Stop would never reach the
  // provider. The response's 'close' fires when the client goes away.
  const keepalive = setInterval(() => {
    if (!closed && !res.writableEnded) {
      try {
        res.write(': keepalive\n\n');
      } catch {
        closed = true;
      }
    }
  }, 15_000);
  keepalive.unref?.();

  res.on('close', () => {
    clearInterval(keepalive);
    if (!res.writableEnded) {
      closed = true;
      abortCtrl.abort(new Error('Request cancelled by client'));
    }
  });

  try {
    const result = await runAgentTurn({
      message,
      history,
      currentRoute: typeof current_route === 'string' ? current_route.slice(0, 120) : '/admin',
      language: typeof language === 'string' ? language.slice(0, 8) : 'en',
      attachment: safeAttachment,
      threadId: typeof thread_id === 'string' ? thread_id.slice(0, 64) : 'default',
      conversationId: typeof conversation_id === 'string' ? conversation_id.slice(0, 64) : null,
      clientTurnId: typeof client_turn_id === 'string' ? client_turn_id.slice(0, 80) : null,
      credentialMode: typeof credential_mode === 'string' ? credential_mode.trim().toLowerCase() : null,
      provider: typeof provider === 'string' ? provider.trim().toLowerCase() : null,
      model: typeof model === 'string' ? model.trim().slice(0, 120) : null,
      voiceMode: Boolean(voice_mode),
      storeId: req.user.store_id,
      userId: req.user.id,
      role: req.user.role,
      stream: true,
      signal: abortCtrl.signal,
      onEvent: (evt) => {
        if (!evt || !evt.type) return;
        sendSse(evt.type, evt);
      },
    });

    if (result?.error && result?.status) {
      sendSse('error', { code: result.code || 'bad_request', status: result.status, message: result.error });
    }
  } catch (err) {
    if (!closed) {
      sendSse('error', {
        code: 'internal_error',
        message: err?.status ? err.message : 'Agent stream encountered an unexpected error',
      });
    }
  } finally {
    clearInterval(keepalive);
    if (!res.writableEnded) {
      res.end();
    }
  }
});

// ============================================================================
// MULTI-PROVIDER AI INFRASTRUCTURE & BYOK CREDENTIAL MANAGEMENT
// ============================================================================

// GET /api/agent/providers — Provider catalog, platform availability, user prefs & masked BYOK keys
router.get('/providers', requireAuth, requireManager, async (req, res) => {
  const overview = await getProviderOverviewForUser({
    storeId: req.user.store_id,
    userId: req.user.id,
    aiPool,
  });
  res.json(overview);
});

// GET /api/agent/providers/:provider/models — Supported models & capabilities for a provider
router.get('/providers/:provider/models', requireAuth, requireManager, (req, res) => {
  const providerId = normalizeProviderId(req.params.provider);
  if (!providerId) return res.status(404).json({ error: 'Unsupported AI provider' });
  const meta = getProviderMeta(providerId);
  res.json({
    provider: meta.id,
    name: meta.name,
    default_model: meta.defaultModel,
    default_vision_model: meta.defaultVisionModel,
    models: meta.models.map((m) => ({
      id: m.id,
      name: m.name,
      tier: m.tier,
      context_window: m.contextWindow,
      max_output_tokens: m.maxOutputTokens,
      capabilities: { ...m.capabilities },
    })),
  });
});

// GET /api/agent/preferences — User's AI routing mode & preferred provider/model
router.get('/preferences', requireAuth, requireManager, async (req, res) => {
  const prefs = await getUserPreferences(req.user.store_id, req.user.id);
  res.json({ preferences: prefs });
});

// PUT /api/agent/preferences — Switch between Developer-Managed (platform), BYOK, or Auto + preferred provider/model
router.put('/preferences', requireAuth, requireManager, credentialRateLimiter, async (req, res) => {
  const { credential_mode, preferred_provider, preferred_model, fallback_enabled } = req.body || {};
  try {
    const preferences = await saveUserPreferences(req.user.store_id, req.user.id, {
      credential_mode,
      preferred_provider,
      preferred_model,
      fallback_enabled,
    });
    res.json({ ok: true, preferences });
  } catch (err) {
    if (err?.status === 400) return res.status(400).json({ error: err.message });
    throw err;
  }
});

// POST /api/agent/credentials/:provider/validate — Live-validate a candidate or saved BYOK key
router.post('/credentials/:provider/validate', requireAuth, requireManager, credentialRateLimiter, async (req, res) => {
  const providerId = normalizeProviderId(req.params.provider);
  if (!providerId) return res.status(400).json({ error: 'Unsupported AI provider' });

  const { api_key, model, use_saved = false, scope = 'user' } = req.body || {};
  let candidateKey = typeof api_key === 'string' ? api_key.trim() : '';

  if (!candidateKey && use_saved) {
    const saved = await loadDecryptedByokCredentials(req.user.store_id, req.user.id);
    const wantedSource = scope === 'store' ? 'store_byok' : 'user_byok';
    const found =
      saved.find((c) => c.provider === providerId && c.source === wantedSource) ||
      saved.find((c) => c.provider === providerId);
    if (!found) {
      return res.status(404).json({ ok: false, code: 'byok_not_configured', error: 'No saved API key found for this provider' });
    }
    candidateKey = found.apiKey;
  }

  if (!candidateKey) {
    return res.status(400).json({ ok: false, code: 'invalid_key', error: 'API key is required to validate' });
  }

  const check = await validateKey({
    provider: providerId,
    apiKey: candidateKey,
    model: typeof model === 'string' && model.trim() ? model.trim().slice(0, 120) : null,
  });

  // Update persisted validation status when re-validating a saved key
  if (use_saved) {
    const cleanScope = scope === 'store' ? 'store' : 'user';
    if (cleanScope === 'user' || req.user.role === 'admin') {
      await pool
        .query(
          `UPDATE ai_provider_credentials
           SET validation_status = $1, validation_error = $2, last_validated_at = now(), updated_at = now()
           WHERE store_id = $3 AND scope = $4 AND provider = $5
             AND (($4 = 'user' AND user_id = $6) OR ($4 = 'store' AND user_id IS NULL))`,
          [
            check.ok ? 'valid' : 'invalid',
            check.ok ? null : String(check.userMessage || check.error || 'Validation failed').slice(0, 300),
            req.user.store_id,
            cleanScope,
            providerId,
            req.user.id,
          ]
        )
        .catch(() => {});
    }
  }

  if (!check.ok) {
    return res.status(200).json({
      ok: false,
      provider: providerId,
      model: check.model,
      code: check.code,
      error: check.userMessage || check.error,
      latency_ms: check.latencyMs,
    });
  }

  res.json({
    ok: true,
    provider: providerId,
    model: check.model,
    latency_ms: check.latencyMs,
  });
});

// PUT /api/agent/credentials/:provider — Save or replace an encrypted BYOK API key
router.put('/credentials/:provider', requireAuth, requireManager, credentialRateLimiter, async (req, res) => {
  const providerId = normalizeProviderId(req.params.provider);
  if (!providerId) return res.status(400).json({ error: 'Unsupported AI provider' });

  const { api_key, scope = 'user', label = null, default_model = null, validate = true } = req.body || {};
  const cleanScope = scope === 'store' ? 'store' : 'user';

  if (cleanScope === 'store' && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only store administrators can manage store-wide API keys' });
  }

  const cleanKey = typeof api_key === 'string' ? api_key.trim() : '';
  if (!cleanKey || cleanKey.length < 8) {
    return res.status(400).json({ error: 'Please enter a valid API key' });
  }

  let validationStatus = 'unverified';
  let validationError = null;
  let validatedModel = default_model || null;

  if (validate !== false) {
    const check = await validateKey({
      provider: providerId,
      apiKey: cleanKey,
      model: typeof default_model === 'string' && default_model.trim() ? default_model.trim().slice(0, 120) : null,
    });
    if (!check.ok) {
      return res.status(400).json({
        error: check.userMessage || check.error || 'API key validation failed',
        code: check.code,
        provider: providerId,
      });
    }
    validationStatus = 'valid';
    validatedModel = validatedModel || check.model || null;
  }

  const saved = await upsertCredential({
    storeId: req.user.store_id,
    userId: req.user.id,
    scope: cleanScope,
    provider: providerId,
    apiKey: cleanKey,
    label,
    defaultModel: validatedModel,
    validationStatus,
    validationError,
  });

  // Keep legacy stores.vision_*_key encrypted in sync for store-wide Gemini/Groq keys
  if (cleanScope === 'store' && (providerId === 'gemini' || providerId === 'groq')) {
    const col = providerId === 'gemini' ? 'vision_gemini_key' : 'vision_groq_key';
    const aad = `store:${req.user.store_id}:ai_keys`;
    await pool
      .query(`UPDATE stores SET ${col} = $1 WHERE id = $2`, [
        encryptSecret(cleanKey, { purpose: 'ai_credentials', aad }),
        req.user.store_id,
      ])
      .catch(() => {});
  }

  res.json({ ok: true, credential: saved });
});

// DELETE /api/agent/credentials/:provider — Remove a user or store BYOK key
router.delete('/credentials/:provider', requireAuth, requireManager, credentialRateLimiter, async (req, res) => {
  const providerId = normalizeProviderId(req.params.provider);
  if (!providerId) return res.status(400).json({ error: 'Unsupported AI provider' });

  const cleanScope = req.query.scope === 'store' || req.body?.scope === 'store' ? 'store' : 'user';
  if (cleanScope === 'store' && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only store administrators can remove store-wide API keys' });
  }

  const out = await deleteCredential({
    storeId: req.user.store_id,
    userId: req.user.id,
    scope: cleanScope,
    provider: providerId,
  });
  res.json(out);
});

// ============================================================================
// SERVER-PERSISTED CONVERSATIONS (STRICTLY SCOPED TO STORE + USER)
// ============================================================================

router.get('/conversations', requireAuth, requireManager, async (req, res) => {
  const conversations = await listConversations({
    storeId: req.user.store_id,
    userId: req.user.id,
    limit: req.query.limit,
    offset: req.query.offset,
  });
  res.json({ conversations });
});

router.post('/conversations', requireAuth, requireManager, async (req, res) => {
  const { title, provider, model, credential_mode } = req.body || {};
  const conv = await ensureConversation({
    storeId: req.user.store_id,
    userId: req.user.id,
    title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 140) : 'New conversation',
    provider: typeof provider === 'string' ? provider : null,
    model: typeof model === 'string' ? model : null,
    credentialMode: typeof credential_mode === 'string' ? credential_mode : null,
  });
  res.status(201).json({ conversation: conv });
});

router.get('/conversations/:id', requireAuth, requireManager, async (req, res) => {
  const data = await getConversation({
    storeId: req.user.store_id,
    userId: req.user.id,
    conversationId: req.params.id,
    messageLimit: req.query.limit,
  });
  if (!data) return res.status(404).json({ error: 'Conversation not found' });
  res.json(data);
});

router.patch('/conversations/:id', requireAuth, requireManager, async (req, res) => {
  const { title, provider, model, credential_mode, archived } = req.body || {};
  const updated = await updateConversation({
    storeId: req.user.store_id,
    userId: req.user.id,
    conversationId: req.params.id,
    title,
    provider,
    model,
    credentialMode: credential_mode,
    archived,
  });
  if (!updated) return res.status(404).json({ error: 'Conversation not found' });
  res.json({ ok: true, conversation: updated });
});

router.delete('/conversations/:id', requireAuth, requireManager, async (req, res) => {
  const deleted = await deleteConversation({
    storeId: req.user.store_id,
    userId: req.user.id,
    conversationId: req.params.id,
  });
  if (!deleted) return res.status(404).json({ error: 'Conversation not found' });
  res.json({ ok: true });
});

// ============================================================================
// MEMORIES, CONFIRMATIONS, LEGACY KEYS, SKILLS, PROACTIVE BRAIN & STATUS
// ============================================================================

// GET /api/agent/memories — Read persisted store memories
router.get('/memories', requireAuth, requireManager, async (req, res) => {
  const memories = await listStoreMemories(req.user.store_id);
  res.json({ memories });
});

// DELETE /api/agent/memories/:key — Forget a store memory
router.delete('/memories/:key', requireAuth, requireManager, async (req, res) => {
  const key = String(req.params.key || '').trim().toLowerCase().slice(0, 64);
  if (!key) return res.status(400).json({ error: 'Memory key is required' });
  await pool.query('DELETE FROM agent_memories WHERE store_id = $1 AND memory_key = $2', [req.user.store_id, key]);
  res.json({ ok: true });
});

// PUT /api/agent/keys — Legacy admin endpoint: encrypts store Gemini/Groq keys at rest & syncs BYOK table
router.put('/keys', requireAuth, requireAdmin, credentialRateLimiter, async (req, res) => {
  const { gemini_keys, groq_keys } = req.body || {};
  const updates = [];
  const params = [];
  const aad = `store:${req.user.store_id}:ai_keys`;

  if (gemini_keys !== undefined) {
    const clean = typeof gemini_keys === 'string' && gemini_keys.trim() ? gemini_keys.trim().slice(0, 4000) : null;
    params.push(clean ? encryptSecret(clean, { purpose: 'ai_credentials', aad }) : null);
    updates.push(`vision_gemini_key = $${params.length}`);
    if (clean) {
      await upsertCredential({
        storeId: req.user.store_id,
        userId: req.user.id,
        scope: 'store',
        provider: 'gemini',
        apiKey: clean,
        label: 'Store Gemini Key',
        validationStatus: 'unverified',
      }).catch(() => {});
    } else {
      await deleteCredential({ storeId: req.user.store_id, userId: req.user.id, scope: 'store', provider: 'gemini' }).catch(() => {});
    }
  }
  if (groq_keys !== undefined) {
    const clean = typeof groq_keys === 'string' && groq_keys.trim() ? groq_keys.trim().slice(0, 4000) : null;
    params.push(clean ? encryptSecret(clean, { purpose: 'ai_credentials', aad }) : null);
    updates.push(`vision_groq_key = $${params.length}`);
    if (clean) {
      await upsertCredential({
        storeId: req.user.store_id,
        userId: req.user.id,
        scope: 'store',
        provider: 'groq',
        apiKey: clean,
        label: 'Store Groq Key',
        validationStatus: 'unverified',
      }).catch(() => {});
    } else {
      await deleteCredential({ storeId: req.user.store_id, userId: req.user.id, scope: 'store', provider: 'groq' }).catch(() => {});
    }
  }
  if (updates.length === 0) return res.status(400).json({ error: 'Provide gemini_keys or groq_keys' });
  params.push(req.user.store_id);
  await pool.query(`UPDATE stores SET ${updates.join(', ')} WHERE id = $${params.length}`, params);

  await pool
    .query(`INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, $3, $4)`, [
      req.user.store_id,
      req.user.id,
      'ai_store_keys_updated',
      JSON.stringify({ gemini_updated: gemini_keys !== undefined, groq_updated: groq_keys !== undefined }),
    ])
    .catch(() => {});

  res.json({ ok: true });
});

// POST /api/agent/confirm — Execute a previously previewed high-impact action
router.post('/confirm', requireAuth, requireManager, agentRateLimiter, async (req, res) => {
  const { token, language } = req.body || {};
  const result = await confirmAgentAction({
    token,
    storeId: req.user.store_id,
    userId: req.user.id,
    role: req.user.role,
    language: typeof language === 'string' ? language.slice(0, 8) : 'en',
  });
  if (result?.error && result?.status) {
    return res.status(result.status).json({ error: result.error });
  }
  if (!result.ok) {
    return res.status(400).json({ error: result.result?.error || 'Action could not be completed' });
  }
  res.json(result);
});

// GET /api/agent/skills — Full capabilities catalog for the Agent Studio UI
router.get('/skills', requireAuth, requireManager, (req, res) => {
  res.json({ skills: SKILLS_CATALOG });
});

// GET /api/agent/proactive — Proactive Business Brain intelligence & anomaly feed
router.get('/proactive', requireAuth, requireManager, agentRateLimiter, async (req, res) => {
  const lang = typeof req.query.language === 'string' ? req.query.language.slice(0, 8) : 'en';
  const force = req.query.refresh === '1' || req.query.refresh === 'true';
  if (force) {
    await buildBusinessContextSnapshot(req.user.store_id, { forceRefresh: true });
  }
  const report = await scanProactiveIntelligence(req.user.store_id, { language: lang });
  res.json({
    snapshot: report.snapshot,
    alert_count: report.alert_count,
    critical_count: report.critical_count,
    high_count: report.high_count,
    alerts: report.alerts,
  });
});

// GET /api/agent/status — Tenant-safe multi-provider status & BYOK summary
router.get('/status', requireAuth, requireManager, async (req, res) => {
  const status = aiPool.getSafeStatusForTenant();
  let storeKeyCounts = { gemini: 0, groq: 0 };
  try {
    const r = await pool.query('SELECT vision_gemini_key, vision_groq_key FROM stores WHERE id = $1', [req.user.store_id]);
    const row = r.rows[0] || {};
    const aad = `store:${req.user.store_id}:ai_keys`;
    const gPlain = decryptSecret(row.vision_gemini_key, { purpose: 'ai_credentials', aad }) || '';
    const qPlain = decryptSecret(row.vision_groq_key, { purpose: 'ai_credentials', aad }) || '';
    storeKeyCounts = {
      gemini: gPlain.split(',').filter((s) => s.trim()).length,
      groq: qPlain.split(',').filter((s) => s.trim()).length,
    };
  } catch {}

  const overview = await getProviderOverviewForUser({
    storeId: req.user.store_id,
    userId: req.user.id,
    aiPool,
  }).catch(() => null);

  res.json({
    ...status,
    storeKeys: storeKeyCounts,
    preferences: overview?.preferences || null,
    platform_ai_available: overview?.platform_ai_available ?? status.platformAvailable,
    byok_ai_available: overview?.byok_ai_available ?? false,
    // Today's use of developer-funded AI by this store, against its allowance.
    platform_usage: await getPlatformUsage(req.user.store_id),
  });
});

module.exports = wrapRouter(router);
