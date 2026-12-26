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

/** Google's OpenAI-compatible endpoint wraps its error body in an array. */
function unwrapErrorBody(body) {
  const b = Array.isArray(body) ? body[0] : body;
  return b && typeof b === 'object' ? b : null;
}

/** "17s", "41.62s", "64957s", "18h2m37.466s", "1m30s" -> milliseconds. */
function parseDurationMs(text) {
  const m = String(text || '').trim().match(/^(?:(\d+)h)?(?:(\d+)m(?!s))?(?:(\d+(?:\.\d+)?)s)?$/i);
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  const ms = ((Number(m[1]) || 0) * 3600 + (Number(m[2]) || 0) * 60 + (Number(m[3]) || 0)) * 1000;
  return ms > 0 ? Math.round(ms) : null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * What an error body says about the limit that was hit. Google answers every
 * quota 429 with "You exceeded your current quota", whether the limit is per
 * minute (wait a few seconds) or per day (this model is done until tomorrow;
 * the key's other models are not), so the kind of limit and the wait come
 * from the structured details instead: QuotaFailure.violations[].quotaId
 * ("GenerateRequestsPerDayPerProjectPerModel-FreeTier") and RetryInfo
 * .retryDelay ("64957s"), with the message's "Please retry in 18h2m37s" as a
 * fallback. Bodies without such details give no hints.
 */
function errorBodyHints(body, rawMessage) {
  const root = unwrapErrorBody(body);
  const err = root?.error && typeof root.error === 'object' ? root.error : null;
  const details = Array.isArray(err?.details) ? err.details : [];
  let retryAfterMs = null;
  let quotaScope = null; // 'minute' | 'day' | null
  let freeTier = false;
  for (const d of details) {
    const type = String(d?.['@type'] || '');
    if (/RetryInfo$/.test(type)) retryAfterMs = parseDurationMs(d.retryDelay) ?? retryAfterMs;
    if (/QuotaFailure$/.test(type) && Array.isArray(d.violations)) {
      for (const v of d.violations) {
        const id = `${v?.quotaId || ''} ${v?.description || ''}`;
        if (/PerDay|per\s*day/i.test(id)) quotaScope = 'day';
        else if (!quotaScope && /PerMinute|per\s*minute|PerHour|per\s*hour/i.test(id)) quotaScope = 'minute';
        if (/free[\s_-]*tier/i.test(id)) freeTier = true;
      }
    }
  }
  const msg = String(rawMessage || err?.message || '');
  if (retryAfterMs == null) {
    const m = msg.match(/retry in\s+([0-9hms.]+)/i);
    if (m) retryAfterMs = parseDurationMs(m[1].replace(/\.+$/, ''));
  }
  if (!quotaScope && /exceeded your current quota|quota exceeded for metric|resource_exhausted/i.test(msg)) {
    if (/requests? per day|per day limit|PerDay/i.test(msg)) quotaScope = 'day';
    else if (/requests? per minute|per minute limit|PerMinute/i.test(msg)) quotaScope = 'minute';
  }
  if (/free[\s_-]*tier/i.test(msg)) freeTier = true;
  return { retryAfterMs, quotaScope, freeTier };
}

/** The message an error body carries, whichever of the usual places it is in. */
function errorBodyMessage(body, fallback) {
  const b = unwrapErrorBody(body);
  return b?.error?.message || b?.error?.status || b?.error?.type || b?.message || fallback;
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
    // For quota errors: 'minute' (a short wait) or 'day' (this model is done
    // until the provider's daily reset); null when the provider did not say.
    quotaScope = null,
    freeTier = false,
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
    this.quotaScope = quotaScope === 'minute' || quotaScope === 'day' ? quotaScope : null;
    this.freeTier = Boolean(freeTier);
    this.userMessage =
      userMessage ||
      buildUserFriendlyMessage(this.code, this.provider, this.model, this.retryAfterMs, {
        quotaScope: this.quotaScope,
        freeTier: this.freeTier,
      });
  }

  toPublicJSON() {
    return {
      code: this.code,
      provider: this.provider,
      model: this.model,
      status: this.status,
      retryable: this.retryable,
      retry_after_ms: this.retryAfterMs,
      quota_scope: this.quotaScope,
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

/** "20 seconds" / "about 18 hours", in English or French. */
function humanWait(ms, lang = 'en') {
  const fr = lang === 'fr';
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return null;
  // A short wait is the provider's own figure, rounded up to the second so a
  // retry made on time is not refused again; longer ones are approximate.
  const sec = Math.max(1, Math.ceil(n / 1000));
  if (sec < 90) return fr ? `${sec} seconde${sec > 1 ? 's' : ''}` : `${sec} second${sec === 1 ? '' : 's'}`;
  const min = Math.ceil(sec / 60);
  if (min < 90) return fr ? `environ ${min} minute${min > 1 ? 's' : ''}` : `about ${min} minute${min === 1 ? '' : 's'}`;
  const h = Math.round(min / 60);
  return fr ? `environ ${h} heure${h > 1 ? 's' : ''}` : `about ${h} hour${h === 1 ? '' : 's'}`;
}

/**
 * The plain-language message for an error, in English (the default, used in
 * logs and API responses) or French (lang 'fr', for an assistant answering a
 * French-speaking shop). It says what happened and what to do, never the
 * provider's raw text.
 */
function buildUserFriendlyMessage(code, provider, model, retryAfterMs, { quotaScope = null, freeTier = false, lang = 'en' } = {}) {
  const name = providerDisplayName(provider);
  const fr = lang === 'fr';
  const wait = humanWait(retryAfterMs, lang);
  switch (code) {
    case ERROR_CODES.INVALID_KEY:
    case ERROR_CODES.UNAUTHORIZED:
      return fr
        ? `${name} a refusé la clé API (elle est peut-être fausse, expirée ou révoquée). Vérifiez-la dans les Réglages IA.`
        : `${name} rejected the API key (it may be wrong, expired or revoked). Check it in AI settings.`;
    case ERROR_CODES.QUOTA_EXCEEDED:
      if (quotaScope === 'day') {
        const allowance = fr
          ? `l’allocation ${freeTier ? 'gratuite ' : ''}du jour de ${name}${model ? ` pour ${model}` : ''}`
          : `today's ${freeTier ? 'free ' : ''}${name} allowance${model ? ` for ${model}` : ''}`;
        return fr
          ? `Vous avez utilisé ${allowance}. Elle se renouvelle dans ${wait || 'environ un jour'}. Pour continuer dès maintenant, choisissez un autre modèle dans les Réglages IA ou activez la facturation sur votre compte ${name}.`
          : `You've used ${allowance}. It resets in ${wait || 'about a day'}. To keep going now, choose another model in AI settings or turn on billing for your ${name} account.`;
      }
      return fr
        ? `Votre compte ${name} n’a plus de crédit ou a atteint sa limite de dépenses. Rechargez-le chez ${name}, ou choisissez une autre IA dans les Réglages IA.`
        : `Your ${name} account has run out of credit or reached its spending limit. Top it up with ${name}, or choose another AI in AI settings.`;
    case ERROR_CODES.RATE_LIMITED:
      return fr
        ? `${name} reçoit plus de demandes que cette clé n’en permet en ce moment. Réessayez dans ${wait || 'une minute'}.`
        : `${name} is getting more requests than this key allows right now. Try again in ${wait || 'a minute'}.`;
    case ERROR_CODES.MODEL_UNSUPPORTED:
      return model
        ? fr
          ? `Le modèle « ${model} » n’est pas disponible chez ${name}. Choisissez-en un autre dans les Réglages IA.`
          : `The model "${model}" isn't available on ${name}. Choose another one in AI settings.`
        : fr
          ? `Le modèle choisi chez ${name} ne sait pas faire cela. Choisissez-en un autre dans les Réglages IA.`
          : `The chosen ${name} model can't do this. Choose another one in AI settings.`;
    case ERROR_CODES.CONTEXT_TOO_LONG:
      return fr
        ? `Cette conversation est devenue trop longue pour ${name}. Commencez une nouvelle conversation.`
        : `This conversation has grown too long for ${name}. Start a new conversation.`;
    case ERROR_CODES.TIMEOUT:
      return fr ? `${name} a mis trop de temps à répondre. Réessayez.` : `${name} took too long to answer. Please try again.`;
    case ERROR_CODES.CANCELLED:
      return fr ? 'La demande a été annulée.' : 'Request was cancelled.';
    case ERROR_CODES.BYOK_NOT_CONFIGURED:
      return fr
        ? `Vous avez choisi d’utiliser votre propre clé, mais aucune clé ${name} n’est enregistrée. Ajoutez-en une dans les Réglages IA, ou passez à Magida Managed.`
        : `You chose to use your own key, but no ${name} key is saved. Add one in AI settings, or switch to Magida Managed AI.`;
    case ERROR_CODES.NETWORK_ERROR:
      return fr
        ? `Je n’arrive pas à joindre ${name}. Vérifiez la connexion Internet, puis réessayez.`
        : `I couldn't reach ${name}. Check the internet connection and try again.`;
    case ERROR_CODES.BAD_REQUEST:
      return fr
        ? `${name} n’a pas pu traiter cette demande. Réessayez, ou choisissez un autre modèle dans les Réglages IA.`
        : `${name} couldn't handle this request. Try again, or choose another model in AI settings.`;
    case ERROR_CODES.EMPTY_RESPONSE:
      return fr ? `${name} a renvoyé une réponse vide. Réessayez.` : `${name} sent back an empty answer. Please try again.`;
    case ERROR_CODES.CONTENT_BLOCKED:
      return fr
        ? `Le filtre de sécurité de ${name} a bloqué cette demande. Essayez de la formuler autrement.`
        : `${name}'s safety filter blocked this request. Try putting it another way.`;
    case ERROR_CODES.STREAM_INTERRUPTED:
      return fr
        ? `${name} s’est arrêté en cours de route : la réponse est peut-être incomplète. Réessayez.`
        : `${name} stopped partway through, so the answer may be incomplete. Please try again.`;
    case ERROR_CODES.PLATFORM_LIMIT:
      return fr
        ? "L’allocation Magida Managed du jour pour cette boutique est épuisée. Elle se renouvelle demain ; pour continuer dès maintenant, ajoutez votre propre clé API dans les Réglages IA."
        : "Today's Magida Managed AI allowance for this store has been used up. It resets tomorrow; to keep going now, add your own API key in AI settings.";
    default:
      return fr
        ? `${name} est surchargé ou indisponible pour le moment. Réessayez dans une minute.`
        : `${name} is overloaded or down right now. Try again in a minute.`;
  }
}

/** An error's message in the given language ('en' or 'fr'). */
function userMessageFor(err, lang = 'en') {
  if (!err) return null;
  if (!(err instanceof AIProviderError) || lang !== 'fr') return err.userMessage || null;
  return buildUserFriendlyMessage(err.code, err.provider, err.model, err.retryAfterMs, {
    quotaScope: err.quotaScope,
    freeTier: err.freeTier,
    lang,
  });
}

function normalizeProviderError(
  err,
  { provider = 'unknown', model = null, status = null, headers = null, rawMessage = null, errorBody = null, source = null } = {}
) {
  if (err instanceof AIProviderError) {
    return err;
  }

  const httpStatus = Number(status ?? err?.status ?? 0);
  const raw = redactSecretsFromText(String(rawMessage || err?.message || err || 'Unknown provider error'));
  const lower = raw.toLowerCase();
  const hints = errorBodyHints(errorBody, raw);
  const retryAfterMs = err?.retryAfterMs ?? parseRetryAfterMs(headers) ?? hints.retryAfterMs;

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

  // A quota the provider says resets on its own. Per day: this model is done
  // until the reset (the key's other models may still answer). Per minute: a
  // short wait. Checked before the billing rule below, because Google words
  // both of these "You exceeded your current quota".
  if (hints.quotaScope === 'day' && (httpStatus === 429 || !httpStatus)) {
    return new AIProviderError({
      code: ERROR_CODES.QUOTA_EXCEEDED,
      provider,
      model,
      status: 429,
      message: raw,
      retryable: false,
      retryAfterMs: Math.min(retryAfterMs || DAY_MS, DAY_MS),
      isRateLimit: true,
      quotaScope: 'day',
      freeTier: hints.freeTier,
      source,
    });
  }
  if (hints.quotaScope === 'minute' && (httpStatus === 429 || !httpStatus)) {
    return new AIProviderError({
      code: ERROR_CODES.RATE_LIMITED,
      provider,
      model,
      status: 429,
      message: raw,
      retryable: true,
      retryAfterMs: retryAfterMs || 60_000,
      isRateLimit: true,
      quotaScope: 'minute',
      freeTier: hints.freeTier,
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
  parseDurationMs,
  errorBodyHints,
  errorBodyMessage,
  humanWait,
  providerDisplayName,
  buildUserFriendlyMessage,
  userMessageFor,
};
