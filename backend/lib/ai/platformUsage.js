/**
 * Daily per-store allowance for developer-funded ("Magida Managed") AI.
 *
 * Platform keys belong to whoever runs this server and every store shares them,
 * so without a cap one store (or one scripted client) could spend the whole
 * budget. Each platform model call first reserves one call from the store's
 * allowance for the day; a call the provider never billed (rejected key, outage,
 * cancelled before an answer) gives its reservation back, and a successful one
 * records the tokens it used.
 *
 *   PLATFORM_AI_DAILY_CALLS_PER_STORE   model calls per store per day   (default 400, 0 = no cap)
 *   PLATFORM_AI_DAILY_TOKENS_PER_STORE  prompt + completion tokens/day  (default 2,000,000, 0 = no cap)
 *
 * The day is the store's calendar day (STORE_TZ). Calls on a store's own or a
 * user's own keys (BYOK) are never counted: they are paid for by their owner.
 */
const pool = require('../../db');
const { STORE_TZ } = require('../storeTime');

const DEFAULT_DAILY_CALLS = 400;
const DEFAULT_DAILY_TOKENS = 2_000_000;

function readLimit(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const n = Number.parseInt(String(raw).trim(), 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function getPlatformLimits() {
  return {
    calls: readLimit(process.env.PLATFORM_AI_DAILY_CALLS_PER_STORE, DEFAULT_DAILY_CALLS),
    tokens: readLimit(process.env.PLATFORM_AI_DAILY_TOKENS_PER_STORE, DEFAULT_DAILY_TOKENS),
  };
}

function isMissingTable(err) {
  return err?.code === '42P01';
}

/** Today's usage and whether the allowance is used up. Never throws. */
async function getPlatformUsage(storeId) {
  const limits = getPlatformLimits();
  const empty = { calls: 0, tokens: 0, limit_calls: limits.calls, limit_tokens: limits.tokens, exhausted: false };
  if (!storeId) return empty;
  try {
    const { rows } = await pool.query(
      `SELECT calls, prompt_tokens + completion_tokens AS tokens
       FROM ai_platform_usage
       WHERE store_id = $1 AND usage_date = (now() AT TIME ZONE $2)::date`,
      [storeId, STORE_TZ]
    );
    const calls = Number(rows[0]?.calls || 0);
    const tokens = Number(rows[0]?.tokens || 0);
    const exhausted = (limits.calls > 0 && calls >= limits.calls) || (limits.tokens > 0 && tokens >= limits.tokens);
    return { calls, tokens, limit_calls: limits.calls, limit_tokens: limits.tokens, exhausted };
  } catch (err) {
    if (!isMissingTable(err)) console.warn('[platform-ai] usage lookup failed:', err?.message || err);
    return empty;
  }
}

/**
 * Atomically reserves one platform call for the store. Returns false when the
 * day's allowance is used up. If the usage table cannot be reached the call is
 * allowed (and logged): the cap protects the budget, it must not take the
 * assistant down with the database.
 */
async function reservePlatformCall(storeId) {
  if (!storeId) return true;
  const limits = getPlatformLimits();
  if (limits.calls === 0 && limits.tokens === 0) return true;
  try {
    const { rows } = await pool.query(
      `INSERT INTO ai_platform_usage (store_id, usage_date, calls)
       VALUES ($1, (now() AT TIME ZONE $2)::date, 1)
       ON CONFLICT (store_id, usage_date) DO UPDATE
         SET calls = ai_platform_usage.calls + 1, updated_at = now()
         WHERE ($3::int = 0 OR ai_platform_usage.calls < $3::int)
           AND ($4::bigint = 0 OR ai_platform_usage.prompt_tokens + ai_platform_usage.completion_tokens < $4::bigint)
       RETURNING calls`,
      [storeId, STORE_TZ, limits.calls, limits.tokens]
    );
    return rows.length > 0;
  } catch (err) {
    if (!isMissingTable(err)) console.warn('[platform-ai] could not reserve a call, allowing it:', err?.message || err);
    return true;
  }
}

/**
 * Settles a reservation: `billed` false gives the call back (the provider never
 * charged for it); otherwise the tokens it used are added.
 */
async function settlePlatformCall(storeId, { billed = true, promptTokens = 0, completionTokens = 0 } = {}) {
  if (!storeId) return;
  const limits = getPlatformLimits();
  if (limits.calls === 0 && limits.tokens === 0 && !billed) return;
  try {
    if (!billed) {
      await pool.query(
        `UPDATE ai_platform_usage SET calls = GREATEST(calls - 1, 0), updated_at = now()
         WHERE store_id = $1 AND usage_date = (now() AT TIME ZONE $2)::date`,
        [storeId, STORE_TZ]
      );
      return;
    }
    await pool.query(
      `INSERT INTO ai_platform_usage (store_id, usage_date, calls, prompt_tokens, completion_tokens)
       VALUES ($1, (now() AT TIME ZONE $2)::date, CASE WHEN $5 THEN 1 ELSE 0 END, $3, $4)
       ON CONFLICT (store_id, usage_date) DO UPDATE
         SET prompt_tokens = ai_platform_usage.prompt_tokens + EXCLUDED.prompt_tokens,
             completion_tokens = ai_platform_usage.completion_tokens + EXCLUDED.completion_tokens,
             updated_at = now()`,
      [storeId, STORE_TZ, Math.max(0, Math.round(Number(promptTokens) || 0)), Math.max(0, Math.round(Number(completionTokens) || 0)), limits.calls === 0 && limits.tokens === 0]
    );
  } catch (err) {
    if (!isMissingTable(err)) console.warn('[platform-ai] could not record usage:', err?.message || err);
  }
}

module.exports = {
  DEFAULT_DAILY_CALLS,
  DEFAULT_DAILY_TOKENS,
  getPlatformLimits,
  getPlatformUsage,
  reservePlatformCall,
  settlePlatformCall,
};
