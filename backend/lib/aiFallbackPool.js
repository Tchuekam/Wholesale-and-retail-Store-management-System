/**
 * MAGIDA AI — Multi-Provider, Multi-Model Auto-Fallback Pool
 *
 * Resilient free-tier-proof cascade across providers, API keys, and models:
 *   Tier 1: Google Gemini keys × model cascade (primary model across all keys,
 *           then backup free-tier Gemini models across all keys)
 *   Tier 2: Groq Cloud keys × model cascade (Llama 3.3 70B, Llama 4 Scout,
 *           Llama 3.1 8B, Qwen3 32B)
 *   Tier 3: Optional OpenRouter free-tier keys (OPENROUTER_API_KEYS)
 *   Tier 4: Optional Cerebras free-tier keys (CEREBRAS_API_KEYS)
 *   Tier 5: Local Offline Rule / Agent Engine (zero-crash deterministic fallback)
 *
 * Key guarantees:
 *   - ZERO hardcoded API keys compiled into source.
 *   - Keys are always passed via HTTP headers, never URL query parameters.
 *   - Cooldowns are tracked per (provider, key, model) so a 429 on one model
 *     never takes down other free-tier models on the same key.
 *   - Honors HTTP Retry-After headers and applies longer cooldowns for 401/403
 *     invalid keys or 404 unavailable models.
 *   - Load-balances healthy keys by least-recently-used to maximize free quotas.
 */

const DEFAULT_GEMINI_KEYS = [];
const DEFAULT_GROQ_KEYS = [];
const DEFAULT_OPENROUTER_KEYS = [];
const DEFAULT_CEREBRAS_KEYS = [];
const DEFAULT_MISTRAL_KEYS = [];
const DEFAULT_GITHUB_KEYS = [];

const DEFAULT_GEMINI_BACKUP_MODELS = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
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

const DEFAULT_CEREBRAS_MODELS = [
  'llama-3.3-70b',
  'llama3.1-8b',
];

const DEFAULT_MISTRAL_MODELS = [
  'mistral-small-latest',
  'open-mistral-nemo',
];

const DEFAULT_GITHUB_MODELS = [
  'gpt-4o-mini',
  'Meta-Llama-3.1-70B-Instruct',
];

const DEFAULT_GEMINI_VISION_MODELS = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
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

const DEFAULT_MISTRAL_VISION_MODELS = [
  'pixtral-12b-2409',
  'mistral-small-latest',
];

const DEFAULT_GITHUB_VISION_MODELS = [
  'gpt-4o-mini',
  'Llama-3.2-11B-Vision-Instruct',
];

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

function parseRetryAfterMs(headers) {
  if (!headers || typeof headers.get !== 'function') return null;
  const raw = headers.get('retry-after');
  if (!raw) return null;
  const sec = Number(raw);
  if (Number.isFinite(sec) && sec > 0) {
    return Math.min(30 * 60 * 1000, Math.max(15_000, Math.round(sec * 1000)));
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs) && dateMs > Date.now()) {
    return Math.min(30 * 60 * 1000, Math.max(15_000, dateMs - Date.now()));
  }
  return null;
}

function makeKeyState(key, provider, index, prefixLen = 8, ephemeral = false) {
  return {
    key,
    provider,
    index,
    masked: maskKey(key, prefixLen),
    ephemeral,
    failures: 0,
    cooldownUntil: 0,
    lastUsed: 0,
    lastError: null,
  };
}

