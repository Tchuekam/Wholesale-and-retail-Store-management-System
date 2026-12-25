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
const { AIProviderError, ERROR_CODES, normalizeProviderError } = require('./errors');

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

async function readSseEvents(res, onEvent, signal) {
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

  try {
    while (true) {
      if (signal?.aborted) {
        const err = new Error('Request cancelled');
        err.name = 'AbortError';
        throw err;
      }
      const { value, done } = await reader.read();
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
}) {
  const norm = normalizeMessages({ messages, prompt, systemPrompt });
  const caps = getModelCapabilities('gemini', model);
  const effectiveMaxTokens = caps.thinkingControl ? Math.max(Number(maxTokens) || 800, 1024) : Number(maxTokens) || 800;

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
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
      signal: composeSignal(googleSearch ? Math.max(timeoutMs, 22_000) : timeoutMs, signal),
    });
  } catch (err) {
    throw normalizeProviderError(err, { provider: 'gemini', model, source });
  }

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const rawMsg = data?.error?.message || data?.error?.status || `HTTP ${res.status}`;
    throw normalizeProviderError(null, {
      provider: 'gemini',
      model,
      status: res.status,
      headers: res.headers,
      rawMessage: rawMsg,
      source,
    });
  }

  if (stream) {
    let fullText = '';
    let usage = null;
    let finishReason = 'stop';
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
          const candidate = parsed?.candidates?.[0];
          const delta = extractGeminiText(candidate?.content?.parts);
          if (delta) {
            fullText += delta;
            if (typeof onDelta === 'function') onDelta(delta);
          }
          if (candidate?.finishReason) finishReason = String(candidate.finishReason).toLowerCase();
          if (parsed?.usageMetadata) {
            usage = {
              promptTokens: Number(parsed.usageMetadata.promptTokenCount) || 0,
              completionTokens: Number(parsed.usageMetadata.candidatesTokenCount) || 0,
              totalTokens: Number(parsed.usageMetadata.totalTokenCount) || 0,
            };
          }
          const chunks = candidate?.groundingMetadata?.groundingChunks || [];
          for (const c of chunks) {
            if (c?.web?.uri && /^https?:\/\//i.test(c.web.uri)) {
              sources.push({ title: String(c.web.title || c.web.uri).slice(0, 140), url: c.web.uri });
            }
          }
        },
        signal
      );
    } catch (err) {
      throw normalizeProviderError(err, { provider: 'gemini', model, source });
    }

    return { text: fullText.trim(), usage, finishReason, model, provider: 'gemini', sources: sources.slice(0, 8) };
  }

  const data = await res.json().catch(() => ({}));
  const candidate = data?.candidates?.[0];
  const text = extractGeminiText(candidate?.content?.parts).trim();
  const usage = data?.usageMetadata
    ? {
        promptTokens: Number(data.usageMetadata.promptTokenCount) || 0,
        completionTokens: Number(data.usageMetadata.candidatesTokenCount) || 0,
        totalTokens: Number(data.usageMetadata.totalTokenCount) || 0,
      }
    : null;
  const sources = (candidate?.groundingMetadata?.groundingChunks || [])
    .map((c) => c?.web)
    .filter((w) => w && typeof w.uri === 'string' && /^https?:\/\//i.test(w.uri))
    .map((w) => ({ title: String(w.title || w.uri).slice(0, 140), url: w.uri }))
    .slice(0, 8);

  return {
    text,
    usage,
    finishReason: String(candidate?.finishReason || 'stop').toLowerCase(),
    model,
    provider: 'gemini',
    sources,
  };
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
    throw normalizeProviderError(err, { provider: 'gemini', model, source });
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw normalizeProviderError(null, {
      provider: 'gemini',
      model,
      status: res.status,
      headers: res.headers,
      rawMessage: data?.error?.message || data?.error?.status || `HTTP ${res.status}`,
      source,
    });
  }
  const text = extractGeminiText(data?.candidates?.[0]?.content?.parts).trim();
  const usage = data?.usageMetadata
    ? {
        promptTokens: Number(data.usageMetadata.promptTokenCount) || 0,
        completionTokens: Number(data.usageMetadata.candidatesTokenCount) || 0,
        totalTokens: Number(data.usageMetadata.totalTokenCount) || 0,
      }
    : null;
  return { text, usage, model, provider: 'gemini' };
}

// ============================================================================
// ANTHROPIC CLAUDE ADAPTER
// ============================================================================

