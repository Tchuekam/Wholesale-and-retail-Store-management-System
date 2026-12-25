/**
 * Server-Side Agent Conversation Persistence & Token-Budgeted Context Assembly.
 *
 * Guarantees:
 *   - Strict tenant + user isolation: every conversation is owned by (store_id, user_id).
 *     Another user in the same store or another store cannot read, modify, or delete it.
 *   - Deduplication: `client_turn_id` prevents duplicate user/assistant rows on retries or reloads.
 *   - Streaming persistence: assistant messages are created in 'streaming' status and updated
 *     in place to 'completed' | 'partial' | 'error' | 'cancelled' (never saved twice).
 *   - Provider switching continuity: conversations store the active provider/model/mode,
 *     and switching providers mid-conversation preserves full chronological context.
 *   - Token-budgeted context assembly: never truncates system instructions, preserves
 *     associated tool call summaries, and prevents unbounded context growth on long threads.
 */

const crypto = require('crypto');
const pool = require('../db');
const { normalizeProviderId } = require('./ai/catalog');
const { VALID_MODES } = require('./ai/credentialStore');

function sanitizeConversationId(raw) {
  const s = String(raw || '').trim();
  if (!s || s === 'default') return null;
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(s)) return null;
  return s;
}

function generateConversationId() {
  return `conv_${crypto.randomBytes(8).toString('hex')}`;
}

function deriveTitle(message, fallback = 'New conversation') {
  const clean = String(message || '').replace(/\s+/g, ' ').trim();
  if (!clean) return fallback;
  return clean.length > 56 ? `${clean.slice(0, 56)}...` : clean;
}

function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || '').length / 4));
}

async function listConversations({ storeId, userId, limit = 40, offset = 0 }) {
  const safeLimit = Math.max(1, Math.min(Math.floor(Number(limit) || 40), 100));
  const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
  try {
    const { rows } = await pool.query(
      `SELECT c.id, c.title, c.provider, c.model, c.credential_mode, c.working_context,
              c.created_at, c.updated_at,
              (SELECT COUNT(*)::int FROM agent_messages m WHERE m.conversation_id = c.id) AS message_count,
              (SELECT m.content FROM agent_messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message_preview
       FROM agent_conversations c
       WHERE c.store_id = $1 AND c.user_id = $2 AND c.archived = false
       ORDER BY c.updated_at DESC
       LIMIT $3 OFFSET $4`,
      [storeId, userId, safeLimit, safeOffset]
    );
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      provider: r.provider,
      model: r.model,
      credential_mode: r.credential_mode,
      message_count: Number(r.message_count || 0),
      last_message_preview: r.last_message_preview ? String(r.last_message_preview).slice(0, 140) : '',
      created_at: r.created_at,
      updated_at: r.updated_at,
    }));
  } catch (err) {
    if (err?.code === '42P01') return [];
    throw err;
  }
}

// ---------------------------------------------------------------------------
// In-progress assistant turns
// ---------------------------------------------------------------------------
// Each turn first saves an empty assistant row with status 'streaming' and
// fills it in when the turn ends. If the process dies (crash, deploy, power
// cut) the row would say 'streaming' forever and the app would show
// "Thinking..." on every reload. This process tracks the rows it is still
// answering; any other 'streaming' row older than STALE_TURN_MS can no longer
// finish and is closed as interrupted. The age check leaves room for another
// instance that is still answering it during a rolling deploy.
const activeAssistantMessages = new Set();
const STALE_TURN_MS = 3 * 60 * 1000;
const INTERRUPTED_CODE = 'interrupted';
const INTERRUPTED_MESSAGE = 'This answer was interrupted before it finished (the server restarted or lost the connection). Please send the message again.';

function markTurnActive(messageId) {
  if (messageId) activeAssistantMessages.add(String(messageId));
}

function markTurnFinished(messageId) {
  if (messageId) activeAssistantMessages.delete(String(messageId));
}

function isTurnActive(messageId) {
  return activeAssistantMessages.has(String(messageId));
}

