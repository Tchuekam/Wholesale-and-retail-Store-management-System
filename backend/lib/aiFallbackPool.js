/**
 * MAGIDA AI — Unified Multi-Provider, Multi-Model Auto-Fallback Pool
 *
 * Supports Developer-Managed Platform AI AND Bring Your Own Key (BYOK) across:
 *   - Google Gemini (default platform tier + BYOK + Vision + Google Search)
 *   - OpenAI (GPT-4.1 / GPT-4o platform tier + BYOK + Streaming + Vision)
 *   - Anthropic Claude (Claude Sonnet 4.5 / 3.7 / Haiku platform tier + BYOK + Streaming + Vision)
 *   - Groq Cloud (Llama 3.3 70B / Llama 4 Vision)
 *   - OpenRouter, Cerebras, Mistral, GitHub Models
 *   - Local Offline Rule / Agent Engine (zero-crash deterministic fallback)
 *
 * Security & Reliability Guarantees:
 *   - ZERO hardcoded API keys compiled into source.
 *   - Keys are passed exclusively via HTTP headers, never URL query parameters.
 *   - Completely stateless adapter calls (zero shared `_lastCallUsage` concurrency races).
 *   - Per-(provider, key, model) cooldowns: a 429 on one model allows backup models on
 *     the same key, while 401/403 cools the entire key.
 *   - Full AbortSignal propagation for cancellation and bounded timeouts.
 *   - Normalized AIProviderError diagnostics without leaking raw keys or cross-tenant details.
 */

const { complete, stream, completeVision, validateKey } = require('./ai/adapters');
const { getModelCapabilities, normalizeProviderId, getProviderMeta } = require('./ai/catalog');
const { AIProviderError, ERROR_CODES, REQUEST_SCOPED_CODES, normalizeProviderError } = require('./ai/errors');
const { fingerprintSecret, redactSecretsFromText } = require('./cryptoSecrets');
const { reservePlatformCall, settlePlatformCall } = require('./ai/platformUsage');

function platformLimitError(step) {
  return new AIProviderError({
    code: ERROR_CODES.PLATFORM_LIMIT,
    provider: step.provider,
    model: step.model,
    status: 429,
    message: "This store's daily Magida Managed AI allowance is used up",
    retryable: false,
    source: 'platform',
  });
}

/**
 * Whether a failed call still cost the key's owner output tokens: the provider
 * produced something (an empty or refused answer, or part of a stream) before
 * it failed. Rejected, unreachable or rate-limited calls are not billed.
 */
function failureWasBilled(normErr, emittedChars = 0) {
  if (emittedChars > 0) return true;
  return (
    normErr?.code === ERROR_CODES.EMPTY_RESPONSE ||
    normErr?.code === ERROR_CODES.CONTENT_BLOCKED ||
    normErr?.code === ERROR_CODES.STREAM_INTERRUPTED
  );
}

/** A short, secret-free record of a candidate that failed before another answered. */
function describeFailedStep(step, normErr) {
  return { provider: step.provider, model: step.model, source: step.source, code: normErr?.code || 'unknown', quotaScope: normErr?.quotaScope || null };
}

const DEFAULT_KEYS = [];

/** One model on one key, as a plan step calls it. */
function planSlotId(step) {
  return `${step.source || 'platform'}:${step.provider}:${step.fingerprint || step.keyId || ''}:${step.model || '*'}`;
}

/**
 * How long a streamed request may wait for the provider to start answering
 * while another model can still answer. AI_FIRST_RESPONSE_TIMEOUT_MS
 * overrides the 20 s default (minimum 2 s). The last option is never cut short.
 */
function firstResponseTimeoutMs() {
  const n = Number.parseInt(String(process.env.AI_FIRST_RESPONSE_TIMEOUT_MS || ''), 10);
  return Number.isFinite(n) && n >= 2000 ? n : 20_000;
}

