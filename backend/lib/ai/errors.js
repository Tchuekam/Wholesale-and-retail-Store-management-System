/**
 * Normalized AI Provider Error Model for MAGIDA.
 *
 * Maps provider-specific HTTP statuses, error payloads, rate limits, quota errors,
 * invalid credentials, timeouts, and cancellations into a single consistent shape
 * with safe, redacted user-facing messages.
 */

const { redactSecretsFromText } = require('../cryptoSecrets');

const ERROR_CODES = {
  INVALID_KEY: 'invalid_key',
  UNAUTHORIZED: 'unauthorized',
  QUOTA_EXCEEDED: 'quota_exceeded',
  RATE_LIMITED: 'rate_limited',
  MODEL_UNSUPPORTED: 'model_unsupported',
  CONTEXT_TOO_LONG: 'context_too_long',
  TIMEOUT: 'timeout',
  CANCELLED: 'cancelled',
  NETWORK_ERROR: 'network_error',
  PROVIDER_UNAVAILABLE: 'provider_unavailable',
  BYOK_NOT_CONFIGURED: 'byok_not_configured',
  BAD_REQUEST: 'bad_request',
  // The provider answered 200 but with no usable text (e.g. a thinking model spent
  // its whole output budget on reasoning). Worth trying the next candidate.
  EMPTY_RESPONSE: 'empty_response',
  // The provider's safety filter refused the prompt or the answer.
  CONTENT_BLOCKED: 'content_blocked',
  // A stream stopped (error event, dropped connection, stall) before the provider
  // said it was finished, so whatever arrived is incomplete.
  STREAM_INTERRUPTED: 'stream_interrupted',
  // This store has used today's allowance of developer-funded (Magida Managed) AI.
  PLATFORM_LIMIT: 'platform_limit_reached',
};

/**
 * Failures caused by the request itself rather than by the key or the provider.
 * They say nothing about whether a shared developer key is healthy, so they must
 * never put that key (or one of its models) on cooldown for every other store.
 */
const REQUEST_SCOPED_CODES = new Set([
  ERROR_CODES.BAD_REQUEST,
  ERROR_CODES.CONTEXT_TOO_LONG,
  ERROR_CODES.EMPTY_RESPONSE,
  ERROR_CODES.CONTENT_BLOCKED,
  ERROR_CODES.CANCELLED,
  ERROR_CODES.PLATFORM_LIMIT,
]);

function parseRetryAfterMs(headers) {
  if (!headers || typeof headers.get !== 'function') return null;
  const raw = headers.get('retry-after') || headers.get('x-ratelimit-reset-requests');
  if (!raw) return null;
  const sec = Number(raw);
  if (Number.isFinite(sec) && sec > 0) {
    return Math.min(30 * 60 * 1000, Math.max(1_000, Math.round(sec * 1000)));
  }
  const matchSec = String(raw).match(/^(\d+(?:\.\d+)?)s$/i);
  if (matchSec) {
    return Math.min(30 * 60 * 1000, Math.max(1_000, Math.round(Number(matchSec[1]) * 1000)));
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs) && dateMs > Date.now()) {
    return Math.min(30 * 60 * 1000, Math.max(1_000, dateMs - Date.now()));
  }
  return null;
}

class AIProviderError extends Error {
  constructor({
    code = ERROR_CODES.PROVIDER_UNAVAILABLE,
    provider = 'unknown',
    model = null,
    status = 502,
    message = 'AI provider error',
    userMessage = null,
    retryable = false,
    retryAfterMs = null,
    isRateLimit = false,
    source = null,
  } = {}) {
    const safeMsg = redactSecretsFromText(String(message || 'AI provider error')).slice(0, 400);
    super(safeMsg);
    this.name = 'AIProviderError';
    this.code = code;
    this.provider = provider;
    this.model = model;
    this.status = Number(status) || 502;
    this.retryable = Boolean(retryable);
    this.retryAfterMs = retryAfterMs != null && Number.isFinite(Number(retryAfterMs)) ? Number(retryAfterMs) : null;
    this.isRateLimit = Boolean(isRateLimit || code === ERROR_CODES.RATE_LIMITED || code === ERROR_CODES.QUOTA_EXCEEDED);
    this.source = source;
    this.userMessage = userMessage || buildUserFriendlyMessage(this.code, this.provider, this.model, this.retryAfterMs);
  }

