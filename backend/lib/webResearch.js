/**
 * Live Web Research helper for MAGIDA AI Agent.
 *
 * Cascade:
 *   1. Gemini Google Search Grounding (verified citations when Gemini keys exist)
 *   2. DuckDuckGo Instant Answer + HTML Lite snippets (no API key required)
 *   3. Wikipedia REST summary API (no API key required)
 *
 * Security:
 *   - Only queries fixed, allowlisted HTTPS search hosts.
 *   - Strips HTML tags and normalizes whitespace.
 *   - Only returns http(s) citation URLs.
 */

const { aiPool } = require('./aiFallbackPool');

function stripHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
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
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; MagidaStoreAgent/1.0)',
      Accept: 'text/html',
    },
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
    if (targetUrl && title) {
      results.push({ title, url: targetUrl, snippet });
    }
  }
  return results;
}

async function searchDuckDuckGoInstant(query) {
  const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'MagidaStoreAgent/1.0' },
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
    headers: { Accept: 'application/json', 'User-Agent': 'MagidaStoreAgent/1.0' },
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
 * Perform live web research with automatic multi-source fallback.
 * Returns `{ query, source, summary, results: [{ title, url, snippet }] }`.
 */
async function performWebResearch(query, { language = 'en', extraGeminiKeys = [] } = {}) {
  const cleanQuery = String(query || '').trim().slice(0, 300);
  if (!cleanQuery) {
    return { query: '', source: 'none', summary: null, results: [], error: 'Query is empty' };
  }

  // 1. Best quality: Gemini live Google Search Grounding (if any Gemini key configured)
  const geminiSearch = await aiPool
    .searchWebWithGemini(cleanQuery, { language, extraGeminiKeys })
    .catch(() => null);
  if (geminiSearch?.answer) {
    return {
      query: cleanQuery,
      source: geminiSearch.provider,
      summary: geminiSearch.answer,
      results: (geminiSearch.sources || []).map((s) => ({
        title: s.title,
        url: s.url,
        snippet: '',
      })),
    };
  }

  // 2. Zero-key fallback: DuckDuckGo HTML search
  try {
    const htmlResults = await searchDuckDuckGoHtml(cleanQuery, 6);
    if (htmlResults.length > 0) {
      return {
        query: cleanQuery,
        source: 'DuckDuckGo Web',
        summary: htmlResults
          .slice(0, 3)
          .map((r) => `${r.title}: ${r.snippet}`)
          .join('\n'),
        results: htmlResults,
      };
    }
  } catch (err) {
    console.warn('[webResearch] DuckDuckGo HTML failed:', err.message);
  }

  // 3. DuckDuckGo Instant Answer API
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

  // 4. Wikipedia REST opensearch fallback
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

module.exports = {
  performWebResearch,
  stripHtml,
  safeUrl,
};
