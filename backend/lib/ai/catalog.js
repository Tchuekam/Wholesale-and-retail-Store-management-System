/**
 * Unified AI Provider & Model Capability Catalog for MAGIDA.
 *
 * Explicitly declares capabilities per provider and per model so the agent
 * never silently sends unsupported parameters (e.g., response_format to Gemma,
 * vision images to text-only Cerebras, or Google Search to non-Gemini providers).
 */

const PROVIDERS = {
  openai: {
    id: 'openai',
    name: 'OpenAI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1/chat/completions',
    keyPrefixHint: 'sk-...',
    docsUrl: 'https://platform.openai.com/api-keys',
    primaryTier: true,
    defaultModel: 'gpt-4.1-mini',
    defaultVisionModel: 'gpt-4.1-mini',
    models: [
      {
        id: 'gpt-4.1-mini',
        name: 'GPT-4.1 Mini',
        tier: 'balanced',
        contextWindow: 128000,
        maxOutputTokens: 16384,
        capabilities: { streaming: true, nativeTools: true, jsonMode: true, vision: true, googleSearch: false, thinkingControl: false },
      },
      {
        id: 'gpt-4.1',
        name: 'GPT-4.1',
        tier: 'reasoning',
        contextWindow: 128000,
        maxOutputTokens: 16384,
        capabilities: { streaming: true, nativeTools: true, jsonMode: true, vision: true, googleSearch: false, thinkingControl: false },
      },
      {
        id: 'gpt-4o',
        name: 'GPT-4o',
        tier: 'reasoning',
        contextWindow: 128000,
        maxOutputTokens: 16384,
        capabilities: { streaming: true, nativeTools: true, jsonMode: true, vision: true, googleSearch: false, thinkingControl: false },
      },
      {
        id: 'gpt-4o-mini',
        name: 'GPT-4o Mini',
        tier: 'fast',
        contextWindow: 128000,
        maxOutputTokens: 16384,
        capabilities: { streaming: true, nativeTools: true, jsonMode: true, vision: true, googleSearch: false, thinkingControl: false },
      },
    ],
  },

  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/models',
    keyPrefixHint: 'AIza...',
    docsUrl: 'https://aistudio.google.com/apikey',
    primaryTier: true,
    defaultModel: 'gemini-4-hydrogen',
    defaultVisionModel: 'gemini-3.8-flash',
    models: [
      {
        id: 'gemini-4-hydrogen',
        name: 'Gemini 4 Hydrogen',
        tier: 'reasoning',
        contextWindow: 1000000,
        maxOutputTokens: 16384,
        capabilities: { streaming: true, nativeTools: true, jsonMode: true, vision: true, googleSearch: true, thinkingControl: true },
      },
      {
        id: 'gemini-4-carbon',
        name: 'Gemini 4 Carbon',
        tier: 'balanced',
        contextWindow: 1000000,
        maxOutputTokens: 16384,
        capabilities: { streaming: true, nativeTools: true, jsonMode: true, vision: true, googleSearch: true, thinkingControl: true },
      },
      {
        id: 'gemini-3.8-flash',
        name: 'Gemini 3.8 Flash',
        tier: 'balanced',
        contextWindow: 1000000,
        maxOutputTokens: 8192,
        capabilities: { streaming: true, nativeTools: true, jsonMode: true, vision: true, googleSearch: true, thinkingControl: true },
      },
      {
        id: 'gemini-3.5-flash-lite',
        name: 'Gemini 3.5 Flash-Lite',
        tier: 'fast',
        contextWindow: 1000000,
        maxOutputTokens: 8192,
        capabilities: { streaming: true, nativeTools: true, jsonMode: true, vision: true, googleSearch: true, thinkingControl: false },
      },
      {
        id: 'gemini-2.5-pro',
        name: 'Gemini 2.5 Pro',
        tier: 'reasoning',
        contextWindow: 1000000,
        maxOutputTokens: 8192,
        capabilities: { streaming: true, nativeTools: true, jsonMode: true, vision: true, googleSearch: true, thinkingControl: true },
      },
      {
        id: 'gemini-2.5-flash-lite',
        name: 'Gemini 2.5 Flash-Lite',
        tier: 'fast',
        contextWindow: 1000000,
        maxOutputTokens: 8192,
        capabilities: { streaming: true, nativeTools: true, jsonMode: true, vision: true, googleSearch: true, thinkingControl: false },
      },
    ],
  },

  anthropic: {
    id: 'anthropic',
    name: 'Anthropic Claude',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1/messages',
    anthropicVersion: '2023-06-01',
    keyPrefixHint: 'sk-ant-...',
    docsUrl: 'https://console.anthropic.com/settings/keys',
    primaryTier: true,
    defaultModel: 'claude-sonnet-4-5',
    defaultVisionModel: 'claude-sonnet-4-5',
    models: [
      {
        id: 'claude-sonnet-4-5',
        name: 'Claude Sonnet 4.5',
        tier: 'reasoning',
        contextWindow: 200000,
        maxOutputTokens: 8192,
        capabilities: { streaming: true, nativeTools: true, jsonMode: false, vision: true, googleSearch: false, thinkingControl: false },
      },
      {
        id: 'claude-3-7-sonnet-latest',
        name: 'Claude 3.7 Sonnet',
        tier: 'balanced',
        contextWindow: 200000,
        maxOutputTokens: 8192,
        capabilities: { streaming: true, nativeTools: true, jsonMode: false, vision: true, googleSearch: false, thinkingControl: false },
      },
      {
        id: 'claude-3-5-haiku-latest',
        name: 'Claude 3.5 Haiku',
        tier: 'fast',
        contextWindow: 200000,
        maxOutputTokens: 8192,
        capabilities: { streaming: true, nativeTools: true, jsonMode: false, vision: true, googleSearch: false, thinkingControl: false },
      },
      {
        id: 'claude-opus-4-1',
        name: 'Claude Opus 4.1',
        tier: 'reasoning',
        contextWindow: 200000,
        maxOutputTokens: 8192,
        capabilities: { streaming: true, nativeTools: true, jsonMode: false, vision: true, googleSearch: false, thinkingControl: false },
      },
    ],
  },

  groq: {
    id: 'groq',
    name: 'Groq Cloud',
    protocol: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
    keyPrefixHint: 'gsk_...',
    docsUrl: 'https://console.groq.com/keys',
    primaryTier: false,
    defaultModel: 'llama-3.3-70b-versatile',
    defaultVisionModel: 'meta-llama/llama-4-scout-17b-16e-instruct',
    models: [
      {
        id: 'llama-3.3-70b-versatile',
        name: 'Llama 3.3 70B Versatile',
        tier: 'reasoning',
        contextWindow: 128000,
        maxOutputTokens: 8192,
        capabilities: { streaming: true, nativeTools: true, jsonMode: true, vision: false, googleSearch: false, thinkingControl: false },
      },
      {
        id: 'meta-llama/llama-4-scout-17b-16e-instruct',
        name: 'Llama 4 Scout 17B (Vision)',
        tier: 'balanced',
        contextWindow: 128000,
        maxOutputTokens: 8192,
        capabilities: { streaming: true, nativeTools: true, jsonMode: true, vision: true, googleSearch: false, thinkingControl: false },
      },
      {
        id: 'meta-llama/llama-4-maverick-17b-128e-instruct',
        name: 'Llama 4 Maverick 17B (Vision)',
        tier: 'reasoning',
        contextWindow: 128000,
        maxOutputTokens: 8192,
        capabilities: { streaming: true, nativeTools: true, jsonMode: true, vision: true, googleSearch: false, thinkingControl: false },
      },
      {
        id: 'llama-3.1-8b-instant',
        name: 'Llama 3.1 8B Instant',
        tier: 'fast',
        contextWindow: 128000,
        maxOutputTokens: 8192,
        capabilities: { streaming: true, nativeTools: true, jsonMode: true, vision: false, googleSearch: false, thinkingControl: false },
      },
      {
        id: 'qwen/qwen3-32b',
        name: 'Qwen 3 32B',
        tier: 'reasoning',
        contextWindow: 128000,
        maxOutputTokens: 8192,
        capabilities: { streaming: true, nativeTools: true, jsonMode: true, vision: false, googleSearch: false, thinkingControl: false },
      },
    ],
  },

  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
    keyPrefixHint: 'sk-or-...',
    docsUrl: 'https://openrouter.ai/keys',
    primaryTier: false,
    defaultModel: 'meta-llama/llama-3.3-70b-instruct:free',
    defaultVisionModel: 'qwen/qwen2.5-vl-32b-instruct:free',
    models: [
      {
        id: 'meta-llama/llama-3.3-70b-instruct:free',
        name: 'Llama 3.3 70B (Free)',
        tier: 'balanced',
        contextWindow: 128000,
        maxOutputTokens: 4096,
        capabilities: { streaming: true, nativeTools: false, jsonMode: true, vision: false, googleSearch: false, thinkingControl: false },
      },
      {
        id: 'google/gemma-3-27b-it:free',
        name: 'Gemma 3 27B (Free)',
        tier: 'fast',
        contextWindow: 96000,
        maxOutputTokens: 4096,
        capabilities: { streaming: true, nativeTools: false, jsonMode: false, vision: true, googleSearch: false, thinkingControl: false },
      },
      {
        id: 'qwen/qwen2.5-vl-32b-instruct:free',
        name: 'Qwen 2.5 VL 32B (Vision)',
        tier: 'balanced',
        contextWindow: 32000,
        maxOutputTokens: 4096,
        capabilities: { streaming: true, nativeTools: false, jsonMode: false, vision: true, googleSearch: false, thinkingControl: false },
      },
    ],
  },

  cerebras: {
    id: 'cerebras',
    name: 'Cerebras',
    protocol: 'openai',
    baseUrl: 'https://api.cerebras.ai/v1/chat/completions',
    keyPrefixHint: 'csk-...',
    docsUrl: 'https://cloud.cerebras.ai/',
    primaryTier: false,
    defaultModel: 'llama-3.3-70b',
    defaultVisionModel: null,
    models: [
      {
        id: 'llama-3.3-70b',
        name: 'Llama 3.3 70B (Ultra-Fast)',
        tier: 'balanced',
        contextWindow: 65536,
        maxOutputTokens: 8192,
        capabilities: { streaming: true, nativeTools: true, jsonMode: true, vision: false, googleSearch: false, thinkingControl: false },
      },
      {
        id: 'llama3.1-8b',
        name: 'Llama 3.1 8B (Instant)',
        tier: 'fast',
        contextWindow: 65536,
        maxOutputTokens: 8192,
        capabilities: { streaming: true, nativeTools: false, jsonMode: true, vision: false, googleSearch: false, thinkingControl: false },
      },
    ],
  },

  mistral: {
    id: 'mistral',
    name: 'Mistral AI',
    protocol: 'openai',
    baseUrl: 'https://api.mistral.ai/v1/chat/completions',
    keyPrefixHint: '...',
    docsUrl: 'https://console.mistral.ai/api-keys/',
    primaryTier: false,
    defaultModel: 'mistral-small-latest',
    defaultVisionModel: 'pixtral-12b-2409',
    models: [
      {
        id: 'mistral-small-latest',
        name: 'Mistral Small',
        tier: 'balanced',
        contextWindow: 128000,
        maxOutputTokens: 8192,
        capabilities: { streaming: true, nativeTools: true, jsonMode: true, vision: true, googleSearch: false, thinkingControl: false },
      },
      {
        id: 'open-mistral-nemo',
        name: 'Mistral Nemo',
        tier: 'fast',
        contextWindow: 128000,
        maxOutputTokens: 8192,
        capabilities: { streaming: true, nativeTools: true, jsonMode: true, vision: false, googleSearch: false, thinkingControl: false },
      },
      {
        id: 'pixtral-12b-2409',
        name: 'Pixtral 12B (Vision)',
        tier: 'balanced',
        contextWindow: 128000,
        maxOutputTokens: 8192,
        capabilities: { streaming: true, nativeTools: false, jsonMode: true, vision: true, googleSearch: false, thinkingControl: false },
      },
    ],
  },

  github: {
    id: 'github',
    name: 'GitHub Models',
    protocol: 'openai',
    baseUrl: 'https://models.inference.ai.azure.com/chat/completions',
    keyPrefixHint: 'ghp_... / github_pat_...',
    docsUrl: 'https://github.com/marketplace/models',
    primaryTier: false,
    defaultModel: 'gpt-4o-mini',
    defaultVisionModel: 'gpt-4o-mini',
    models: [
      {
        id: 'gpt-4o-mini',
        name: 'GPT-4o Mini',
        tier: 'fast',
        contextWindow: 128000,
        maxOutputTokens: 8192,
        capabilities: { streaming: true, nativeTools: true, jsonMode: true, vision: true, googleSearch: false, thinkingControl: false },
      },
      {
        id: 'Meta-Llama-3.1-70B-Instruct',
        name: 'Llama 3.1 70B Instruct',
        tier: 'balanced',
        contextWindow: 128000,
        maxOutputTokens: 4096,
        capabilities: { streaming: true, nativeTools: false, jsonMode: true, vision: false, googleSearch: false, thinkingControl: false },
      },
      {
        id: 'Llama-3.2-11B-Vision-Instruct',
        name: 'Llama 3.2 11B Vision',
        tier: 'balanced',
        contextWindow: 128000,
        maxOutputTokens: 4096,
        capabilities: { streaming: true, nativeTools: false, jsonMode: false, vision: true, googleSearch: false, thinkingControl: false },
      },
    ],
  },
};

