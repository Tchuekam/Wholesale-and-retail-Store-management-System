/**
 * Live Web Research, SSRF-Safe Page Reader & FX Currency Rates for MAGIDA AI Agent.
 *
 * Capabilities:
 *   - performWebResearch(): Gemini Google Search Grounding -> DuckDuckGo HTML -> DuckDuckGo Instant -> Wikipedia
 *   - fetchWebPage():       Reads clean text of a public HTTPS webpage with strict SSRF protection
 *                           (DNS resolution + private/loopback/link-local/metadata IP blocking)
 *   - deepResearch():       Multi-angle parallel search + top-page reading for executive research briefs
 *   - getExchangeRates():   Real-time currency conversion (XAF/XOF/EUR/USD/CNY/NGN/GHS/GBP, 1h cache)
 */

const dns = require('dns').promises;
const net = require('net');
const { aiPool } = require('./aiFallbackPool');

function stripHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function safeUrl(raw) {
  try {
    const u = new URL(String(raw || ''));
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {}
  return null;
}

function expandIpv6ToWords(ip) {
  const withoutZone = String(ip || '').split('%')[0].toLowerCase().trim();
  if (!net.isIPv6(withoutZone)) return null;
  let working = withoutZone;
  // Convert trailing embedded IPv4 (e.g. ::ffff:127.0.0.1) to two 16-bit hex words
  const lastColon = working.lastIndexOf(':');
  if (lastColon !== -1 && working.slice(lastColon + 1).includes('.')) {
    const v4 = working.slice(lastColon + 1).split('.').map(Number);
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = working.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 0) return null;
  const full = halves.length === 2 ? [...left, ...Array(missing).fill('0'), ...right] : left;
  if (full.length !== 8) return null;
  const words = full.map((h) => parseInt(h, 16));
  if (words.some((w) => !Number.isInteger(w) || w < 0 || w > 0xffff)) return null;
  return words;
}

function isPrivateIpv4Octets(a, b, c, d) {
  if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // Cloud metadata & link-local
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking 198.18.0.0/15
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a >= 224) return true; // Multicast / reserved
  return false;
}

function isPrivateIp(ip) {
  if (!ip || typeof ip !== 'string') return true;
  const raw = ip.toLowerCase().trim().replace(/^\[|\]$/g, '').split('%')[0];
  if (net.isIPv4(raw)) {
    const parts = raw.split('.').map(Number);
    return parts.length !== 4 || isPrivateIpv4Octets(parts[0], parts[1], parts[2], parts[3]);
  }
  const words = expandIpv6ToWords(raw);
  if (!words) return true;
  // Unspecified :: and loopback ::1 (including uncompressed 0:0:0:0:0:0:0:1)
  const firstSixZero = words.slice(0, 6).every((w) => w === 0);
  if (firstSixZero && words[6] === 0 && (words[7] === 0 || words[7] === 1)) return true;
  // IPv4-mapped ::ffff:0:0/96 (both dotted and hex forms like ::ffff:7f00:1) and IPv4-compatible ::/96
  if (words.slice(0, 5).every((w) => w === 0) && (words[5] === 0xffff || words[5] === 0)) {
    const a = (words[6] >> 8) & 0xff;
    const b = words[6] & 0xff;
    const c = (words[7] >> 8) & 0xff;
    const d = words[7] & 0xff;
    if (words[5] === 0xffff || isPrivateIpv4Octets(a, b, c, d)) {
      return isPrivateIpv4Octets(a, b, c, d);
    }
  }
  // NAT64 well-known prefix 64:ff9b::/96 and local-use 64:ff9b:1::/48
  if (words[0] === 0x0064 && words[1] === 0xff9b) return true;
  // 6to4 2002::/16 (check embedded IPv4 or block private)
  if (words[0] === 0x2002) {
    const a = (words[1] >> 8) & 0xff;
    const b = words[1] & 0xff;
    const c = (words[2] >> 8) & 0xff;
    const d = words[2] & 0xff;
    if (isPrivateIpv4Octets(a, b, c, d)) return true;
  }
  // Teredo 2001:0000::/32 and documentation 2001:db8::/32
  if (words[0] === 0x2001 && (words[1] === 0x0000 || words[1] === 0x0db8)) return true;
  // Unique local fc00::/7, link-local fe80::/10, site-local fec0::/10, multicast ff00::/8
  if ((words[0] & 0xfe00) === 0xfc00) return true;
  if ((words[0] & 0xffc0) === 0xfe80) return true;
  if ((words[0] & 0xffc0) === 0xfec0) return true;
  if ((words[0] & 0xff00) === 0xff00) return true;
  return false;
}

