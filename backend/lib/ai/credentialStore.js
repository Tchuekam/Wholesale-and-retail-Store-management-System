/**
 * Encrypted BYOK Credential Store & Unified Execution Plan Resolver for MAGIDA.
 *
 * Security & multi-tenant guarantees:
 *   - All stored API keys are encrypted at rest with AES-256-GCM + tenant/user AAD.
 *   - Personal user keys (scope = 'user') are strictly scoped to (store_id, user_id):
 *     another user in the same store can NEVER read, use, edit, or delete them.
 *   - Store keys (scope = 'store') require admin role to create/update/delete.
 *   - Raw API keys are NEVER returned from any listing, status, or preference endpoint.
 *   - Supports seamless credential routing across:
 *       * 'platform' — Developer-managed server infrastructure only
 *       * 'byok'     — User/store BYOK credentials only (strict, never silently falls back)
 *       * 'auto'     — User/store BYOK first, then Developer-managed infrastructure fallback
 */

const pool = require('../../db');
const { encryptSecret, decryptSecret, maskSecret, fingerprintSecret } = require('../cryptoSecrets');
const {
  normalizeProviderId,
  getProviderMeta,
  getModelCapabilities,
  getProviderModels,
  SUPPORTED_PROVIDER_IDS,
  listPublicCatalog,
} = require('./catalog');
const { AIProviderError, ERROR_CODES } = require('./errors');

const VALID_MODES = new Set(['platform', 'byok', 'auto']);

function buildAad(storeId, userId, provider) {
  return `store:${Number(storeId)}:user:${userId ? Number(userId) : 0}:provider:${provider}`;
}

