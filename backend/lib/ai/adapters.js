/**
 * Stateless Unified Multi-Provider AI Adapters for MAGIDA.
 *
 * Supports:
 *   - OpenAI (Chat Completions + Streaming + Vision)
 *   - Google Gemini (v1beta generateContent + streamGenerateContent + Vision + Google Search)
 *   - Anthropic Claude (Messages API v1 + SSE Streaming + Vision)
 *   - OpenAI-compatible providers: Groq, OpenRouter, Cerebras, Mistral, GitHub Models
 *
 * Guarantees:
 *   - Completely stateless (no shared instance usage properties -> zero concurrency races).
 *   - API keys are passed ONLY in HTTP headers, never in URLs.
 *   - Respects AbortSignal for instant user cancellation + bounded timeouts.
 *   - Capability-aware: never sends unsupported response_format or vision payloads.
 *   - Filters Gemini thinking parts (part.thought === true) so internal thoughts never leak.
 */

const { getProviderMeta, getModelCapabilities, normalizeProviderId } = require('./catalog');
const { AIProviderError, ERROR_CODES, normalizeProviderError, errorBodyMessage } = require('./errors');

function composeSignal(timeoutMs, externalSignal) {
  const timeoutSignal = AbortSignal.timeout(Math.max(1_000, Number(timeoutMs) || 20_000));
  if (!externalSignal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeoutSignal, externalSignal]);
  }
  // Fallback composition for older environments
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort(externalSignal.reason || timeoutSignal.reason);
  if (externalSignal.aborted) {
    ctrl.abort(externalSignal.reason);
    return ctrl.signal;
  }
  externalSignal.addEventListener('abort', onAbort, { once: true });
  timeoutSignal.addEventListener('abort', onAbort, { once: true });
  return ctrl.signal;
}

/**
 * The error to raise when a provider call fails. If the caller's own signal was
 * aborted (the user pressed Stop, closed the tab, or the request was dropped),
 * the failure is a cancellation whatever text the abort reason carries, so it is
 * never mistaken for an outage and never cools down a shared key.
 */
function toProviderError(err, { provider, model, source, signal }) {
  if (signal?.aborted) {
    return new AIProviderError({
      code: ERROR_CODES.CANCELLED,
      provider,
      model,
      status: 499,
      message: 'Request cancelled by user',
      source,
    });
  }
  return normalizeProviderError(err, { provider, model, source });
}

/**
 * How long a stream may go without sending a byte before it counts as stalled.
 * AI_STREAM_IDLE_TIMEOUT_MS overrides the 30 s default (minimum 2 s).
 */
/**
 * fetch, giving up when the provider has not started to answer (sent its
 * response headers) within `firstResponseTimeoutMs`. The pool sets it only
 * while another model can still answer: a provider that holds requests under
 * load (seen live: Gemini, 89 s before replying) must not hold the user then.
 * Once the answer starts, the stream's idle timeout takes over.
 */