/** Closes streaming rows that can no longer finish. Returns how many were closed. */
async function closeInterruptedTurns({ storeId = null, conversationId = null } = {}) {
  try {
    const params = [INTERRUPTED_CODE, INTERRUPTED_MESSAGE, Math.round(STALE_TURN_MS / 1000)];
    let where = `status = 'streaming' AND updated_at < now() - make_interval(secs => $3)`;
    if (storeId) {
      params.push(storeId);
      where += ` AND store_id = $${params.length}`;
    }
    if (conversationId) {
      params.push(conversationId);
      where += ` AND conversation_id = $${params.length}`;
    }
    const active = Array.from(activeAssistantMessages).map(Number).filter(Number.isFinite);
    if (active.length > 0) {
      params.push(active);
      where += ` AND NOT (id = ANY($${params.length}::bigint[]))`;
    }
    const { rowCount } = await pool.query(
      `UPDATE agent_messages
       SET status = 'error', error_code = $1, error_message = $2, updated_at = now()
       WHERE ${where}`,
      params
    );
    return rowCount || 0;
  } catch (err) {
    if (err?.code === '42P01') return 0;
    console.warn('[agent] could not close interrupted turns:', err?.message || err);
    return 0;
  }
}

/** The assistant row saved for one client turn, if any. */
async function findTurnAssistantMessage({ storeId, conversationId, clientTurnId }) {
  if (!clientTurnId) return null;
  try {
    const { rows } = await pool.query(
      `SELECT * FROM agent_messages
       WHERE conversation_id = $1 AND store_id = $2 AND client_turn_id = $3 AND role = 'assistant'
       LIMIT 1`,
      [conversationId, storeId, String(clientTurnId).trim().slice(0, 80)]
    );
    return rows[0] || null;
  } catch (err) {
    if (err?.code === '42P01') return null;
    throw err;
  }
}

async function getConversation({ storeId, userId, conversationId, messageLimit = 120 }) {
  const id = sanitizeConversationId(conversationId);
  if (!id) return null;
  const safeLimit = Math.max(1, Math.min(Math.floor(Number(messageLimit) || 120), 500));
  try {
    const convRes = await pool.query(
      `SELECT id, store_id, user_id, title, provider, model, credential_mode, working_context, archived, created_at, updated_at
       FROM agent_conversations
       WHERE id = $1 AND store_id = $2 AND user_id = $3`,
      [id, storeId, userId]
    );
    const conv = convRes.rows[0];
    if (!conv) return null;

    await closeInterruptedTurns({ storeId, conversationId: id });
    const msgRes = await pool.query(
      `SELECT id, role, content, status, client_turn_id, provider, model, credential_source,
              tool_calls, artifacts, usage, error_code, error_message, created_at, updated_at
       FROM (
         SELECT * FROM agent_messages
         WHERE conversation_id = $1 AND store_id = $2
         ORDER BY created_at DESC, id DESC
         LIMIT $3
       ) sub
       ORDER BY created_at ASC, id ASC`,
      [id, storeId, safeLimit]
    );

    return {
      conversation: {
        id: conv.id,
        title: conv.title,
        provider: conv.provider,
        model: conv.model,
        credential_mode: conv.credential_mode,
        working_context: conv.working_context || {},
        created_at: conv.created_at,
        updated_at: conv.updated_at,
      },
      // in_progress tells the app a 'streaming' row is still being answered, so it
      // can keep checking instead of showing "Thinking..." for ever.
      messages: msgRes.rows.map((m) => (m.status === 'streaming' ? { ...m, in_progress: true } : m)),
    };
  } catch (err) {
    if (err?.code === '42P01') return null;
    throw err;
  }
}

/**
 * Ensures a conversation exists and belongs to (storeId, userId).
 * Throws 404 if the caller references an existing conversation ID owned by another user/store!
 */
