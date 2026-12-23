const express = require('express');
const pool = require('../db');
const { requireAuth, requireAdmin, requireManager } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');
const { wrapRouter } = require('../middleware/asyncHandler');
const { aiPool } = require('../lib/aiFallbackPool');
const { runAgentTurn, confirmAgentAction, SKILLS_CATALOG } = require('../lib/agentEngine');
const { listStoreMemories } = require('../lib/agentAdvancedTools');
const { scanProactiveIntelligence, buildBusinessContextSnapshot } = require('../lib/agentBusinessBrain');

const router = express.Router();

const agentRateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 60,
  message: 'AI Agent rate limit reached. Please wait a moment and try again.',
});

// POST /api/agent/chat — Autonomous omnipresent AI agent turn (text + optional image/file attachment)
router.post('/chat', requireAuth, requireManager, agentRateLimiter, async (req, res) => {
  const { message, history, current_route, language, attachment, thread_id, voice_mode } = req.body || {};

  // Strictly sanitize optional attachment payload
  let safeAttachment = null;
  if (attachment && typeof attachment === 'object') {
    if (attachment.kind === 'image' && typeof attachment.data === 'string' && attachment.data.length <= 6 * 1024 * 1024) {
      safeAttachment = {
        kind: 'image',
        name: String(attachment.name || 'image.jpg').slice(0, 120),
        mimeType: /^image\/(jpeg|png|webp|gif)$/i.test(String(attachment.mimeType || '')) ? String(attachment.mimeType) : 'image/jpeg',
        data: attachment.data,
      };
    } else if (attachment.kind === 'file' && typeof attachment.text === 'string' && attachment.text.length <= 120_000) {
      safeAttachment = {
        kind: 'file',
        name: String(attachment.name || 'document.txt').slice(0, 120),
        text: attachment.text,
      };
    }
  }

  const result = await runAgentTurn({
    message,
    history,
    currentRoute: typeof current_route === 'string' ? current_route.slice(0, 120) : '/admin',
    language: typeof language === 'string' ? language.slice(0, 8) : 'en',
    attachment: safeAttachment,
    threadId: typeof thread_id === 'string' ? thread_id.slice(0, 64) : 'default',
    voiceMode: Boolean(voice_mode),
    storeId: req.user.store_id,
    userId: req.user.id,
    role: req.user.role,
  });
  if (result?.error && result?.status) {
    return res.status(result.status).json({ error: result.error });
  }
  res.json(result);
});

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

// PUT /api/agent/keys — Admin saves comma-separated Gemini / Groq keys directly to this store
router.put('/keys', requireAuth, requireAdmin, agentRateLimiter, async (req, res) => {
  const { gemini_keys, groq_keys } = req.body || {};
  const updates = [];
  const params = [];
  if (gemini_keys !== undefined) {
    params.push(typeof gemini_keys === 'string' && gemini_keys.trim() ? gemini_keys.trim().slice(0, 4000) : null);
    updates.push(`vision_gemini_key = $${params.length}`);
  }
  if (groq_keys !== undefined) {
    params.push(typeof groq_keys === 'string' && groq_keys.trim() ? groq_keys.trim().slice(0, 4000) : null);
    updates.push(`vision_groq_key = $${params.length}`);
  }
  if (updates.length === 0) return res.status(400).json({ error: 'Provide gemini_keys or groq_keys' });
  params.push(req.user.store_id);
  await pool.query(`UPDATE stores SET ${updates.join(', ')} WHERE id = $${params.length}`, params);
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
router.get('/proactive', requireAuth, requireManager, async (req, res) => {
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

// GET /api/agent/status — Live multi-provider fallback pool health (keys masked)
router.get('/status', requireAuth, requireManager, async (req, res) => {
  const status = aiPool.getPoolStatus();
  let storeKeyCounts = { gemini: 0, groq: 0 };
  try {
    const r = await pool.query('SELECT vision_gemini_key, vision_groq_key FROM stores WHERE id = $1', [req.user.store_id]);
    const row = r.rows[0] || {};
    storeKeyCounts = {
      gemini: typeof row.vision_gemini_key === 'string' ? row.vision_gemini_key.split(',').filter((s) => s.trim()).length : 0,
      groq: typeof row.vision_groq_key === 'string' ? row.vision_groq_key.split(',').filter((s) => s.trim()).length : 0,
    };
  } catch {}
  res.json({ ...status, storeKeys: storeKeyCounts });
});

module.exports = wrapRouter(router);
