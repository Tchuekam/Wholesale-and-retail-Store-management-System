/**
 * Test-only preload: points the real provider URLs at the local mock servers.
 *
 *   NODE_OPTIONS="--require ./test-support/redirect-ai-fetch.cjs" \
 *   MAGIDA_TEST_AI_MOCK_URL=http://127.0.0.1:PORT node server.js
 *
 * The server is not changed in any way for tests: its adapters still build the
 * production URLs (https://api.openai.com/..., https://api.anthropic.com/...,
 * https://generativelanguage.googleapis.com/...) and the production headers.
 * This wrapper only rewrites the scheme and host of those three origins on the
 * way out, so the mocks see exactly the path, query, headers and body the real
 * provider would. Nothing happens unless MAGIDA_TEST_AI_MOCK_URL is set, and
 * the file is only ever loaded explicitly with --require.
 */
const target = process.env.MAGIDA_TEST_AI_MOCK_URL;
if (target && typeof globalThis.fetch === 'function') {
  const base = target.replace(/\/+$/, '');
  const routes = [
    ['https://api.openai.com/', `${base}/openai/`],
    ['https://api.anthropic.com/', `${base}/anthropic/`],
    ['https://generativelanguage.googleapis.com/', `${base}/gemini/`],
  ];
  const realFetch = globalThis.fetch;
  globalThis.fetch = function redirectedFetch(input, init) {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    if (typeof href === 'string') {
      for (const [from, to] of routes) {
        if (href.startsWith(from)) {
          const rewritten = to + href.slice(from.length);
          if (typeof input === 'string' || input instanceof URL) return realFetch(rewritten, init);
          return realFetch(new Request(rewritten, input), init);
        }
      }
    }
    return realFetch(input, init);
  };
}