async function ensureConversation({
  storeId,
  userId,
  conversationId = null,
  title = null,
  provider = null,
  model = null,
  credentialMode = null,
}) {
  const cleanId = sanitizeConversationId(conversationId);
  const safeProvider = normalizeProviderId(provider);
  const safeModel = model ? String(model).trim().slice(0, 120) : null;
  const safeMode = VALID_MODES.has(credentialMode) ? credentialMode : null;

  try {
    if (cleanId) {
      const existing = await pool.query(
        `SELECT id, store_id, user_id, title, provider, model, credential_mode, working_context
         FROM agent_conversations WHERE id = $1`,
        [cleanId]
      );
      if (existing.rows[0]) {
        if (Number(existing.rows[0].store_id) !== Number(storeId) || Number(existing.rows[0].user_id) !== Number(userId)) {
          throw Object.assign(new Error('Conversation not found'), { status: 404 });
        }
        return existing.rows[0];
      }
    }

    const id = cleanId || generateConversationId();
    const safeTitle = String(title || 'New conversation').trim().slice(0, 140) || 'New conversation';
    const { rows } = await pool.query(
      `INSERT INTO agent_conversations (id, store_id, user_id, title, provider, model, credential_mode)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET updated_at = now()
       WHERE agent_conversations.store_id = $2 AND agent_conversations.user_id = $3
       RETURNING id, store_id, user_id, title, provider, model, credential_mode, working_context`,
      [id, storeId, userId, safeTitle, safeProvider, safeModel, safeMode]
    );
    if (!rows[0]) {
      throw Object.assign(new Error('Conversation not found'), { status: 404 });
    }
    return rows[0];
  } catch (err) {
    if (err?.code === '42P01') {
      return {
        id: cleanId || generateConversationId(),
        store_id: storeId,
        user_id: userId,
        title: title || 'New conversation',
        provider: safeProvider,
        model: safeModel,
        credential_mode: safeMode,
        working_context: {},
        ephemeral: true,
      };
    }
    throw err;
  }
}

async function updateConversation({
  storeId,
  userId,
  conversationId,
  title = undefined,
  provider = undefined,
  model = undefined,
  credentialMode = undefined,
  workingContext = undefined,
  archived = undefined,
}) {
  const id = sanitizeConversationId(conversationId);
  if (!id) throw Object.assign(new Error('Invalid conversation ID'), { status: 400 });

  const sets = ['updated_at = now()'];
  const params = [];

  if (title !== undefined) {
    params.push(String(title || 'New conversation').trim().slice(0, 140) || 'New conversation');
    sets.push(`title = $${params.length}`);
  }
  if (provider !== undefined) {
    params.push(provider === null || provider === '' ? null : normalizeProviderId(provider));
    sets.push(`provider = $${params.length}`);
  }
  if (model !== undefined) {
    params.push(model === null || model === '' ? null : String(model).trim().slice(0, 120));
    sets.push(`model = $${params.length}`);
  }
  if (credentialMode !== undefined) {
    params.push(VALID_MODES.has(credentialMode) ? credentialMode : null);
    sets.push(`credential_mode = $${params.length}`);
  }
  if (workingContext !== undefined) {
    params.push(JSON.stringify(workingContext || {}));
    sets.push(`working_context = $${params.length}::jsonb`);
  }
  if (archived !== undefined) {
    params.push(Boolean(archived));
    sets.push(`archived = $${params.length}`);
  }

  params.push(id, storeId, userId);
  try {
    const { rows } = await pool.query(
      `UPDATE agent_conversations SET ${sets.join(', ')}
       WHERE id = $${params.length - 2} AND store_id = $${params.length - 1} AND user_id = $${params.length}
       RETURNING id, title, provider, model, credential_mode, working_context, archived, updated_at`,
      params
    );
    return rows[0] || null;
  } catch (err) {
    if (err?.code === '42P01') return null;
    throw err;
  }
}

async function deleteConversation({ storeId, userId, conversationId }) {
  const id = sanitizeConversationId(conversationId);
  if (!id) return false;
  try {
    const res = await pool.query(
      'DELETE FROM agent_conversations WHERE id = $1 AND store_id = $2 AND user_id = $3 RETURNING id',
      [id, storeId, userId]
    );
    return (res.rowCount || 0) > 0;
  } catch (err) {
    if (err?.code === '42P01') return false;
    throw err;
  }
}