function composeSignal(timeoutMs, externalSignal) {
  const t = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return t;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([t, externalSignal]);
  return externalSignal;
}

function isBlockedHostname(hostname) {
  const h = String(hostname || '').toLowerCase().trim().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.home.arpa')) {
    return true;
  }
  if (net.isIP(h)) return isPrivateIp(h);
  return false;
}

async function readBoundedText(res, maxBytes = 256 * 1024) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    return (await res.text()).slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let total = 0;
  let out = '';
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = value.byteLength + total > maxBytes ? value.subarray(0, maxBytes - total) : value;
      total += chunk.byteLength;
      out += decoder.decode(chunk, { stream: true });
    }
    out += decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
  }
  return out;
}

async function assertPublicHttpsUrl(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || '').trim());
  } catch {
    return { ok: false, error: 'Invalid URL format' };
  }
  if (u.protocol !== 'https:') {
    return { ok: false, error: 'Only public HTTPS URLs can be read' };
  }
  if (u.port && u.port !== '443') {
    return { ok: false, error: 'Only standard HTTPS port 443 is allowed' };
  }
  if (u.username || u.password) {
    return { ok: false, error: 'URLs with embedded credentials are not allowed' };
  }
  if (isBlockedHostname(u.hostname)) {
    return { ok: false, error: 'Private or local addresses are not allowed' };
  }
  try {
    const records = await dns.lookup(u.hostname, { all: true });
    if (!Array.isArray(records) || records.length === 0) {
      return { ok: false, error: 'Could not resolve hostname' };
    }
    for (const rec of records) {
      if (isPrivateIp(rec.address)) {
        return { ok: false, error: 'Blocked private network IP address' };
      }
    }
  } catch {
    return { ok: false, error: 'Could not resolve hostname' };
  }
  return { ok: true, url: u.toString() };
}

function unwrapDuckDuckGoUrl(href) {
  if (!href) return null;
  if (href.startsWith('//')) href = `https:${href}`;
  try {
    const u = new URL(href);
    const uddg = u.searchParams.get('uddg');
    if (uddg) return safeUrl(decodeURIComponent(uddg));
    return safeUrl(u.toString());
  } catch {
    return null;
  }
}

async function searchDuckDuckGoHtml(query, maxResults = 6) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MagidaStoreAgent/2.0)', Accept: 'text/html' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`DuckDuckGo HTTP ${res.status}`);
  const html = await res.text();
  const results = [];
  const blockRegex = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="result__snippet"[^>]*>([\s\S]*?)<\/a>|<div[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/div>)/gi;
  let match;
  while ((match = blockRegex.exec(html)) && results.length < maxResults) {
    const targetUrl = unwrapDuckDuckGoUrl(match[1]);
    const title = stripHtml(match[2]).slice(0, 140);
    const snippet = stripHtml(match[3] || match[4] || '').slice(0, 320);
    if (targetUrl && title) results.push({ title, url: targetUrl, snippet });
  }
  return results;
}

async function searchDuckDuckGoInstant(query) {
  const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'MagidaStoreAgent/2.0' },
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`DDG API HTTP ${res.status}`);
  const data = await res.json();
  const results = [];
  if (data.AbstractText && safeUrl(data.AbstractURL)) {
    results.push({
      title: String(data.Heading || query).slice(0, 140),
      url: safeUrl(data.AbstractURL),
      snippet: stripHtml(data.AbstractText).slice(0, 420),
    });
  }
  for (const topic of (data.RelatedTopics || []).slice(0, 5)) {
    if (topic?.Text && safeUrl(topic?.FirstURL)) {
      results.push({
        title: stripHtml(topic.Text).split(' - ')[0].slice(0, 140),
        url: safeUrl(topic.FirstURL),
        snippet: stripHtml(topic.Text).slice(0, 320),
      });
    }
  }
  return results;
}

async function searchWikipedia(query, language = 'en') {
  const host = language === 'fr' ? 'fr.wikipedia.org' : 'en.wikipedia.org';
  const url = `https://${host}/w/api.php?action=opensearch&search=${encodeURIComponent(query)}&limit=4&namespace=0&format=json`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'MagidaStoreAgent/2.0' },
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`Wikipedia HTTP ${res.status}`);
  const data = await res.json();
  const titles = Array.isArray(data?.[1]) ? data[1] : [];
  const snippets = Array.isArray(data?.[2]) ? data[2] : [];
  const urls = Array.isArray(data?.[3]) ? data[3] : [];
  return titles
    .map((title, i) => ({
      title: String(title).slice(0, 140),
      snippet: stripHtml(snippets[i] || '').slice(0, 320),
      url: safeUrl(urls[i]),
    }))
    .filter((r) => r.url);
}

