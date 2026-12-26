/**
 * Wire-accurate local stand-ins for the OpenAI, Anthropic and Google Gemini APIs.
 *
 * The agent suites cannot reach the real providers from CI, so these servers
 * speak each provider's actual HTTP protocol instead of a simplified one:
 *
 *   OpenAI     POST /openai/v1/chat/completions             Bearer auth, JSON or SSE
 *   Anthropic  POST /anthropic/v1/messages                  x-api-key + anthropic-version, JSON or SSE
 *   Gemini     POST /gemini/v1beta/models/{m}:generateContent           x-goog-api-key, JSON
 *              POST /gemini/v1beta/models/{m}:streamGenerateContent?alt=sse   SSE with \r\n framing
 *
 * Each one also enforces the request rules the real API enforces and that an
 * adapter could break without noticing: OpenAI's json_object mode needs the
 * word "json" in the messages, OpenAI reasoning models refuse max_tokens and a
 * non-default temperature, Anthropic needs alternating turns that start with a
 * user turn, a required max_tokens and the version header, Gemini only accepts
 * the roles "user" and "model". Errors use each provider's real status codes
 * and body shapes (Gemini reports a bad key as HTTP 400, Anthropic an overload
 * as HTTP 529, and so on).
 *
 * Behaviour is chosen by the API key, so a test can reproduce provider failures
 * without reaching into the server:
 *
 *   ...revoked...    rejected key (401, or Gemini's 400 API_KEY_INVALID)
 *   ...quota...      billing quota exhausted (Gemini: the free tier's daily
 *                    allowance for the model, in the body Google sent a real
 *                    request on 26 Dec 2026)
 *   ...ratelimit...  429 with a Retry-After header (Gemini: the per-minute
 *                    allowance, same body shape, no header, as Google does)
 *   ...down...       upstream outage (5xx / 529)
 *   anything else    a working key
 *
 * setModelBehaviour(model, behaviour) gives one model those behaviours (and
 * 'busy': Gemini's 503 "high demand") whatever the key, the way Google limits
 * each model of a key separately.
 *
 * and, per request, by a queue of scripted turns (`enqueue`), falling back to a
 * small deterministic "brain" that behaves like an agent model: it asks for a
 * store tool when it sees a request it recognises, and once it is shown the
 * tool's observation it answers with the figures it was given.
 */
import http from 'node:http';
import crypto from 'node:crypto';

const REASONING_OPENAI = /^(o\d|gpt-5)/i;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

/**
 * Google's quota 429. Per day, this is the body a real free-tier key got on
 * 26 Dec 2026 (only the model varies); per minute, the same shape with the
 * per-minute quota id and a short delay. Both say "You exceeded your current
 * quota"; only the details tell them apart. Google sends no Retry-After header.
 */
function geminiQuotaBody(model, scope) {
  const perDay = scope === 'day';
  const description = perDay
    ? 'Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits.'
    : 'Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits.';
  const limit = perDay ? 20 : 5;
  const retryIn = perDay ? '18h2m37.466067507s' : '2.1s';
  return {
    error: {
      code: 429,
      message: `You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://aistudio.google.com/rate-limit. \n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: ${limit}, model: ${model}, description: ${description}\nPlease retry in ${retryIn}.`,
      status: 'RESOURCE_EXHAUSTED',
      details: [
        { '@type': 'type.googleapis.com/google.rpc.Help', links: [{ description: 'Learn more about Gemini API quotas', url: 'https://aistudio.google.com/docs/rate-limits' }] },
        {
          '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
          violations: [
            {
              description,
              quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests',
              quotaId: perDay ? 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' : 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier',
              quotaDimensions: { model, location: 'global' },
              quotaValue: String(limit),
            },
          ],
        },
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: perDay ? '64957s' : '2s' },
      ],
    },
  };
}