async function appendMessage({
  storeId,
  conversationId,
  role,
  content,
  status = 'completed',
  clientTurnId = null,
  provider = null,
  model = null,
  credentialSource = null,
  toolCalls = [],
  artifacts = [],
  usage = null,
  errorCode = null,
  errorMessage = null,
}) {
  const safeRole = ['user', 'assistant', 'system'].includes(role) ? role : 'user';
  const safeStatus = ['streaming', 'completed', 'partial', 'error', 'cancelled'].includes(status) ? status : 'completed';
  const cleanTurnId = clientTurnId ? String(clientTurnId).trim().slice(0, 80) : null;

  try {
    // Deduplicate user or assistant message if this exact (conversation_id, client_turn_id, role) already exists
    if (cleanTurnId) {
      const existing = await pool.query(
        `SELECT * FROM agent_messages
         WHERE conversation_id = $1 AND store_id = $2 AND client_turn_id = $3 AND role = $4
         LIMIT 1`,
        [conversationId, storeId, cleanTurnId, safeRole]
      );
      if (existing.rows[0]) return { row: existing.rows[0], deduplicated: true };
    }

    const { rows } = await pool.query(
      `INSERT INTO agent_messages
         (conversation_id, store_id, role, content, status, client_turn_id, provider, model,
          credential_source, tool_calls, artifacts, usage, error_code, error_message)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12::jsonb,$13,$14)
       RETURNING *`,
      [
        conversationId,
        storeId,
        safeRole,
        String(content ?? ''),
        safeStatus,
        cleanTurnId,
        provider ? String(provider).slice(0, 120) : null,
        model ? String(model).slice(0, 120) : null,
        credentialSource ? String(credentialSource).slice(0, 24) : null,
        JSON.stringify(Array.isArray(toolCalls) ? toolCalls : []),
        JSON.stringify(Array.isArray(artifacts) ? artifacts : []),
        usage ? JSON.stringify(usage) : null,
        errorCode ? String(errorCode).slice(0, 64) : null,
        errorMessage ? String(errorMessage).slice(0, 400) : null,
      ]
    );

    await pool
      .query('UPDATE agent_conversations SET updated_at = now() WHERE id = $1 AND store_id = $2', [
        conversationId,
        storeId,
      ])
      .catch(() => {});

    return { row: rows[0], deduplicated: false };
  } catch (err) {
    if (err?.code === '42P01') return { row: null, deduplicated: false };
    // Two requests for the same turn raced past the check above: the unique
    // index kept one row, so return that one as the duplicate it is.
    if (err?.code === '23505' && cleanTurnId) {
      const existing = await pool.query(
        `SELECT * FROM agent_messages
         WHERE conversation_id = $1 AND store_id = $2 AND client_turn_id = $3 AND role = $4
         LIMIT 1`,
        [conversationId, storeId, cleanTurnId, safeRole]
      );
      if (existing.rows[0]) return { row: existing.rows[0], deduplicated: true };
    }
    throw err;
  }
}

async function updateMessage({
  storeId,
  messageId,
  content,
  status = 'completed',
  provider = null,
  model = null,
  credentialSource = null,
  toolCalls = [],
  artifacts = [],
  usage = null,
  errorCode = null,
  errorMessage = null,
}) {
  if (!messageId) return null;
  const safeStatus = ['streaming', 'completed', 'partial', 'error', 'cancelled'].includes(status) ? status : 'completed';
  try {
    const { rows } = await pool.query(
      `UPDATE agent_messages SET
         content = $1,
         status = $2,
         provider = COALESCE($3, provider),
         model = COALESCE($4, model),
         credential_source = COALESCE($5, credential_source),
         tool_calls = $6::jsonb,
         artifacts = $7::jsonb,
         usage = COALESCE($8::jsonb, usage),
         error_code = $9,
         error_message = $10,
         updated_at = now()
       WHERE id = $11 AND store_id = $12
       RETURNING *`,
      [
        String(content ?? ''),
        safeStatus,
        provider ? String(provider).slice(0, 120) : null,
        model ? String(model).slice(0, 120) : null,
        credentialSource ? String(credentialSource).slice(0, 24) : null,
        JSON.stringify(Array.isArray(toolCalls) ? toolCalls : []),
        JSON.stringify(Array.isArray(artifacts) ? artifacts : []),
        usage ? JSON.stringify(usage) : null,
        errorCode ? String(errorCode).slice(0, 64) : null,
        errorMessage ? String(errorMessage).slice(0, 400) : null,
        messageId,
        storeId,
      ]
    );
    return rows[0] || null;
  } catch (err) {
    if (err?.code === '42P01') return null;
    throw err;
  }
}