async function fetchWithFirstResponseDeadline(url, init, firstResponseTimeoutMs) {
  const ms = Number(firstResponseTimeoutMs);
  if (!Number.isFinite(ms) || ms <= 0) return fetch(url, init);
  const ctrl = new AbortController();
  const timer = setTimeout(() => {
    ctrl.abort(new DOMException(`The provider did not start answering within ${Math.round(ms / 1000)}s (timed out)`, 'TimeoutError'));
  }, ms);
  try {
    return await fetch(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, ctrl.signal]) : ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

function streamIdleTimeoutMs() {
  const n = Number.parseInt(String(process.env.AI_STREAM_IDLE_TIMEOUT_MS || ''), 10);
  return Number.isFinite(n) && n >= 2000 ? n : 30_000;
}

function interruptedError({ provider, model, source }, detail) {
  return new AIProviderError({
    code: ERROR_CODES.STREAM_INTERRUPTED,
    provider,
    model,
    status: 502,
    message: `Stream ended before the provider finished: ${detail}`,
    retryable: true,
    source,
  });
}

function emptyResponseError({ provider, model, source }, finishReason) {
  return new AIProviderError({
    code: ERROR_CODES.EMPTY_RESPONSE,
    provider,
    model,
    status: 502,
    message: `Provider returned no text (finish reason: ${finishReason || 'unknown'})`,
    retryable: true,
    source,
  });
}

function blockedError({ provider, model, source }, reason) {
  return new AIProviderError({
    code: ERROR_CODES.CONTENT_BLOCKED,
    provider,
    model,
    status: 400,
    message: `Provider safety filter blocked the response (${reason})`,
    retryable: false,
    source,
  });
}

/** A mid-stream `error` event, mapped through the same classifier as an HTTP error. */
function streamEventError({ provider, model, source }, { status, message }) {
  return normalizeProviderError(null, {
    provider,
    model,
    status: status || 502,
    rawMessage: message || 'Provider reported an error mid-stream',
    source,
  });
}

// Finish reasons meaning "the provider refused", per provider.
const BLOCKED_FINISH = new Set(['safety', 'recitation', 'blocklist', 'prohibited_content', 'spii', 'content_filter', 'refusal']);

/** Normalizes every provider's "ran out of output tokens" reason to 'length'. */
function normalizeFinishReason(raw) {
  const r = String(raw || '').toLowerCase();
  if (r === 'max_tokens' || r === 'length') return 'length';
  if (r === 'end_turn' || r === 'stop_sequence' || r === 'stop') return 'stop';
  return r || null;
}

/**
 * Checks a finished completion and returns { text, finishReason, truncated }.
 * Empty text and safety refusals become errors so the pool tries the next
 * candidate instead of handing the agent nothing as if it were an answer.
 */
function settleCompletion(meta, rawText, rawFinish, { allowEmpty = false } = {}) {
  const text = String(rawText || '').trim();
  const finishReason = normalizeFinishReason(rawFinish) || 'stop';
  if (!text && BLOCKED_FINISH.has(finishReason)) throw blockedError(meta, finishReason);
  if (!text && !allowEmpty) throw emptyResponseError(meta, finishReason);
  return { text, finishReason, truncated: finishReason === 'length' };
}

// OpenAI reasoning families (o1/o3/o4…, gpt-5…) take max_completion_tokens and
// only the default temperature; reasoning tokens also count against the budget.
function isOpenAIReasoningModel(model) {
  return /^(o\d|gpt-5)/i.test(String(model || ''));
}

function normalizeMessages({ messages, prompt, systemPrompt }) {
  if (Array.isArray(messages) && messages.length > 0) {
    const out = [];
    let sys = typeof systemPrompt === 'string' && systemPrompt.trim() ? systemPrompt.trim() : '';
    for (const m of messages) {
      if (!m || typeof m !== 'object') continue;
      const role = String(m.role || '').toLowerCase();
      const content = typeof m.content === 'string' ? m.content : '';
      if (!content.trim()) continue;
      if (role === 'system') {
        sys = sys ? `${sys}\n\n${content.trim()}` : content.trim();
      } else if (role === 'assistant' || role === 'model') {
        out.push({ role: 'assistant', content });
      } else {
        out.push({ role: 'user', content });
      }
    }
    if (out.length === 0 && typeof prompt === 'string' && prompt.trim()) {
      out.push({ role: 'user', content: prompt });
    }
    return { systemPrompt: sys, messages: out };
  }
  return {
    systemPrompt: typeof systemPrompt === 'string' ? systemPrompt.trim() : '',
    messages: [{ role: 'user', content: String(prompt || '') }],
  };
}

function extraHeadersForProvider(providerId) {
  if (providerId === 'openrouter') {
    return {
      'HTTP-Referer': process.env.PUBLIC_URL || 'https://magida-production.up.railway.app',
      'X-Title': 'MAGIDA Store AI Agent',
    };
  }
  return {};
}

function extractGeminiText(parts) {
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((p) => p && typeof p.text === 'string' && p.thought !== true)
    .map((p) => p.text)
    .join('');
}

async function readSseEvents(res, onEvent, signal, { idleTimeoutMs = 30_000 } = {}) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const raw = await res.text();
    for (const block of raw.split(/\r?\n\r?\n/)) {
      const dataLines = [];
      let eventName = null;
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
      }
      if (dataLines.length > 0) {
        onEvent({ event: eventName, data: dataLines.join('\n') });
      }
    }
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let buffer = '';
  // A stream that stops sending bytes without closing would otherwise hold the
  // turn until the overall timeout; give up once it has been silent too long.
  const readWithIdleLimit = () =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const err = new Error(`Stream stalled: no data for ${Math.round(idleTimeoutMs / 1000)}s (timed out)`);
        err.name = 'TimeoutError';
        reject(err);
      }, idleTimeoutMs);
      reader.read().then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        (e) => {
          clearTimeout(timer);
          reject(e);
        }
      );
    });

  try {
    while (true) {
      if (signal?.aborted) {
        const err = new Error('Request cancelled');
        err.name = 'AbortError';
        throw err;
      }
      const { value, done } = await readWithIdleLimit();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let sepIdx;
      while ((sepIdx = buffer.search(/\r?\n\r?\n/)) !== -1) {
        const block = buffer.slice(0, sepIdx);
        const matchLen = buffer.slice(sepIdx).startsWith('\r\n\r\n') ? 4 : 2;
        buffer = buffer.slice(sepIdx + matchLen);

        const dataLines = [];
        let eventName = null;
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
        }
        if (dataLines.length > 0) {
          onEvent({ event: eventName, data: dataLines.join('\n') });
        }
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      const dataLines = [];
      let eventName = null;
      for (const line of buffer.split(/\r?\n/)) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
      }
      if (dataLines.length > 0) {
        onEvent({ event: eventName, data: dataLines.join('\n') });
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

// ============================================================================
// GOOGLE GEMINI ADAPTER
// ============================================================================

async function callGemini({
  firstResponseTimeoutMs = null,
  model,
  apiKey,
  messages,
  prompt,
  systemPrompt,
  temperature = 0.2,
  maxTokens = 800,
  responseJson = false,
  googleSearch = false,
  timeoutMs = 16_000,
  signal = null,
  stream = false,
  onDelta = null,
  source = null,
  allowEmpty = false,
}) {
  const norm = normalizeMessages({ messages, prompt, systemPrompt });
  const caps = getModelCapabilities('gemini', model);
  const errMeta = { provider: 'gemini', model, source };
  // Thinking tokens come out of maxOutputTokens, so a small budget can be spent
  // entirely on reasoning and leave no answer; give thinking models headroom.
  const effectiveMaxTokens = caps.thinkingControl ? Math.max(Number(maxTokens) || 800, 2048) : Number(maxTokens) || 800;

  const contents = norm.messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));

  const body = {
    ...(norm.systemPrompt ? { systemInstruction: { parts: [{ text: norm.systemPrompt }] } } : {}),
    contents,
    generationConfig: {
      temperature,
      maxOutputTokens: effectiveMaxTokens,
      ...(responseJson && !googleSearch && caps.jsonMode ? { responseMimeType: 'application/json' } : {}),
    },
    ...(googleSearch ? { tools: [{ google_search: {} }] } : {}),
  };

  const endpoint = stream
    ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`
    : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  let res;
  try {
    res = await fetchWithFirstResponseDeadline(
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(body),
        signal: composeSignal(googleSearch ? Math.max(timeoutMs, 22_000) : timeoutMs, signal),
      },
      stream ? firstResponseTimeoutMs : null
    );
  } catch (err) {
    throw toProviderError(err, { ...errMeta, signal });
  }

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw normalizeProviderError(null, {
      provider: 'gemini',
      model,
      status: res.status,
      headers: res.headers,
      rawMessage: errorBodyMessage(data, `HTTP ${res.status}`),
      errorBody: data,
      source,
    });
  }

  if (stream) {
    let fullText = '';
    let usage = null;
    let finishReason = null;
    const sources = [];

    try {
      await readSseEvents(
        res,
        ({ data }) => {
          if (!data || data === '[DONE]') return;
          let parsed;
          try {
            parsed = JSON.parse(data);
          } catch {
            return;
          }
          if (parsed?.error) {
            throw streamEventError(errMeta, {
              status: Number(parsed.error.code) || 502,
              message: parsed.error.message || parsed.error.status,
            });
          }
          if (parsed?.promptFeedback?.blockReason) {
            throw blockedError(errMeta, String(parsed.promptFeedback.blockReason).toLowerCase());
          }
          const candidate = parsed?.candidates?.[0];
          const delta = extractGeminiText(candidate?.content?.parts);
          if (delta) {
            fullText += delta;
            if (typeof onDelta === 'function') onDelta(delta);
          }
          if (candidate?.finishReason) finishReason = String(candidate.finishReason).toLowerCase();
          if (parsed?.usageMetadata) usage = geminiUsage(parsed.usageMetadata);
          const chunks = candidate?.groundingMetadata?.groundingChunks || [];
          for (const c of chunks) {
            if (c?.web?.uri && /^https?:\/\//i.test(c.web.uri)) {
              sources.push({ title: String(c.web.title || c.web.uri).slice(0, 140), url: c.web.uri });
            }
          }
        },
        signal,
        { idleTimeoutMs: streamIdleTimeoutMs() }
      );
    } catch (err) {
      throw toProviderError(err, { ...errMeta, signal });
    }
    if (!finishReason) throw interruptedError(errMeta, 'no finishReason received');
    const settled = settleCompletion(errMeta, fullText, finishReason, { allowEmpty });
    return { ...settled, usage, model, provider: 'gemini', sources: sources.slice(0, 8) };
  }

  const data = await res.json().catch(() => ({}));
  if (data?.promptFeedback?.blockReason && !data?.candidates?.length) {
    throw blockedError(errMeta, String(data.promptFeedback.blockReason).toLowerCase());
  }
  const candidate = data?.candidates?.[0];
  const usage = data?.usageMetadata ? geminiUsage(data.usageMetadata) : null;
  const settled = settleCompletion(errMeta, extractGeminiText(candidate?.content?.parts), candidate?.finishReason || 'stop', { allowEmpty });
  const sources = (candidate?.groundingMetadata?.groundingChunks || [])
    .map((c) => c?.web)
    .filter((w) => w && typeof w.uri === 'string' && /^https?:\/\//i.test(w.uri))
    .map((w) => ({ title: String(w.title || w.uri).slice(0, 140), url: w.uri }))
    .slice(0, 8);

  return {
    ...settled,
    usage,
    model,
    provider: 'gemini',
    sources,
  };
}

/** Gemini bills thinking tokens as output, so count them with the answer. */
function geminiUsage(meta) {
  const prompt = Number(meta.promptTokenCount) || 0;
  const completion = (Number(meta.candidatesTokenCount) || 0) + (Number(meta.thoughtsTokenCount) || 0);
  return { promptTokens: prompt, completionTokens: completion, totalTokens: Number(meta.totalTokenCount) || prompt + completion };
}

async function callGeminiVision({
  model,
  apiKey,
  prompt,
  systemPrompt,
  imageBase64,
  mimeType = 'image/jpeg',
  temperature = 0.1,
  maxTokens = 2048,
  responseJson = true,
  timeoutMs = 25_000,
  signal = null,
  source = null,
}) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const caps = getModelCapabilities('gemini', model);
  const body = {
    ...(systemPrompt ? { systemInstruction: { parts: [{ text: systemPrompt }] } } : {}),
    contents: [
      {
        role: 'user',
        parts: [
          { text: String(prompt || '') },
          { inlineData: { mimeType, data: imageBase64 } },
        ],
      },
    ],
    generationConfig: {
      temperature,
      maxOutputTokens: caps.thinkingControl ? Math.max(Number(maxTokens) || 2048, 2560) : Number(maxTokens) || 2048,
      ...(responseJson && caps.jsonMode ? { responseMimeType: 'application/json' } : {}),
    },
  };

  let res;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
      signal: composeSignal(timeoutMs, signal),
    });
  } catch (err) {
    throw toProviderError(err, { provider: 'gemini', model, source, signal });
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw normalizeProviderError(null, {
      provider: 'gemini',
      model,
      status: res.status,
      headers: res.headers,
      rawMessage: errorBodyMessage(data, `HTTP ${res.status}`),
      errorBody: data,
      source,
    });
  }
  const settled = settleCompletion({ provider: 'gemini', model, source }, extractGeminiText(data?.candidates?.[0]?.content?.parts), data?.candidates?.[0]?.finishReason || 'stop');
  const usage = data?.usageMetadata ? geminiUsage(data.usageMetadata) : null;
  return { text: settled.text, usage, model, provider: 'gemini' };
}

// ============================================================================
// ANTHROPIC CLAUDE ADAPTER
// ============================================================================

async function callAnthropic({
  firstResponseTimeoutMs = null,
  model,
  apiKey,
  messages,
  prompt,
  systemPrompt,
  temperature = 0.2,
  maxTokens = 1024,
  responseJson = false,
  timeoutMs = 20_000,
  signal = null,
  stream = false,
  onDelta = null,
  source = null,
  allowEmpty = false,
}) {
  const meta = getProviderMeta('anthropic');
  const errMeta = { provider: 'anthropic', model, source };
  const norm = normalizeMessages({ messages, prompt, systemPrompt });
  const sysText = responseJson
    ? `${norm.systemPrompt ? `${norm.systemPrompt}\n\n` : ''}Respond with STRICT valid JSON only (no markdown code fences or commentary).`
    : norm.systemPrompt;

  // Anthropic requires alternating user/assistant turns starting with user.
  const anthMessages = [];
  for (const m of norm.messages) {
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    if (anthMessages.length === 0 && role === 'assistant') continue;
    const prev = anthMessages[anthMessages.length - 1];
    if (prev && prev.role === role) {
      prev.content = `${prev.content}\n\n${m.content}`;
    } else {
      anthMessages.push({ role, content: m.content });
    }
  }
  if (anthMessages.length === 0) {
    anthMessages.push({ role: 'user', content: String(prompt || 'Hello') });
  }

  const body = {
    model,
    max_tokens: Math.max(16, Math.min(Number(maxTokens) || 1024, 8192)),
    temperature,
    ...(sysText ? { system: sysText } : {}),
    messages: anthMessages,
    ...(stream ? { stream: true } : {}),
  };

  let res;
  try {
    res = await fetchWithFirstResponseDeadline(
      meta.baseUrl,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': meta.anthropicVersion,
        },
        body: JSON.stringify(body),
        signal: composeSignal(timeoutMs, signal),
      },
      stream ? firstResponseTimeoutMs : null
    );
  } catch (err) {
    throw toProviderError(err, { ...errMeta, signal });
  }

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw normalizeProviderError(null, {
      provider: 'anthropic',
      model,
      status: res.status,
      headers: res.headers,
      rawMessage: errorBodyMessage(data, `HTTP ${res.status}`),
      errorBody: data,
      source,
    });
  }

  if (stream) {
    let fullText = '';
    let promptTokens = 0;
    let completionTokens = 0;
    let finishReason = null;
    let sawMessageStop = false;

    try {
      await readSseEvents(
        res,
        ({ data }) => {
          if (!data || data === '[DONE]') return;
          let parsed;
          try {
            parsed = JSON.parse(data);
          } catch {
            return;
          }
          if (parsed.type === 'error') {
            // e.g. {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}
            const errType = String(parsed.error?.type || '');
            const status =
              errType === 'overloaded_error' ? 529 : errType === 'rate_limit_error' ? 429 : errType === 'api_error' ? 500 : errType === 'authentication_error' ? 401 : 400;
            throw streamEventError(errMeta, { status, message: parsed.error?.message || errType });
          }
          if (parsed.type === 'message_stop') sawMessageStop = true;
          if (parsed.type === 'message_start' && parsed.message?.usage) {
            promptTokens = Number(parsed.message.usage.input_tokens) || 0;
          } else if (parsed.type === 'content_block_delta' && parsed.delta?.type === 'text_delta' && typeof parsed.delta.text === 'string') {
            fullText += parsed.delta.text;
            if (typeof onDelta === 'function') onDelta(parsed.delta.text);
          } else if (parsed.type === 'message_delta') {
            if (parsed.delta?.stop_reason) finishReason = String(parsed.delta.stop_reason);
            if (parsed.usage?.output_tokens) completionTokens = Number(parsed.usage.output_tokens) || completionTokens;
          }
        },
        signal,
        { idleTimeoutMs: streamIdleTimeoutMs() }
      );
    } catch (err) {
      throw toProviderError(err, { ...errMeta, signal });
    }
    if (!finishReason && !sawMessageStop) throw interruptedError(errMeta, 'no message_stop received');

    const usage =
      promptTokens || completionTokens
        ? { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens }
        : null;
    const settled = settleCompletion(errMeta, fullText, finishReason || 'end_turn', { allowEmpty });
    return { ...settled, usage, model, provider: 'anthropic' };
  }

  const data = await res.json().catch(() => ({}));
  const settled = settleCompletion(
    errMeta,
    (Array.isArray(data?.content) ? data.content : [])
      .filter((b) => b?.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join(''),
    data?.stop_reason || 'end_turn',
    { allowEmpty }
  );
  const usage = data?.usage
    ? {
        promptTokens: Number(data.usage.input_tokens) || 0,
        completionTokens: Number(data.usage.output_tokens) || 0,
        totalTokens: (Number(data.usage.input_tokens) || 0) + (Number(data.usage.output_tokens) || 0),
      }
    : null;
  return {
    ...settled,
    usage,
    model,
    provider: 'anthropic',
  };
}

async function callAnthropicVision({
  model,
  apiKey,
  prompt,
  systemPrompt,
  imageBase64,
  mimeType = 'image/jpeg',
  temperature = 0.1,
  maxTokens = 2048,
  timeoutMs = 25_000,
  signal = null,
  source = null,
}) {
  const meta = getProviderMeta('anthropic');
  const safeMediaType = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(mimeType)
    ? mimeType
    : 'image/jpeg';

  const body = {
    model,
    max_tokens: Math.max(64, Math.min(Number(maxTokens) || 2048, 8192)),
    temperature,
    ...(systemPrompt ? { system: `${systemPrompt}\n\nRespond with STRICT valid JSON only.` } : {}),
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: { type: 'base64', media_type: safeMediaType, data: imageBase64 },
          },
          { type: 'text', text: String(prompt || '') },
        ],
      },
    ],
  };

  let res;
  try {
    res = await fetch(meta.baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': meta.anthropicVersion,
      },
      body: JSON.stringify(body),
      signal: composeSignal(timeoutMs, signal),
    });
  } catch (err) {
    throw toProviderError(err, { provider: 'anthropic', model, source, signal });
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw normalizeProviderError(null, {
      provider: 'anthropic',
      model,
      status: res.status,
      headers: res.headers,
      rawMessage: errorBodyMessage(data, `HTTP ${res.status}`),
      errorBody: data,
      source,
    });
  }
  const { text } = settleCompletion(
    { provider: 'anthropic', model, source },
    (Array.isArray(data?.content) ? data.content : [])
      .filter((b) => b?.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join(''),
    data?.stop_reason || 'end_turn'
  );
  const usage = data?.usage
    ? {
        promptTokens: Number(data.usage.input_tokens) || 0,
        completionTokens: Number(data.usage.output_tokens) || 0,
        totalTokens: (Number(data.usage.input_tokens) || 0) + (Number(data.usage.output_tokens) || 0),
      }
    : null;
  return { text, usage, model, provider: 'anthropic' };
}

// ============================================================================
// OPENAI & OPENAI-COMPATIBLE ADAPTER (OpenAI, Groq, OpenRouter, Cerebras, Mistral, GitHub)
// ============================================================================

async function callOpenAICompatible({
  firstResponseTimeoutMs = null,
  provider,
  model,
  apiKey,
  messages,
  prompt,
  systemPrompt,
  temperature = 0.2,
  maxTokens = 800,
  responseJson = false,
  timeoutMs = 16_000,
  signal = null,
  stream = false,
  onDelta = null,
  extraHeaders = {},
  source = null,
  allowEmpty = false,
}) {
  const meta = getProviderMeta(provider);
  if (!meta) {
    throw new AIProviderError({
      code: ERROR_CODES.BAD_REQUEST,
      provider,
      model,
      status: 400,
      message: `Unsupported provider: ${provider}`,
      source,
    });
  }

  const caps = getModelCapabilities(meta.id, model);
  if (stream && responseJson && caps.jsonMode && meta.id !== 'openai') {
    // A streamed JSON step. OpenAI keeps JSON mode while streaming; the other
    // OpenAI-style providers are not all documented to, so the step is asked
    // for whole, in JSON mode, and passed on in one piece.
    const whole = await callOpenAICompatible({
      provider,
      model,
      apiKey,
      messages,
      prompt,
      systemPrompt,
      temperature,
      maxTokens,
      responseJson,
      timeoutMs: Math.min(Number(timeoutMs) || 30_000, 30_000),
      signal,
      stream: false,
      extraHeaders,
      source,
      allowEmpty,
    });
    if (typeof onDelta === 'function' && whole.text) onDelta(whole.text);
    return whole;
  }
  const norm = normalizeMessages({ messages, prompt, systemPrompt });
  const chatMessages = [];
  if (norm.systemPrompt) {
    chatMessages.push({ role: 'system', content: norm.systemPrompt });
  }
  for (const m of norm.messages) {
    chatMessages.push({ role: m.role, content: m.content });
  }

  const errMeta = { provider: meta.id, model, source };
  const useJsonFormat = Boolean(responseJson && caps.jsonMode && (!stream || meta.id === 'openai'));
  const body = {
    model,
    messages: chatMessages,
    ...openAITokenAndSamplingParams(meta.id, model, { temperature, maxTokens: Number(maxTokens) || 800 }),
    ...(useJsonFormat ? { response_format: { type: 'json_object' } } : {}),
    ...(stream ? { stream: true, ...(meta.id === 'openai' ? { stream_options: { include_usage: true } } : {}) } : {}),
  };

  let res;
  try {
    res = await fetchWithFirstResponseDeadline(
      meta.baseUrl,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          ...extraHeadersForProvider(meta.id),
          ...extraHeaders,
        },
        body: JSON.stringify(body),
        signal: composeSignal(timeoutMs, signal),
      },
      stream ? firstResponseTimeoutMs : null
    );
  } catch (err) {
    throw toProviderError(err, { ...errMeta, signal });
  }

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw normalizeProviderError(null, {
      provider: meta.id,
      model,
      status: res.status,
      headers: res.headers,
      rawMessage: errorBodyMessage(data, `HTTP ${res.status}`),
      errorBody: data,
      source,
    });
  }

  if (stream) {
    let fullText = '';
    let usage = null;
    let finishReason = null;
    let sawDone = false;

    try {
      await readSseEvents(
        res,
        ({ data }) => {
          if (data === '[DONE]') {
            sawDone = true;
            return;
          }
          if (!data) return;
          let parsed;
          try {
            parsed = JSON.parse(data);
          } catch {
            return;
          }
          if (parsed?.error) {
            // OpenAI-style mid-stream failure: data: {"error":{"message":"...","type":"server_error"}}
            const code = String(parsed.error.code || parsed.error.type || '');
            throw streamEventError(errMeta, {
              status: /rate_limit/.test(code) ? 429 : Number(parsed.error.status) || 502,
              message: parsed.error.message || code,
            });
          }
          const choice = parsed?.choices?.[0];
          const delta = choice?.delta?.content;
          if (typeof delta === 'string' && delta.length > 0) {
            fullText += delta;
            if (typeof onDelta === 'function') onDelta(delta);
          }
          if (choice?.finish_reason) finishReason = String(choice.finish_reason);
          if (parsed?.usage) {
            usage = {
              promptTokens: Number(parsed.usage.prompt_tokens) || 0,
              completionTokens: Number(parsed.usage.completion_tokens) || 0,
              totalTokens: Number(parsed.usage.total_tokens) || 0,
            };
          }
        },
        signal,
        { idleTimeoutMs: streamIdleTimeoutMs() }
      );
    } catch (err) {
      throw toProviderError(err, { ...errMeta, signal });
    }
    if (!finishReason && !sawDone) throw interruptedError(errMeta, 'no finish_reason or [DONE] received');

    const settled = settleCompletion(errMeta, fullText, finishReason || 'stop', { allowEmpty });
    return { ...settled, usage, model, provider: meta.id };
  }

  const data = await res.json().catch(() => ({}));
  const settled = settleCompletion(
    errMeta,
    String(data?.choices?.[0]?.message?.content || ''),
    data?.choices?.[0]?.finish_reason || 'stop',
    { allowEmpty }
  );
  const usage = data?.usage
    ? {
        promptTokens: Number(data.usage.prompt_tokens) || 0,
        completionTokens: Number(data.usage.completion_tokens) || 0,
        totalTokens: Number(data.usage.total_tokens) || 0,
      }
    : null;
  return {
    ...settled,
    usage,
    model,
    provider: meta.id,
  };
}

/**
 * Output-budget and sampling parameters per provider and model family.
 * OpenAI deprecated max_tokens in favour of max_completion_tokens, and its
 * reasoning families reject max_tokens and any non-default temperature outright;
 * their reasoning tokens also come out of the budget, so they get headroom.
 * OpenAI-compatible third parties (Groq, Mistral, OpenRouter...) keep max_tokens.
 */
function openAITokenAndSamplingParams(providerId, model, { temperature, maxTokens }) {
  if (providerId !== 'openai') return { temperature, max_tokens: maxTokens };
  if (isOpenAIReasoningModel(model)) return { max_completion_tokens: Math.max(maxTokens, 4096) };
  return { temperature, max_completion_tokens: maxTokens };
}

async function callOpenAICompatibleVision({
  provider,
  model,
  apiKey,
  prompt,
  systemPrompt,
  imageBase64,
  mimeType = 'image/jpeg',
  temperature = 0.1,
  maxTokens = 2048,
  responseJson = true,
  timeoutMs = 25_000,
  signal = null,
  extraHeaders = {},
  source = null,
}) {
  const meta = getProviderMeta(provider);
  const caps = getModelCapabilities(meta.id, model);
  if (!caps.vision) {
    throw new AIProviderError({
      code: ERROR_CODES.MODEL_UNSUPPORTED,
      provider: meta.id,
      model,
      status: 400,
      message: `${meta.name} model ${model} does not support image inputs.`,
      source,
    });
  }

  const messages = [];
  if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
  messages.push({
    role: 'user',
    content: [
      { type: 'text', text: String(prompt || '') },
      { type: 'image_url', image_url: { url: `data:${mimeType};base64,${imageBase64}` } },
    ],
  });

  const body = {
    model,
    messages,
    ...openAITokenAndSamplingParams(meta.id, model, { temperature, maxTokens: Number(maxTokens) || 2048 }),
    ...(responseJson && caps.jsonMode ? { response_format: { type: 'json_object' } } : {}),
  };

  let res;
  try {
    res = await fetch(meta.baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        ...extraHeadersForProvider(meta.id),
        ...extraHeaders,
      },
      body: JSON.stringify(body),
      signal: composeSignal(timeoutMs, signal),
    });
  } catch (err) {
    throw toProviderError(err, { provider: meta.id, model, source, signal });
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw normalizeProviderError(null, {
      provider: meta.id,
      model,
      status: res.status,
      headers: res.headers,
      rawMessage: errorBodyMessage(data, `HTTP ${res.status}`),
      errorBody: data,
      source,
    });
  }
  const { text } = settleCompletion({ provider: meta.id, model, source }, String(data?.choices?.[0]?.message?.content || ''), data?.choices?.[0]?.finish_reason || 'stop');
  const usage = data?.usage
    ? {
        promptTokens: Number(data.usage.prompt_tokens) || 0,
        completionTokens: Number(data.usage.completion_tokens) || 0,
        totalTokens: Number(data.usage.total_tokens) || 0,
      }
    : null;
  return { text, usage, model, provider: meta.id };
}

// ============================================================================
// PUBLIC UNIFIED INTERFACE
// ============================================================================

async function complete(options) {
  const providerId = normalizeProviderId(options?.provider);
  if (!providerId) {
    throw new AIProviderError({
      code: ERROR_CODES.BAD_REQUEST,
      provider: String(options?.provider || 'unknown'),
      status: 400,
      message: `Unsupported AI provider: ${options?.provider}`,
    });
  }
  const meta = getProviderMeta(providerId);
  const model = options.model || meta.defaultModel;

  if (providerId === 'gemini') {
    return callGemini({ ...options, model, stream: false });
  }
  if (providerId === 'anthropic') {
    return callAnthropic({ ...options, model, stream: false });
  }
  return callOpenAICompatible({ ...options, provider: providerId, model, stream: false });
}

async function stream(options) {
  const providerId = normalizeProviderId(options?.provider);
  if (!providerId) {
    throw new AIProviderError({
      code: ERROR_CODES.BAD_REQUEST,
      provider: String(options?.provider || 'unknown'),
      status: 400,
      message: `Unsupported AI provider: ${options?.provider}`,
    });
  }
  const meta = getProviderMeta(providerId);
  const model = options.model || meta.defaultModel;

  if (providerId === 'gemini') {
    return callGemini({ ...options, model, stream: true });
  }
  if (providerId === 'anthropic') {
    return callAnthropic({ ...options, model, stream: true });
  }
  return callOpenAICompatible({ ...options, provider: providerId, model, stream: true });
}

async function completeVision(options) {
  const providerId = normalizeProviderId(options?.provider);
  if (!providerId) {
    throw new AIProviderError({
      code: ERROR_CODES.BAD_REQUEST,
      provider: String(options?.provider || 'unknown'),
      status: 400,
      message: `Unsupported AI provider: ${options?.provider}`,
    });
  }
  const meta = getProviderMeta(providerId);
  const model = options.model || meta.defaultVisionModel;
  if (!model) {
    throw new AIProviderError({
      code: ERROR_CODES.MODEL_UNSUPPORTED,
      provider: providerId,
      model: null,
      status: 400,
      message: `${meta.name} does not support vision/image inputs.`,
    });
  }

  if (providerId === 'gemini') {
    return callGeminiVision({ ...options, model });
  }
  if (providerId === 'anthropic') {
    return callAnthropicVision({ ...options, model });
  }
  return callOpenAICompatibleVision({ ...options, provider: providerId, model });
}

async function validateKey({ provider, apiKey, model = null, signal = null }) {
  const providerId = normalizeProviderId(provider);
  if (!providerId) {
    return { ok: false, code: ERROR_CODES.BAD_REQUEST, error: 'Unsupported provider' };
  }
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey || cleanKey.length < 8) {
    return {
      ok: false,
      provider: providerId,
      code: ERROR_CODES.INVALID_KEY,
      error: 'API key looks too short or empty',
      userMessage: 'Please enter a valid API key.',
    };
  }

  const meta = getProviderMeta(providerId);
  const candidateModels = model
    ? [model]
    : meta.models
        .filter((m) => m.tier === 'fast' || m.id === meta.defaultModel)
        .map((m) => m.id)
        .concat(meta.models.map((m) => m.id))
        .filter((v, i, arr) => arr.indexOf(v) === i)
        .slice(0, 3);

  const startedAt = Date.now();
  let lastErr = null;
  for (const candidateModel of candidateModels) {
    try {
      await complete({
        provider: providerId,
        model: candidateModel,
        apiKey: cleanKey,
        prompt: 'Reply with OK',
        temperature: 0,
        maxTokens: 16,
        timeoutMs: 20_000,
        signal,
        source: 'validation',
        // A key is valid once the provider accepts the call; a reasoning model may
        // legitimately spend this tiny budget thinking and return no text.
        allowEmpty: true,
      });
      return {
        ok: true,
        provider: providerId,
        model: candidateModel,
        latencyMs: Date.now() - startedAt,
      };
    } catch (err) {
      lastErr = normalizeProviderError(err, { provider: providerId, model: candidateModel });
      // Auth, billing, or rate-limit errors apply to the whole key — stop immediately
      if (
        lastErr.code === ERROR_CODES.INVALID_KEY ||
        lastErr.code === ERROR_CODES.UNAUTHORIZED ||
        lastErr.code === ERROR_CODES.QUOTA_EXCEEDED ||
        lastErr.code === ERROR_CODES.RATE_LIMITED ||
        lastErr.code === ERROR_CODES.CANCELLED
      ) {
        break;
      }
    }
  }

  return {
    ok: false,
    provider: providerId,
    model: lastErr?.model || candidateModels[0] || null,
    code: lastErr?.code || ERROR_CODES.PROVIDER_UNAVAILABLE,
    status: lastErr?.status || 400,
    error: lastErr?.message || 'API key validation failed',
    userMessage: lastErr?.userMessage || 'Could not validate API key.',
    latencyMs: Date.now() - startedAt,
  };
}

module.exports = {
  complete,
  stream,
  completeVision,
  validateKey,
  composeSignal,
  readSseEvents,
  isOpenAIReasoningModel,
  toProviderError,
};
