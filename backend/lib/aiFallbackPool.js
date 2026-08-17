/**
 * MAGIDA COPILOT — AI Fallback Pool & Cascade Provider
 *
 * Implements resilient multi-tier auto-failover across multiple API keys:
 * 1. Tier 1: Google Gemini Pool (rotates across provided Gemini keys on 429 / quota / errors)
 * 2. Tier 2: Groq Cloud Pool (cascades to Groq keys when Gemini is exhausted)
 * 3. Tier 3: Local Offline Rule Engine (graceful zero-crash offline fallback)
 */

const DEFAULT_GEMINI_KEYS = [
  'AQ.Ab8RN6Iy02-X58XGHhqhk3Dgn-wu5l51MH9mc1FPNS-XMSgAVA',
  'AIzaSyCHUq0vVZvnLdFgIQ8erbEb3-kLgb-HbfY',
  'AIzaSyCjB20_rwM9cQwNSQUgWZ_ok8lczV2IdCQ',
  'AIzaSyD949XhWw1ASL2GMzbP99XF-vObhvTzciQ',
  'AIzaSyACyCUP4i-xNvsBqpvTwYVZnOMibxOcoS4',
  'AQ.Ab8RN6IOv8KtfIgFB3kx6BdVYbOSImVcHjqHaiR43a19iCio_g',
];

const DEFAULT_GROQ_KEYS = [
  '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',
  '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',
  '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',
];

function parseKeys(envVar, defaults) {
  if (typeof envVar === 'string' && envVar.trim()) {
    const parsed = envVar.split(',').map((k) => k.trim()).filter(Boolean);
    if (parsed.length > 0) return parsed;
  }
  return defaults;
}

class AIFallbackPool {
  constructor() {
    this.geminiKeys = parseKeys(process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY, DEFAULT_GEMINI_KEYS);
    this.groqKeys = parseKeys(process.env.GROQ_API_KEYS || process.env.GROQ_API_KEY, DEFAULT_GROQ_KEYS);

    this.geminiModel = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
    this.groqModel = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';

    // Key states: { key, provider, index, failures, cooldownUntil, lastUsed, lastError }
    this.geminiState = this.geminiKeys.map((key, index) => ({
      key,
      provider: 'gemini',
      index: index + 1,
      masked: `${key.slice(0, 8)}...${key.slice(-4)}`,
      failures: 0,
      cooldownUntil: 0,
      lastUsed: 0,
      lastError: null,
    }));

    this.groqState = this.groqKeys.map((key, index) => ({
      key,
      provider: 'groq',
      index: index + 1,
      masked: `${key.slice(0, 7)}...${key.slice(-4)}`,
      failures: 0,
      cooldownUntil: 0,
      lastUsed: 0,
      lastError: null,
    }));

    this.stats = {
      totalRequests: 0,
      geminiSuccess: 0,
      groqSuccess: 0,
      localFallback: 0,
      keyRotations: 0,
    };
  }

  /**
   * Select the best candidate key from a state pool, prioritizing non-cooldown keys.
   */
  _getAvailableKey(statePool) {
    const now = Date.now();
    // Prefer keys that are not cooling down
    const available = statePool.filter((s) => s.cooldownUntil <= now);
    if (available.length > 0) {
      // Pick the least recently used among available
      available.sort((a, b) => a.lastUsed - b.lastUsed);
      return available[0];
    }
    // If all are cooling down, return the one that finishes cooldown soonest
    const sorted = [...statePool].sort((a, b) => a.cooldownUntil - b.cooldownUntil);
    return sorted[0];
  }

  _recordSuccess(keyState) {
    keyState.failures = 0;
    keyState.cooldownUntil = 0;
    keyState.lastUsed = Date.now();
    keyState.lastError = null;
  }

  _recordFailure(keyState, err, isRateLimit = false) {
    keyState.failures += 1;
    keyState.lastUsed = Date.now();
    keyState.lastError = err?.message || String(err);
    // On 429 / rate limit / quota, set 60s cooldown; on error set 15s cooldown
    const cooldownMs = isRateLimit ? 60000 : 15000;
    keyState.cooldownUntil = Date.now() + cooldownMs;
    this.stats.keyRotations += 1;
    console.warn(`[ai-fallback] ${keyState.provider.toUpperCase()} Key #${keyState.index} (${keyState.masked}) failed: ${keyState.lastError}. Cooling down for ${cooldownMs / 1000}s`);
  }