/**
 * `plan` (the caller's resolved credential plan) decides which Gemini key may
 * ground the search: with a plan, a BYOK-only user is never searched through
 * the platform's keys. Without one (legacy callers) the store keys and the
 * platform pool are used as before.
 */
async function performWebResearch(query, { language = 'en', extraGeminiKeys = [], plan = null, signal = null } = {}) {
  const cleanQuery = String(query || '').trim().slice(0, 300);
  if (!cleanQuery) return { query: '', source: 'none', summary: null, results: [], error: 'Query is empty' };

  const geminiSearch = await aiPool
    .searchWebWithGemini(cleanQuery, { language, extraGeminiKeys, plan, signal })
    .catch(() => null);
  if (signal?.aborted) return { query: cleanQuery, source: 'none', summary: null, results: [], error: 'Cancelled' };
  if (geminiSearch?.answer) {
    return {
      query: cleanQuery,
      source: geminiSearch.provider,
      summary: geminiSearch.answer,
      results: (geminiSearch.sources || []).map((s) => ({ title: s.title, url: s.url, snippet: '' })),
    };
  }

  try {
    const htmlResults = await searchDuckDuckGoHtml(cleanQuery, 6);
    if (htmlResults.length > 0) {
      return {
        query: cleanQuery,
        source: 'DuckDuckGo Web',
        summary: htmlResults.slice(0, 3).map((r) => `${r.title}: ${r.snippet}`).join('\n'),
        results: htmlResults,
      };
    }
  } catch (err) {
    console.warn('[webResearch] DuckDuckGo HTML failed:', err.message);
  }

  try {
    const instantResults = await searchDuckDuckGoInstant(cleanQuery);
    if (instantResults.length > 0) {
      return {
        query: cleanQuery,
        source: 'DuckDuckGo Instant',
        summary: instantResults[0].snippet || instantResults[0].title,
        results: instantResults,
      };
    }
  } catch (err) {
    console.warn('[webResearch] DuckDuckGo Instant failed:', err.message);
  }

  try {
    const wikiResults = await searchWikipedia(cleanQuery, language);
    if (wikiResults.length > 0) {
      return {
        query: cleanQuery,
        source: 'Wikipedia',
        summary: wikiResults[0].snippet || wikiResults[0].title,
        results: wikiResults,
      };
    }
  } catch (err) {
    console.warn('[webResearch] Wikipedia failed:', err.message);
  }

  return {
    query: cleanQuery,
    source: 'unavailable',
    summary: null,
    results: [],
    error: 'Online search sources are currently unreachable.',
  };
}

/**
 * Safely fetch and extract readable text from a public HTTPS webpage.
 */
async function fetchWebPage(rawUrl, { signal } = {}) {
  const check = await assertPublicHttpsUrl(rawUrl);
  if (!check.ok) return { ok: false, error: check.error };

  try {
    const res = await fetch(check.url, {
      method: 'GET',
      redirect: 'manual', // Never blindly follow redirects into private IPs
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; MagidaStoreAgent/2.0)',
        Accept: 'text/html,text/plain,application/json;q=0.8',
      },
      signal: composeSignal(10_000, signal),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (loc) {
        const nextUrl = new URL(loc, check.url).toString();
        const nextCheck = await assertPublicHttpsUrl(nextUrl);
        if (!nextCheck.ok) return { ok: false, error: nextCheck.error };
        const res2 = await fetch(nextCheck.url, {
          method: 'GET',
          redirect: 'manual',
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MagidaStoreAgent/2.0)', Accept: 'text/html,text/plain' },
          signal: composeSignal(10_000, signal),
        });
        if (!res2.ok) return { ok: false, error: `HTTP ${res2.status}` };
        const ct2 = String(res2.headers.get('content-type') || '').toLowerCase();
        if (!/(text\/|json|xml|html)/.test(ct2)) {
          return { ok: false, error: `Unsupported content type: ${ct2 || 'binary'}` };
        }
        const raw2 = await readBoundedText(res2, 250_000);
        const titleMatch2 = raw2.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        return {
          ok: true,
          url: nextCheck.url,
          title: stripHtml(titleMatch2?.[1] || nextCheck.url).slice(0, 140),
          excerpt: stripHtml(raw2).slice(0, 3200),
        };
      }
    }
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    if (!/(text\/|json|xml|html)/.test(ct)) {
      return { ok: false, error: `Unsupported content type: ${ct || 'binary'}` };
    }
    const raw = await readBoundedText(res, 250_000);
    const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    return {
      ok: true,
      url: check.url,
      title: stripHtml(titleMatch?.[1] || check.url).slice(0, 140),
      excerpt: stripHtml(raw).slice(0, 3200),
    };
  } catch (err) {
    return { ok: false, error: err?.message || 'Could not read page' };
  }
}