const DEFAULT_OPENAI_BACKUP_MODELS = ['gpt-4.1-mini', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4o'];
const DEFAULT_OPENAI_VISION_MODELS = ['gpt-4.1-mini', 'gpt-4o-mini', 'gpt-4o'];

const DEFAULT_ANTHROPIC_BACKUP_MODELS = [
  'claude-sonnet-4-5',
  'claude-3-5-haiku-latest',
  'claude-3-7-sonnet-latest',
];
const DEFAULT_ANTHROPIC_VISION_MODELS = ['claude-sonnet-4-5', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'];

const DEFAULT_GEMINI_BACKUP_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash-lite',
  'gemini-2.5-pro',
];

const DEFAULT_GROQ_BACKUP_MODELS = [
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'llama-3.1-8b-instant',
  'qwen/qwen3-32b',
];

const DEFAULT_OPENROUTER_MODELS = [
  'meta-llama/llama-3.3-70b-instruct:free',
  'google/gemma-3-27b-it:free',
];

const DEFAULT_CEREBRAS_MODELS = ['llama-3.3-70b', 'llama3.1-8b'];

const DEFAULT_MISTRAL_MODELS = ['mistral-small-latest', 'open-mistral-nemo'];

const DEFAULT_GITHUB_MODELS = ['gpt-4o-mini', 'Meta-Llama-3.1-70B-Instruct'];

const DEFAULT_GEMINI_VISION_MODELS = [
  'gemini-3.8-flash',
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash-lite',
];

const DEFAULT_GROQ_VISION_MODELS = [
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
];

const DEFAULT_OPENROUTER_VISION_MODELS = [
  'qwen/qwen2.5-vl-32b-instruct:free',
  'google/gemma-3-27b-it:free',
  'meta-llama/llama-3.2-11b-vision-instruct:free',
];

const DEFAULT_MISTRAL_VISION_MODELS = ['pixtral-12b-2409', 'mistral-small-latest'];

const DEFAULT_GITHUB_VISION_MODELS = ['gpt-4o-mini', 'Llama-3.2-11B-Vision-Instruct'];

function parseList(envVar, defaults) {
  if (typeof envVar === 'string' && envVar.trim()) {
    const parsed = envVar
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    if (parsed.length > 0) return parsed;
  }
  return defaults;
}

function uniqueStrings(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const clean = String(item || '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function maskKey(key, prefixLen = 8) {
  const s = String(key || '').trim();
  if (!s) return '****';
  if (s.length <= prefixLen + 4) return `${s.slice(0, 4)}...`;
  return `${s.slice(0, prefixLen)}...${s.slice(-4)}`;
}

function makeKeyState(key, provider, index, prefixLen = 8, ephemeral = false) {
  return {
    key,
    provider,
    index,
    masked: maskKey(key, prefixLen),
    fingerprint: fingerprintSecret(key),
    ephemeral,
    failures: 0,
    cooldownUntil: 0,
    authFailedUntil: 0,
    lastUsed: 0,
    lastError: null,
  };
}

class AIFallbackPool {
  constructor() {
    this.geminiKeys = parseList(process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY, DEFAULT_KEYS);
    this.groqKeys = parseList(process.env.GROQ_API_KEYS || process.env.GROQ_API_KEY, DEFAULT_KEYS);
    this.openaiKeys = parseList(process.env.OPENAI_API_KEYS || process.env.OPENAI_API_KEY, DEFAULT_KEYS);
    this.anthropicKeys = parseList(process.env.ANTHROPIC_API_KEYS || process.env.ANTHROPIC_API_KEY, DEFAULT_KEYS);
    this.openrouterKeys = parseList(process.env.OPENROUTER_API_KEYS || process.env.OPENROUTER_API_KEY, DEFAULT_KEYS);
    this.cerebrasKeys = parseList(process.env.CEREBRAS_API_KEYS || process.env.CEREBRAS_API_KEY, DEFAULT_KEYS);
    this.mistralKeys = parseList(process.env.MISTRAL_API_KEYS || process.env.MISTRAL_API_KEY, DEFAULT_KEYS);
    this.githubKeys = parseList(process.env.GITHUB_MODELS_TOKENS || process.env.GITHUB_MODELS_TOKEN, DEFAULT_KEYS);

    this.geminiModel = process.env.GEMINI_MODEL || 'gemini-4-hydrogen';
    this.geminiVisionModel = process.env.GEMINI_VISION_MODEL || 'gemini-3.8-flash';
    this.geminiModels = uniqueStrings([
      this.geminiModel,
      ...parseList(process.env.GEMINI_BACKUP_MODELS, DEFAULT_GEMINI_BACKUP_MODELS),
    ]);
    this.geminiVisionModels = uniqueStrings([
      this.geminiVisionModel,
      ...parseList(process.env.GEMINI_VISION_BACKUP_MODELS, DEFAULT_GEMINI_VISION_MODELS),
    ]);

    this.openaiModel = process.env.OPENAI_MODEL || 'gpt-4.1-mini';
    this.openaiVisionModel = process.env.OPENAI_VISION_MODEL || 'gpt-4.1-mini';
    this.openaiModels = uniqueStrings([
      this.openaiModel,
      ...parseList(process.env.OPENAI_BACKUP_MODELS, DEFAULT_OPENAI_BACKUP_MODELS),
    ]);
    this.openaiVisionModels = uniqueStrings([
      this.openaiVisionModel,
      ...parseList(process.env.OPENAI_VISION_BACKUP_MODELS, DEFAULT_OPENAI_VISION_MODELS),
    ]);

    this.anthropicModel = process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-5';
    this.anthropicVisionModel = process.env.ANTHROPIC_VISION_MODEL || 'claude-sonnet-4-5';
    this.anthropicModels = uniqueStrings([
      this.anthropicModel,
      ...parseList(process.env.ANTHROPIC_BACKUP_MODELS, DEFAULT_ANTHROPIC_BACKUP_MODELS),
    ]);
    this.anthropicVisionModels = uniqueStrings([
      this.anthropicVisionModel,
      ...parseList(process.env.ANTHROPIC_VISION_BACKUP_MODELS, DEFAULT_ANTHROPIC_VISION_MODELS),
    ]);

    this.groqModel = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';
    this.groqVisionModel = process.env.GROQ_VISION_MODEL || 'meta-llama/llama-4-scout-17b-16e-instruct';
    this.groqModels = uniqueStrings([
      this.groqModel,
      ...parseList(process.env.GROQ_BACKUP_MODELS, DEFAULT_GROQ_BACKUP_MODELS),
    ]);
    this.groqVisionModels = uniqueStrings([
      this.groqVisionModel,
      ...parseList(process.env.GROQ_VISION_BACKUP_MODELS, DEFAULT_GROQ_VISION_MODELS),
    ]);

    this.openrouterModels = uniqueStrings(parseList(process.env.OPENROUTER_MODELS, DEFAULT_OPENROUTER_MODELS));
    this.openrouterVisionModels = uniqueStrings(
      parseList(process.env.OPENROUTER_VISION_MODELS, DEFAULT_OPENROUTER_VISION_MODELS)
    );
    this.cerebrasModels = uniqueStrings(parseList(process.env.CEREBRAS_MODELS, DEFAULT_CEREBRAS_MODELS));
    this.mistralModels = uniqueStrings(parseList(process.env.MISTRAL_MODELS, DEFAULT_MISTRAL_MODELS));
    this.mistralVisionModels = uniqueStrings(parseList(process.env.MISTRAL_VISION_MODELS, DEFAULT_MISTRAL_VISION_MODELS));
    this.githubModels = uniqueStrings(parseList(process.env.GITHUB_MODELS, DEFAULT_GITHUB_MODELS));
    this.githubVisionModels = uniqueStrings(parseList(process.env.GITHUB_VISION_MODELS, DEFAULT_GITHUB_VISION_MODELS));

    this.geminiState = this.geminiKeys.map((key, i) => makeKeyState(key, 'gemini', i + 1, 8, false));
    this.groqState = this.groqKeys.map((key, i) => makeKeyState(key, 'groq', i + 1, 7, false));
    this.openaiState = this.openaiKeys.map((key, i) => makeKeyState(key, 'openai', i + 1, 7, false));
    this.anthropicState = this.anthropicKeys.map((key, i) => makeKeyState(key, 'anthropic', i + 1, 10, false));
    this.openrouterState = this.openrouterKeys.map((key, i) => makeKeyState(key, 'openrouter', i + 1, 9, false));
    this.cerebrasState = this.cerebrasKeys.map((key, i) => makeKeyState(key, 'cerebras', i + 1, 8, false));
    this.mistralState = this.mistralKeys.map((key, i) => makeKeyState(key, 'mistral', i + 1, 8, false));
    this.githubState = this.githubKeys.map((key, i) => makeKeyState(key, 'github', i + 1, 8, false));

    // Per-(provider, fingerprint, model) cooldown map (bounded)
    this.modelCooldowns = new Map();
    // Per-(provider, fingerprint) cooldown map for BYOK keys so failed BYOK keys aren't hammered
    this.byokCooldowns = new Map();
    // Why each of those is resting ({ code, quotaScope }), so an answer that
    // passes one over can still say why.
    this.byokCooldownWhy = new Map();
    // The slots (one model on one key) that failed in each answer. A plan is
    // made once per answer and shared by all of its steps.
    this._planFailures = new WeakMap();

    this.stats = {
      totalRequests: 0,
      geminiSuccess: 0,
      groqSuccess: 0,
      openaiSuccess: 0,
      anthropicSuccess: 0,
      openrouterSuccess: 0,
      cerebrasSuccess: 0,
      mistralSuccess: 0,
      githubSuccess: 0,
      byokSuccess: 0,
      platformSuccess: 0,
      localFallback: 0,
      keyRotations: 0,
      modelFallbacks: 0,
      webSearchGroundings: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      fastRouted: 0,
      reasoningRouted: 0,
      balancedRouted: 0,
      deterministicZeroToken: 0,
      toolCacheHits: 0,
      totalLatencyMs: 0,
      avgLatencyMs: 0,
    };
  }

  _rankModelsForTier(models, routingTier = 'balanced') {
    if (!Array.isArray(models) || models.length <= 1 || !routingTier || routingTier === 'balanced') {
      return models;
    }
    const isFastModel = (m) =>
      /(flash-lite|2\.0-flash|haiku|(?:^|[-_./])lite(?:$|[-_./])|(?:^|[-_./])8b(?:$|[-_./])|nemo|(?:^|[-_./])mini(?:$|[-_./])|scout|gemma)/i.test(
        String(m || '')
      );
    const isReasoningModel = (m) =>
      /(hydrogen|sonnet|opus|gpt-4\.1(?!-mini)|gpt-4o(?!-mini)|2\.5-pro|3\.8-flash|(?:^|[-_./])70b(?:$|[-_./])|(?:^|[-_./])32b(?:$|[-_./])|mistral-small|(?:^|[-_./])pro(?:$|[-_./]))/i.test(
        String(m || '')
      );
    const copy = [...models];
    if (routingTier === 'fast') {
      copy.sort((a, b) => (isFastModel(b) ? 1 : 0) - (isFastModel(a) ? 1 : 0));
    } else if (routingTier === 'reasoning') {
      copy.sort((a, b) => (isReasoningModel(b) ? 1 : 0) - (isReasoningModel(a) ? 1 : 0));
    }
    return copy;
  }

  reloadFromEnv() {
    const fresh = new AIFallbackPool();
    Object.assign(this, {
      geminiKeys: fresh.geminiKeys,
      groqKeys: fresh.groqKeys,
      openaiKeys: fresh.openaiKeys,
      anthropicKeys: fresh.anthropicKeys,
      openrouterKeys: fresh.openrouterKeys,
      cerebrasKeys: fresh.cerebrasKeys,
      mistralKeys: fresh.mistralKeys,
      githubKeys: fresh.githubKeys,
      geminiModel: fresh.geminiModel,
      geminiVisionModel: fresh.geminiVisionModel,
      geminiModels: fresh.geminiModels,
      geminiVisionModels: fresh.geminiVisionModels,
      openaiModel: fresh.openaiModel,
      openaiVisionModel: fresh.openaiVisionModel,
      openaiModels: fresh.openaiModels,
      openaiVisionModels: fresh.openaiVisionModels,
      anthropicModel: fresh.anthropicModel,
      anthropicVisionModel: fresh.anthropicVisionModel,
      anthropicModels: fresh.anthropicModels,
      anthropicVisionModels: fresh.anthropicVisionModels,
      groqModel: fresh.groqModel,
      groqVisionModel: fresh.groqVisionModel,
      groqModels: fresh.groqModels,
      groqVisionModels: fresh.groqVisionModels,
      openrouterModels: fresh.openrouterModels,
      openrouterVisionModels: fresh.openrouterVisionModels,
      cerebrasModels: fresh.cerebrasModels,
      mistralModels: fresh.mistralModels,
      mistralVisionModels: fresh.mistralVisionModels,
      githubModels: fresh.githubModels,
      githubVisionModels: fresh.githubVisionModels,
      geminiState: fresh.geminiState,
      groqState: fresh.groqState,
      openaiState: fresh.openaiState,
      anthropicState: fresh.anthropicState,
      openrouterState: fresh.openrouterState,
      cerebrasState: fresh.cerebrasState,
      mistralState: fresh.mistralState,
      githubState: fresh.githubState,
    });
    this.modelCooldowns.clear();
    this.byokCooldowns.clear();
    this.byokCooldownWhy.clear();
    this._planFailures = new WeakMap();
  }

  _recordTelemetry({ usage = null, latencyMs = 0, routingTier = 'balanced', promptChars = 0, outputChars = 0 }) {
    const promptTokens = Number(usage?.promptTokens) || Math.max(1, Math.ceil(promptChars / 4));
    const completionTokens = Number(usage?.completionTokens) || Math.max(1, Math.ceil(outputChars / 4));
    const totalTokens = Number(usage?.totalTokens) || promptTokens + completionTokens;
    this.stats.promptTokens += promptTokens;
    this.stats.completionTokens += completionTokens;
    this.stats.totalTokens += totalTokens;
    this.stats.totalLatencyMs += Math.max(0, Number(latencyMs) || 0);
    const completed = Math.max(
      1,
      this.stats.geminiSuccess +
        this.stats.groqSuccess +
        this.stats.openaiSuccess +
        this.stats.anthropicSuccess +
        this.stats.openrouterSuccess +
        this.stats.cerebrasSuccess +
        this.stats.mistralSuccess +
        this.stats.githubSuccess
    );
    this.stats.avgLatencyMs = Math.round(this.stats.totalLatencyMs / completed);
    if (routingTier === 'fast') this.stats.fastRouted += 1;
    else if (routingTier === 'reasoning') this.stats.reasoningRouted += 1;
    else this.stats.balancedRouted += 1;
    return { promptTokens, completionTokens, totalTokens, latencyMs };
  }

  _bumpProviderStat(providerId, source = 'platform') {
    const map = {
      gemini: 'geminiSuccess',
      groq: 'groqSuccess',
      openai: 'openaiSuccess',
      anthropic: 'anthropicSuccess',
      openrouter: 'openrouterSuccess',
      cerebras: 'cerebrasSuccess',
      mistral: 'mistralSuccess',
      github: 'githubSuccess',
    };
    const key = map[providerId];
    if (key) this.stats[key] = (this.stats[key] || 0) + 1;
    if (source === 'user_byok' || source === 'store_byok') this.stats.byokSuccess += 1;
    else this.stats.platformSuccess += 1;
  }

  recordDeterministicTurn({ cacheHits = 0 } = {}) {
    this.stats.deterministicZeroToken += 1;
    if (cacheHits > 0) this.stats.toolCacheHits += cacheHits;
  }

  recordToolCacheHits(count = 1) {
    if (count > 0) this.stats.toolCacheHits += count;
  }

  _modelSlotKey(provider, keyState, model) {
    return `${provider}:${keyState.fingerprint || keyState.masked}:${model}`;
  }

  _getModelCooldown(provider, keyState, model) {
    return this.modelCooldowns.get(this._modelSlotKey(provider, keyState, model)) || 0;
  }

  _isSlotAvailable(provider, keyState, model) {
    const now = Date.now();
    const authBlocked = (keyState.authFailedUntil || 0) > now;
    if (authBlocked) return false;
    const modelCd = this._getModelCooldown(provider, keyState, model);
    if (modelCd > now) return false;
    // If no model-specific cooldown exists, respect key-level cooldown only if it's for non-model failure
    if (!model && keyState.cooldownUntil > now) return false;
    return true;
  }

  /** Keys usable for this model now (least recently used first), and the ones cooling down. */
  _partitionCandidates(statePool, provider, model) {
    const now = Date.now();
    const healthy = [];
    const cooling = [];
    for (const s of statePool) {
      const slotUntil = Math.max(s.authFailedUntil || 0, this._getModelCooldown(provider, s, model));
      if (slotUntil <= now) healthy.push(s);
      else cooling.push({ state: s, until: slotUntil });
    }
    healthy.sort((a, b) => a.lastUsed - b.lastUsed);
    return { healthy, cooling };
  }

  _sortCandidates(statePool, provider, model) {
    const now = Date.now();
    const { healthy, cooling } = this._partitionCandidates(statePool, provider, model);
    // If healthy candidates exist, ONLY return healthy ones so cooled/broken slots are actually skipped!
    if (healthy.length > 0) return healthy;
    // If every slot is cooling and none has a hard auth failure, allow trying the earliest-expiring one only if cooldown <= 15s
    const retryableCooling = cooling
      .filter((c) => (c.state.authFailedUntil || 0) <= now)
      .sort((a, b) => a.until - b.until);
    return retryableCooling.length > 0 ? [retryableCooling[0].state] : [];
  }

  _recordSuccess(keyState, model = null) {
    keyState.failures = 0;
    keyState.cooldownUntil = 0;
    keyState.authFailedUntil = 0;
    keyState.lastUsed = Date.now();
    keyState.lastError = null;
    if (model) {
      this.modelCooldowns.delete(this._modelSlotKey(keyState.provider, keyState, model));
    }
  }

  _recordFailure(keyState, err, isRateLimit = false, model = null) {
    const now = Date.now();
    const status = Number(err?.status || 0);
    const msg = redactSecretsFromText(String(err?.message || err || 'Unknown error')).slice(0, 300);
    // A provider that says which limit it was (Google does) is believed; the
    // text alone can mislead, since Google words its per-minute limits
    // "Quota exceeded for metric" too.
    const dailyExhausted = err?.quotaScope ? err.quotaScope === 'day' : /per day|daily|RPD|insufficient_quota/i.test(msg);

    keyState.failures += 1;
    keyState.lastUsed = now;
    keyState.lastError = msg;

    let cooldownMs = err?.retryAfterMs || (isRateLimit ? 60_000 : 15_000);
    if (dailyExhausted) cooldownMs = Math.min(Math.max(cooldownMs, 30 * 60 * 1000), 24 * 60 * 60 * 1000);
    if (status === 401 || status === 403) cooldownMs = 15 * 60 * 1000;

    if (this.modelCooldowns.size > 2000) {
      for (const [k, exp] of this.modelCooldowns) {
        if (exp <= now) this.modelCooldowns.delete(k);
      }
    }

    if (status === 401 || status === 403 || status === 402) {
      keyState.authFailedUntil = now + cooldownMs;
      keyState.cooldownUntil = now + cooldownMs;
    } else if (model && (status === 404 || isRateLimit || status === 400)) {
      const modelCd = status === 404 ? 60 * 60 * 1000 : cooldownMs;
      this.modelCooldowns.set(this._modelSlotKey(keyState.provider, keyState, model), now + modelCd);
      // Record key-level cooldown for diagnostics/telemetry, while backup models on the
      // same key remain selectable via _isSlotAvailable() (which checks authFailedUntil + modelCooldowns).
      if (isRateLimit) {
        keyState.cooldownUntil = now + Math.min(cooldownMs, 60_000);
      }
      this.stats.modelFallbacks += 1;
    } else {
      keyState.cooldownUntil = now + cooldownMs;
      if (model) {
        this.modelCooldowns.set(this._modelSlotKey(keyState.provider, keyState, model), now + cooldownMs);
      }
    }

    this.stats.keyRotations += 1;
    console.warn(
      `[ai-fallback] ${keyState.provider.toUpperCase()} Key #${keyState.index} (${keyState.masked})` +
        `${model ? ` [${model}]` : ''} failed: ${msg}. Cooling down for ${Math.round(cooldownMs / 1000)}s`
    );
  }

  _recordByokFailure(provider, fingerprint, model, normalizedErr) {
    if (!fingerprint || !normalizedErr) return;
    if (normalizedErr.code === ERROR_CODES.CANCELLED) return;
    const now = Date.now();
    if (this.byokCooldowns.size > 2000) {
      for (const [k, exp] of this.byokCooldowns) {
        if (exp <= now) {
          this.byokCooldowns.delete(k);
          this.byokCooldownWhy.delete(k);
        }
      }
    }
    const key = `${provider}:${fingerprint}:${model || '*'}`;
    const cd =
      normalizedErr.quotaScope === 'day'
        ? Math.min(normalizedErr.retryAfterMs || 60 * 60 * 1000, 24 * 60 * 60 * 1000)
        : normalizedErr.code === ERROR_CODES.RATE_LIMITED
        ? Math.min(normalizedErr.retryAfterMs || 30_000, 120_000)
        : normalizedErr.code === ERROR_CODES.INVALID_KEY || normalizedErr.code === ERROR_CODES.UNAUTHORIZED
        ? 30_000
        : 10_000;
    this.byokCooldowns.set(key, now + cd);
    this.byokCooldownWhy.set(key, { code: normalizedErr.code, quotaScope: normalizedErr.quotaScope || null });
  }

  _buildExtraStates(keys, provider, prefixLen = 8) {
    return (Array.isArray(keys) ? keys : [])
      .map((k) => String(k || '').trim())
      .filter(Boolean)
      .map((key, i) => makeKeyState(key, provider, `Store-${i + 1}`, prefixLen, true));
  }

  _statePoolFor(providerId) {
    const map = {
      gemini: this.geminiState,
      openai: this.openaiState,
      anthropic: this.anthropicState,
      groq: this.groqState,
      openrouter: this.openrouterState,
      cerebras: this.cerebrasState,
      mistral: this.mistralState,
      github: this.githubState,
    };
    return map[providerId] || [];
  }

  _modelsFor(providerId, purpose = 'chat', routingTier = 'balanced') {
    const textMap = {
      gemini: this.geminiModels,
      openai: this.openaiModels,
      anthropic: this.anthropicModels,
      groq: this.groqModels,
      openrouter: this.openrouterModels,
      cerebras: this.cerebrasModels,
      mistral: this.mistralModels,
      github: this.githubModels,
    };
    const visionMap = {
      gemini: this.geminiVisionModels,
      openai: this.openaiVisionModels,
      anthropic: this.anthropicVisionModels,
      groq: this.groqVisionModels,
      openrouter: this.openrouterVisionModels,
      cerebras: [],
      mistral: this.mistralVisionModels,
      github: this.githubVisionModels,
    };
    const raw = purpose === 'vision' ? visionMap[providerId] || [] : textMap[providerId] || [];
    return purpose === 'vision' ? raw : this._rankModelsForTier(raw, routingTier);
  }

  /** The models this hub tries for a provider, in its order of preference. */
  modelOrderFor(providerId, purpose = 'chat', routingTier = 'balanced') {
    return [...this._modelsFor(providerId, purpose, routingTier)];
  }

  /**
   * Returns ordered developer-managed platform execution steps for credentialStore.resolveExecutionPlan().
   */
  getPlatformEntries({ purpose = 'chat', routingTier = 'balanced' } = {}) {
    const providerOrder = ['gemini', 'openai', 'anthropic', 'groq', 'openrouter', 'cerebras', 'mistral', 'github'];
    const entries = [];
    const now = Date.now();
    const toEntry = (providerId, model, ks) => ({
      source: 'platform',
      provider: providerId,
      model,
      apiKey: ks.key,
      keyId: `platform:${providerId}:${ks.index}`,
      fingerprint: ks.fingerprint,
      keyState: ks,
      label: `Platform Key #${ks.index}`,
    });
    for (const providerId of providerOrder) {
      const statePool = this._statePoolFor(providerId);
      if (statePool.length === 0) continue;
      const models = this._modelsFor(providerId, purpose, routingTier);
      // A model cooling down (rate-limited, or a name the provider said does
      // not exist) is skipped while any other model or key of this provider
      // can answer. Only when none can is the slot that frees up first tried,
      // so the user gets the provider's real answer rather than silence.
      const usable = [];
      let lastResort = null;
      for (const model of models) {
        const { healthy, cooling } = this._partitionCandidates(statePool, providerId, model);
        for (const ks of healthy) usable.push(toEntry(providerId, model, ks));
        for (const c of cooling) {
          if ((c.state.authFailedUntil || 0) > now) continue;
          if (!lastResort || c.until < lastResort.until) lastResort = { model, ks: c.state, until: c.until };
        }
      }
      if (usable.length > 0) entries.push(...usable);
      else if (lastResort) entries.push(toEntry(providerId, lastResort.model, lastResort.ks));
    }
    return entries;
  }

  getPlatformAvailabilitySummary() {
    const now = Date.now();
    const pairs = [
      ['openai', this.openaiState, this.openaiModel],
      ['gemini', this.geminiState, this.geminiModel],
      ['anthropic', this.anthropicState, this.anthropicModel],
      ['groq', this.groqState, this.groqModel],
      ['openrouter', this.openrouterState, this.openrouterModels[0]],
      ['cerebras', this.cerebrasState, this.cerebrasModels[0]],
      ['mistral', this.mistralState, this.mistralModels[0]],
      ['github', this.githubState, this.githubModels[0]],
    ];
    const out = {};
    for (const [id, poolState, defaultModel] of pairs) {
      out[id] = {
        configured: poolState.length > 0,
        healthy: poolState.some((s) => (s.authFailedUntil || 0) <= now && s.cooldownUntil <= now),
        default_model: defaultModel,
      };
    }
    return out;
  }

  /**
   * Execute a completion using a resolved credentialStore plan (Platform, BYOK, or Auto).
   * Never silently hides BYOK auth/quota failures when mode === 'byok'.
   */
  /**
   * Cool down a key only for failures that say something about the key or the
   * provider. A cancelled call, a refused prompt or an oversized request is about
   * this one request, and must not take a shared developer key away from every
   * other store.
   */
  _recordStepFailure(step, normErr, stepState = null, plan = null) {
    if (!normErr || REQUEST_SCOPED_CODES.has(normErr.code)) return;
    if (plan && typeof plan === 'object') {
      let failed = this._planFailures.get(plan);
      if (!failed) this._planFailures.set(plan, (failed = new Set()));
      failed.add(planSlotId(step));
    }
    // A rejected key, or one out of credit, fails the same way on every model:
    // the rest of this request skips it instead of calling it again.
    const keyIsDead =
      normErr.code === ERROR_CODES.INVALID_KEY ||
      normErr.code === ERROR_CODES.UNAUTHORIZED ||
      (normErr.code === ERROR_CODES.QUOTA_EXCEEDED && normErr.quotaScope !== 'day');
    if (keyIsDead && stepState && step.fingerprint) {
      if (!stepState.deadKeys) stepState.deadKeys = new Set();
      stepState.deadKeys.add(`${step.provider}:${step.fingerprint}`);
    }
    if (step.keyState) this._recordFailure(step.keyState, normErr, normErr.isRateLimit, step.model);
    else this._recordByokFailure(step.provider, step.fingerprint, step.model, normErr);
  }

  /**
   * Whether a plan step can be passed over without calling the provider, and
   * why. Returns null to call it; otherwise { code, quotaScope } when the
   * answer should record why it was passed over (it was not yet told), or
   * { recorded: true } when an earlier failure in this answer already says so.
   *
   * - A key that an earlier step of this call showed is rejected or out of
   *   credit fails the same way on every model, the last step included.
   * - The last step is otherwise always tried: the user gets the provider's
   *   real answer, not silence.
   * - A shared-key model is passed over only if it failed in an earlier step
   *   of this same answer and is still resting. One that was resting when the
   *   plan was made is there on purpose, as its provider's last resort.
   * - A model of the user's own key that is resting (used up for the day,
   *   rate-limited…) is passed over while a later option remains.
   */
  _skipPlanStep(step, stepState, isLast, plan = null) {
    if (step.fingerprint && stepState?.deadKeys?.has(`${step.provider}:${step.fingerprint}`)) return { recorded: true };
    if (isLast) return null;
    if (step.keyState) {
      if (!this._planFailures.get(plan)?.has(planSlotId(step))) return null;
      return this._isSlotAvailable(step.provider, step.keyState, step.model) ? null : { recorded: true };
    }
    if (!step.fingerprint) return null;
    const key = `${step.provider}:${step.fingerprint}:${step.model || '*'}`;
    if ((this.byokCooldowns.get(key) || 0) <= Date.now()) return null;
    if (this._planFailures.get(plan)?.has(planSlotId(step))) return { recorded: true };
    return this.byokCooldownWhy.get(key) || { code: ERROR_CODES.RATE_LIMITED, quotaScope: null };
  }

  /**
   * Reserve one call from the store's daily platform allowance before a
   * developer-funded step. Returns null when the step may run, or the error.
   */
  async _reservePlanStep(plan, step, state) {
    if (step.source !== 'platform') return null;
    if (state.platformLimited) return state.platformLimited;
    if (await reservePlatformCall(plan?.storeId)) return null;
    state.platformLimited = platformLimitError(step);
    return state.platformLimited;
  }

  async _settlePlanStep(plan, step, { ok, usage = null, normErr = null, emittedChars = 0 }) {
    if (step.source !== 'platform') return;
    await settlePlatformCall(plan?.storeId, {
      billed: ok || failureWasBilled(normErr, emittedChars),
      promptTokens: usage?.promptTokens || 0,
      completionTokens: usage?.completionTokens || 0,
    });
  }

  async executeWithPlan(plan, options = {}) {
    this.stats.totalRequests += 1;
    const routingTier =
      options?.routingTier === 'fast' || options?.routingTier === 'reasoning' ? options.routingTier : 'balanced';
    const promptChars = String(options?.systemPrompt || '').length + String(options?.prompt || '').length;

    if (plan?.error) {
      return {
        success: false,
        text: null,
        provider: 'Local Offline Engine',
        model: null,
        credentialSource: plan.mode,
        error: plan.error,
        errors: [plan.error.userMessage],
        tier: 3,
      };
    }

    const steps = Array.isArray(plan?.steps) ? plan.steps : [];
    if (steps.length === 0) {
      this.stats.localFallback += 1;
      return {
        success: false,
        text: null,
        provider: 'Local Offline Engine',
        model: null,
        credentialSource: plan?.mode || 'platform',
        error: null,
        errors: ['No AI provider credentials configured'],
        tier: 3,
      };
    }

    const errors = [];
    const failedSteps = [];
    const stepState = { platformLimited: null, deadKeys: new Set() };
    let primaryError = null;

    for (const [stepIndex, step] of steps.entries()) {
      if (options.signal?.aborted) {
        const cancelErr = new AIProviderError({
          code: ERROR_CODES.CANCELLED,
          provider: step.provider,
          model: step.model,
          status: 499,
          message: 'Request cancelled by user',
        });
        return {
          success: false,
          cancelled: true,
          text: null,
          provider: step.provider,
          model: step.model,
          credentialSource: step.source,
          error: cancelErr,
          errors: [cancelErr.userMessage],
          tier: 3,
        };
      }
      const passOver = this._skipPlanStep(step, stepState, stepIndex === steps.length - 1, plan);
      if (passOver) {
        // A model of the user's key that is resting is passed over: the answer
        // still says why, so the switch is never silent.
        if (passOver.code) failedSteps.push({ ...describeFailedStep(step, passOver), skipped: true });
        continue;
      }

      const limitErr = await this._reservePlanStep(plan, step, stepState);
      if (limitErr) {
        if (!primaryError) primaryError = limitErr;
        if (!errors.includes(limitErr.message)) errors.push(limitErr.message);
        continue;
      }

      const startedAt = Date.now();
      try {
        const res = await complete({
          provider: step.provider,
          model: step.model,
          apiKey: step.apiKey,
          messages: options.messages,
          prompt: options.prompt,
          systemPrompt: options.systemPrompt,
          temperature: options.temperature ?? 0.2,
          maxTokens: options.maxTokens ?? 900,
          responseJson: Boolean(options.responseJson),
          googleSearch: Boolean(options.googleSearch),
          timeoutMs: options.timeoutMs ?? 18_000,
          signal: options.signal || null,
          source: step.source,
        });
        const latencyMs = Date.now() - startedAt;
        if (step.keyState) this._recordSuccess(step.keyState, step.model);
        this._bumpProviderStat(step.provider, step.source);
        await this._settlePlanStep(plan, step, { ok: true, usage: res.usage });
        const usage = this._recordTelemetry({
          usage: res.usage,
          latencyMs,
          routingTier,
          promptChars,
          outputChars: String(res.text || '').length,
        });
        const meta = getProviderMeta(step.provider);
        return {
          success: true,
          text: res.text,
          sources: res.sources || [],
          providerId: step.provider,
          provider: `${meta?.name || step.provider} (${step.model}) [${step.label}]`,
          model: step.model,
          credentialSource: step.source,
          routingTier,
          usage,
          latencyMs,
          truncated: Boolean(res.truncated),
          finishReason: res.finishReason || null,
          failedSteps,
          tier: step.source === 'platform' ? 1 : 0,
        };
      } catch (err) {
        const normErr = normalizeProviderError(err, {
          provider: step.provider,
          model: step.model,
          source: step.source,
        });
        await this._settlePlanStep(plan, step, { ok: false, normErr });
        if (!primaryError) primaryError = normErr;
        if (normErr.code === ERROR_CODES.CANCELLED) {
          return {
            success: false,
            cancelled: true,
            text: null,
            providerId: step.provider,
            provider: step.provider,
            model: step.model,
            credentialSource: step.source,
            error: normErr,
            errors: [normErr.userMessage],
            tier: 3,
          };
        }
        this._recordStepFailure(step, normErr, stepState, plan);
        failedSteps.push(describeFailedStep(step, normErr));
        errors.push(`${step.provider} [${step.model}]: ${normErr.message}`);
      }
    }

    this.stats.localFallback += 1;
    return {
      success: false,
      text: null,
      provider: 'Local Offline Engine',
      model: null,
      credentialSource: plan?.mode || 'auto',
      error: primaryError,
      errors,
      failedSteps,
      tier: 3,
    };
  }

  /**
   * Stream a completion using a resolved credentialStore plan.
   * Falls back to next candidate ONLY if no text delta has been emitted yet;
   * if a stream drops mid-generation, returns partial text + `streamInterrupted: true`
   * so callers can honestly mark the reply partial rather than duplicating output.
   */
  async streamWithPlan(plan, options = {}) {
    this.stats.totalRequests += 1;
    const routingTier =
      options?.routingTier === 'fast' || options?.routingTier === 'reasoning' ? options.routingTier : 'balanced';
    const promptChars = String(options?.systemPrompt || '').length + String(options?.prompt || '').length;

    if (plan?.error) {
      return {
        success: false,
        text: null,
        provider: 'Local Offline Engine',
        model: null,
        credentialSource: plan.mode,
        error: plan.error,
        errors: [plan.error.userMessage],
        tier: 3,
      };
    }

    const steps = Array.isArray(plan?.steps) ? plan.steps : [];
    if (steps.length === 0) {
      this.stats.localFallback += 1;
      return {
        success: false,
        text: null,
        provider: 'Local Offline Engine',
        model: null,
        credentialSource: plan?.mode || 'platform',
        error: null,
        errors: ['No AI provider credentials configured'],
        tier: 3,
      };
    }

    const errors = [];
    const failedSteps = [];
    const stepState = { platformLimited: null, deadKeys: new Set() };
    let primaryError = null;

    for (const [stepIndex, step] of steps.entries()) {
      if (options.signal?.aborted) {
        const cancelErr = new AIProviderError({
          code: ERROR_CODES.CANCELLED,
          provider: step.provider,
          model: step.model,
          status: 499,
          message: 'Request cancelled by user',
        });
        return {
          success: false,
          cancelled: true,
          text: null,
          providerId: step.provider,
          provider: step.provider,
          model: step.model,
          credentialSource: step.source,
          error: cancelErr,
          errors: [cancelErr.userMessage],
          tier: 3,
        };
      }
      const passOver = this._skipPlanStep(step, stepState, stepIndex === steps.length - 1, plan);
      if (passOver) {
        // A model of the user's key that is resting is passed over: the answer
        // still says why, so the switch is never silent.
        if (passOver.code) failedSteps.push({ ...describeFailedStep(step, passOver), skipped: true });
        continue;
      }
      const limitErr = await this._reservePlanStep(plan, step, stepState);
      if (limitErr) {
        if (!primaryError) primaryError = limitErr;
        if (!errors.includes(limitErr.message)) errors.push(limitErr.message);
        continue;
      }

      let emittedText = '';
      // A provider slow to start is left for the next option, if one remains.
      const laterOption = steps
        .slice(stepIndex + 1)
        .some((later, j) => !this._skipPlanStep(later, stepState, stepIndex + 1 + j === steps.length - 1, plan));
      // What the user has actually seen. For a plain answer that is every
      // chunk; a caller streaming a JSON step shows only part of it (its
      // reply) and says how much through shownChars.
      const shownChars = () =>
        typeof options.shownChars === 'function' ? Number(options.shownChars()) || 0 : emittedText.length;
      if (typeof options.onAttempt === 'function') options.onAttempt(step);
      const startedAt = Date.now();
      try {
        const res = await stream({
          provider: step.provider,
          model: step.model,
          apiKey: step.apiKey,
          messages: options.messages,
          prompt: options.prompt,
          systemPrompt: options.systemPrompt,
          temperature: options.temperature ?? 0.2,
          maxTokens: options.maxTokens ?? 1200,
          responseJson: Boolean(options.responseJson),
          // A long answer may legitimately stream for minutes; the stream's
          // idle timeout (no bytes for 30s) catches a stalled provider instead.
          timeoutMs: options.timeoutMs ?? 180_000,
          firstResponseTimeoutMs: laterOption ? firstResponseTimeoutMs() : null,
          signal: options.signal || null,
          source: step.source,
          onDelta: (chunk) => {
            emittedText += chunk;
            if (typeof options.onDelta === 'function') options.onDelta(chunk);
          },
        });
        const latencyMs = Date.now() - startedAt;
        if (step.keyState) this._recordSuccess(step.keyState, step.model);
        this._bumpProviderStat(step.provider, step.source);
        await this._settlePlanStep(plan, step, { ok: true, usage: res.usage });
        const usage = this._recordTelemetry({
          usage: res.usage,
          latencyMs,
          routingTier,
          promptChars,
          outputChars: String(res.text || '').length,
        });
        const meta = getProviderMeta(step.provider);
        return {
          success: true,
          text: res.text,
          providerId: step.provider,
          provider: `${meta?.name || step.provider} (${step.model}) [${step.label}]`,
          model: step.model,
          credentialSource: step.source,
          routingTier,
          usage,
          latencyMs,
          truncated: Boolean(res.truncated),
          finishReason: res.finishReason || null,
          failedSteps,
          tier: step.source === 'platform' ? 1 : 0,
        };
      } catch (err) {
        const normErr = normalizeProviderError(err, {
          provider: step.provider,
          model: step.model,
          source: step.source,
        });
        await this._settlePlanStep(plan, step, { ok: false, normErr, emittedChars: emittedText.length });
        if (!primaryError) primaryError = normErr;
        this._recordStepFailure(step, normErr, stepState, plan);
        // Stop on a cancel, or once the user has seen part of an answer: the
        // next provider would start it again and garble what is on screen.
        // Before anything was shown, the next provider gets its turn.
        const shown = shownChars();
        if (normErr.code === ERROR_CODES.CANCELLED || shown > 0) {
          return {
            success: false,
            cancelled: normErr.code === ERROR_CODES.CANCELLED,
            streamInterrupted: shown > 0 && normErr.code !== ERROR_CODES.CANCELLED,
            text: emittedText || null,
            providerId: step.provider,
            provider: step.provider,
            model: step.model,
            credentialSource: step.source,
            error: normErr,
            errors: [normErr.userMessage],
            failedSteps,
            tier: 3,
          };
        }
        failedSteps.push(describeFailedStep(step, normErr));
        errors.push(`${step.provider} [${step.model}]: ${normErr.message}`);
      }
    }

    this.stats.localFallback += 1;
    return {
      success: false,
      text: null,
      provider: 'Local Offline Engine',
      model: null,
      credentialSource: plan?.mode || 'auto',
      error: primaryError,
      errors,
      failedSteps,
      tier: 3,
    };
  }

  /**
   * Backward-compatible multi-provider auto-failover completion.
   * Preserves exact legacy tier numbering and behavior for existing tests & callers,
   * while adding OpenAI & Anthropic support and stateless adapter execution.
   */
  async generateCompletion(options) {
    if (options?.plan) {
      return this.executeWithPlan(options.plan, options);
    }

    this.stats.totalRequests += 1;
    const errors = [];
    const enableModelCascade = Boolean(options?.enableModelCascade);
    const routingTier =
      options?.routingTier === 'fast' || options?.routingTier === 'reasoning' ? options.routingTier : 'balanced';
    const promptChars = String(options?.systemPrompt || '').length + String(options?.prompt || '').length;

    const storeGemini = this._buildExtraStates(options?.extraGeminiKeys, 'gemini', 8);
    const storeGroq = this._buildExtraStates(options?.extraGroqKeys, 'groq', 7);
    const storeOpenAI = this._buildExtraStates(options?.extraOpenAIKeys, 'openai', 7);
    const storeAnthropic = this._buildExtraStates(options?.extraAnthropicKeys, 'anthropic', 10);

    const tiers = [
      {
        provider: 'gemini',
        tier: 1,
        labelPrefix: 'Gemini',
        models: enableModelCascade ? this._rankModelsForTier(this.geminiModels, routingTier) : [this.geminiModel],
        extra: storeGemini,
        state: this.geminiState,
      },
      {
        provider: 'groq',
        tier: 2,
        labelPrefix: 'Groq',
        models: enableModelCascade ? this._rankModelsForTier(this.groqModels, routingTier) : [this.groqModel],
        extra: storeGroq,
        state: this.groqState,
      },
      {
        provider: 'openrouter',
        tier: 3,
        labelPrefix: 'OpenRouter',
        models: this._rankModelsForTier(this.openrouterModels, routingTier),
        extra: [],
        state: this.openrouterState,
      },
      {
        provider: 'cerebras',
        tier: 4,
        labelPrefix: 'Cerebras',
        models: this._rankModelsForTier(this.cerebrasModels, routingTier),
        extra: [],
        state: this.cerebrasState,
      },
      {
        provider: 'mistral',
        tier: 5,
        labelPrefix: 'Mistral',
        models: this._rankModelsForTier(this.mistralModels, routingTier),
        extra: [],
        state: this.mistralState,
      },
      {
        provider: 'github',
        tier: 6,
        labelPrefix: 'GitHub Models',
        models: this._rankModelsForTier(this.githubModels, routingTier),
        extra: [],
        state: this.githubState,
      },
      {
        provider: 'openai',
        tier: 7,
        labelPrefix: 'OpenAI',
        models: enableModelCascade ? this._rankModelsForTier(this.openaiModels, routingTier) : [this.openaiModel],
        extra: storeOpenAI,
        state: this.openaiState,
      },
      {
        provider: 'anthropic',
        tier: 8,
        labelPrefix: 'Anthropic',
        models: enableModelCascade ? this._rankModelsForTier(this.anthropicModels, routingTier) : [this.anthropicModel],
        extra: storeAnthropic,
        state: this.anthropicState,
      },
    ];

    for (const group of tiers) {
      if (group.state.length === 0 && group.extra.length === 0) continue;
      for (const model of group.models) {
        const candidates = [...group.extra, ...this._sortCandidates(group.state, group.provider, model)];
        if (candidates.length === 0) continue;
        for (const keyState of candidates) {
          try {
            const startedAt = Date.now();
            const res = await complete({
              provider: group.provider,
              model,
              apiKey: keyState.key,
              messages: options?.messages,
              prompt: options?.prompt,
              systemPrompt: options?.systemPrompt,
              temperature: options?.temperature ?? 0.2,
              maxTokens: options?.maxTokens ?? 800,
              responseJson: Boolean(options?.responseJson),
              googleSearch: Boolean(options?.googleSearch),
              timeoutMs: options?.timeoutMs ?? 14_000,
              signal: options?.signal || null,
              source: keyState.ephemeral ? 'store_byok' : 'platform',
            });
            const latencyMs = Date.now() - startedAt;
            if (!keyState.ephemeral) this._recordSuccess(keyState, model);
            this._bumpProviderStat(group.provider, keyState.ephemeral ? 'store_byok' : 'platform');
            const usage = this._recordTelemetry({
              usage: res.usage,
              latencyMs,
              routingTier,
              promptChars,
              outputChars: String(res.text || '').length,
            });
            return {
              success: true,
              text: res.text,
              providerId: group.provider,
              provider: `${group.labelPrefix} (${model}) [${keyState.ephemeral ? 'Store Key' : `Key #${keyState.index}`}]`,
              model,
              credentialSource: keyState.ephemeral ? 'store_byok' : 'platform',
              routingTier,
              usage,
              latencyMs,
              tier: group.tier,
            };
          } catch (err) {
            const norm = normalizeProviderError(err, { provider: group.provider, model });
            if (norm.code === ERROR_CODES.CANCELLED) {
              return {
                success: false,
                cancelled: true,
                text: null,
                provider: 'Cancelled',
                tier: 3,
                errors: [norm.userMessage],
              };
            }
            if (!keyState.ephemeral && !REQUEST_SCOPED_CODES.has(norm.code)) this._recordFailure(keyState, norm, norm.isRateLimit, model);
            errors.push(`${group.labelPrefix} #${keyState.index} [${model}]: ${norm.message}`);
          }
        }
      }
    }

    this.stats.localFallback += 1;
    console.warn('[ai-fallback] All AI providers exhausted or offline. Falling back to local engine.');
    return {
      success: false,
      text: null,
      provider: 'Local Offline Engine',
      tier: 3,
      errors,
    };
  }

  async searchWebWithGemini(query, { language = 'en', extraGeminiKeys = [], signal = null, plan = null } = {}) {
    if (plan) return this._searchWebWithPlan(query, { language, signal, plan });
    const storeGemini = this._buildExtraStates(extraGeminiKeys, 'gemini', 8);
    if (storeGemini.length === 0 && this.geminiState.length === 0) return null;

    const searchModels = uniqueStrings([this.geminiModel, 'gemini-3.8-flash', 'gemini-2.5-flash-lite']);
    const langName = language === 'fr' ? 'French' : 'English';

    for (const model of searchModels) {
      const candidates = [...storeGemini, ...this._sortCandidates(this.geminiState, 'gemini', model)];
      for (const keyState of candidates) {
        try {
          const res = await complete({
            provider: 'gemini',
            model,
            apiKey: keyState.key,
            googleSearch: true,
            temperature: 0.2,
            maxTokens: 900,
            systemPrompt: `You are a concise retail & business research assistant. Search the web for accurate, up-to-date information and answer in ${langName}. Cite factual prices, dates, and brands carefully.`,
            prompt: String(query || '').slice(0, 400),
            timeoutMs: 20_000,
            signal,
          });
          if (!keyState.ephemeral) this._recordSuccess(keyState, model);
          if (res?.text) {
            this.stats.webSearchGroundings += 1;
            return {
              answer: res.text,
              sources: res.sources || [],
              provider: `Gemini Search (${model})`,
            };
          }
        } catch (err) {
          const norm = normalizeProviderError(err, { provider: 'gemini', model });
          if (norm.code === ERROR_CODES.CANCELLED) return null;
          if (!keyState.ephemeral && !REQUEST_SCOPED_CODES.has(norm.code)) this._recordFailure(keyState, norm, norm.isRateLimit, model);
        }
      }
    }
    return null;
  }

  /**
   * Google Search grounding through a credential plan, so web research obeys the
   * user's AI mode like every other call: BYOK-only users search with their own
   * Gemini key or not at all, and platform searches count against the store's
   * daily allowance. Only Gemini offers search grounding here.
   */
  async _searchWebWithPlan(query, { language = 'en', signal = null, plan }) {
    if (!plan || plan.error) return null;
    const steps = (plan.steps || []).filter((st) => st.provider === 'gemini' && getModelCapabilities('gemini', st.model).googleSearch);
    if (steps.length === 0) return null;
    const langName = language === 'fr' ? 'French' : 'English';
    const stepState = { platformLimited: null, deadKeys: new Set() };
    for (const step of steps) {
      if (signal?.aborted) return null;
      if (this._skipPlanStep(step, stepState, true, plan)) continue;
      if (await this._reservePlanStep(plan, step, stepState)) continue;
      try {
        const res = await complete({
          provider: 'gemini',
          model: step.model,
          apiKey: step.apiKey,
          googleSearch: true,
          temperature: 0.2,
          maxTokens: 900,
          systemPrompt: `You are a concise retail & business research assistant. Search the web for accurate, up-to-date information and answer in ${langName}. Cite factual prices, dates, and brands carefully.`,
          prompt: String(query || '').slice(0, 400),
          timeoutMs: 20_000,
          signal,
          source: step.source,
        });
        if (step.keyState) this._recordSuccess(step.keyState, step.model);
        await this._settlePlanStep(plan, step, { ok: true, usage: res.usage });
        this.stats.webSearchGroundings += 1;
        return {
          answer: res.text,
          sources: res.sources || [],
          provider: `Gemini Search (${step.model}) [${step.label}]`,
          credentialSource: step.source,
        };
      } catch (err) {
        const norm = normalizeProviderError(err, { provider: 'gemini', model: step.model, source: step.source });
        await this._settlePlanStep(plan, step, { ok: false, normErr: norm });
        if (norm.code === ERROR_CODES.CANCELLED) return null;
        this._recordStepFailure(step, norm, stepState, plan);
      }
    }
    return null;
  }

  async aiUnderstandQuestion(question, { extraGeminiKeys = [], extraGroqKeys = [], plan = null } = {}) {
    const systemPrompt = `You are a query classifier for a supermarket management copilot in Cameroon (English, French, and Cameroonian Pidgin).
Classify the user's question into exactly one intent, period, and optional subject.

Supported Intents:
- "revenue": sales total, turnover, earnings, takings, receipts, "combien j'ai vendu", "how much did I make"
- "top_products": best sellers, top revenue products, most sold items, "meilleures ventes", "wetin sell pass"
- "reorder": restock suggestions, purchase order advice, "what to order", "quoi commander", "reapprovisionner"
- "low_stock": out of stock or critically low stock, "rupture", "running low", "bientot fini"
- "slow_moving": dead stock, idle inventory, unsellable items, "invendus", "stock mort", "ne se vend pas"
- "margin": highest margin items, profit drivers, profitability, "marge", "rapporte le plus"
- "inactive_customers": at-risk or lost clients, stopped buying, "clients inactifs", "ne viennent plus"
- "top_customers": VIP clients, most frequent or highest spenders, "meilleurs clients"
- "seller_performance": cashier / staff sales ranking or named staff sales ("how did Marie do")
- "sales_drop": why sales dropped, comparison vs previous period, trend analysis, "pourquoi les ventes ont baisse"
- "daily_briefing": general overview, what to do today, priorities, "que faire aujourd'hui", "wetin I suppose do"

Supported Period IDs:
- "today" (today only)
- "yesterday" (yesterday only)
- "week" (last 7 days)
- "month" (last 30 days)
- "quarter" (last 90 days)
- "year" (last 365 days)

Output JSON only in this exact format:
{
  "intent": "revenue" | "top_products" | "reorder" | "low_stock" | "slow_moving" | "margin" | "inactive_customers" | "top_customers" | "seller_performance" | "sales_drop" | "daily_briefing",
  "period": "today" | "yesterday" | "week" | "month" | "quarter" | "year",
  "subject": string | null,
  "confidence": number (between 0.0 and 1.0)
}`;

    try {
      const resp = await this.generateCompletion({
        plan,
        systemPrompt,
        prompt: `User question: "${question}"`,
        temperature: 0.1,
        maxTokens: 200,
        responseJson: true,
        extraGeminiKeys,
        extraGroqKeys,
      });

      if (!resp.success || !resp.text) return null;
      const parsed = this._parseJsonText(resp.text);
      if (!parsed.intent) return null;

      return {
        intent: parsed.intent,
        period: parsed.period || 'today',
        subject: parsed.subject ? String(parsed.subject).toLowerCase().trim() : null,
        confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.9,
        provider: resp.provider,
      };
    } catch (err) {
      console.warn('[ai-fallback] aiUnderstandQuestion failed:', err.message || err);
      return null;
    }
  }

  async aiGenerateSummary({ question, intent, resultData, extraGeminiKeys = [], extraGroqKeys = [], plan = null }) {
    const systemPrompt = `You are Magida Supermarket AI Copilot — an expert retail intelligence assistant for supermarket owners.
Analyze the provided database query results and generate a concise executive summary (2-3 sentences max) with practical, actionable retail advice.

CRITICAL RULES:
1. Ground all numbers strictly in the factual data provided below. NEVER invent or hallucinate sales numbers, costs, or inventory quantities.
2. If data is empty or zero, state it clearly without making up figures.
3. Be direct, professional, and actionable for a busy store owner.
4. Respond in the same language as the user's question (French if asked in French, English if asked in English, or Cameroonian Pidgin if asked in Pidgin).

Output JSON only in this format:
{
  "summary": "Concise grounded summary with exact figures",
  "action_tip": "One clear operational action the owner should take today"
}`;

    try {
      const resp = await this.generateCompletion({
        plan,
        systemPrompt,
        prompt: `Question: "${question}"\nIntent: ${intent}\nFactual Store Database Payload:\n${JSON.stringify(resultData, null, 2)}`,
        temperature: 0.2,
        maxTokens: 350,
        responseJson: true,
        extraGeminiKeys,
        extraGroqKeys,
      });

      if (!resp.success || !resp.text) return null;
      const parsed = this._parseJsonText(resp.text);
      return {
        summary: parsed.summary,
        action_tip: parsed.action_tip,
        provider: resp.provider,
      };
    } catch (err) {
      console.warn('[ai-fallback] aiGenerateSummary failed:', err.message || err);
      return null;
    }
  }

  _parseJsonText(rawText) {
    let cleaned = String(rawText || '').trim();
    cleaned = cleaned.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim();
    try {
      return JSON.parse(cleaned);
    } catch {
      const start = cleaned.indexOf('{');
      const end = cleaned.lastIndexOf('}');
      if (start >= 0 && end > start) {
        return JSON.parse(cleaned.slice(start, end + 1));
      }
      throw new Error('Model did not return valid JSON');
    }
  }

  async validateProviderKey(provider, apiKey, model = null) {
    return validateKey({ provider, apiKey, model });
  }

  async testVisionKey(provider, apiKey) {
    const providerId = normalizeProviderId(provider);
    if (!providerId) return { ok: false, error: 'Unsupported provider' };
    const visionModels = this._modelsFor(providerId, 'vision');
    const res = await validateKey({ provider: providerId, apiKey, model: visionModels[0] || null });
    return res.ok ? { ok: true, model: res.model } : { ok: false, error: res.userMessage || res.error, code: res.code };
  }

  async _callGeminiVision(keyState, opts) {
    const res = await completeVision({
      provider: 'gemini',
      model: opts.model || this.geminiVisionModel,
      apiKey: keyState.key,
      systemPrompt: opts.systemPrompt,
      prompt: opts.prompt,
      imageBase64: opts.imageBase64,
      mimeType: opts.mimeType,
      temperature: opts.temperature,
      maxTokens: opts.maxTokens,
      responseJson: true,
      signal: opts.signal || null,
      source: keyState.ephemeral ? 'store_byok' : 'platform',
    });
    return res.text;
  }

  async _callGroqVision(keyState, opts) {
    const res = await completeVision({
      provider: 'groq',
      model: opts.model || this.groqVisionModel,
      apiKey: keyState.key,
      systemPrompt: opts.systemPrompt,
      prompt: opts.prompt,
      imageBase64: opts.imageBase64,
      mimeType: opts.mimeType,
      temperature: opts.temperature,
      maxTokens: opts.maxTokens,
      responseJson: true,
      signal: opts.signal || null,
      source: keyState.ephemeral ? 'store_byok' : 'platform',
    });
    return res.text;
  }

  async _runVisionJson({
    systemPrompt,
    prompt,
    imageBase64,
    mimeType = 'image/jpeg',
    temperature = 0.1,
    maxTokens = 2048,
    extraGeminiKeys = [],
    extraGroqKeys = [],
    plan = null,
    signal = null,
  }) {
    if (plan) {
      // A resolved plan is the user's routing decision. If it has no
      // vision-capable step (e.g. BYOK-only with a text-only key), the answer is
      // "no vision available", never a quiet detour through the platform keys.
      const stepState = { platformLimited: null, deadKeys: new Set() };
      for (const step of Array.isArray(plan.steps) ? plan.steps : []) {
        const caps = getModelCapabilities(step.provider, step.model);
        if (!caps.vision) continue;
        if (signal?.aborted) return null;
        if (this._skipPlanStep(step, stepState, true, plan)) continue;
        if (await this._reservePlanStep(plan, step, stepState)) continue;
        try {
          const res = await completeVision({
            provider: step.provider,
            model: step.model,
            apiKey: step.apiKey,
            systemPrompt,
            prompt,
            imageBase64,
            mimeType,
            temperature,
            maxTokens,
            responseJson: true,
            signal,
            source: step.source,
          });
          if (step.keyState) this._recordSuccess(step.keyState, step.model);
          await this._settlePlanStep(plan, step, { ok: true, usage: res.usage });
          this._bumpProviderStat(step.provider, step.source);
          this.stats.totalRequests += 1;
          const meta = getProviderMeta(step.provider);
          return {
            parsed: this._parseJsonText(res.text),
            provider: `${meta?.name || step.provider} Vision (${step.model}) [${step.label}]`,
            credentialSource: step.source,
            tier: 1,
          };
        } catch (err) {
          const norm = normalizeProviderError(err, { provider: step.provider, model: step.model, source: step.source });
          await this._settlePlanStep(plan, step, { ok: false, normErr: norm });
          if (norm.code === ERROR_CODES.CANCELLED) return null;
          this._recordStepFailure(step, norm, stepState, plan);
        }
      }
      this.stats.localFallback += 1;
      return null;
    }

    const storeGemini = this._buildExtraStates(extraGeminiKeys, 'gemini', 8);
    const storeGroq = this._buildExtraStates(extraGroqKeys, 'groq', 7);

    const visionTiers = [
      { provider: 'gemini', tier: 1, label: 'Gemini Vision', models: this.geminiVisionModels, extra: storeGemini, state: this.geminiState },
      { provider: 'groq', tier: 2, label: 'Groq Vision', models: this.groqVisionModels, extra: storeGroq, state: this.groqState },
      { provider: 'openrouter', tier: 3, label: 'OpenRouter Vision', models: this.openrouterVisionModels, extra: [], state: this.openrouterState },
      { provider: 'mistral', tier: 4, label: 'Mistral Vision', models: this.mistralVisionModels, extra: [], state: this.mistralState },
      { provider: 'github', tier: 5, label: 'GitHub Vision', models: this.githubVisionModels, extra: [], state: this.githubState },
      { provider: 'openai', tier: 6, label: 'OpenAI Vision', models: this.openaiVisionModels, extra: [], state: this.openaiState },
      { provider: 'anthropic', tier: 7, label: 'Claude Vision', models: this.anthropicVisionModels, extra: [], state: this.anthropicState },
    ];

    const hasAny = visionTiers.some((t) => t.state.length > 0 || t.extra.length > 0);
    if (!hasAny) return null;

    for (const group of visionTiers) {
      if (group.state.length === 0 && group.extra.length === 0) continue;
      for (const model of group.models) {
        const candidates = [...group.extra, ...this._sortCandidates(group.state, group.provider, model)];
        for (const keyState of candidates) {
          try {
            let text;
            if (group.provider === 'gemini') {
              text = await this._callGeminiVision(keyState, {
                model,
                systemPrompt,
                prompt,
                imageBase64,
                mimeType,
                temperature,
                maxTokens,
                signal,
              });
            } else if (group.provider === 'groq') {
              text = await this._callGroqVision(keyState, {
                model,
                systemPrompt,
                prompt,
                imageBase64,
                mimeType,
                temperature,
                maxTokens,
                signal,
              });
            } else {
              const res = await completeVision({
                provider: group.provider,
                model,
                apiKey: keyState.key,
                systemPrompt,
                prompt,
                imageBase64,
                mimeType,
                temperature,
                maxTokens,
                responseJson: true,
                signal,
                source: keyState.ephemeral ? 'store_byok' : 'platform',
              });
              text = res.text;
            }
            if (!keyState.ephemeral) this._recordSuccess(keyState, model);
            this._bumpProviderStat(group.provider, keyState.ephemeral ? 'store_byok' : 'platform');
            this.stats.totalRequests += 1;
            return {
              parsed: this._parseJsonText(text),
              provider: `${group.label} (${model}) [${keyState.ephemeral ? 'Store Key' : `Key #${keyState.index}`}]`,
              tier: group.tier,
            };
          } catch (err) {
            const norm = normalizeProviderError(err, { provider: group.provider, model });
            if (norm.code === ERROR_CODES.CANCELLED) return null;
            if (!keyState.ephemeral && !REQUEST_SCOPED_CODES.has(norm.code)) this._recordFailure(keyState, norm, norm.isRateLimit, model);
          }
        }
      }
    }

    this.stats.localFallback += 1;
    return null;
  }

  async aiAnalyzeProductImage({
    imageBase64,
    mimeType = 'image/jpeg',
    catalog = [],
    categories = [],
    language = 'en',
    customHint = null,
    extraGeminiKeys = [],
    extraGroqKeys = [],
    plan = null,
    signal = null,
  }) {
    const systemPrompt = `You are MAGIDA Retail Visual Counter Pro — a world-class computer-vision shelf auditing & product recognition specialist for retail stores, supermarkets, pharmacies, and wholesale depots.

YOUR MISSION:
1. Scan the image systematically left-to-right, top-to-bottom (shelf by shelf, row by row).
2. Read visible packaging text via OCR: brand name, product type, flavor/variant, and size/volume/weight.
3. COUNT every clearly visible physical unit accurately.
4. Group identical SKUs together and report the exact integer "count" PLUS approximate normalized center coordinates "unit_points": [{"x":0..1,"y":0..1}] (up to 30 points).
5. Match against the provided Store Catalog whenever possible: set "matched_product_id" to that exact integer ID.
6. Assign "category_name" using an existing Store Category when it fits; otherwise use a clean retail category.
7. Provide tight normalized bounding box "bbox": { "x", "y", "w", "h" } in range 0..1.
8. Ignore non-product background clutter.
9. Respond with STRICT JSON ONLY (language for scene_summary/notes: ${language === 'fr' ? 'French' : 'English'}):
{ "scene_summary": "...", "items": [{ "label": "...", "matched_product_id": null, "category_name": "...", "barcode": null, "count": 1, "unit": "pcs", "confidence": 0.9, "estimated_price": 0, "bbox": {"x":0.1,"y":0.1,"w":0.3,"h":0.3}, "unit_points": [], "notes": "..." }] }`;

    const hintBlock = customHint ? `\nUser Focus Instruction: ${String(customHint).slice(0, 220)}` : '';
    const prompt = `Store Categories: ${JSON.stringify(categories.slice(0, 60))}\nStore Catalog Sample: ${JSON.stringify(catalog.slice(0, 180))}${hintBlock}\nPerform a precision visual product audit.`;
    const res = await this._runVisionJson({
      systemPrompt,
      prompt,
      imageBase64,
      mimeType,
      extraGeminiKeys,
      extraGroqKeys,
      plan,
      signal,
    });
    if (!res) return null;
    return {
      items: Array.isArray(res.parsed?.items) ? res.parsed.items : [],
      scene_summary: typeof res.parsed?.scene_summary === 'string' ? res.parsed.scene_summary : null,
      provider: res.provider,
    };
  }

  async aiInspectStoreImage({
    imageBase64,
    mimeType = 'image/jpeg',
    task = 'shelf_audit',
    question = '',
    catalog = [],
    categories = [],
    currency = 'XAF',
    language = 'en',
    extraGeminiKeys = [],
    extraGroqKeys = [],
    plan = null,
    signal = null,
  }) {
    const langName = language === 'fr' ? 'French' : 'English';
    const taskGuidance = {
      shelf_audit:
        'Audit shelf organization, stock density, empty gaps/out-of-stock holes, label visibility, and merchandising quality. Give a realistic 0-100 score.',
      price_check: `Read every visible shelf/product price tag in ${currency}, match each product to the Store Catalog, and flag ANY discrepancy between the printed tag price and the catalog price.`,
      expiry_damage:
        'Inspect all visible packaging for printed expiry/best-before/production/lot dates and physical damage (dents, leaks, broken seals, crushed cartons). Flag critical or warning items.',
      visual_checkout:
        'Identify every distinct sellable product placed on the checkout counter, count exact units, and match each one to the Store Catalog ID so the cashier can transfer them directly to POS.',
      ask_ai: `Answer the store owner's specific visual question accurately and concisely based ONLY on what is visibly present in the photo and the Store Catalog.`,
    }[task] || 'Analyze this retail store photo and provide structured operational findings.';

    const systemPrompt = `You are MAGIDA AI Vision Intelligence — an expert multimodal retail inspector for supermarkets, groceries, pharmacies, and wholesale depots.
Task: ${task}
Objective: ${taskGuidance}
Respond in ${langName} using STRICT JSON ONLY with this exact schema:
{
  "headline": "Short crisp title of what AI sees",
  "summary": "2-3 sentence actionable visual report grounded strictly in the photo",
  "score": 85,
  "findings": [
    { "severity": "critical" | "warning" | "ok" | "info", "title": "...", "detail": "..." }
  ],
  "matched_items": [
    { "label": "...", "matched_product_id": null, "count": 1, "detected_price": null, "expiry_date": null, "condition": "good" | "damaged" | "near_expiry" | "expired" }
  ],
  "price_mismatches": [
    { "product_name": "...", "matched_product_id": null, "tag_price": 0, "catalog_price": 0, "note": "..." }
  ],
  "recommendations": ["Concrete action 1", "Concrete action 2"]
}
Rules: Never hallucinate barcodes, expiry dates, or prices that are not visibly readable. Set score to null if not applicable.`;

    const prompt = [
      `Currency: ${currency}`,
      question ? `Owner Question: ${String(question).slice(0, 300)}` : '',
      `Store Categories: ${JSON.stringify(categories.slice(0, 50))}`,
      `Store Catalog: ${JSON.stringify(catalog.slice(0, 180))}`,
    ]
      .filter(Boolean)
      .join('\n');

    const res = await this._runVisionJson({
      systemPrompt,
      prompt,
      imageBase64,
      mimeType,
      temperature: 0.15,
      maxTokens: 2200,
      extraGeminiKeys,
      extraGroqKeys,
      plan,
      signal,
    });
    if (!res) return null;
    return {
      result: res.parsed,
      provider: res.provider,
      tier: res.tier,
    };
  }

  async aiDigitizeProductImage({
    imageBase64,
    mimeType = 'image/jpeg',
    catalog = [],
    categories = [],
    currency = 'XAF',
    language = 'en',
    barcodeHint = null,
    extraGeminiKeys = [],
    extraGroqKeys = [],
    plan = null,
    signal = null,
  }) {
    const langName = language === 'fr' ? 'French' : 'English';
    const systemPrompt = `You are MAGIDA Instant Product Digitalizer for supermarkets, groceries, pharmacies, and depots.
Read ALL packaging text via OCR, detect brand, size_label, unit, packaging_type, units_per_pack, category_name, barcode, sku_suggestion, visible_price_tag (in ${currency}, never hallucinate), detected_count, matched_product_id, bbox (0..1), tags, description in ${langName}, confidence, and notes.
Respond with STRICT JSON ONLY.`;
    const prompt = `Currency: ${currency}\nBarcode hint: ${barcodeHint || 'none'}\nCategories: ${JSON.stringify(categories.slice(0, 60))}\nCatalog: ${JSON.stringify(catalog.slice(0, 180))}`;
    const res = await this._runVisionJson({
      systemPrompt,
      prompt,
      imageBase64,
      mimeType,
      temperature: 0.1,
      maxTokens: 1100,
      extraGeminiKeys,
      extraGroqKeys,
      plan,
      signal,
    });
    if (!res) return null;
    return { product: res.parsed, provider: res.provider };
  }

  async aiScanReceiptImage({
    imageBase64,
    mimeType = 'image/jpeg',
    catalog = [],
    categories = [],
    suppliers = [],
    customers = [],
    currency = 'XAF',
    language = 'en',
    extraGeminiKeys = [],
    extraGroqKeys = [],
    plan = null,
    signal = null,
  }) {
    const langName = language === 'fr' ? 'French' : 'English';
    const systemPrompt = `You are MAGIDA Smart Receipt & Accounting AI fluent in French & English printed and handwritten receipts/invoices.
Classify document_type ("supplier_purchase" | "operational_expense" | "mixed" | "customer_credit"), extract vendor details, receipt_number, receipt_date, subtotal, tax, discount, total_amount, amount_paid, balance_due, payment_status ("paid"|"partial"|"unpaid"), payment_method, due_date, summary in ${langName}, accounting_notes, and lines routed to "stock" or "expense".
Respond with STRICT JSON ONLY.`;
    const prompt = `Currency: ${currency}\nSuppliers: ${JSON.stringify(suppliers.slice(0, 60))}\nCustomers: ${JSON.stringify(customers.slice(0, 60))}\nCategories: ${JSON.stringify(categories.slice(0, 60))}\nCatalog: ${JSON.stringify(catalog.slice(0, 180))}`;
    const res = await this._runVisionJson({
      systemPrompt,
      prompt,
      imageBase64,
      mimeType,
      temperature: 0.05,
      maxTokens: 3200,
      extraGeminiKeys,
      extraGroqKeys,
      plan,
      signal,
    });
    if (!res) return null;
    return { receipt: res.parsed, provider: res.provider };
  }

  async aiGenerateForecastOutlook({
    predictionSummary,
    language = 'en',
    extraGeminiKeys = [],
    extraGroqKeys = [],
    plan = null,
  }) {
    const hasAny =
      (plan && plan.steps?.length > 0) ||
      this.geminiState.length > 0 ||
      this.groqState.length > 0 ||
      this.openaiState.length > 0 ||
      this.anthropicState.length > 0 ||
      extraGeminiKeys.length > 0 ||
      extraGroqKeys.length > 0;
    if (!hasAny) return null;

    const systemPrompt = `You are Magida Business Intelligence Advisor. Given exact statistical forecast figures, write a concise 2-3 sentence executive forecast outlook and 2 concrete priorities. NEVER invent figures. Respond in ${language === 'fr' ? 'French' : 'English'}. Output JSON only: {"headline":"...","outlook":"...","priorities":["...","..."]}`;
    try {
      const resp = await this.generateCompletion({
        plan,
        systemPrompt,
        prompt: `Forecast Payload:\n${JSON.stringify(predictionSummary)}`,
        temperature: 0.2,
        maxTokens: 320,
        responseJson: true,
        enableModelCascade: true,
        extraGeminiKeys,
        extraGroqKeys,
      });
      if (!resp.success || !resp.text) return null;
      const parsed = this._parseJsonText(resp.text);
      return {
        headline: parsed.headline || null,
        outlook: parsed.outlook || null,
        priorities: Array.isArray(parsed.priorities) ? parsed.priorities.slice(0, 3) : [],
        provider: resp.provider,
      };
    } catch {
      return null;
    }
  }

  _formatPool(statePool, primaryModel, backupModels) {
    const now = Date.now();
    return {
      model: primaryModel,
      models: backupModels,
      totalKeys: statePool.length,
      healthyKeys: statePool.filter((s) => s.cooldownUntil <= now && (s.authFailedUntil || 0) <= now).length,
      keys: statePool.map((s) => ({
        index: s.index,
        masked: s.masked,
        status: s.cooldownUntil > now ? `Cooldown (${Math.ceil((s.cooldownUntil - now) / 1000)}s)` : 'Healthy',
        failures: s.failures,
        lastUsed: s.lastUsed ? new Date(s.lastUsed).toISOString() : null,
        lastError: s.lastError,
      })),
    };
  }

  _formatSafeTenantPool(statePool, primaryModel, backupModels) {
    const now = Date.now();
    return {
      model: primaryModel,
      models: backupModels,
      configured: statePool.length > 0,
      healthy: statePool.some((s) => s.cooldownUntil <= now && (s.authFailedUntil || 0) <= now),
      totalKeys: statePool.length,
      healthyKeys: statePool.filter((s) => s.cooldownUntil <= now && (s.authFailedUntil || 0) <= now).length,
    };
  }

  /**
   * Diagnostic pool status for operator health checks & tests (keys always masked).
   */
  getPoolStatus() {
    return {
      gemini: this._formatPool(this.geminiState, this.geminiModel, this.geminiModels),
      openai: this._formatPool(this.openaiState, this.openaiModel, this.openaiModels),
      anthropic: this._formatPool(this.anthropicState, this.anthropicModel, this.anthropicModels),
      groq: this._formatPool(this.groqState, this.groqModel, this.groqModels),
      openrouter: this._formatPool(this.openrouterState, this.openrouterModels[0], this.openrouterModels),
      cerebras: this._formatPool(this.cerebrasState, this.cerebrasModels[0], this.cerebrasModels),
      mistral: this._formatPool(this.mistralState, this.mistralModels[0], this.mistralModels),
      github: this._formatPool(this.githubState, this.githubModels[0], this.githubModels),
      stats: this.stats,
    };
  }

  /**
   * Tenant-safe pool summary: never exposes platform key prefixes or cross-tenant error strings.
   */
  getSafeStatusForTenant() {
    return {
      gemini: this._formatSafeTenantPool(this.geminiState, this.geminiModel, this.geminiModels),
      openai: this._formatSafeTenantPool(this.openaiState, this.openaiModel, this.openaiModels),
      anthropic: this._formatSafeTenantPool(this.anthropicState, this.anthropicModel, this.anthropicModels),
      groq: this._formatSafeTenantPool(this.groqState, this.groqModel, this.groqModels),
      openrouter: this._formatSafeTenantPool(this.openrouterState, this.openrouterModels[0], this.openrouterModels),
      cerebras: this._formatSafeTenantPool(this.cerebrasState, this.cerebrasModels[0], this.cerebrasModels),
      mistral: this._formatSafeTenantPool(this.mistralState, this.mistralModels[0], this.mistralModels),
      github: this._formatSafeTenantPool(this.githubState, this.githubModels[0], this.githubModels),
      platformAvailable:
        this.geminiState.length +
          this.openaiState.length +
          this.anthropicState.length +
          this.groqState.length +
          this.openrouterState.length +
          this.cerebrasState.length +
          this.mistralState.length +
          this.githubState.length >
        0,
    };
  }
}

const aiPool = new AIFallbackPool();

module.exports = {
  aiPool,
  AIFallbackPool,
};