function keyBehaviour(key) {
  const k = String(key || '');
  if (!k) return 'missing';
  if (k.includes('revoked')) return 'revoked';
  if (k.includes('quota')) return 'quota';
  if (k.includes('ratelimit')) return 'ratelimit';
  if (k.includes('down')) return 'down';
  return 'ok';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Text of everything the model was shown, whatever the provider's message shape. */
function flattenPrompt(provider, body) {
  const parts = [];
  const pushContent = (c) => {
    if (typeof c === 'string') parts.push(c);
    else if (Array.isArray(c)) for (const b of c) if (b && typeof b.text === 'string') parts.push(b.text);
  };
  if (provider === 'openai') {
    for (const m of body.messages || []) pushContent(m.content);
  } else if (provider === 'anthropic') {
    pushContent(body.system);
    for (const m of body.messages || []) pushContent(m.content);
  } else {
    for (const p of body.systemInstruction?.parts || []) if (typeof p.text === 'string') parts.push(p.text);
    for (const c of body.contents || []) for (const p of c.parts || []) if (typeof p.text === 'string') parts.push(p.text);
  }
  return parts.join('\n');
}

function wantsJson(provider, body, promptText) {
  if (provider === 'openai') return body.response_format?.type === 'json_object';
  if (provider === 'gemini') return body.generationConfig?.responseMimeType === 'application/json';
  return /STRICT valid JSON|STRICT JSON ONLY/i.test(promptText);
}

/**
 * Default model behaviour. Returns { text } for a normal answer.
 * Agent JSON steps: a recognised request triggers a tool; once the prompt
 * carries TOOL OBSERVATIONS the model answers from them.
 */
export function defaultBrain({ promptText, json }) {
  if (/Reply with OK/.test(promptText)) return { text: 'OK' };
  const request = (promptText.split('USER REQUEST:').pop() || '').split('\n\n')[0];
  // A plain reply that cannot use tools, asked for something that needs them:
  // a compliant model answers with the hand-over token.
  if (!json && promptText.includes('[[NEEDS_TOOLS]]') && /\b(log|record|add|delete|expense|overview|sales today)\b/i.test(request)) {
    return { text: '[[NEEDS_TOOLS]]' };
  }
  if (json) {
    const obs = promptText.includes('TOOL OBSERVATIONS:') ? promptText.split('TOOL OBSERVATIONS:').pop() : '';
    if (obs) {
      const count = (obs.match(/"sales_count":\s*(\d+)/) || [])[1];
      const revenue = (obs.match(/"revenue":\s*([\d.]+)/) || [])[1];
      const failed = /"error":/.test(obs);
      const reply = failed
        ? 'The tool failed, so I could not complete that.'
        : `Live figures: ${count ?? '?'} sales and ${revenue ?? '?'} in revenue today.`;
      return { text: JSON.stringify({ action: 'final', reply, spoken_reply: reply, suggestions: ['Show top products'] }) };
    }
    if (/overview|how is the store|how are sales/i.test(request)) {
      return { text: JSON.stringify({ action: 'tool', tool: 'get_store_overview', args: { period: 'today' }, thought: 'need live figures' }) };
    }
    if (/log an expense|record an expense/i.test(request)) {
      return { text: JSON.stringify({ action: 'tool', tool: 'create_expense', args: { amount: 2500, category: 'Transport', description: 'Taxi' }, thought: 'record it' }) };
    }
    return { text: JSON.stringify({ action: 'final', reply: `Answer to: ${request.trim().slice(0, 80)}`, suggestions: [] }) };
  }
  return { text: `Streaming answer about ${request.trim().slice(0, 60)}. This reply arrives in several pieces.` };
}

function chunkText(text, n = 4) {
  const words = String(text).split(/(\s+)/);
  const size = Math.max(1, Math.ceil(words.length / n));
  const out = [];
  for (let i = 0; i < words.length; i += size) out.push(words.slice(i, i + size).join(''));
  return out.filter((s) => s.length > 0);
}

export async function startMockAiProviders() {
  const log = [];
  const queues = { openai: [], anthropic: [], gemini: [] };
  const openConnections = new Set();
  let brain = defaultBrain;
  // Per-model failures, the way a provider limits each model of a key separately.
  const modelBehaviours = new Map();

  async function writeStream(res, provider, model, frames, { gapMs = 15, signalClosed }) {
    for (const f of frames) {
      if (signalClosed()) return;
      res.write(f);
      if (gapMs) await sleep(gapMs);
    }
  }

  function providerError(res, provider, behaviour, model = '') {
    if (behaviour === 'busy' && provider !== 'gemini') behaviour = 'down';
    if (provider === 'openai') {
      if (behaviour === 'missing' || behaviour === 'revoked') {
        return sendJson(res, 401, { error: { message: 'Incorrect API key provided: sk-****. You can find your API key at https://platform.openai.com/account/api-keys.', type: 'invalid_request_error', param: null, code: 'invalid_api_key' } });
      }
      if (behaviour === 'quota') {
        return sendJson(res, 429, { error: { message: 'You exceeded your current quota, please check your plan and billing details.', type: 'insufficient_quota', param: null, code: 'insufficient_quota' } });
      }
      if (behaviour === 'ratelimit') {
        return sendJson(res, 429, { error: { message: 'Rate limit reached for requests per min (RPM): Limit 3, Used 3.', type: 'requests', param: null, code: 'rate_limit_exceeded' } }, { 'retry-after': '2' });
      }
      return sendJson(res, 503, { error: { message: 'The server is overloaded or not ready yet.', type: 'server_error', param: null, code: null } });
    }
    if (provider === 'anthropic') {
      if (behaviour === 'missing' || behaviour === 'revoked') {
        return sendJson(res, 401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
      }
      if (behaviour === 'quota') {
        return sendJson(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.' } });
      }
      if (behaviour === 'ratelimit') {
        return sendJson(res, 429, { type: 'error', error: { type: 'rate_limit_error', message: 'Number of request tokens has exceeded your per-minute rate limit' } }, { 'retry-after': '2' });
      }
      return sendJson(res, 529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } });
    }
    if (behaviour === 'missing' || behaviour === 'revoked') {
      return sendJson(res, 400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com' }] } });
    }
    if (behaviour === 'quota') return sendJson(res, 429, geminiQuotaBody(model, 'day'));
    if (behaviour === 'ratelimit') return sendJson(res, 429, geminiQuotaBody(model, 'minute'));
    if (behaviour === 'busy') {
      return sendJson(res, 503, { error: { code: 503, message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.', status: 'UNAVAILABLE' } });
    }
    return sendJson(res, 503, { error: { code: 503, message: 'The model is overloaded. Please try again later.', status: 'UNAVAILABLE' } });
  }

  /** Request-shape rules each real API enforces. Returns an error sender or null. */
  function validateShape(res, provider, body, model, promptText) {
    if (provider === 'openai') {
      if (!Array.isArray(body.messages) || body.messages.length === 0) {
        return () => sendJson(res, 400, { error: { message: "Missing required parameter: 'messages'.", type: 'invalid_request_error', param: 'messages', code: 'missing_required_parameter' } });
      }
      if (body.response_format?.type === 'json_object' && !/json/i.test(promptText)) {
        return () => sendJson(res, 400, { error: { message: "'messages' must contain the word 'json' in some form, to use 'response_format' of type 'json_object'.", type: 'invalid_request_error', param: 'messages', code: null } });
      }
      if (REASONING_OPENAI.test(model)) {
        if (body.max_tokens !== undefined) {
          return () => sendJson(res, 400, { error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", type: 'invalid_request_error', param: 'max_tokens', code: 'unsupported_parameter' } });
        }
        if (body.temperature !== undefined && body.temperature !== 1) {
          return () => sendJson(res, 400, { error: { message: `Unsupported value: 'temperature' does not support ${body.temperature} with this model. Only the default (1) value is supported.`, type: 'invalid_request_error', param: 'temperature', code: 'unsupported_value' } });
        }
      }
      return null;
    }
    if (provider === 'anthropic') {
      if (!Number.isInteger(body.max_tokens) || body.max_tokens < 1) {
        return () => sendJson(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: 'max_tokens: Field required' } });
      }
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      if (msgs.length === 0 || msgs[0].role !== 'user') {
        return () => sendJson(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: 'messages: first message must use the "user" role' } });
      }
      for (let i = 0; i < msgs.length; i++) {
        if (!['user', 'assistant'].includes(msgs[i].role)) {
          return () => sendJson(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: `messages.${i}.role: Input should be 'user' or 'assistant'` } });
        }
        if (i > 0 && msgs[i].role === msgs[i - 1].role) {
          return () => sendJson(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: 'messages: roles must alternate between "user" and "assistant"' } });
        }
      }
      return null;
    }
    const contents = Array.isArray(body.contents) ? body.contents : [];
    if (contents.length === 0) {
      return () => sendJson(res, 400, { error: { code: 400, message: '* GenerateContentRequest.contents: contents is not specified', status: 'INVALID_ARGUMENT' } });
    }
    for (const c of contents) {
      if (!['user', 'model'].includes(c.role)) {
        return () => sendJson(res, 400, { error: { code: 400, message: 'Please use a valid role: user, model.', status: 'INVALID_ARGUMENT' } });
      }
    }
    return null;
  }

  function openaiFrames(model, text, { finish = 'stop', includeUsage, midError, truncate, pieces: given }) {
    const id = `chatcmpl-${crypto.randomBytes(6).toString('hex')}`;
    const created = Math.floor(Date.now() / 1000);
    const chunk = (delta, finishReason = null) =>
      `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, system_fingerprint: 'fp_mock', choices: [{ index: 0, delta, logprobs: null, finish_reason: finishReason }] })}\n\n`;
    const frames = [chunk({ role: 'assistant', content: '', refusal: null })];
    const pieces = given || chunkText(text);
    pieces.forEach((p, i) => {
      frames.push(chunk({ content: p }));
      if (midError && i === 0) frames.push(`data: ${JSON.stringify({ error: { message: 'The server had an error while processing your request.', type: 'server_error', param: null, code: null } })}\n\n`);
    });
    if (midError || truncate) return frames;
    frames.push(chunk({}, finish));
    if (includeUsage) {
      frames.push(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [], usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 } })}\n\n`);
    }
    frames.push('data: [DONE]\n\n');
    return frames;
  }

  function anthropicFrames(model, text, { finish = 'end_turn', midError, truncate, pieces: given }) {
    const ev = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
    const frames = [
      ev('message_start', { type: 'message_start', message: { id: `msg_${crypto.randomBytes(6).toString('hex')}`, type: 'message', role: 'assistant', content: [], model, stop_reason: null, stop_sequence: null, usage: { input_tokens: 40, output_tokens: 1 } } }),
      ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      ev('ping', { type: 'ping' }),
    ];
    const pieces = given || chunkText(text);
    pieces.forEach((p, i) => {
      frames.push(ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: p } }));
      if (midError && i === 0) frames.push(ev('error', { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }));
    });
    if (midError || truncate) return frames;
    frames.push(ev('content_block_stop', { type: 'content_block_stop', index: 0 }));
    frames.push(ev('message_delta', { type: 'message_delta', delta: { stop_reason: finish, stop_sequence: null }, usage: { output_tokens: 12 } }));
    frames.push(ev('message_stop', { type: 'message_stop' }));
    return frames;
  }

  function geminiFrames(model, text, { finish = 'STOP', midError, truncate, thoughts, pieces: given }) {
    // Gemini frames its SSE events with CRLF line endings.
    const ev = (data) => `data: ${JSON.stringify(data)}\r\n\r\n`;
    const frames = [];
    if (thoughts) frames.push(ev({ candidates: [{ content: { parts: [{ text: 'Planning the answer…', thought: true }], role: 'model' }, index: 0 }], modelVersion: model }));
    const pieces = given || chunkText(text);
    pieces.forEach((p, i) => {
      const last = i === pieces.length - 1 && !midError && !truncate;
      frames.push(ev({
        candidates: [{ content: { parts: [{ text: p }], role: 'model' }, index: 0, ...(last ? { finishReason: finish } : {}) }],
        usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 3 * (i + 1), totalTokenCount: 40 + 3 * (i + 1) },
        modelVersion: model,
      }));
      if (midError && i === 0) frames.push(ev({ error: { code: 503, message: 'The model is overloaded. Please try again later.', status: 'UNAVAILABLE' } }));
    });
    return frames;
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://mock');
    if (url.pathname === '/__health') return sendJson(res, 200, { ok: true });
    const raw = await readBody(req);
    let body = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      return sendJson(res, 400, { error: { message: 'We could not parse the JSON body of your request.' } });
    }

    let provider;
    let model;
    let stream = false;
    let key;
    if (url.pathname === '/openai/v1/chat/completions' && req.method === 'POST') {
      provider = 'openai';
      model = body.model;
      stream = body.stream === true;
      key = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    } else if (url.pathname === '/anthropic/v1/messages' && req.method === 'POST') {
      provider = 'anthropic';
      model = body.model;
      stream = body.stream === true;
      key = req.headers['x-api-key'];
      if (!req.headers['anthropic-version']) {
        return sendJson(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: 'anthropic-version: header is required' } });
      }
    } else {
      const m = url.pathname.match(/^\/gemini\/v1beta\/models\/([^/:]+):(generateContent|streamGenerateContent)$/);
      if (!m || req.method !== 'POST') return sendJson(res, 404, { error: { message: `No route for ${req.method} ${url.pathname}` } });
      provider = 'gemini';
      model = decodeURIComponent(m[1]);
      stream = m[2] === 'streamGenerateContent';
      if (stream && url.searchParams.get('alt') !== 'sse') {
        return sendJson(res, 400, { error: { code: 400, message: 'mock only implements alt=sse streaming', status: 'INVALID_ARGUMENT' } });
      }
      key = req.headers['x-goog-api-key'] || url.searchParams.get('key');
    }

    const promptText = flattenPrompt(provider, body);
    const entry = {
      provider,
      model,
      stream,
      key,
      keyInUrl: Boolean(url.searchParams.get('key')),
      headers: { ...req.headers },
      body,
      promptText,
      at: Date.now(),
      clientClosed: false,
      completed: false,
    };
    log.push(entry);

    const keyState = keyBehaviour(key);
    const behaviour = keyState === 'ok' && modelBehaviours.has(model) ? modelBehaviours.get(model) : keyState;
    if (behaviour !== 'ok') return providerError(res, provider, behaviour, model);

    const shapeErr = validateShape(res, provider, body, model, promptText);
    if (shapeErr) return shapeErr();

    if (provider === 'gemini' && /^gone-/.test(model)) {
      return sendJson(res, 404, { error: { code: 404, message: `models/${model} is not found for API version v1beta, or is not supported for generateContent. Call ListModels to see the list of available models and their supported methods.`, status: 'NOT_FOUND' } });
    }
    if (provider === 'openai' && /^gone-/.test(model)) {
      return sendJson(res, 404, { error: { message: `The model \`${model}\` does not exist or you do not have access to it.`, type: 'invalid_request_error', param: null, code: 'model_not_found' } });
    }
    if (provider === 'anthropic' && /^gone-/.test(model)) {
      return sendJson(res, 404, { type: 'error', error: { type: 'not_found_error', message: `model: ${model}` } });
    }

    const json = wantsJson(provider, body, promptText);
    const scripted = queues[provider].shift();
    const turn = typeof scripted === 'function' ? scripted(entry) : scripted || brain({ provider, model, promptText, json, entry });

    let closed = false;
    res.on('close', () => {
      closed = true;
      if (!res.writableFinished) entry.clientClosed = true;
    });

    if (turn.status) {
      return sendJson(res, turn.status, turn.body || { error: { message: 'scripted failure' } }, turn.headers || {});
    }
    if (turn.delayMs) await sleep(turn.delayMs);
    if (turn.hang) {
      // Hold the request open (headers included) until the caller gives up.
      if (stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.flushHeaders();
      }
      await new Promise((resolve) => {
        const iv = setInterval(() => {
          if (closed) {
            clearInterval(iv);
            resolve();
          }
        }, 20);
      });
      return;
    }

    const text = turn.text ?? '';
    if (!stream) {
      entry.completed = true;
      if (provider === 'openai') {
        return sendJson(res, 200, {
          id: `chatcmpl-${crypto.randomBytes(6).toString('hex')}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, message: { role: 'assistant', content: text, refusal: null }, logprobs: null, finish_reason: turn.finish || 'stop' }],
          usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 },
        });
      }
      if (provider === 'anthropic') {
        return sendJson(res, 200, {
          id: `msg_${crypto.randomBytes(6).toString('hex')}`,
          type: 'message',
          role: 'assistant',
          model,
          content: text ? [{ type: 'text', text }] : [],
          stop_reason: turn.finish || 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 40, output_tokens: 12 },
        });
      }
      return sendJson(res, 200, {
        candidates: [{
          content: { parts: [...(turn.thoughts ? [{ text: 'thinking…', thought: true }] : []), ...(text ? [{ text }] : [])], role: 'model' },
          finishReason: turn.finish || 'STOP',
          index: 0,
        }],
        usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 12, totalTokenCount: 52 },
        modelVersion: model,
      });
    }

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });
    const opts = { finish: turn.finish, midError: turn.midError, truncate: turn.truncate, thoughts: turn.thoughts, includeUsage: Boolean(body.stream_options?.include_usage), pieces: turn.pieces || null };
    const frames =
      provider === 'openai' ? openaiFrames(model, text, opts) : provider === 'anthropic' ? anthropicFrames(model, text, opts) : geminiFrames(model, text, opts);
    await writeStream(res, provider, model, frames, { gapMs: turn.gapMs ?? 15, signalClosed: () => closed });
    if (turn.stallAfterMs) {
      // Keep the connection open with no further bytes.
      await new Promise((resolve) => {
        const iv = setInterval(() => {
          if (closed) {
            clearInterval(iv);
            resolve();
          }
        }, 20);
      });
      return;
    }
    entry.completed = !turn.midError && !turn.truncate;
    res.end();
  }

  const server = http.createServer((req, res) => {
    openConnections.add(res);
    res.on('close', () => openConnections.delete(res));
    handle(req, res).catch((err) => {
      try {
        sendJson(res, 500, { error: { message: `mock crashed: ${err.message}` } });
      } catch {}
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;

  return {
    url,
    log,
    enqueue(provider, ...turns) {
      queues[provider].push(...turns);
    },
    pending(provider) {
      return queues[provider].length;
    },
    setBrain(fn) {
      brain = fn || defaultBrain;
    },
    /** Make one model fail ('quota', 'ratelimit', 'busy', 'down'…) on every key; null clears it. */
    setModelBehaviour(model, behaviour) {
      if (behaviour) modelBehaviours.set(model, behaviour);
      else modelBehaviours.delete(model);
    },
    reset() {
      log.length = 0;
      for (const q of Object.values(queues)) q.length = 0;
      brain = defaultBrain;
      modelBehaviours.clear();
    },
    requests(filter = {}) {
      return log.filter((e) => Object.entries(filter).every(([k, v]) => (typeof v === 'function' ? v(e[k], e) : e[k] === v)));
    },
    async close() {
      for (const res of openConnections) {
        try {
          res.destroy();
        } catch {}
      }
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