const SUPPORTED_PROVIDER_IDS = Object.keys(PROVIDERS);

function normalizeProviderId(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  if (clean === 'claude') return 'anthropic';
  if (clean === 'google') return 'gemini';
  return PROVIDERS[clean] ? clean : null;
}

function isValidProvider(raw) {
  return Boolean(normalizeProviderId(raw));
}

function getProviderMeta(raw) {
  const id = normalizeProviderId(raw);
  return id ? PROVIDERS[id] : null;
}

function getProviderModels(raw) {
  const meta = getProviderMeta(raw);
  return meta ? meta.models : [];
}

function getDefaultModelForProvider(raw, purpose = 'chat') {
  const meta = getProviderMeta(raw);
  if (!meta) return null;
  return purpose === 'vision' ? meta.defaultVisionModel : meta.defaultModel;
}

function getModelCapabilities(rawProvider, modelId) {
  const meta = getProviderMeta(rawProvider);
  if (!meta) {
    return {
      streaming: false,
      nativeTools: false,
      jsonMode: false,
      vision: false,
      googleSearch: false,
      thinkingControl: false,
      contextWindow: 32000,
      maxOutputTokens: 4096,
    };
  }
  const exact = meta.models.find((m) => m.id === modelId);
  if (exact) {
    return {
      ...exact.capabilities,
      contextWindow: exact.contextWindow,
      maxOutputTokens: exact.maxOutputTokens,
      tier: exact.tier,
    };
  }
  // Safe inference for custom / newer model IDs supplied by BYOK users
  const lower = String(modelId || '').toLowerCase();
  const isGemma = lower.includes('gemma');
  const isThinkingGemini = meta.id === 'gemini' && /(gemini-4|gemini-3|2\.5-pro|2\.5-flash(?!-lite))/.test(lower);
  const isVisionCapable =
    meta.id === 'openai' ||
    meta.id === 'gemini' ||
    meta.id === 'anthropic' ||
    /(vision|vl|pixtral|llama-4|gpt-4o|gpt-4\.1|gemma-3)/.test(lower);
  return {
    streaming: true,
    nativeTools: meta.id !== 'openrouter' && !isGemma,
    jsonMode: meta.id !== 'anthropic' && !isGemma,
    vision: isVisionCapable && meta.id !== 'cerebras',
    googleSearch: meta.id === 'gemini',
    thinkingControl: isThinkingGemini,
    contextWindow: meta.id === 'gemini' ? 1000000 : meta.id === 'anthropic' ? 200000 : 128000,
    maxOutputTokens: 8192,
    tier: 'balanced',
  };
}

function listPublicCatalog() {
  return SUPPORTED_PROVIDER_IDS.map((id) => {
    const p = PROVIDERS[id];
    return {
      id: p.id,
      name: p.name,
      primary_tier: p.primaryTier,
      key_prefix_hint: p.keyPrefixHint,
      docs_url: p.docsUrl,
      default_model: p.defaultModel,
      default_vision_model: p.defaultVisionModel,
      supports_vision: Boolean(p.defaultVisionModel),
      supports_streaming: true,
      models: p.models.map((m) => ({
        id: m.id,
        name: m.name,
        tier: m.tier,
        context_window: m.contextWindow,
        max_output_tokens: m.maxOutputTokens,
        capabilities: { ...m.capabilities },
      })),
    };
  });
}

module.exports = {
  PROVIDERS,
  SUPPORTED_PROVIDER_IDS,
  normalizeProviderId,
  isValidProvider,
  getProviderMeta,
  getProviderModels,
  getDefaultModelForProvider,
  getModelCapabilities,
  listPublicCatalog,
};