  /**
   * Execute single request against Gemini API with a specific key.
   */
  async _callGemini(keyState, { prompt, systemPrompt, temperature = 0.2, maxTokens = 800, responseJson = false }) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.geminiModel}:generateContent?key=${keyState.key}`;
    const contents = [];
    if (systemPrompt) {
      contents.push({ role: 'user', parts: [{ text: `SYSTEM INSTRUCTIONS:\n${systemPrompt}` }] });
      contents.push({ role: 'model', parts: [{ text: 'Understood. I will strictly follow these instructions.' }] });
    }
    contents.push({ role: 'user', parts: [{ text: prompt }] });

    const body = {
      contents,
      generationConfig: {
        temperature,
        maxOutputTokens: maxTokens,
        ...(responseJson ? { responseMimeType: 'application/json' } : {}),
      },
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });

    const data = await res.json();
    if (!res.ok) {
      const isRateLimit = res.status === 429 || data?.error?.status === 'RESOURCE_EXHAUSTED';
      const msg = data?.error?.message || `HTTP ${res.status}`;
      throw { status: res.status, message: msg, isRateLimit };
    }

    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    return text.trim();
  }

  /**
   * Execute single request against Groq Cloud API with a specific key.
   */
  async _callGroq(keyState, { prompt, systemPrompt, temperature = 0.2, maxTokens = 800, responseJson = false }) {
    const url = 'https://api.groq.com/openai/v1/chat/completions';
    const messages = [];
    if (systemPrompt) {
      messages.push({ role: 'system', content: systemPrompt });
    }
    messages.push({ role: 'user', content: prompt });

    const body = {
      model: this.groqModel,
      messages,
      temperature,
      max_tokens: maxTokens,
      ...(responseJson ? { response_format: { type: 'json_object' } } : {}),
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${keyState.key}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });

    const data = await res.json();
    if (!res.ok) {
      const isRateLimit = res.status === 429 || data?.error?.code === 'rate_limit_exceeded';
      const msg = data?.error?.message || `HTTP ${res.status}`;
      throw { status: res.status, message: msg, isRateLimit };
    }

    const text = data?.choices?.[0]?.message?.content || '';
    return text.trim();
  }

  /**
   * Generate completion with multi-tier auto-failover:
   * Tier 1: Gemini keys (1 to 6)
   * Tier 2: Groq keys (1 to 3)
   * Tier 3: Error / local fallback indicator
   */
  async generateCompletion(options) {
    this.stats.totalRequests += 1;
    const errors = [];

    // --- Tier 1: Google Gemini Pool ---
    // Try each Gemini key candidate
    const geminiCandidates = [...this.geminiState].sort((a, b) => a.cooldownUntil - b.cooldownUntil);
    for (const keyState of geminiCandidates) {
      try {
        const result = await this._callGemini(keyState, options);
        this._recordSuccess(keyState);
        this.stats.geminiSuccess += 1;
        return {
          success: true,
          text: result,
          provider: `Gemini (${this.geminiModel}) [Key #${keyState.index}]`,
          tier: 1,
        };
      } catch (err) {
        this._recordFailure(keyState, err, err.isRateLimit);
        errors.push(`Gemini #${keyState.index}: ${err.message || err}`);
      }
    }

    console.warn('[ai-fallback] All Gemini keys failed/exhausted. Cascading to Tier 2: Groq Cloud...');

    // --- Tier 2: Groq Cloud Pool ---
    const groqCandidates = [...this.groqState].sort((a, b) => a.cooldownUntil - b.cooldownUntil);
    for (const keyState of groqCandidates) {
      try {
        const result = await this._callGroq(keyState, options);
        this._recordSuccess(keyState);
        this.stats.groqSuccess += 1;
        return {
          success: true,
          text: result,
          provider: `Groq (${this.groqModel}) [Key #${keyState.index}]`,
          tier: 2,
        };
      } catch (err) {
        this._recordFailure(keyState, err, err.isRateLimit);
        errors.push(`Groq #${keyState.index}: ${err.message || err}`);
      }
    }

    // --- Tier 3: Local Offline / Exhausted ---
    this.stats.localFallback += 1;
    console.warn('[ai-fallback] All AI providers exhausted or offline. Falling back to local engine.');
    return {
      success: false,
      text: null,
      provider: 'Local Offline Engine',
      tier: 3,
      errors,
    };
  }

  /**
   * AI-powered question understanding & slot classification.
   * Maps freeform French/English/Pidgin questions to standard store intents.
   */
  async aiUnderstandQuestion(question) {
    const systemPrompt = `You are a query classifier for a supermarket management copilot in Cameroon (English, French, and Cameroonian Pidgin).
Classify the user's question into exactly one intent, period, and optional subject.

Supported Intents:
- "revenue": sales total, turnover, earnings, takings, receipts, "combien j'ai vendu", "how much did I make"
- "top_products": best sellers, top revenue products, most sold items, "meilleures ventes", "wetin sell pass"
- "reorder": restock suggestions, purchase order advice, "what to order", "quoi commander", "reapprovisionner"
- "low_stock": out of stock or critically low stock, "rupture", "running low", "bientot fini"
- "slow_moving": dead stock, idle inventory, unsellable items, "invendus", "stock mort", "ne se vend pas"
- "margin": highest margin items, profit drivers, profitability, "marge", "rapporte le plus"
- "inactive_customers": at-risk or lost clients, stopped buying, "clients inactifs", "ne viennent plus"
- "top_customers": VIP clients, most frequent or highest spenders, "meilleurs clients"
- "seller_performance": cashier / staff sales ranking or named staff sales ("how did Marie do")
- "sales_drop": why sales dropped, comparison vs previous period, trend analysis, "pourquoi les ventes ont baisse"
- "daily_briefing": general overview, what to do today, priorities, "que faire aujourd'hui", "wetin I suppose do"

Supported Period IDs:
- "today" (today only)
- "yesterday" (yesterday only)
- "week" (last 7 days)
- "month" (last 30 days)
- "quarter" (last 90 days)
- "year" (last 365 days)

Output JSON only in this exact format:
{
  "intent": "revenue" | "top_products" | "reorder" | "low_stock" | "slow_moving" | "margin" | "inactive_customers" | "top_customers" | "seller_performance" | "sales_drop" | "daily_briefing",
  "period": "today" | "yesterday" | "week" | "month" | "quarter" | "year",
  "subject": string | null,
  "confidence": number (between 0.0 and 1.0)
}`;

    const prompt = `User question: "${question}"`;

    try {
      const resp = await this.generateCompletion({
        systemPrompt,
        prompt,
        temperature: 0.1,
        maxTokens: 200,
        responseJson: true,
      });

      if (!resp.success || !resp.text) return null;

      // Extract JSON
      let cleaned = resp.text.trim();
      if (cleaned.startsWith('```json')) cleaned = cleaned.replace(/^```json/, '').replace(/```$/, '').trim();
      else if (cleaned.startsWith('```')) cleaned = cleaned.replace(/^```/, '').replace(/```$/, '').trim();

      const parsed = JSON.parse(cleaned);
      if (!parsed.intent) return null;

      return {
        intent: parsed.intent,
        period: parsed.period || 'today',
        subject: parsed.subject ? String(parsed.subject).toLowerCase().trim() : null,
        confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.9,
        provider: resp.provider,
      };
    } catch (err) {
      console.warn('[ai-fallback] aiUnderstandQuestion failed:', err.message || err);
      return null;
    }
  }

  /**
   * Generates a grounded AI summary & business recommendation based on exact SQL results.
   */
  async aiGenerateSummary({ question, intent, resultData, language = 'en' }) {
    const systemPrompt = `You are Magida Supermarket AI Copilot — an expert retail intelligence assistant for supermarket owners.
Analyze the provided database query results and generate a concise executive summary (2-3 sentences max) with practical, actionable retail advice.

CRITICAL RULES:
1. Ground all numbers strictly in the factual data provided below. NEVER invent or hallucinate sales numbers, costs, or inventory quantities.
2. If data is empty or zero, state it clearly without making up figures.
3. Be direct, professional, and actionable for a busy store owner.
4. Respond in the same language as the user's question (French if asked in French, English if asked in English, or Cameroonian Pidgin if asked in Pidgin).

Output JSON only in this format:
{
  "summary": "Concise grounded summary with exact figures",
  "action_tip": "One clear operational action the owner should take today"
}`;

    const prompt = `Question: "${question}"
Intent: ${intent}
Factual Store Database Payload:
${JSON.stringify(resultData, null, 2)}`;

    try {
      const resp = await this.generateCompletion({
        systemPrompt,
        prompt,
        temperature: 0.2,
        maxTokens: 350,
        responseJson: true,
      });

      if (!resp.success || !resp.text) return null;

      let cleaned = resp.text.trim();
      if (cleaned.startsWith('```json')) cleaned = cleaned.replace(/^```json/, '').replace(/```$/, '').trim();
      else if (cleaned.startsWith('```')) cleaned = cleaned.replace(/^```/, '').replace(/```$/, '').trim();

      const parsed = JSON.parse(cleaned);
      return {
        summary: parsed.summary,
        action_tip: parsed.action_tip,
        provider: resp.provider,
      };
    } catch (err) {
      console.warn('[ai-fallback] aiGenerateSummary failed:', err.message || err);
      return null;
    }
  }

  /**
   * Diagnostic pool status for health checks & admin overview.
   */
  getPoolStatus() {
    const now = Date.now();
    return {
      gemini: {
        model: this.geminiModel,
        totalKeys: this.geminiState.length,
        healthyKeys: this.geminiState.filter((s) => s.cooldownUntil <= now).length,
        keys: this.geminiState.map((s) => ({
          index: s.index,
          masked: s.masked,
          status: s.cooldownUntil > now ? `Cooldown (${Math.ceil((s.cooldownUntil - now) / 1000)}s)` : 'Healthy',
          failures: s.failures,
          lastUsed: s.lastUsed ? new Date(s.lastUsed).toISOString() : null,
          lastError: s.lastError,
        })),
      },
      groq: {
        model: this.groqModel,
        totalKeys: this.groqState.length,
        healthyKeys: this.groqState.filter((s) => s.cooldownUntil <= now).length,
        keys: this.groqState.map((s) => ({
          index: s.index,
          masked: s.masked,
          status: s.cooldownUntil > now ? `Cooldown (${Math.ceil((s.cooldownUntil - now) / 1000)}s)` : 'Healthy',
          failures: s.failures,
          lastUsed: s.lastUsed ? new Date(s.lastUsed).toISOString() : null,
          lastError: s.lastError,
        })),
      },
      stats: this.stats,
    };
  }
}

const aiPool = new AIFallbackPool();

module.exports = {
  aiPool,
  AIFallbackPool,
};