function splitKeyList(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

async function getUserPreferences(storeId, userId) {
  const defaults = {
    credential_mode: 'auto',
    preferred_provider: null,
    preferred_model: null,
    fallback_enabled: true,
  };
  if (!storeId || !userId) return defaults;
  try {
    const { rows } = await pool.query(
      `SELECT credential_mode, preferred_provider, preferred_model, fallback_enabled, updated_at
       FROM ai_user_preferences
       WHERE store_id = $1 AND user_id = $2`,
      [storeId, userId]
    );
    if (!rows[0]) return defaults;
    return {
      credential_mode: VALID_MODES.has(rows[0].credential_mode) ? rows[0].credential_mode : 'auto',
      preferred_provider: normalizeProviderId(rows[0].preferred_provider),
      preferred_model: rows[0].preferred_model ? String(rows[0].preferred_model).slice(0, 120) : null,
      fallback_enabled: rows[0].fallback_enabled !== false,
      updated_at: rows[0].updated_at || null,
    };
  } catch (err) {
    if (err?.code === '42P01') return defaults;
    throw err;
  }
}

async function saveUserPreferences(storeId, userId, { credential_mode, preferred_provider, preferred_model, fallback_enabled } = {}) {
  const current = await getUserPreferences(storeId, userId);

  const nextMode =
    credential_mode !== undefined
      ? VALID_MODES.has(String(credential_mode).toLowerCase())
        ? String(credential_mode).toLowerCase()
        : null
      : current.credential_mode;

  if (!nextMode) {
    throw Object.assign(new Error('credential_mode must be platform, byok, or auto'), { status: 400 });
  }

  let nextProvider = current.preferred_provider;
  if (preferred_provider !== undefined) {
    if (preferred_provider === null || String(preferred_provider).trim() === '') {
      nextProvider = null;
    } else {
      const normalized = normalizeProviderId(preferred_provider);
      if (!normalized) {
        throw Object.assign(new Error(`Unsupported AI provider: ${preferred_provider}`), { status: 400 });
      }
      nextProvider = normalized;
    }
  }

  let nextModel = current.preferred_model;
  if (preferred_model !== undefined) {
    nextModel =
      preferred_model === null || String(preferred_model).trim() === ''
        ? null
        : String(preferred_model).trim().slice(0, 120);
  }
  // If provider changed and caller didn't explicitly supply a matching model, clear stale model ID
  if (preferred_provider !== undefined && nextProvider !== current.preferred_provider && preferred_model === undefined) {
    nextModel = null;
  }

  const nextFallback = fallback_enabled !== undefined ? Boolean(fallback_enabled) : current.fallback_enabled;

  const { rows } = await pool.query(
    `INSERT INTO ai_user_preferences (store_id, user_id, credential_mode, preferred_provider, preferred_model, fallback_enabled, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, now())
     ON CONFLICT (store_id, user_id) DO UPDATE SET
       credential_mode = EXCLUDED.credential_mode,
       preferred_provider = EXCLUDED.preferred_provider,
       preferred_model = EXCLUDED.preferred_model,
       fallback_enabled = EXCLUDED.fallback_enabled,
       updated_at = now()
     RETURNING credential_mode, preferred_provider, preferred_model, fallback_enabled, updated_at`,
    [storeId, userId, nextMode, nextProvider, nextModel, nextFallback]
  );
  return rows[0];
}

async function listMaskedCredentials(storeId, userId) {
  const result = [];
  try {
    const { rows } = await pool.query(
      `SELECT id, scope, user_id, provider, label, key_masked, key_fingerprint, default_model,
              validation_status, validation_error, last_validated_at, is_active, created_at, updated_at
       FROM ai_provider_credentials
       WHERE store_id = $1
         AND is_active = true
         AND (
           (scope = 'user' AND user_id = $2)
           OR (scope = 'store' AND user_id IS NULL)
         )
       ORDER BY CASE WHEN scope = 'user' THEN 0 ELSE 1 END, provider ASC`,
      [storeId, userId]
    );
    for (const r of rows) {
      result.push({
        id: r.id,
        scope: r.scope,
        provider: r.provider,
        label: r.label,
        key_masked: r.key_masked,
        key_fingerprint: r.key_fingerprint,
        default_model: r.default_model,
        validation_status: r.validation_status,
        validation_error: r.validation_error,
        last_validated_at: r.last_validated_at,
        updated_at: r.updated_at,
      });
    }
  } catch (err) {
    if (err?.code !== '42P01') throw err;
  }

  // Surface legacy store-level Gemini/Groq keys if no modern store row exists yet
  const legacy = await loadLegacyStoreKeys(storeId);
  for (const prov of ['gemini', 'groq']) {
    const keys = legacy[prov] || [];
    if (keys.length === 0) continue;
    const alreadyHasStore = result.some((c) => c.scope === 'store' && c.provider === prov);
    if (!alreadyHasStore) {
      result.push({
        id: null,
        scope: 'store',
        provider: prov,
        label: 'Legacy Store Key',
        key_masked: maskSecret(keys[0]),
        key_fingerprint: fingerprintSecret(keys[0]),
        default_model: null,
        validation_status: 'unverified',
        validation_error: null,
        last_validated_at: null,
        updated_at: null,
        legacy: true,
      });
    }
  }

  return result;
}

async function loadLegacyStoreKeys(storeId) {
  if (!storeId) return { gemini: [], groq: [] };
  try {
    const { rows } = await pool.query('SELECT vision_gemini_key, vision_groq_key FROM stores WHERE id = $1', [storeId]);
    const row = rows[0] || {};
    const aad = `store:${storeId}:ai_keys`;
    const geminiPlain = decryptSecret(row.vision_gemini_key, { purpose: 'ai_credentials', aad }) || '';
    const groqPlain = decryptSecret(row.vision_groq_key, { purpose: 'ai_credentials', aad }) || '';
    return {
      gemini: splitKeyList(geminiPlain),
      groq: splitKeyList(groqPlain),
    };
  } catch (err) {
    if (err?.code === '42703' || err?.code === '42P01') return { gemini: [], groq: [] };
    throw err;
  }
}

async function upsertCredential({
  storeId,
  userId,
  scope = 'user',
  provider,
  apiKey,
  label = null,
  defaultModel = null,
  validationStatus = 'unverified',
  validationError = null,
}) {
  const providerId = normalizeProviderId(provider);
  if (!providerId) {
    throw Object.assign(new Error(`Unsupported AI provider: ${provider}`), { status: 400 });
  }
  const cleanScope = scope === 'store' ? 'store' : 'user';
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey || cleanKey.length < 8 || cleanKey.length > 4000) {
    throw Object.assign(new Error('Please provide a valid API key'), { status: 400 });
  }

  const ownerUserId = cleanScope === 'user' ? userId : null;
  const aad = buildAad(storeId, ownerUserId, providerId);
  const encrypted = encryptSecret(cleanKey, { purpose: 'ai_credentials', aad });
  const masked = maskSecret(cleanKey);
  const fp = fingerprintSecret(cleanKey);
  const cleanLabel = label ? String(label).trim().slice(0, 80) : null;
  const cleanModel = defaultModel ? String(defaultModel).trim().slice(0, 120) : null;
  const validatedAt = validationStatus === 'valid' || validationStatus === 'invalid' ? new Date().toISOString() : null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Upsert by (store_id, scope, user_id, provider)
    const existing =
      cleanScope === 'user'
        ? await client.query(
            `SELECT id FROM ai_provider_credentials
             WHERE store_id = $1 AND scope = 'user' AND user_id = $2 AND provider = $3
             LIMIT 1 FOR UPDATE`,
            [storeId, userId, providerId]
          )
        : await client.query(
            `SELECT id FROM ai_provider_credentials
             WHERE store_id = $1 AND scope = 'store' AND user_id IS NULL AND provider = $2
             LIMIT 1 FOR UPDATE`,
            [storeId, providerId]
          );

    let savedRow;
    if (existing.rows[0]) {
      const upd = await client.query(
        `UPDATE ai_provider_credentials SET
           label = COALESCE($1, label),
           encrypted_key = $2,
           key_masked = $3,
           key_fingerprint = $4,
           default_model = COALESCE($5, default_model),
           validation_status = $6,
           validation_error = $7,
           last_validated_at = COALESCE($8::timestamptz, last_validated_at),
           is_active = true,
           updated_at = now()
         WHERE id = $9
         RETURNING id, scope, provider, label, key_masked, key_fingerprint, default_model,
                   validation_status, validation_error, last_validated_at, updated_at`,
        [cleanLabel, encrypted, masked, fp, cleanModel, validationStatus, validationError, validatedAt, existing.rows[0].id]
      );
      savedRow = upd.rows[0];
    } else {
      const ins = await client.query(
        `INSERT INTO ai_provider_credentials
           (store_id, user_id, scope, provider, label, encrypted_key, key_masked, key_fingerprint,
            default_model, validation_status, validation_error, last_validated_at, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::timestamptz,true)
         RETURNING id, scope, provider, label, key_masked, key_fingerprint, default_model,
                   validation_status, validation_error, last_validated_at, updated_at`,
        [
          storeId,
          ownerUserId,
          cleanScope,
          providerId,
          cleanLabel,
          encrypted,
          masked,
          fp,
          cleanModel,
          validationStatus,
          validationError,
          validatedAt,
        ]
      );
      savedRow = ins.rows[0];
    }

    await client.query(
      `INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, $3, $4)`,
      [
        storeId,
        userId,
        'ai_credential_saved',
        JSON.stringify({ provider: providerId, scope: cleanScope, validation_status: validationStatus, key_fingerprint: fp }),
      ]
    ).catch(() => {});

    await client.query('COMMIT');
    return savedRow;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function deleteCredential({ storeId, userId, scope = 'user', provider }) {
  const providerId = normalizeProviderId(provider);
  if (!providerId) {
    throw Object.assign(new Error(`Unsupported AI provider: ${provider}`), { status: 400 });
  }
  const cleanScope = scope === 'store' ? 'store' : 'user';

  let deletedCount = 0;
  try {
    const res =
      cleanScope === 'user'
        ? await pool.query(
            `DELETE FROM ai_provider_credentials
             WHERE store_id = $1 AND scope = 'user' AND user_id = $2 AND provider = $3
             RETURNING id`,
            [storeId, userId, providerId]
          )
        : await pool.query(
            `DELETE FROM ai_provider_credentials
             WHERE store_id = $1 AND scope = 'store' AND user_id IS NULL AND provider = $2
             RETURNING id`,
            [storeId, providerId]
          );
    deletedCount = res.rowCount || 0;
  } catch (err) {
    if (err?.code !== '42P01') throw err;
  }

  // If deleting a store-scoped gemini/groq key, also clear legacy stores.vision_*_key
  if (cleanScope === 'store' && (providerId === 'gemini' || providerId === 'groq')) {
    const col = providerId === 'gemini' ? 'vision_gemini_key' : 'vision_groq_key';
    await pool.query(`UPDATE stores SET ${col} = NULL WHERE id = $1`, [storeId]).catch(() => {});
  }

  await pool
    .query(`INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, $3, $4)`, [
      storeId,
      userId,
      'ai_credential_deleted',
      JSON.stringify({ provider: providerId, scope: cleanScope }),
    ])
    .catch(() => {});

  return { ok: true, deleted: deletedCount > 0 };
}

/**
 * Load decrypted BYOK credentials visible to ONLY this (storeId, userId).
 * Returns array ordered with user's personal keys before store-wide keys.
 */
async function loadDecryptedByokCredentials(storeId, userId) {
  const creds = [];
  if (!storeId) return creds;

  try {
    const { rows } = await pool.query(
      `SELECT id, scope, user_id, provider, encrypted_key, key_fingerprint, default_model, validation_status
       FROM ai_provider_credentials
       WHERE store_id = $1
         AND is_active = true
         AND (
           (scope = 'user' AND user_id = $2)
           OR (scope = 'store' AND user_id IS NULL)
         )
       ORDER BY CASE WHEN scope = 'user' THEN 0 ELSE 1 END, updated_at DESC`,
      [storeId, userId || 0]
    );
    for (const row of rows) {
      const providerId = normalizeProviderId(row.provider);
      if (!providerId) continue;
      const aad = buildAad(storeId, row.scope === 'user' ? row.user_id : null, providerId);
      const plain = decryptSecret(row.encrypted_key, { purpose: 'ai_credentials', aad });
      const keys = splitKeyList(plain);
      for (let i = 0; i < keys.length; i++) {
        creds.push({
          source: row.scope === 'user' ? 'user_byok' : 'store_byok',
          provider: providerId,
          apiKey: keys[i],
          keyId: `${row.scope}:${row.id}:${i}`,
          fingerprint: row.key_fingerprint || fingerprintSecret(keys[i]),
          defaultModel: row.default_model || null,
          label: row.scope === 'user' ? 'Personal BYOK' : 'Store BYOK',
        });
      }
    }
  } catch (err) {
    if (err?.code !== '42P01') throw err;
  }

  // Merge legacy store keys without duplicating already-loaded keys
  const seenFp = new Set(creds.map((c) => `${c.provider}:${c.fingerprint}`));
  const legacy = await loadLegacyStoreKeys(storeId);
  for (const prov of ['gemini', 'groq']) {
    for (let i = 0; i < (legacy[prov] || []).length; i++) {
      const k = legacy[prov][i];
      const fp = fingerprintSecret(k);
      if (seenFp.has(`${prov}:${fp}`)) continue;
      seenFp.add(`${prov}:${fp}`);
      creds.push({
        source: 'store_byok',
        provider: prov,
        apiKey: k,
        keyId: `legacy:${storeId}:${prov}:${i}`,
        fingerprint: fp,
        defaultModel: null,
        label: 'Store Key',
      });
    }
  }

  return creds;
}

/**
 * Resolve an ordered, capability-checked execution plan for a specific request.
 * Strictly respects:
 *   - credential_mode: 'platform' | 'byok' | 'auto'
 *   - preferred_provider & preferred_model (per-request override or saved preference)
 *   - fallback_enabled
 *   - purpose: 'chat' | 'vision' | 'search'
 */
async function resolveExecutionPlan({
  storeId,
  userId,
  requestedMode = null,
  requestedProvider = null,
  requestedModel = null,
  purpose = 'chat',
  routingTier = 'balanced',
  aiPool,
}) {
  const prefs = await getUserPreferences(storeId, userId);
  const mode = VALID_MODES.has(requestedMode) ? requestedMode : prefs.credential_mode;
  const preferredProvider = normalizeProviderId(requestedProvider) || prefs.preferred_provider || null;
  const preferredModel =
    (typeof requestedModel === 'string' && requestedModel.trim() ? requestedModel.trim().slice(0, 120) : null) ||
    (requestedProvider && normalizeProviderId(requestedProvider) !== prefs.preferred_provider ? null : prefs.preferred_model) ||
    null;
  const fallbackEnabled = prefs.fallback_enabled !== false;
  // The app sends the saved preference with every message; only a model that
  // differs from it (one pinned to this conversation, say) is forced.
  const modelForcedForRequest =
    typeof requestedModel === 'string' && requestedModel.trim() !== '' && requestedModel.trim() !== (prefs.preferred_model || '');

  const byokCreds = mode === 'platform' ? [] : await loadDecryptedByokCredentials(storeId, userId);
  const platformPoolEntries = mode === 'byok' ? [] : aiPool.getPlatformEntries({ purpose, routingTier });

  const steps = [];
  const seenStep = new Set();

  const pushStep = (step) => {
    const caps = getModelCapabilities(step.provider, step.model);
    if (purpose === 'vision' && !caps.vision) return;
    if (purpose === 'search' && !caps.googleSearch) return;
    const dedupeKey = `${step.source}:${step.provider}:${step.model}:${step.fingerprint}`;
    if (seenStep.has(dedupeKey)) return;
    seenStep.add(dedupeKey);
    steps.push({ ...step, capabilities: caps });
  };

  // When the model asked of a user's own key is busy, retired, or out of its
  // allowance for the day, the same key can usually still answer with another
  // model of that provider (on Gemini's free tier every model has a daily
  // allowance of its own). With fallback on, and no model forced for this one
  // request, up to two such models follow on the same key, never of a dearer
  // class than the one asked for. Answer details show which model answered.
  const TIER_RANK = { fast: 1, balanced: 2, reasoning: 3 };
  const sameKeyBackupModels = (provId, model) => {
    if (!fallbackEnabled || modelForcedForRequest) return [];
    const ceiling = TIER_RANK[getModelCapabilities(provId, model).tier] || TIER_RANK.balanced;
    const catalogModels = getProviderModels(provId);
    const preferredOrder =
      typeof aiPool?.modelOrderFor === 'function' ? aiPool.modelOrderFor(provId, purpose === 'vision' ? 'vision' : 'chat') : [];
    const out = [];
    for (const id of [...preferredOrder, ...catalogModels.map((m) => m.id)]) {
      if (id === model || out.includes(id)) continue;
      const known = catalogModels.find((m) => m.id === id);
      if (!known || (TIER_RANK[known.tier] || TIER_RANK.balanced) > ceiling) continue;
      out.push(id);
      if (out.length === 2) break;
    }
    return out;
  };

  const byokTargets = (provId, explicitModel = null) => {
    const meta = getProviderMeta(provId);
    if (!meta) return [];
    return byokCreds
      .filter((c) => c.provider === provId)
      .map((c) => ({
        c,
        model: explicitModel || c.defaultModel || (purpose === 'vision' ? meta.defaultVisionModel : meta.defaultModel),
      }))
      .filter((t) => t.model);
  };
  const byokStep = (c, provId, model, extra = {}) => ({
    source: c.source,
    provider: provId,
    model,
    apiKey: c.apiKey,
    keyId: c.keyId,
    fingerprint: c.fingerprint,
    label: c.label,
    ...extra,
  });

  const addByokForProvider = (provId, explicitModel = null) => {
    for (const { c, model } of byokTargets(provId, explicitModel)) pushStep(byokStep(c, provId, model));
  };
  const addByokBackupsForProvider = (provId, explicitModel = null) => {
    for (const { c, model } of byokTargets(provId, explicitModel)) {
      for (const backup of sameKeyBackupModels(provId, model)) {
        pushStep(byokStep(c, provId, backup, { sameKeyFallbackFor: model }));
      }
    }
  };

  // Developer-funded keys only run models the operator offers: the catalog's
  // models plus whatever the pool was configured with. A user-typed model ID
  // (say, the most expensive model a provider sells) is honoured on their own
  // key, never on the platform's.
  const platformModelAllowed = (provId, model) =>
    getProviderModels(provId).some((m) => m.id === model) ||
    platformPoolEntries.some((e) => e.provider === provId && e.model === model);

  const addPlatformForProvider = (provId, explicitModel = null) => {
    const entries = platformPoolEntries.filter((e) => e.provider === provId);
    for (const e of entries) {
      if (explicitModel && platformModelAllowed(provId, explicitModel)) {
        pushStep({ ...e, model: explicitModel });
      }
      pushStep(e);
    }
  };

  if (mode === 'byok') {
    if (preferredProvider) {
      addByokForProvider(preferredProvider, preferredModel);
      addByokBackupsForProvider(preferredProvider, preferredModel);
      if (fallbackEnabled) {
        for (const c of byokCreds) {
          if (c.provider !== preferredProvider) addByokForProvider(c.provider, null);
        }
      }
    } else {
      for (const c of byokCreds) {
        addByokForProvider(c.provider, null);
      }
      for (const c of byokCreds) {
        addByokBackupsForProvider(c.provider, null);
      }
    }
    if (steps.length === 0) {
      return {
        mode,
        preferredProvider,
        preferredModel,
        fallbackEnabled,
        storeId,
        steps: [],
        error: new AIProviderError({
          code: ERROR_CODES.BYOK_NOT_CONFIGURED,
          provider: preferredProvider || 'byok',
          model: preferredModel,
          status: 400,
          message: preferredProvider
            ? `No BYOK API key is configured for ${preferredProvider}.`
            : 'No BYOK API key is configured. Add a key or switch to Magida Managed AI.',
        }),
      };
    }
  } else if (mode === 'platform') {
    if (preferredProvider) {
      addPlatformForProvider(preferredProvider, preferredModel);
      if (fallbackEnabled) {
        for (const e of platformPoolEntries) {
          if (e.provider !== preferredProvider) pushStep(e);
        }
      }
    } else {
      for (const e of platformPoolEntries) pushStep(e);
    }
  } else {
    // mode === 'auto': Prefer user/store BYOK for preferred provider (or any BYOK), then Platform
    if (preferredProvider) {
      addByokForProvider(preferredProvider, preferredModel);
      addByokBackupsForProvider(preferredProvider, preferredModel);
      addPlatformForProvider(preferredProvider, preferredModel);
    }
    if (fallbackEnabled || !preferredProvider) {
      for (const c of byokCreds) addByokForProvider(c.provider, null);
      if (!preferredProvider) for (const c of byokCreds) addByokBackupsForProvider(c.provider, null);
      for (const e of platformPoolEntries) pushStep(e);
    }
  }

  return {
    mode,
    preferredProvider,
    preferredModel,
    fallbackEnabled,
    storeId,
    steps,
    error: null,
  };
}

/**
 * Safe overview returned to the frontend Settings & Agent Studio UI.
 * Never includes raw keys, env key prefixes, or another user's credentials.
 */
async function getProviderOverviewForUser({ storeId, userId, aiPool }) {
  const [prefs, maskedCreds] = await Promise.all([
    getUserPreferences(storeId, userId),
    listMaskedCredentials(storeId, userId),
  ]);
  const platformSummary = aiPool.getPlatformAvailabilitySummary();
  const catalog = listPublicCatalog();

  const providers = catalog.map((p) => {
    const userCred = maskedCreds.find((c) => c.provider === p.id && c.scope === 'user') || null;
    const storeCred = maskedCreds.find((c) => c.provider === p.id && c.scope === 'store') || null;
    const platform = platformSummary[p.id] || { configured: false, healthy: false, default_model: p.default_model };
    return {
      ...p,
      platform_available: Boolean(platform.configured),
      platform_healthy: Boolean(platform.healthy),
      platform_default_model: platform.default_model || p.default_model,
      user_byok: userCred,
      store_byok: storeCred,
      byok_configured: Boolean(userCred || storeCred),
      available_in_auto: Boolean(userCred || storeCred || platform.configured),
    };
  });

  const anyPlatformAvailable = providers.some((p) => p.platform_available);
  const anyByokAvailable = providers.some((p) => p.byok_configured);

  return {
    preferences: prefs,
    platform_ai_available: anyPlatformAvailable,
    byok_ai_available: anyByokAvailable,
    providers,
  };
}

module.exports = {
  VALID_MODES,
  SUPPORTED_PROVIDER_IDS,
  getUserPreferences,
  saveUserPreferences,
  listMaskedCredentials,
  upsertCredential,
  deleteCredential,
  loadDecryptedByokCredentials,
  resolveExecutionPlan,
  getProviderOverviewForUser,
};