/**
 * Multi-angle autonomous deep research: searches multiple facets in parallel,
 * deduplicates sources, and optionally extracts text from the top public page.
 */
async function deepResearch(topic, { language = 'en', extraGeminiKeys = [], plan = null, signal = null } = {}) {
  const clean = String(topic || '').trim().slice(0, 220);
  if (!clean) return { topic: '', findings: [], results: [], error: 'Research topic is required' };

  const queries = language === 'fr'
    ? [clean, `${clean} prix fournisseur marché`, `${clean} conseils rentabilité`]
    : [clean, `${clean} wholesale price suppliers`, `${clean} retail margin trends`];

  const settled = await Promise.all(
    queries.map((q) => performWebResearch(q, { language, extraGeminiKeys, plan, signal }).catch(() => null))
  );

  const findings = [];
  const seenUrls = new Set();
  const results = [];

  for (const r of settled) {
    if (!r) continue;
    if (r.summary) findings.push({ query: r.query, source: r.source, summary: r.summary });
    for (const item of r.results || []) {
      if (item?.url && !seenUrls.has(item.url)) {
        seenUrls.add(item.url);
        results.push(item);
      }
    }
  }

  // Try reading the top HTTPS source for deeper factual context
  let topPageExcerpt = null;
  const firstHttps = results.find((r) => r.url?.startsWith('https://'));
  if (firstHttps) {
    const page = signal?.aborted ? null : await fetchWebPage(firstHttps.url, { signal }).catch(() => null);
    if (page?.ok && page.excerpt) {
      topPageExcerpt = { title: page.title, url: page.url, excerpt: page.excerpt.slice(0, 1600) };
    }
  }

  return {
    topic: clean,
    angles_searched: queries.length,
    findings,
    top_page: topPageExcerpt,
    results: results.slice(0, 10),
    summary: findings.map((f) => f.summary).join('\n\n').slice(0, 2400) || null,
  };
}

// 1-hour in-memory FX cache
const fxCache = new Map();

/**
 * Live exchange rate lookup (no API key required via open.er-api.com).
 */
async function getExchangeRates(base = 'USD', target = 'XAF', amount = 1) {
  const b = String(base || 'USD').trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) || 'USD';
  const t = String(target || 'XAF').trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) || 'XAF';
  const qty = Number.isFinite(Number(amount)) && Number(amount) > 0 ? Number(amount) : 1;

  let cached = fxCache.get(b);
  if (!cached || Date.now() > cached.expiresAt) {
    const res = await fetch(`https://open.er-api.com/v6/latest/${encodeURIComponent(b)}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'MagidaStoreAgent/2.0' },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) throw new Error(`FX API HTTP ${res.status}`);
    const data = await res.json();
    if (data?.result !== 'success' || !data?.rates) {
      throw new Error('Exchange rate service unavailable');
    }
    cached = {
      rates: data.rates,
      updatedAt: data.time_last_update_utc || new Date().toISOString(),
      expiresAt: Date.now() + 60 * 60 * 1000,
    };
    fxCache.set(b, cached);
  }

  const rate = cached.rates[t];
  if (typeof rate !== 'number') {
    return { ok: false, error: `Unsupported target currency: ${t}` };
  }

  const major = ['XAF', 'XOF', 'EUR', 'USD', 'GBP', 'CNY', 'NGN', 'GHS'];
  const snapshot = {};
  for (const code of major) {
    if (typeof cached.rates[code] === 'number') snapshot[code] = Number(cached.rates[code].toFixed(4));
  }

  return {
    ok: true,
    base: b,
    target: t,
    amount: qty,
    rate: Number(rate.toFixed(6)),
    converted: Number((qty * rate).toFixed(2)),
    updated_at: cached.updatedAt,
    major_rates: snapshot,
  };
}

module.exports = {
  performWebResearch,
  fetchWebPage,
  deepResearch,
  getExchangeRates,
  stripHtml,
  safeUrl,
  isPrivateIp,
  isBlockedHostname,
  assertPublicHttpsUrl,
};