class AIFallbackPool {
  constructor() {
    this.geminiKeys = parseList(process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY, DEFAULT_GEMINI_KEYS);
    this.groqKeys = parseList(process.env.GROQ_API_KEYS || process.env.GROQ_API_KEY, DEFAULT_GROQ_KEYS);
    this.openrouterKeys = parseList(
      process.env.OPENROUTER_API_KEYS || process.env.OPENROUTER_API_KEY,
      DEFAULT_OPENROUTER_KEYS
    );
    this.cerebrasKeys = parseList(
      process.env.CEREBRAS_API_KEYS || process.env.CEREBRAS_API_KEY,
      DEFAULT_CEREBRAS_KEYS
    );
    this.mistralKeys = parseList(
      process.env.MISTRAL_API_KEYS || process.env.MISTRAL_API_KEY,
      DEFAULT_MISTRAL_KEYS
    );
    this.githubKeys = parseList(
      process.env.GITHUB_MODELS_TOKENS || process.env.GITHUB_MODELS_TOKEN,
      DEFAULT_GITHUB_KEYS
    );

    this.geminiModel = process.env.GEMINI_MODEL || 'gemini-4-hydrogen';
    this.geminiVisionModel = process.env.GEMINI_VISION_MODEL || 'gemini-2.5-flash';
    this.geminiModels = uniqueStrings([
      this.geminiModel,
      ...parseList(process.env.GEMINI_BACKUP_MODELS, DEFAULT_GEMINI_BACKUP_MODELS),
    ]);
    this.geminiVisionModels = uniqueStrings([
      this.geminiVisionModel,
      ...parseList(process.env.GEMINI_VISION_BACKUP_MODELS, DEFAULT_GEMINI_VISION_MODELS),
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

    this.openrouterModels = uniqueStrings(
      parseList(process.env.OPENROUTER_MODELS, DEFAULT_OPENROUTER_MODELS)
    );
    this.openrouterVisionModels = uniqueStrings(
      parseList(process.env.OPENROUTER_VISION_MODELS, DEFAULT_OPENROUTER_VISION_MODELS)
    );
    this.cerebrasModels = uniqueStrings(
      parseList(process.env.CEREBRAS_MODELS, DEFAULT_CEREBRAS_MODELS)
    );
    this.mistralModels = uniqueStrings(
      parseList(process.env.MISTRAL_MODELS, DEFAULT_MISTRAL_MODELS)
    );
    this.mistralVisionModels = uniqueStrings(
      parseList(process.env.MISTRAL_VISION_MODELS, DEFAULT_MISTRAL_VISION_MODELS)
    );
    this.githubModels = uniqueStrings(
      parseList(process.env.GITHUB_MODELS, DEFAULT_GITHUB_MODELS)
    );
    this.githubVisionModels = uniqueStrings(
      parseList(process.env.GITHUB_VISION_MODELS, DEFAULT_GITHUB_VISION_MODELS)
    );

    this.geminiState = this.geminiKeys.map((key, i) => makeKeyState(key, 'gemini', i + 1, 8, false));
    this.groqState = this.groqKeys.map((key, i) => makeKeyState(key, 'groq', i + 1, 7, false));
    this.openrouterState = this.openrouterKeys.map((key, i) => makeKeyState(key, 'openrouter', i + 1, 9, false));
    this.cerebrasState = this.cerebrasKeys.map((key, i) => makeKeyState(key, 'cerebras', i + 1, 8, false));
    this.mistralState = this.mistralKeys.map((key, i) => makeKeyState(key, 'mistral', i + 1, 8, false));
    this.githubState = this.githubKeys.map((key, i) => makeKeyState(key, 'github', i + 1, 8, false));

    // Per-(provider, masked, model) cooldown map so hitting 429 on one model
    // allows the same key to immediately serve backup free-tier models.
    this.modelCooldowns = new Map();

    this.stats = {
      totalRequests: 0,
      geminiSuccess: 0,
      groqSuccess: 0,
      openrouterSuccess: 0,
      cerebrasSuccess: 0,
      mistralSuccess: 0,
      githubSuccess: 0,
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
      /(flash-lite|2\.0-flash|(?:^|[-_./])lite(?:$|[-_./])|(?:^|[-_./])8b(?:$|[-_./])|nemo|(?:^|[-_./])mini(?:$|[-_./])|scout|gemma)/i.test(
        String(m || '')
      );
    const isReasoningModel = (m) =>
      /(hydrogen|2\.5-flash(?!-lite)|(?:^|[-_./])70b(?:$|[-_./])|(?:^|[-_./])32b(?:$|[-_./])|mistral-small|(?:^|[-_./])pro(?:$|[-_./])|sonnet|opus)/i.test(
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
    this.geminiKeys = fresh.geminiKeys;
    this.groqKeys = fresh.groqKeys;
    this.openrouterKeys = fresh.openrouterKeys;
    this.cerebrasKeys = fresh.cerebrasKeys;
    this.mistralKeys = fresh.mistralKeys;
    this.githubKeys = fresh.githubKeys;
    this.geminiModel = fresh.geminiModel;
    this.geminiVisionModel = fresh.geminiVisionModel;
    this.geminiModels = fresh.geminiModels;
    this.geminiVisionModels = fresh.geminiVisionModels;
    this.groqModel = fresh.groqModel;
    this.groqVisionModel = fresh.groqVisionModel;
    this.groqModels = fresh.groqModels;
    this.groqVisionModels = fresh.groqVisionModels;
    this.openrouterModels = fresh.openrouterModels;
    this.openrouterVisionModels = fresh.openrouterVisionModels;
    this.cerebrasModels = fresh.cerebrasModels;
    this.mistralModels = fresh.mistralModels;
    this.mistralVisionModels = fresh.mistralVisionModels;
    this.githubModels = fresh.githubModels;
    this.githubVisionModels = fresh.githubVisionModels;
    this.geminiState = fresh.geminiState;
    this.groqState = fresh.groqState;
    this.openrouterState = fresh.openrouterState;
    this.cerebrasState = fresh.cerebrasState;
    this.mistralState = fresh.mistralState;
    this.githubState = fresh.githubState;
    this.modelCooldowns.clear();
  }

  _recordTelemetry({ usage = null, latencyMs = 0, routingTier = 'balanced', promptChars = 0, outputChars = 0 }) {
    const promptTokens = Number(usage?.promptTokens) || Math.max(1, Math.ceil(promptChars / 4));
    const completionTokens = Number(usage?.completionTokens) || Math.max(1, Math.ceil(outputChars / 4));
    const totalTokens = Number(usage?.totalTokens) || (promptTokens + completionTokens);
    this.stats.promptTokens += promptTokens;
    this.stats.completionTokens += completionTokens;
    this.stats.totalTokens += totalTokens;
    this.stats.totalLatencyMs += Math.max(0, Number(latencyMs) || 0);
    const completed = Math.max(
      1,
      this.stats.geminiSuccess +
        this.stats.groqSuccess +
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

  recordDeterministicTurn({ cacheHits = 0 } = {}) {
    this.stats.deterministicZeroToken += 1;
    if (cacheHits > 0) this.stats.toolCacheHits += cacheHits;
  }

  recordToolCacheHits(count = 1) {
    if (count > 0) this.stats.toolCacheHits += count;
  }

  _modelSlotKey(provider, keyState, model) {
    return `${provider}:${keyState.index}:${keyState.masked}:${model}`;
  }

  _getModelCooldown(provider, keyState, model) {
    return this.modelCooldowns.get(this._modelSlotKey(provider, keyState, model)) || 0;
  }

  _isSlotAvailable(provider, keyState, model) {
    const now = Date.now();
    return Math.max(keyState.cooldownUntil, this._getModelCooldown(provider, keyState, model)) <= now;
  }

  _sortCandidates(statePool, provider, model) {
    const now = Date.now();
    const healthy = [];
    const cooling = [];
    for (const s of statePool) {
      const until = Math.max(s.cooldownUntil, this._getModelCooldown(provider, s, model));
      if (until <= now) healthy.push(s);
      else cooling.push({ state: s, until });
    }
    // Load-balance healthy keys (LRU) so free-tier RPM spreads evenly
    healthy.sort((a, b) => a.lastUsed - b.lastUsed);
    cooling.sort((a, b) => a.until - b.until);
    return [...healthy, ...cooling.map((c) => c.state)];
  }

  _recordSuccess(keyState, model = null) {
    keyState.failures = 0;
    keyState.cooldownUntil = 0;
    keyState.lastUsed = Date.now();
    keyState.lastError = null;
    if (model) {
      this.modelCooldowns.delete(this._modelSlotKey(keyState.provider, keyState, model));
    }
  }

  _recordFailure(keyState, err, isRateLimit = false, model = null) {
    const now = Date.now();
    const status = Number(err?.status || 0);
    const msg = String(err?.message || err || 'Unknown error');
    const dailyExhausted = /per day|daily|RPD|quota exceeded for metric/i.test(msg);

    keyState.failures += 1;
    keyState.lastUsed = now;
    keyState.lastError = msg;

    let cooldownMs = err?.retryAfterMs || (isRateLimit ? 60_000 : 15_000);
    if (dailyExhausted) cooldownMs = Math.max(cooldownMs, 30 * 60 * 1000);
    if (status === 401 || status === 403) cooldownMs = 15 * 60 * 1000;

    if (model && (status === 404 || isRateLimit || status === 400)) {
      const modelCd = status === 404 ? 60 * 60 * 1000 : cooldownMs;
      this.modelCooldowns.set(this._modelSlotKey(keyState.provider, keyState, model), now + modelCd);
      // Only cool down the entire key for auth failures or persistent failures
      if (status === 401 || status === 403 || (!model && isRateLimit)) {
        keyState.cooldownUntil = now + cooldownMs;
      } else if (model && isRateLimit) {
        keyState.cooldownUntil = now + Math.min(cooldownMs, 60_000);
      }
      this.stats.modelFallbacks += 1;
    } else {
      keyState.cooldownUntil = now + cooldownMs;
    }

    this.stats.keyRotations += 1;
    console.warn(
      `[ai-fallback] ${keyState.provider.toUpperCase()} Key #${keyState.index} (${keyState.masked})` +
        `${model ? ` [${model}]` : ''} failed: ${msg}. Cooling down for ${Math.round(cooldownMs / 1000)}s`
    );
  }

  _buildExtraStates(keys, provider, prefixLen = 8) {
    return (Array.isArray(keys) ? keys : [])
      .map((k) => String(k || '').trim())
      .filter(Boolean)
      .map((key, i) => makeKeyState(key, provider, `Store-${i + 1}`, prefixLen, true));
  }

  /**
   * Execute single request against Gemini API with a specific key and model.
   */
  async _callGemini(
    keyState,
    { prompt, systemPrompt, temperature = 0.2, maxTokens = 800, responseJson = false, model = null, googleSearch = false }
  ) {
    const activeModel = model || this.geminiModel;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${activeModel}:generateContent`;
    const contents = [];
    if (systemPrompt) {
      contents.push({ role: 'user', parts: [{ text: `SYSTEM INSTRUCTIONS:\n${systemPrompt}` }] });
      contents.push({ role: 'model', parts: [{ text: 'Understood. I will strictly follow these instructions.' }] });
    }
    contents.push({ role: 'user', parts: [{ text: prompt }] });

    const body = {
      contents,
      generationConfig: {
        temperature,
        maxOutputTokens: maxTokens,
        ...(responseJson && !googleSearch ? { responseMimeType: 'application/json' } : {}),
      },
      ...(googleSearch ? { tools: [{ google_search: {} }] } : {}),
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': keyState.key,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(googleSearch ? 20_000 : 14_000),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const isRateLimit = res.status === 429 || data?.error?.status === 'RESOURCE_EXHAUSTED';
      const msg = data?.error?.message || `HTTP ${res.status}`;
      throw { status: res.status, message: msg, isRateLimit, retryAfterMs: parseRetryAfterMs(res.headers) };
    }

    const candidate = data?.candidates?.[0];
    const parts = candidate?.content?.parts || [];
    const text = parts
      .map((p) => (typeof p?.text === 'string' ? p.text : ''))
      .join('')
      .trim();

    if (data?.usageMetadata) {
      this._lastCallUsage = {
        promptTokens: Number(data.usageMetadata.promptTokenCount) || 0,
        completionTokens: Number(data.usageMetadata.candidatesTokenCount) || 0,
        totalTokens: Number(data.usageMetadata.totalTokenCount) || 0,
      };
    } else {
      this._lastCallUsage = null;
    }

    if (googleSearch) {
      const chunks = candidate?.groundingMetadata?.groundingChunks || [];
      const sources = chunks
        .map((c) => c?.web)
        .filter((w) => w && typeof w.uri === 'string' && /^https?:\/\//i.test(w.uri))
        .map((w) => ({ title: String(w.title || w.uri).slice(0, 140), url: w.uri }))
        .slice(0, 8);
      return { text, sources };
    }

    return text;
  }

  /**
   * Execute single request against an OpenAI-compatible chat endpoint (Groq, OpenRouter, Cerebras).
   */
  async _callOpenAICompatible(
    url,
    keyState,
    { prompt, systemPrompt, temperature = 0.2, maxTokens = 800, responseJson = false, model, extraHeaders = {} }
  ) {
    const messages = [];
    if (systemPrompt) {
      messages.push({ role: 'system', content: systemPrompt });
    }
    messages.push({ role: 'user', content: prompt });

    const body = {
      model,
      messages,
      temperature,
      max_tokens: maxTokens,
      ...(responseJson ? { response_format: { type: 'json_object' } } : {}),
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${keyState.key}`,
        ...extraHeaders,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(14_000),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const isRateLimit = res.status === 429 || data?.error?.code === 'rate_limit_exceeded';
      const msg = data?.error?.message || `HTTP ${res.status}`;
      throw { status: res.status, message: msg, isRateLimit, retryAfterMs: parseRetryAfterMs(res.headers) };
    }

    const text = data?.choices?.[0]?.message?.content || '';
    if (data?.usage) {
      this._lastCallUsage = {
        promptTokens: Number(data.usage.prompt_tokens) || 0,
        completionTokens: Number(data.usage.completion_tokens) || 0,
        totalTokens: Number(data.usage.total_tokens) || 0,
      };
    } else {
      this._lastCallUsage = null;
    }
    return text.trim();
  }

  async _callGroq(keyState, options) {
    return this._callOpenAICompatible('https://api.groq.com/openai/v1/chat/completions', keyState, {
      ...options,
      model: options.model || this.groqModel,
    });
  }

  async _callOpenRouter(keyState, options) {
    return this._callOpenAICompatible('https://openrouter.ai/api/v1/chat/completions', keyState, {
      ...options,
      model: options.model || this.openrouterModels[0],
      extraHeaders: {
        'HTTP-Referer': process.env.PUBLIC_URL || 'https://magida-production.up.railway.app',
        'X-Title': 'MAGIDA Store AI Agent',
      },
    });
  }

  async _callCerebras(keyState, options) {
    return this._callOpenAICompatible('https://api.cerebras.ai/v1/chat/completions', keyState, {
      ...options,
      model: options.model || this.cerebrasModels[0],
    });
  }

  async _callMistral(keyState, options) {
    return this._callOpenAICompatible('https://api.mistral.ai/v1/chat/completions', keyState, {
      ...options,
      model: options.model || this.mistralModels[0],
    });
  }

  async _callGitHubModels(keyState, options) {
    return this._callOpenAICompatible('https://models.inference.ai.azure.com/chat/completions', keyState, {
      ...options,
      model: options.model || this.githubModels[0],
    });
  }

  /**
   * Generate completion with multi-provider, multi-key, multi-model auto-failover.
   *
   * Primary model is tried across ALL keys before cascading to backup models so
   * key rotation maximizes primary quality and satisfies rotation tests.
   *
   * Pass `enableModelCascade: true` (used by the AI Agent) to automatically
   * fall back across backup free-tier models when primary models hit quotas.
   */
  async generateCompletion(options) {
    this.stats.totalRequests += 1;
    const errors = [];
    const enableModelCascade = Boolean(options?.enableModelCascade);
    const routingTier = options?.routingTier === 'fast' || options?.routingTier === 'reasoning' ? options.routingTier : 'balanced';
    const promptChars = String(options?.systemPrompt || '').length + String(options?.prompt || '').length;

    const storeGemini = this._buildExtraStates(options?.extraGeminiKeys, 'gemini', 8);
    const storeGroq = this._buildExtraStates(options?.extraGroqKeys, 'groq', 7);
    const geminiModelsToTry = enableModelCascade
      ? this._rankModelsForTier(this.geminiModels, routingTier)
      : [this.geminiModel];
    const groqModelsToTry = enableModelCascade
      ? this._rankModelsForTier(this.groqModels, routingTier)
      : [this.groqModel];
    const openrouterModelsToTry = this._rankModelsForTier(this.openrouterModels, routingTier);
    const cerebrasModelsToTry = this._rankModelsForTier(this.cerebrasModels, routingTier);
    const mistralModelsToTry = this._rankModelsForTier(this.mistralModels, routingTier);
    const githubModelsToTry = this._rankModelsForTier(this.githubModels, routingTier);

    // --- Tier 1: Google Gemini Pool (keys × models) ---
    for (const model of geminiModelsToTry) {
      const candidates = [
        ...storeGemini,
        ...this._sortCandidates(this.geminiState, 'gemini', model),
      ];
      if (candidates.length === 0) break;
      for (const keyState of candidates) {
        try {
          const startedAt = Date.now();
          this._lastCallUsage = null;
          const result = await this._callGemini(keyState, { ...options, model });
          const latencyMs = Date.now() - startedAt;
          if (!keyState.ephemeral) this._recordSuccess(keyState, model);
          this.stats.geminiSuccess += 1;
          const usage = this._recordTelemetry({
            usage: this._lastCallUsage,
            latencyMs,
            routingTier,
            promptChars,
            outputChars: String(result || '').length,
          });
          return {
            success: true,
            text: result,
            provider: `Gemini (${model}) [${keyState.ephemeral ? 'Store Key' : `Key #${keyState.index}`}]`,
            model,
            routingTier,
            usage,
            latencyMs,
            tier: 1,
          };
        } catch (err) {
          if (!keyState.ephemeral) this._recordFailure(keyState, err, err.isRateLimit, model);
          errors.push(`Gemini #${keyState.index} [${model}]: ${err.message || err}`);
        }
      }
    }

    if (this.geminiState.length > 0 || storeGemini.length > 0) {
      console.warn('[ai-fallback] All Gemini keys/models failed/exhausted. Cascading to Tier 2: Groq Cloud...');
    }

    // --- Tier 2: Groq Cloud Pool (keys × models) ---
    for (const model of groqModelsToTry) {
      const candidates = [
        ...storeGroq,
        ...this._sortCandidates(this.groqState, 'groq', model),
      ];
      if (candidates.length === 0) break;
      for (const keyState of candidates) {
        try {
          const startedAt = Date.now();
          this._lastCallUsage = null;
          const result = await this._callGroq(keyState, { ...options, model });
          const latencyMs = Date.now() - startedAt;
          if (!keyState.ephemeral) this._recordSuccess(keyState, model);
          this.stats.groqSuccess += 1;
          const usage = this._recordTelemetry({
            usage: this._lastCallUsage,
            latencyMs,
            routingTier,
            promptChars,
            outputChars: String(result || '').length,
          });
          return {
            success: true,
            text: result,
            provider: `Groq (${model}) [${keyState.ephemeral ? 'Store Key' : `Key #${keyState.index}`}]`,
            model,
            routingTier,
            usage,
            latencyMs,
            tier: 2,
          };
        } catch (err) {
          if (!keyState.ephemeral) this._recordFailure(keyState, err, err.isRateLimit, model);
          errors.push(`Groq #${keyState.index} [${model}]: ${err.message || err}`);
        }
      }
    }

    // --- Tier 3: OpenRouter Free Models (optional) ---
    if (this.openrouterState.length > 0) {
      for (const model of openrouterModelsToTry) {
        for (const keyState of this._sortCandidates(this.openrouterState, 'openrouter', model)) {
          try {
            const startedAt = Date.now();
            this._lastCallUsage = null;
            const result = await this._callOpenRouter(keyState, { ...options, model });
            const latencyMs = Date.now() - startedAt;
            this._recordSuccess(keyState, model);
            this.stats.openrouterSuccess += 1;
            const usage = this._recordTelemetry({
              usage: this._lastCallUsage,
              latencyMs,
              routingTier,
              promptChars,
              outputChars: String(result || '').length,
            });
            return {
              success: true,
              text: result,
              provider: `OpenRouter (${model}) [Key #${keyState.index}]`,
              model,
              routingTier,
              usage,
              latencyMs,
              tier: 3,
            };
          } catch (err) {
            this._recordFailure(keyState, err, err.isRateLimit, model);
            errors.push(`OpenRouter #${keyState.index} [${model}]: ${err.message || err}`);
          }
        }
      }
    }

    // --- Tier 4: Cerebras Free Models (optional) ---
    if (this.cerebrasState.length > 0) {
      for (const model of cerebrasModelsToTry) {
        for (const keyState of this._sortCandidates(this.cerebrasState, 'cerebras', model)) {
          try {
            const startedAt = Date.now();
            this._lastCallUsage = null;
            const result = await this._callCerebras(keyState, { ...options, model });
            const latencyMs = Date.now() - startedAt;
            this._recordSuccess(keyState, model);
            this.stats.cerebrasSuccess += 1;
            const usage = this._recordTelemetry({
              usage: this._lastCallUsage,
              latencyMs,
              routingTier,
              promptChars,
              outputChars: String(result || '').length,
            });
            return {
              success: true,
              text: result,
              provider: `Cerebras (${model}) [Key #${keyState.index}]`,
              model,
              routingTier,
              usage,
              latencyMs,
              tier: 4,
            };
          } catch (err) {
            this._recordFailure(keyState, err, err.isRateLimit, model);
            errors.push(`Cerebras #${keyState.index} [${model}]: ${err.message || err}`);
          }
        }
      }
    }

    // --- Tier 5: Mistral Free Tier (optional) ---
    if (this.mistralState.length > 0) {
      for (const model of mistralModelsToTry) {
        for (const keyState of this._sortCandidates(this.mistralState, 'mistral', model)) {
          try {
            const startedAt = Date.now();
            this._lastCallUsage = null;
            const result = await this._callMistral(keyState, { ...options, model });
            const latencyMs = Date.now() - startedAt;
            this._recordSuccess(keyState, model);
            this.stats.mistralSuccess += 1;
            const usage = this._recordTelemetry({
              usage: this._lastCallUsage,
              latencyMs,
              routingTier,
              promptChars,
              outputChars: String(result || '').length,
            });
            return {
              success: true,
              text: result,
              provider: `Mistral (${model}) [Key #${keyState.index}]`,
              model,
              routingTier,
              usage,
              latencyMs,
              tier: 5,
            };
          } catch (err) {
            this._recordFailure(keyState, err, err.isRateLimit, model);
            errors.push(`Mistral #${keyState.index} [${model}]: ${err.message || err}`);
          }
        }
      }
    }

    // --- Tier 6: GitHub Models Free Tier (optional) ---
    if (this.githubState.length > 0) {
      for (const model of githubModelsToTry) {
        for (const keyState of this._sortCandidates(this.githubState, 'github', model)) {
          try {
            const startedAt = Date.now();
            this._lastCallUsage = null;
            const result = await this._callGitHubModels(keyState, { ...options, model });
            const latencyMs = Date.now() - startedAt;
            this._recordSuccess(keyState, model);
            this.stats.githubSuccess += 1;
            const usage = this._recordTelemetry({
              usage: this._lastCallUsage,
              latencyMs,
              routingTier,
              promptChars,
              outputChars: String(result || '').length,
            });
            return {
              success: true,
              text: result,
              provider: `GitHub Models (${model}) [Key #${keyState.index}]`,
              model,
              routingTier,
              usage,
              latencyMs,
              tier: 6,
            };
          } catch (err) {
            this._recordFailure(keyState, err, err.isRateLimit, model);
            errors.push(`GitHub #${keyState.index} [${model}]: ${err.message || err}`);
          }
        }
      }
    }

    // --- Local Offline / Exhausted ---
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

  /**
   * Live grounded web search via Gemini Google Search tool (cascades across keys & models).
   * Returns `{ answer, sources: [{title, url}], provider }` or `null` when unavailable.
   */
  async searchWebWithGemini(query, { language = 'en', extraGeminiKeys = [] } = {}) {
    const storeGemini = this._buildExtraStates(extraGeminiKeys, 'gemini', 8);
    if (storeGemini.length === 0 && this.geminiState.length === 0) return null;

    const searchModels = uniqueStrings(['gemini-2.5-flash', 'gemini-2.0-flash', this.geminiModel]);
    const langName = language === 'fr' ? 'French' : 'English';

    for (const model of searchModels) {
      const candidates = [...storeGemini, ...this._sortCandidates(this.geminiState, 'gemini', model)];
      for (const keyState of candidates) {
        try {
          const res = await this._callGemini(keyState, {
            model,
            googleSearch: true,
            temperature: 0.2,
            maxTokens: 900,
            systemPrompt: `You are a concise retail & business research assistant. Search the web for accurate, up-to-date information and answer in ${langName}. Cite factual prices, dates, and brands carefully.`,
            prompt: String(query || '').slice(0, 400),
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
          if (!keyState.ephemeral) this._recordFailure(keyState, err, err.isRateLimit, model);
        }
      }
    }
    return null;
  }

  /**
   * AI-powered question understanding & slot classification.
   */
  async aiUnderstandQuestion(question, { extraGeminiKeys = [], extraGroqKeys = [] } = {}) {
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

  /**
   * Generates a grounded AI summary & business recommendation based on exact SQL results.
   */
  async aiGenerateSummary({ question, intent, resultData, extraGeminiKeys = [], extraGroqKeys = [] }) {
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

  /**
   * Robustly extract JSON object from model text (handles markdown code fences or preamble).
   */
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

  async _callGeminiVision(keyState, { model, prompt, systemPrompt, imageBase64, mimeType = 'image/jpeg', temperature = 0.1, maxTokens = 2048 }) {
    const targetModel = model || this.geminiVisionModel || 'gemini-2.5-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${targetModel}:generateContent`;
    const parts = [];
    if (systemPrompt) {
      parts.push({ text: `SYSTEM INSTRUCTIONS:\n${systemPrompt}\n\n${prompt}` });
    } else {
      parts.push({ text: prompt });
    }
    parts.push({ inlineData: { mimeType, data: imageBase64 } });

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': keyState.key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: { temperature, maxOutputTokens: maxTokens, responseMimeType: 'application/json' },
      }),
      signal: AbortSignal.timeout(25_000),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const isRateLimit = res.status === 429 || data?.error?.status === 'RESOURCE_EXHAUSTED';
      throw { status: res.status, message: data?.error?.message || `HTTP ${res.status}`, isRateLimit, retryAfterMs: parseRetryAfterMs(res.headers) };
    }
    return (data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
  }

  async _callOpenAICompatibleVision(url, keyState, { model, prompt, systemPrompt, imageBase64, mimeType = 'image/jpeg', temperature = 0.1, maxTokens = 2048, extraHeaders = {}, useJsonFormat = true }) {
    const messages = [];
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: prompt },
        { type: 'image_url', image_url: { url: `data:${mimeType};base64,${imageBase64}` } },
      ],
    });

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${keyState.key}`, ...extraHeaders },
      body: JSON.stringify({
        model,
        messages,
        temperature,
        max_tokens: maxTokens,
        ...(useJsonFormat ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: AbortSignal.timeout(25_000),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const isRateLimit = res.status === 429 || data?.error?.code === 'rate_limit_exceeded';
      throw { status: res.status, message: data?.error?.message || `HTTP ${res.status}`, isRateLimit, retryAfterMs: parseRetryAfterMs(res.headers) };
    }
    return (data?.choices?.[0]?.message?.content || '').trim();
  }

  async _callGroqVision(keyState, opts) {
    return this._callOpenAICompatibleVision('https://api.groq.com/openai/v1/chat/completions', keyState, {
      ...opts,
      model: opts.model || this.groqVisionModel,
    });
  }

  async testVisionKey(provider, apiKey) {
    const cleanKey = String(apiKey || '').trim();
    if (!cleanKey) return { ok: false, error: 'API key is empty' };
    try {
      if (provider === 'gemini') {
        let lastErr = 'Gemini key check failed';
        for (const model of this.geminiVisionModels) {
          const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cleanKey },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: 'Reply with OK' }] }],
              generationConfig: { maxOutputTokens: 8, temperature: 0 },
            }),
            signal: AbortSignal.timeout(10_000),
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok) return { ok: true, model };
          lastErr = data?.error?.message || `Gemini returned HTTP ${res.status}`;
          if (res.status === 401 || res.status === 403) break;
        }
        return { ok: false, error: lastErr };
      }
      if (provider === 'groq') {
        let lastErr = 'Groq key check failed';
        for (const model of this.groqVisionModels) {
          const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cleanKey}` },
            body: JSON.stringify({
              model,
              messages: [{ role: 'user', content: 'Reply OK' }],
              max_tokens: 8,
              temperature: 0,
            }),
            signal: AbortSignal.timeout(10_000),
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok) return { ok: true, model };
          lastErr = data?.error?.message || `Groq returned HTTP ${res.status}`;
          if (res.status === 401 || res.status === 403) break;
        }
        return { ok: false, error: lastErr };
      }
      return { ok: false, error: 'Unsupported provider' };
    } catch (err) {
      return { ok: false, error: err?.message || 'Network check failed' };
    }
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
  }) {
    const storeGemini = this._buildExtraStates(extraGeminiKeys, 'gemini', 8);
    const storeGroq = this._buildExtraStates(extraGroqKeys, 'groq', 7);
    const hasAny =
      storeGemini.length > 0 ||
      this.geminiState.length > 0 ||
      storeGroq.length > 0 ||
      this.groqState.length > 0 ||
      this.openrouterState.length > 0 ||
      this.mistralState.length > 0 ||
      this.githubState.length > 0;
    if (!hasAny) return null;

    // Vision Tier 1: Google Gemini Vision (models × keys)
    for (const model of this.geminiVisionModels) {
      const candidates = [...storeGemini, ...this._sortCandidates(this.geminiState, 'gemini', model)];
      if (candidates.length === 0) break;
      for (const keyState of candidates) {
        try {
          const text = await this._callGeminiVision(keyState, { model, systemPrompt, prompt, imageBase64, mimeType, temperature, maxTokens });
          if (!keyState.ephemeral) this._recordSuccess(keyState, model);
          this.stats.geminiSuccess += 1;
          this.stats.totalRequests += 1;
          return {
            parsed: this._parseJsonText(text),
            provider: `Gemini Vision (${model}) [${keyState.ephemeral ? 'Store Key' : `Key #${keyState.index}`}]`,
            tier: 1,
          };
        } catch (err) {
          if (!keyState.ephemeral) this._recordFailure(keyState, err, err.isRateLimit, model);
          else console.warn(`[ai-fallback] Store Gemini vision key [${model}] failed: ${err?.message || err}`);
        }
      }
    }

    // Vision Tier 2: Groq Llama 4 Vision (models × keys)
    for (const model of this.groqVisionModels) {
      const candidates = [...storeGroq, ...this._sortCandidates(this.groqState, 'groq', model)];
      if (candidates.length === 0) break;
      for (const keyState of candidates) {
        try {
          const text = await this._callGroqVision(keyState, { model, systemPrompt, prompt, imageBase64, mimeType, temperature, maxTokens });
          if (!keyState.ephemeral) this._recordSuccess(keyState, model);
          this.stats.groqSuccess += 1;
          this.stats.totalRequests += 1;
          return {
            parsed: this._parseJsonText(text),
            provider: `Groq Vision (${model}) [${keyState.ephemeral ? 'Store Key' : `Key #${keyState.index}`}]`,
            tier: 2,
          };
        } catch (err) {
          if (!keyState.ephemeral) this._recordFailure(keyState, err, err.isRateLimit, model);
          else console.warn(`[ai-fallback] Store Groq vision key [${model}] failed: ${err?.message || err}`);
        }
      }
    }

    // Vision Tier 3: OpenRouter Free Vision (Qwen-VL / Gemma 3 / Llama 3.2 Vision)
    if (this.openrouterState.length > 0) {
      for (const model of this.openrouterVisionModels) {
        for (const keyState of this._sortCandidates(this.openrouterState, 'openrouter', model)) {
          try {
            const text = await this._callOpenAICompatibleVision('https://openrouter.ai/api/v1/chat/completions', keyState, {
              model,
              systemPrompt,
              prompt,
              imageBase64,
              mimeType,
              temperature,
              maxTokens,
              useJsonFormat: false,
              extraHeaders: {
                'HTTP-Referer': process.env.PUBLIC_URL || 'https://magida-production.up.railway.app',
                'X-Title': 'MAGIDA AI Vision',
              },
            });
            this._recordSuccess(keyState, model);
            this.stats.openrouterSuccess += 1;
            this.stats.totalRequests += 1;
            return {
              parsed: this._parseJsonText(text),
              provider: `OpenRouter Vision (${model}) [Key #${keyState.index}]`,
              tier: 3,
            };
          } catch (err) {
            this._recordFailure(keyState, err, err.isRateLimit, model);
          }
        }
      }
    }

    // Vision Tier 4: Mistral Pixtral Vision
    if (this.mistralState.length > 0) {
      for (const model of this.mistralVisionModels) {
        for (const keyState of this._sortCandidates(this.mistralState, 'mistral', model)) {
          try {
            const text = await this._callOpenAICompatibleVision('https://api.mistral.ai/v1/chat/completions', keyState, {
              model,
              systemPrompt,
              prompt,
              imageBase64,
              mimeType,
              temperature,
              maxTokens,
              useJsonFormat: true,
            });
            this._recordSuccess(keyState, model);
            this.stats.mistralSuccess += 1;
            this.stats.totalRequests += 1;
            return {
              parsed: this._parseJsonText(text),
              provider: `Mistral Vision (${model}) [Key #${keyState.index}]`,
              tier: 4,
            };
          } catch (err) {
            this._recordFailure(keyState, err, err.isRateLimit, model);
          }
        }
      }
    }

    // Vision Tier 5: GitHub Models Vision (GPT-4o-mini / Llama 3.2 Vision)
    if (this.githubState.length > 0) {
      for (const model of this.githubVisionModels) {
        for (const keyState of this._sortCandidates(this.githubState, 'github', model)) {
          try {
            const text = await this._callOpenAICompatibleVision('https://models.inference.ai.azure.com/chat/completions', keyState, {
              model,
              systemPrompt,
              prompt,
              imageBase64,
              mimeType,
              temperature,
              maxTokens,
              useJsonFormat: true,
            });
            this._recordSuccess(keyState, model);
            this.stats.githubSuccess += 1;
            this.stats.totalRequests += 1;
            return {
              parsed: this._parseJsonText(text),
              provider: `GitHub Vision (${model}) [Key #${keyState.index}]`,
              tier: 5,
            };
          } catch (err) {
            this._recordFailure(keyState, err, err.isRateLimit, model);
          }
        }
      }
    }

    this.stats.localFallback += 1;
    return null;
  }

  async aiAnalyzeProductImage({ imageBase64, mimeType = 'image/jpeg', catalog = [], categories = [], language = 'en', customHint = null, extraGeminiKeys = [], extraGroqKeys = [] }) {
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
    const res = await this._runVisionJson({ systemPrompt, prompt, imageBase64, mimeType, extraGeminiKeys, extraGroqKeys });
    if (!res) return null;
    return {
      items: Array.isArray(res.parsed?.items) ? res.parsed.items : [],
      scene_summary: typeof res.parsed?.scene_summary === 'string' ? res.parsed.scene_summary : null,
      provider: res.provider,
    };
  }

  /**
   * AI Vision Lab — Multi-purpose Retail Visual Intelligence:
   *   - shelf_audit: Planogram score (0-100), stock gaps, facing quality, restock advice
   *   - price_check: OCR visible shelf price tags & cross-check against MAGIDA catalog prices
   *   - expiry_damage: Detect printed best-before/expiry dates, dented/leaking/damaged packs
   *   - visual_checkout: Recognize counter products & quantities for instant 1-tap POS checkout
   *   - ask_ai: Answer any free-form retail question about the photo grounded in store catalog
   */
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
  }) {
    const langName = language === 'fr' ? 'French' : 'English';
    const taskGuidance = {
      shelf_audit: 'Audit shelf organization, stock density, empty gaps/out-of-stock holes, label visibility, and merchandising quality. Give a realistic 0-100 score.',
      price_check: `Read every visible shelf/product price tag in ${currency}, match each product to the Store Catalog, and flag ANY discrepancy between the printed tag price and the catalog price.`,
      expiry_damage: 'Inspect all visible packaging for printed expiry/best-before/production/lot dates and physical damage (dents, leaks, broken seals, crushed cartons). Flag critical or warning items.',
      visual_checkout: 'Identify every distinct sellable product placed on the checkout counter, count exact units, and match each one to the Store Catalog ID so the cashier can transfer them directly to POS.',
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
    });
    if (!res) return null;
    return {
      result: res.parsed,
      provider: res.provider,
      tier: res.tier,
    };
  }

  async aiDigitizeProductImage({ imageBase64, mimeType = 'image/jpeg', catalog = [], categories = [], currency = 'XAF', language = 'en', barcodeHint = null, extraGeminiKeys = [], extraGroqKeys = [] }) {
    const langName = language === 'fr' ? 'French' : 'English';
    const systemPrompt = `You are MAGIDA Instant Product Digitalizer for supermarkets, groceries, pharmacies, and depots.
Read ALL packaging text via OCR, detect brand, size_label, unit, packaging_type, units_per_pack, category_name, barcode, sku_suggestion, visible_price_tag (in ${currency}, never hallucinate), detected_count, matched_product_id, bbox (0..1), tags, description in ${langName}, confidence, and notes.
Respond with STRICT JSON ONLY.`;
    const prompt = `Currency: ${currency}\nBarcode hint: ${barcodeHint || 'none'}\nCategories: ${JSON.stringify(categories.slice(0, 60))}\nCatalog: ${JSON.stringify(catalog.slice(0, 180))}`;
    const res = await this._runVisionJson({ systemPrompt, prompt, imageBase64, mimeType, temperature: 0.1, maxTokens: 1100, extraGeminiKeys, extraGroqKeys });
    if (!res) return null;
    return { product: res.parsed, provider: res.provider };
  }

  async aiScanReceiptImage({ imageBase64, mimeType = 'image/jpeg', catalog = [], categories = [], suppliers = [], customers = [], currency = 'XAF', language = 'en', extraGeminiKeys = [], extraGroqKeys = [] }) {
    const langName = language === 'fr' ? 'French' : 'English';
    const systemPrompt = `You are MAGIDA Smart Receipt & Accounting AI fluent in French & English printed and handwritten receipts/invoices.
Classify document_type ("supplier_purchase" | "operational_expense" | "mixed" | "customer_credit"), extract vendor details, receipt_number, receipt_date, subtotal, tax, discount, total_amount, amount_paid, balance_due, payment_status ("paid"|"partial"|"unpaid"), payment_method, due_date, summary in ${langName}, accounting_notes, and lines routed to "stock" or "expense".
Respond with STRICT JSON ONLY.`;
    const prompt = `Currency: ${currency}\nSuppliers: ${JSON.stringify(suppliers.slice(0, 60))}\nCustomers: ${JSON.stringify(customers.slice(0, 60))}\nCategories: ${JSON.stringify(categories.slice(0, 60))}\nCatalog: ${JSON.stringify(catalog.slice(0, 180))}`;
    const res = await this._runVisionJson({ systemPrompt, prompt, imageBase64, mimeType, temperature: 0.05, maxTokens: 3200, extraGeminiKeys, extraGroqKeys });
    if (!res) return null;
    return { receipt: res.parsed, provider: res.provider };
  }

  async aiGenerateForecastOutlook({ predictionSummary, language = 'en', extraGeminiKeys = [], extraGroqKeys = [] }) {
    if (this.geminiState.length === 0 && this.groqState.length === 0 && extraGeminiKeys.length === 0 && extraGroqKeys.length === 0) return null;
    const systemPrompt = `You are Magida Business Intelligence Advisor. Given exact statistical forecast figures, write a concise 2-3 sentence executive forecast outlook and 2 concrete priorities. NEVER invent figures. Respond in ${language === 'fr' ? 'French' : 'English'}. Output JSON only: {"headline":"...","outlook":"...","priorities":["...","..."]}`;
    try {
      const resp = await this.generateCompletion({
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
      healthyKeys: statePool.filter((s) => s.cooldownUntil <= now).length,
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

  /**
   * Diagnostic pool status for health checks & admin overview.
   */
  getPoolStatus() {
    return {
      gemini: this._formatPool(this.geminiState, this.geminiModel, this.geminiModels),
      groq: this._formatPool(this.groqState, this.groqModel, this.groqModels),
      openrouter: this._formatPool(this.openrouterState, this.openrouterModels[0], this.openrouterModels),
      cerebras: this._formatPool(this.cerebrasState, this.cerebrasModels[0], this.cerebrasModels),
      mistral: this._formatPool(this.mistralState, this.mistralModels[0], this.mistralModels),
      github: this._formatPool(this.githubState, this.githubModels[0], this.githubModels),
      stats: this.stats,
    };
  }
}

const aiPool = new AIFallbackPool();

module.exports = {
  aiPool,
  AIFallbackPool,
};
