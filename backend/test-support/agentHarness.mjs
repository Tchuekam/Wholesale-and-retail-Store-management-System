/**
 * Starts the real MAGIDA server for agent suites: its own throwaway database,
 * the wire-accurate provider mocks (./mockAiProviders.mjs) behind the real
 * provider URLs (./redirect-ai-fetch.cjs), and a freshly set-up store.
 *
 *   const hub = await startAgentHub({ env: { OPENAI_API_KEYS: 'sk-platform-1' } });
 *   const r = await hub.api('/agent/chat', { method: 'POST', token: hub.ownerToken, body: {...} });
 *   await hub.stop();
 *
 * DATABASE_URL must name a server where the user may CREATE DATABASE (CI's
 * service user can). The suite's database is dropped again in stop().
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startMockAiProviders } from './mockAiProviders.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BACKEND = path.resolve(HERE, '..');
const require = createRequire(path.join(BACKEND, 'package.json'));
const { Client } = require('pg');

export async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function adminQuery(sourceUrl, sql) {
  const c = new Client({ connectionString: sourceUrl });
  await c.connect();
  try {
    return await c.query(sql);
  } finally {
    await c.end();
  }
}

/** Reads one SSE response to the end; returns the parsed events in order. */
export async function readSse(res, { onEvent } = {}) {
  const events = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const flush = (block) => {
    let event = 'message';
    const data = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    }
    if (data.length === 0) return;
    let parsed = data.join('\n');
    try {
      parsed = JSON.parse(parsed);
    } catch {}
    const evt = { event, data: parsed, at: Date.now() };
    events.push(evt);
    if (onEvent) onEvent(evt);
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.search(/\r?\n\r?\n/)) !== -1) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + (buffer.slice(idx).startsWith('\r\n\r\n') ? 4 : 2));
        flush(block);
      }
    }
  } catch (err) {
    if (err?.name !== 'AbortError') throw err;
  }
  if (buffer.trim()) flush(buffer);
  return events;
}

export async function startAgentHub({ env = {}, label = 'agent', owner = null, storeName = 'Agent Test Shop' } = {}) {
  const sourceUrl = process.env.DATABASE_URL;
  if (!sourceUrl) throw Object.assign(new Error('DATABASE_URL is not set'), { skip: true });

  const mock = await startMockAiProviders();
  // Unquoted SQL names fold to lower case, so keep the name lower case and
  // plain or the connection URL would name a database that does not exist.
  const safeLabel = String(label).toLowerCase().replace(/[^a-z0-9_]+/g, '_').slice(0, 24);
  const dbName = `magida_${safeLabel}_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
  const dbUrl = new URL(sourceUrl);
  dbUrl.pathname = `/${dbName}`;
  await adminQuery(sourceUrl, `CREATE DATABASE ${dbName}`);

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let log = '';
  let child = null;

  const serverEnv = {
    ...process.env,
    DATABASE_URL: dbUrl.toString(),
    PORT: String(port),
    NODE_ENV: 'development',
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    CREDENTIALS_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
    AUTO_BACKUP: 'off',
    MAGIDA_TEST_AI_MOCK_URL: mock.url,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require ${path.join(HERE, 'redirect-ai-fetch.cjs')}`.trim(),
    // No developer-managed keys unless the suite asks for them.
    GEMINI_API_KEYS: '',
    GEMINI_API_KEY: '',
    GROQ_API_KEYS: '',
    GROQ_API_KEY: '',
    OPENAI_API_KEYS: '',
    OPENAI_API_KEY: '',
    ANTHROPIC_API_KEYS: '',
    ANTHROPIC_API_KEY: '',
    OPENROUTER_API_KEYS: '',
    OPENROUTER_API_KEY: '',
    CEREBRAS_API_KEYS: '',
    CEREBRAS_API_KEY: '',
    MISTRAL_API_KEYS: '',
    MISTRAL_API_KEY: '',
    GITHUB_MODELS_TOKENS: '',
    GITHUB_MODELS_TOKEN: '',
    ...env,
  };

  async function startServer() {
    child = spawn(process.execPath, ['server.js'], { cwd: BACKEND, env: serverEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => (log += d));
    child.stderr.on('data', (d) => (log += d));
    const started = Date.now();
    for (;;) {
      try {
        const r = await fetch(`${base}/api/health`);
        if (r.ok) break;
      } catch {}
      if (child.exitCode !== null) throw new Error(`Server exited early:\n${log}`);
      if (Date.now() - started > 30_000) throw new Error(`Server did not start:\n${log}`);
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  async function stopServer() {
    if (!child || child.exitCode !== null) return;
    const exited = new Promise((r) => child.once('exit', r));
    child.kill('SIGTERM');
    const t = setTimeout(() => child.kill('SIGKILL'), 8000);
    await exited;
    clearTimeout(t);
  }

  async function api(p, { method = 'GET', token, body, signal, headers = {} } = {}) {
    const res = await fetch(`${base}/api${p}`, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
    let json = null;
    const text = await res.text();
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: res.status, body: json };
  }

  /** POST /agent/chat/stream and collect every event. */
  async function stream(body, { token, signal, onEvent } = {}) {
    const res = await fetch(`${base}/api/agent/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal,
    });
    if (!String(res.headers.get('content-type') || '').includes('text/event-stream')) {
      return { status: res.status, events: [], body: await res.json().catch(() => null) };
    }
    const events = await readSse(res, { onEvent });
    return { status: res.status, events };
  }

  async function db(sql, params = []) {
    const c = new Client({ connectionString: dbUrl.toString() });
    await c.connect();
    try {
      return await c.query(sql, params);
    } finally {
      await c.end();
    }
  }

  try {
    await startServer();
  } catch (err) {
    await mock.close().catch(() => {});
    await adminQuery(sourceUrl, `DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`).catch(() => {});
    throw err;
  }

  const ownerCreds = owner || { name: 'Agent Owner', email: `owner-${crypto.randomBytes(3).toString('hex')}@agent.test`, password: 'agent-secret-123' };
  const setup = await api('/setup/init', { method: 'POST', body: { store: { name: storeName }, owner: ownerCreds } });
  if (setup.status >= 300 || !setup.body?.token) {
    await stopServer();
    await mock.close().catch(() => {});
    await adminQuery(sourceUrl, `DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`).catch(() => {});
    throw new Error(`Setup failed: ${JSON.stringify(setup.body)}\n${log}`);
  }

  return {
    base,
    mock,
    api,
    stream,
    db,
    owner: ownerCreds,
    ownerToken: setup.body.token,
    // The server's signing secret, so a suite can mint an expired session token.
    jwtSecret: serverEnv.JWT_SECRET,
    storeId: setup.body.store?.id ?? setup.body.user?.store_id ?? null,
    get log() {
      return log;
    },
    async restart(extraEnv = {}) {
      await stopServer();
      Object.assign(serverEnv, extraEnv);
      await startServer();
    },
    async stop() {
      await stopServer();
      await mock.close().catch(() => {});
      await adminQuery(sourceUrl, `DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`).catch(() => {});
    },
  };
}