  toPublicJSON() {
    return {
      code: this.code,
      provider: this.provider,
      model: this.model,
      status: this.status,
      retryable: this.retryable,
      retry_after_ms: this.retryAfterMs,
      message: this.userMessage,
    };
  }
}

function providerDisplayName(provider) {
  const map = {
    openai: 'OpenAI',
    gemini: 'Google Gemini',
    anthropic: 'Anthropic Claude',
    groq: 'Groq',
    openrouter: 'OpenRouter',
    cerebras: 'Cerebras',
    mistral: 'Mistral',
    github: 'GitHub Models',
  };
  return map[String(provider || '').toLowerCase()] || String(provider || 'AI provider');
}

function buildUserFriendlyMessage(code, provider, model, retryAfterMs) {
  const name = providerDisplayName(provider);
  switch (code) {
    case ERROR_CODES.INVALID_KEY:
    case ERROR_CODES.UNAUTHORIZED:
      return `Your ${name} API key was rejected (invalid, expired, or unauthorized). Please update or verify your key in AI Settings.`;
    case ERROR_CODES.QUOTA_EXCEEDED:
      return `Your ${name} account has exceeded its quota or billing balance. Check billing/limits on ${name} or switch providers.`;
    case ERROR_CODES.RATE_LIMITED: {
      const waitSec = retryAfterMs ? Math.ceil(retryAfterMs / 1000) : null;
      return waitSec
        ? `${name} is rate-limiting requests. Please retry in about ${waitSec}s or switch providers.`
        : `${name} is currently rate-limiting requests. Please retry shortly or switch providers.`;
    }
    case ERROR_CODES.MODEL_UNSUPPORTED:
      return model
        ? `Model "${model}" is not available or does not support this feature on ${name}. Try selecting another model.`
        : `The selected ${name} model does not support this capability. Please choose another model.`;
    case ERROR_CODES.CONTEXT_TOO_LONG:
      return `This conversation exceeded ${name}'s context window. Start a fresh thread or shorten the message.`;
    case ERROR_CODES.TIMEOUT:
      return `${name} timed out before finishing the response. Please retry.`;
    case ERROR_CODES.CANCELLED:
      return 'Request was cancelled.';
    case ERROR_CODES.BYOK_NOT_CONFIGURED:
      return `Bring Your Own Key (BYOK) mode is active, but no API key is saved for ${name}. Add your key or switch to Magida Managed AI.`;
    case ERROR_CODES.NETWORK_ERROR:
      return `Could not reach ${name} over the network. Check internet connectivity and retry.`;
    case ERROR_CODES.BAD_REQUEST:
      return `${name} rejected the request parameters. Please retry or switch models.`;
    case ERROR_CODES.EMPTY_RESPONSE:
      return `${name} returned an empty response. Please retry or switch models.`;
    case ERROR_CODES.CONTENT_BLOCKED:
      return `${name} declined to answer this request (its safety filter blocked it). Rephrase the request or switch providers.`;
    case ERROR_CODES.STREAM_INTERRUPTED:
      return `${name} stopped sending the response before it finished, so the reply may be incomplete. Please retry.`;
    case ERROR_CODES.PLATFORM_LIMIT:
      return "Today's Magida Managed AI allowance for this store has been used up. It resets tomorrow; to keep going now, add your own API key in AI Settings.";
    default:
      return `${name} is temporarily unavailable. Please retry shortly or switch providers.`;
  }
}

