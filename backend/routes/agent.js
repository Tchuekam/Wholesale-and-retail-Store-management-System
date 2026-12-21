const express = require('express');
const pool = require('../db');
const { requireAuth, requireManager } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');
const { wrapRouter } = require('../middleware/asyncHandler');
const { aiPool } = require('../lib/aiFallbackPool');
const { runAgentTurn, confirmAgentAction, SKILLS_CATALOG } = require('../lib/agentEngine');

const router = express.Router();

const agentRateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 60,
  message: 'AI Agent rate limit reached. Please wait a moment and try again.',
});

// POST /api/agent/chat — Autonomous omnipresent AI agent turn
router.post('/chat', requireAuth, requireManager, agentRateLimiter, async (req, res) => {
  const { message, history, current_route, language } = req.body || {};
  const result = await runAgentTurn({
    message,
    history,
    currentRoute: typeof current_route === 'string' ? current_route.slice(0, 120) : '/admin',
    language: typeof language === 'string' ? language.slice(0, 8) : 'en',
    storeId: req.user.store_id,
    userId: req.user.id,
    role: req.user.role,
  });
  if (result?.error && result?.status) {
    return res.status(result.status).json({ error: result.error });
  }
  res.json(result);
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