/**
 * Assemble chronological conversation history within a strict token budget.
 * - Deduplicates trailing message if it equals the current incoming user message.
 * - Keeps associated tool summaries attached to assistant turns.
 * - Drops oldest turns first when exceeding budget, summarizing how many earlier
 *   turns were omitted so the model knows prior context existed without losing
 *   the system prompt (which is passed separately and never truncated).
 */
function assembleContextHistory({
  messages = [],
  currentUserMessage = '',
  maxHistoryTokens = 3200,
  maxMessages = 20,
}) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { items: [], formatted: '', truncatedCount: 0, estimatedTokens: 0 };
  }

  const normalized = [];
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    const role = m.role === 'assistant' || m.role === 'model' ? 'assistant' : 'user';
    // Skip in-progress placeholders, and assistant turns that failed or were
    // stopped: their text is an error banner or a cut-off answer, and feeding it
    // back would have the model repeat or build on it as if it were true.
    if (m.status === 'streaming') continue;
    if (role === 'assistant' && (m.status === 'error' || m.status === 'cancelled')) continue;
    let text = String(m.content || m.text || '').trim();
    if (!text) continue;

    // Preserve concise tool execution association for assistant turns
    const toolCalls = Array.isArray(m.tool_calls) ? m.tool_calls : Array.isArray(m.toolCalls) ? m.toolCalls : [];
    if (role === 'assistant' && toolCalls.length > 0) {
      const toolSummary = toolCalls
        .slice(0, 5)
        .map((tc) => `${tc.name}(${tc.ok === false ? 'failed' : 'ok'})`)
        .join(', ');
      text = `${text}\n[Tools executed: ${toolSummary}]`;
    }

    if (text.length > 1400) {
      text = `${text.slice(0, 1200)} ... [truncated]`;
    }
    normalized.push({ role, content: text });
  }

  // Deduplicate if the last history entry is identical to the current user request
  const currentClean = String(currentUserMessage || '').trim();
  if (
    currentClean &&
    normalized.length > 0 &&
    normalized[normalized.length - 1].role === 'user' &&
    normalized[normalized.length - 1].content.trim() === currentClean
  ) {
    normalized.pop();
  }

  // Keep newest turns within maxMessages & maxHistoryTokens budget
  const recent = normalized.slice(-maxMessages);
  const selected = [];
  let usedTokens = 0;

  for (let i = recent.length - 1; i >= 0; i--) {
    const item = recent[i];
    const t = estimateTokens(item.content) + 6;
    if (selected.length > 0 && usedTokens + t > maxHistoryTokens) break;
    selected.unshift(item);
    usedTokens += t;
  }

  const truncatedCount = Math.max(0, normalized.length - selected.length);
  const formattedLines = selected.map((m) => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${m.content}`);
  const header =
    truncatedCount > 0
      ? `[${truncatedCount} earlier message(s) omitted to stay within context budget]\n`
      : '';

  return {
    items: selected,
    formatted: `${header}${formattedLines.join('\n')}`.trim(),
    truncatedCount,
    estimatedTokens: usedTokens,
  };
}

module.exports = {
  markTurnActive,
  markTurnFinished,
  isTurnActive,
  closeInterruptedTurns,
  findTurnAssistantMessage,
  INTERRUPTED_CODE,
  INTERRUPTED_MESSAGE,
  sanitizeConversationId,
  generateConversationId,
  deriveTitle,
  estimateTokens,
  listConversations,
  getConversation,
  ensureConversation,
  updateConversation,
  deleteConversation,
  appendMessage,
  updateMessage,
  assembleContextHistory,
};