function normalizeProviderError(err, { provider = 'unknown', model = null, status = null, headers = null, rawMessage = null, source = null } = {}) {
  if (err instanceof AIProviderError) {
    return err;
  }

  const httpStatus = Number(status ?? err?.status ?? 0);
  const raw = redactSecretsFromText(String(rawMessage || err?.message || err || 'Unknown provider error'));
  const lower = raw.toLowerCase();
  const retryAfterMs = err?.retryAfterMs ?? parseRetryAfterMs(headers);

  // Cancellation vs timeout
  if (
    err?.name === 'AbortError' ||
    err?.code === 'ABORT_ERR' ||
    /aborted by user|request cancelled|cancelled/i.test(raw)
  ) {
    // Distinguish AbortSignal.timeout (TimeoutError) from user abort
    if (err?.name === 'TimeoutError' || /timed out|timeout/i.test(raw)) {
      return new AIProviderError({
        code: ERROR_CODES.TIMEOUT,
        provider,
        model,
        status: 504,
        message: raw,
        retryable: true,
        source,
      });
    }
    return new AIProviderError({
      code: ERROR_CODES.CANCELLED,
      provider,
      model,
      status: 499,
      message: raw,
      retryable: false,
      source,
    });
  }

  if (err?.name === 'TimeoutError' || /timed out|timeout|etimedout/i.test(raw)) {
    return new AIProviderError({
      code: ERROR_CODES.TIMEOUT,
      provider,
      model,
      status: 504,
      message: raw,
      retryable: true,
      source,
    });
  }

  // Auth / invalid key
  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    /invalid[_ ]api[_ ]key|api key not valid|authentication_error|permission_denied|incorrect api key|unauthorized|invalid x-api-key/i.test(lower)
  ) {
    return new AIProviderError({
      code: httpStatus === 403 ? ERROR_CODES.UNAUTHORIZED : ERROR_CODES.INVALID_KEY,
      provider,
      model,
      status: httpStatus || 401,
      message: raw,
      retryable: false,
      source,
    });
  }

  // Billing / hard quota exhaustion
  if (
    httpStatus === 402 ||
    /insufficient_quota|credit balance is too low|billing|exceeded your current quota|quota exceeded for metric|daily limit|per day/i.test(lower)
  ) {
    return new AIProviderError({
      code: ERROR_CODES.QUOTA_EXCEEDED,
      provider,
      model,
      status: httpStatus === 402 ? 402 : 429,
      message: raw,
      retryable: false,
      retryAfterMs: retryAfterMs || 30 * 60 * 1000,
      isRateLimit: true,
      source,
    });
  }

  // Rate limit
  if (
    httpStatus === 429 ||
    /rate[_ ]limit|resource_exhausted|too many requests|requests per min|tokens per min/i.test(lower)
  ) {
    return new AIProviderError({
      code: ERROR_CODES.RATE_LIMITED,
      provider,
      model,
      status: 429,
      message: raw,
      retryable: true,
      retryAfterMs: retryAfterMs || 60_000,
      isRateLimit: true,
      source,
    });
  }

  // Context length
  if (/context_length_exceeded|maximum context length|too many tokens|prompt is too long|token limit/i.test(lower)) {
    return new AIProviderError({
      code: ERROR_CODES.CONTEXT_TOO_LONG,
      provider,
      model,
      status: 400,
      message: raw,
      retryable: false,
      source,
    });
  }

  // Model not found / unsupported capability
  if (
    httpStatus === 404 ||
    /model[_ ]not[_ ]found|does not exist|not found for api version|not supported|unsupported model|is deprecated|no longer available/i.test(lower)
  ) {
    return new AIProviderError({
      code: ERROR_CODES.MODEL_UNSUPPORTED,
      provider,
      model,
      status: httpStatus || 404,
      message: raw,
      retryable: false,
      source,
    });
  }

  // Bad request
  if (httpStatus === 400 || httpStatus === 422) {
    return new AIProviderError({
      code: ERROR_CODES.BAD_REQUEST,
      provider,
      model,
      status: httpStatus,
      message: raw,
      retryable: false,
      source,
    });
  }

  // Upstream overload / 5xx
  if (httpStatus >= 500 || /overloaded|service unavailable|bad gateway|internal server error/i.test(lower)) {
    return new AIProviderError({
      code: ERROR_CODES.PROVIDER_UNAVAILABLE,
      provider,
      model,
      status: httpStatus || 503,
      message: raw,
      retryable: true,
      retryAfterMs: retryAfterMs || 15_000,
      source,
    });
  }

  // Network / DNS / fetch failures
  if (/fetch failed|econnrefused|econnreset|enotfound|enetunreach|socket|network/i.test(lower)) {
    return new AIProviderError({
      code: ERROR_CODES.NETWORK_ERROR,
      provider,
      model,
      status: 503,
      message: raw,
      retryable: true,
      source,
    });
  }

  return new AIProviderError({
    code: ERROR_CODES.PROVIDER_UNAVAILABLE,
    provider,
    model,
    status: httpStatus || 502,
    message: raw,
    retryable: true,
    retryAfterMs,
    source,
  });
}

module.exports = {
  ERROR_CODES,
  REQUEST_SCOPED_CODES,
  AIProviderError,
  normalizeProviderError,
  parseRetryAfterMs,
  providerDisplayName,
  buildUserFriendlyMessage,
};