async function callAnthropic({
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
}) {
  const meta = getProviderMeta('anthropic');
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
    throw normalizeProviderError(err, { provider: 'anthropic', model, source });
  }

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const rawMsg = data?.error?.message || data?.error?.type || `HTTP ${res.status}`;
    throw normalizeProviderError(null, {
      provider: 'anthropic',
      model,
      status: res.status,
      headers: res.headers,
      rawMessage: rawMsg,
      source,
    });
  }

  if (stream) {
    let fullText = '';
    let promptTokens = 0;
    let completionTokens = 0;
    let finishReason = 'stop';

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
        signal
      );
    } catch (err) {
      throw normalizeProviderError(err, { provider: 'anthropic', model, source });
    }

    const usage =
      promptTokens || completionTokens
        ? { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens }
        : null;
    return { text: fullText.trim(), usage, finishReason, model, provider: 'anthropic' };
  }

  const data = await res.json().catch(() => ({}));
  const text = (Array.isArray(data?.content) ? data.content : [])
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('')
    .trim();
  const usage = data?.usage
    ? {
        promptTokens: Number(data.usage.input_tokens) || 0,
        completionTokens: Number(data.usage.output_tokens) || 0,
        totalTokens: (Number(data.usage.input_tokens) || 0) + (Number(data.usage.output_tokens) || 0),
      }
    : null;
  return {
    text,
    usage,
    finishReason: String(data?.stop_reason || 'end_turn'),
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
    throw normalizeProviderError(err, { provider: 'anthropic', model, source });
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw normalizeProviderError(null, {
      provider: 'anthropic',
      model,
      status: res.status,
      headers: res.headers,
      rawMessage: data?.error?.message || data?.error?.type || `HTTP ${res.status}`,
      source,
    });
  }
  const text = (Array.isArray(data?.content) ? data.content : [])
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('')
    .trim();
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
  const norm = normalizeMessages({ messages, prompt, systemPrompt });
  const chatMessages = [];
  if (norm.systemPrompt) {
    chatMessages.push({ role: 'system', content: norm.systemPrompt });
  }
  for (const m of norm.messages) {
    chatMessages.push({ role: m.role, content: m.content });
  }

  const useJsonFormat = Boolean(responseJson && caps.jsonMode && !stream);
  const body = {
    model,
    messages: chatMessages,
    temperature,
    max_tokens: Number(maxTokens) || 800,
    ...(useJsonFormat ? { response_format: { type: 'json_object' } } : {}),
    ...(stream ? { stream: true, ...(meta.id === 'openai' ? { stream_options: { include_usage: true } } : {}) } : {}),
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
    throw normalizeProviderError(err, { provider: meta.id, model, source });
  }

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const rawMsg = data?.error?.message || data?.message || `HTTP ${res.status}`;
    throw normalizeProviderError(null, {
      provider: meta.id,
      model,
      status: res.status,
      headers: res.headers,
      rawMessage: rawMsg,
      source,
    });
  }

  if (stream) {
    let fullText = '';
    let usage = null;
    let finishReason = 'stop';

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
        signal
      );
    } catch (err) {
      throw normalizeProviderError(err, { provider: meta.id, model, source });
    }

    return { text: fullText.trim(), usage, finishReason, model, provider: meta.id };
  }

  const data = await res.json().catch(() => ({}));
  const text = String(data?.choices?.[0]?.message?.content || '').trim();
  const usage = data?.usage
    ? {
        promptTokens: Number(data.usage.prompt_tokens) || 0,
        completionTokens: Number(data.usage.completion_tokens) || 0,
        totalTokens: Number(data.usage.total_tokens) || 0,
      }
    : null;
  return {
    text,
    usage,
    finishReason: String(data?.choices?.[0]?.finish_reason || 'stop'),
    model,
    provider: meta.id,
  };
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
    temperature,
    max_tokens: Number(maxTokens) || 2048,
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
    throw normalizeProviderError(err, { provider: meta.id, model, source });
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw normalizeProviderError(null, {
      provider: meta.id,
      model,
      status: res.status,
      headers: res.headers,
      rawMessage: data?.error?.message || data?.message || `HTTP ${res.status}`,
      source,
    });
  }
  const text = String(data?.choices?.[0]?.message?.content || '').trim();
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
        timeoutMs: 12_000,
        signal,
        source: 'validation',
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
};
