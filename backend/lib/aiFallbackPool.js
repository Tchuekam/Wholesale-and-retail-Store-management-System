/**
 * MAGIDA COPILOT — AI Fallback Pool & Cascade Provider
 *
 * Implements resilient multi-tier auto-failover across multiple API keys:
 * 1. Tier 1: Google Gemini Pool (rotates across provided Gemini keys on 429 / quota / errors)
 * 2. Tier 2: Groq Cloud Pool (cascades to Groq keys when Gemini is exhausted)
 * 3. Tier 3: Local Offline Rule Engine (graceful zero-crash offline fallback)
 */

// No keys are compiled in.
//
// Six live Google Gemini keys and three live Groq keys used to sit here as
// literals, in a tracked file, in a repository on GitHub. Anyone who cloned or
// forked the repo could bill AI usage to this project, and deleting them here
// does not un-publish them — the nine keys that were in this file must be
// treated as compromised and reissued at their provider consoles.
//
// A hub gets its keys from GEMINI_API_KEYS / GROQ_API_KEYS in its own .env.
// With neither set the pool now holds nothing, every tier reports zero healthy
// keys, and generate() falls through to the Tier-3 local rule engine — the same
// graceful degradation an offline shop already gets. That is the correct
// failure mode: a hub with no configured key answers from the local engine
// instead of quietly spending somebody else's quota.
const DEFAULT_GEMINI_KEYS = [];

const DEFAULT_GROQ_KEYS = [];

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

    this.geminiModel = process.env.GEMINI_MODEL || 'gemini-4-hydrogen';
    this.geminiVisionModel = process.env.GEMINI_VISION_MODEL || this.geminiModel;
    this.groqModel = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';
    this.groqVisionModel = process.env.GROQ_VISION_MODEL || 'meta-llama/llama-4-scout-17b-16e-instruct';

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
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.geminiModel}:generateContent`;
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
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': keyState.key,
      },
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
   * Robustly extract JSON object from model text (handles markdown code fences or preamble).
   */
  _parseJsonText(rawText) {
    let cleaned = String(rawText || '').trim();
    if (cleaned.startsWith('```json')) cleaned = cleaned.replace(/^```json/, '').replace(/```$/, '').trim();
    else if (cleaned.startsWith('```')) cleaned = cleaned.replace(/^```/, '').replace(/```$/, '').trim();
    try {
      return JSON.parse(cleaned);
    } catch {
      const start = cleaned.indexOf('{');
      const end = cleaned.lastIndexOf('}');
      if (start >= 0 && end > start) {
        return JSON.parse(cleaned.slice(start, end + 1));
      }
      throw new Error('Model did not return valid JSON');
    }
  }

  /**
   * Execute a multimodal image+text request against Gemini API with a specific key.
   */
  async _callGeminiVision(keyState, { prompt, systemPrompt, imageBase64, mimeType = 'image/jpeg', temperature = 0.1, maxTokens = 2048 }) {
    const model = this.geminiVisionModel || this.geminiModel;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const parts = [];
    if (systemPrompt) {
      parts.push({ text: `SYSTEM INSTRUCTIONS:\n${systemPrompt}\n\n${prompt}` });
    } else {
      parts.push({ text: prompt });
    }
    parts.push({
      inlineData: {
        mimeType,
        data: imageBase64,
      },
    });

    const body = {
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature,
        maxOutputTokens: maxTokens,
        responseMimeType: 'application/json',
      },
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': keyState.key,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25000),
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
   * Execute a multimodal image+text request against Groq Vision API (Llama 4 Scout).
   */
  async _callGroqVision(keyState, { prompt, systemPrompt, imageBase64, mimeType = 'image/jpeg', temperature = 0.1, maxTokens = 2048 }) {
    const url = 'https://api.groq.com/openai/v1/chat/completions';
    const messages = [];
    if (systemPrompt) {
      messages.push({ role: 'system', content: systemPrompt });
    }
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: prompt },
        {
          type: 'image_url',
          image_url: {
            url: `data:${mimeType};base64,${imageBase64}`,
          },
        },
      ],
    });

    const body = {
      model: this.groqVisionModel,
      messages,
      temperature,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${keyState.key}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25000),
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
   * Lightweight validation ping for a store-supplied Gemini or Groq API key.
   */
  async testVisionKey(provider, apiKey) {
    const cleanKey = String(apiKey || '').trim();
    if (!cleanKey) return { ok: false, error: 'API key is empty' };
    try {
      if (provider === 'gemini') {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.geminiVisionModel}:generateContent`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cleanKey },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: 'Reply with OK' }] }],
            generationConfig: { maxOutputTokens: 8, temperature: 0 },
          }),
          signal: AbortSignal.timeout(10000),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, error: data?.error?.message || `Gemini returned HTTP ${res.status}` };
        return { ok: true, model: this.geminiVisionModel };
      }
      if (provider === 'groq') {
        const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cleanKey}` },
          body: JSON.stringify({
            model: this.groqVisionModel,
            messages: [{ role: 'user', content: 'Reply OK' }],
            max_tokens: 8,
            temperature: 0,
          }),
          signal: AbortSignal.timeout(10000),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, error: data?.error?.message || `Groq returned HTTP ${res.status}` };
        return { ok: true, model: this.groqVisionModel };
      }
      return { ok: false, error: 'Unsupported provider' };
    } catch (err) {
      return { ok: false, error: err?.message || 'Network check failed' };
    }
  }

  /**
   * Vision-based retail product recognition, OCR brand reading, shelf counting & categorization.
   * Cascades across:
   *   1. Store-configured & Env Google Gemini Vision keys (gemini-4-hydrogen)
   *   2. Store-configured & Env Groq Vision keys (meta-llama/llama-4-scout-17b-16e-instruct)
   * Returns null gracefully when no healthy cloud vision keys exist so clients rely on the
   * on-device MediaPipe Neural Engine + Visual Memory.
   */
  async aiAnalyzeProductImage({
    imageBase64,
    mimeType = 'image/jpeg',
    catalog = [],
    categories = [],
    language = 'en',
    extraGeminiKeys = [],
    extraGroqKeys = [],
  }) {
    const storeGemini = (Array.isArray(extraGeminiKeys) ? extraGeminiKeys : [])
      .map((k) => String(k || '').trim())
      .filter(Boolean)
      .map((key, i) => ({
        key,
        provider: 'gemini',
        index: `Store-${i + 1}`,
        masked: `${key.slice(0, 8)}...${key.slice(-4)}`,
        ephemeral: true,
        cooldownUntil: 0,
        failures: 0,
        lastUsed: 0,
      }));

    const storeGroq = (Array.isArray(extraGroqKeys) ? extraGroqKeys : [])
      .map((k) => String(k || '').trim())
      .filter(Boolean)
      .map((key, i) => ({
        key,
        provider: 'groq',
        index: `Store-${i + 1}`,
        masked: `${key.slice(0, 7)}...${key.slice(-4)}`,
        ephemeral: true,
        cooldownUntil: 0,
        failures: 0,
        lastUsed: 0,
      }));

    const geminiCandidates = [
      ...storeGemini,
      ...[...this.geminiState].sort((a, b) => a.cooldownUntil - b.cooldownUntil),
    ];
    const groqCandidates = [
      ...storeGroq,
      ...[...this.groqState].sort((a, b) => a.cooldownUntil - b.cooldownUntil),
    ];

    if (geminiCandidates.length === 0 && groqCandidates.length === 0) return null;

    const systemPrompt = `You are MAGIDA Retail Visual Counter Pro — a world-class computer-vision shelf auditing & product recognition specialist for retail stores, supermarkets, pharmacies, and wholesale depots.

YOUR MISSION:
1. Scan the image systematically left-to-right, top-to-bottom (shelf by shelf, row by row).
2. Read visible packaging text via OCR: brand name, product type, flavor/variant, and size/volume/weight (e.g. "Coca-Cola 50cl Bottle", "Nido Milk Powder 400g", "Omo Detergent 200g").
3. COUNT every clearly visible physical unit accurately — do NOT guess hidden items behind a shelf, and do NOT undercount stacked or lined-up bottles/cans/boxes.
4. Group identical SKUs together and report the exact integer "count" PLUS approximate normalized center coordinates "unit_points": [{"x":0..1,"y":0..1}] for each visible unit (up to 30 points per SKU).
5. Match against the provided Store Catalog whenever possible: set "matched_product_id" to that exact integer ID and keep the store's product name. Read any visible barcode digits into "barcode" if legible.
6. Assign "category_name" using an existing Store Category when it fits; otherwise use a clean retail category (Beverages, Dairy & Breakfast, Groceries & Staples, Snacks & Bakery, Personal Care & Hygiene, Household & Cleaning, Fresh Produce, Electronics & Accessories, Fashion & Footwear, Stationery & Office).
7. Provide tight normalized bounding box "bbox": { "x", "y", "w", "h" } in range 0..1 enclosing the SKU group.
8. Ignore non-product background clutter (shelves, price rails, walls, hands, tables).
9. Respond with STRICT JSON ONLY (language for scene_summary/notes: ${language === 'fr' ? 'French' : 'English'}):
{
  "scene_summary": "Brief 1-sentence retail audit summary of total items and shelf/counter contents",
  "items": [
    {
      "label": "Brand + Product + Size",
      "matched_product_id": 12 or null,
      "category_name": "Category",
      "barcode": null,
      "count": 4,
      "unit": "pcs",
      "confidence": 0.94,
      "estimated_price": 0,
      "bbox": { "x": 0.1, "y": 0.2, "w": 0.3, "h": 0.4 },
      "unit_points": [{ "x": 0.18, "y": 0.4 }, { "x": 0.28, "y": 0.4 }],
      "notes": "OCR / packaging detail"
    }
  ]
}`;

    const prompt = `Store Categories: ${JSON.stringify(categories.slice(0, 60))}
Store Catalog Sample (id, name, category, unit, barcode): ${JSON.stringify(catalog.slice(0, 180))}
Perform a precision visual product audit: recognize every brand/SKU, count every visible unit carefully, read any packaging labels, and categorize them.`;

    // Tier 1: Google Gemini Vision
    for (const keyState of geminiCandidates) {
      try {
        const text = await this._callGeminiVision(keyState, {
          systemPrompt,
          prompt,
          imageBase64,
          mimeType,
        });
        if (!keyState.ephemeral) this._recordSuccess(keyState);
        this.stats.geminiSuccess += 1;
        this.stats.totalRequests += 1;

        const parsed = this._parseJsonText(text);
        return {
          items: Array.isArray(parsed.items) ? parsed.items : [],
          scene_summary: typeof parsed.scene_summary === 'string' ? parsed.scene_summary : null,
          provider: `Gemini Vision (${this.geminiVisionModel}) [${keyState.ephemeral ? 'Store Key' : `Key #${keyState.index}`}]`,
        };
      } catch (err) {
        if (!keyState.ephemeral) this._recordFailure(keyState, err, err.isRateLimit);
        else console.warn(`[ai-fallback] Store Gemini vision key failed: ${err?.message || err}`);
      }
    }

    // Tier 2: Groq Vision (Llama 4 Scout)
    for (const keyState of groqCandidates) {
      try {
        const text = await this._callGroqVision(keyState, {
          systemPrompt,
          prompt,
          imageBase64,
          mimeType,
        });
        if (!keyState.ephemeral) this._recordSuccess(keyState);
        this.stats.groqSuccess += 1;
        this.stats.totalRequests += 1;

        const parsed = this._parseJsonText(text);
        return {
          items: Array.isArray(parsed.items) ? parsed.items : [],
          scene_summary: typeof parsed.scene_summary === 'string' ? parsed.scene_summary : null,
          provider: `Groq Vision (${this.groqVisionModel}) [${keyState.ephemeral ? 'Store Key' : `Key #${keyState.index}`}]`,
        };
      } catch (err) {
        if (!keyState.ephemeral) this._recordFailure(keyState, err, err.isRateLimit);
        else console.warn(`[ai-fallback] Store Groq vision key failed: ${err?.message || err}`);
      }
    }

    this.stats.localFallback += 1;
    return null;
  }

  /**
   * Internal helper: build prioritized Gemini & Groq candidate key lists (store keys first, then env keys).
   */
  _buildVisionCandidates(extraGeminiKeys = [], extraGroqKeys = []) {
    const storeGemini = (Array.isArray(extraGeminiKeys) ? extraGeminiKeys : [])
      .map((k) => String(k || '').trim())
      .filter(Boolean)
      .map((key, i) => ({
        key,
        provider: 'gemini',
        index: `Store-${i + 1}`,
        masked: `${key.slice(0, 8)}...${key.slice(-4)}`,
        ephemeral: true,
        cooldownUntil: 0,
        failures: 0,
        lastUsed: 0,
      }));

    const storeGroq = (Array.isArray(extraGroqKeys) ? extraGroqKeys : [])
      .map((k) => String(k || '').trim())
      .filter(Boolean)
      .map((key, i) => ({
        key,
        provider: 'groq',
        index: `Store-${i + 1}`,
        masked: `${key.slice(0, 7)}...${key.slice(-4)}`,
        ephemeral: true,
        cooldownUntil: 0,
        failures: 0,
        lastUsed: 0,
      }));

    return {
      geminiCandidates: [
        ...storeGemini,
        ...[...this.geminiState].sort((a, b) => a.cooldownUntil - b.cooldownUntil),
      ],
      groqCandidates: [
        ...storeGroq,
        ...[...this.groqState].sort((a, b) => a.cooldownUntil - b.cooldownUntil),
      ],
    };
  }

  /**
   * Shared multimodal JSON vision runner cascading Gemini -> Groq with failover.
   */
  async _runVisionJson({
    systemPrompt,
    prompt,
    imageBase64,
    mimeType = 'image/jpeg',
    temperature = 0.1,
    maxTokens = 2048,
    extraGeminiKeys = [],
    extraGroqKeys = [],
  }) {
    const { geminiCandidates, groqCandidates } = this._buildVisionCandidates(extraGeminiKeys, extraGroqKeys);
    if (geminiCandidates.length === 0 && groqCandidates.length === 0) return null;

    // Tier 1: Google Gemini Vision
    for (const keyState of geminiCandidates) {
      try {
        const text = await this._callGeminiVision(keyState, {
          systemPrompt,
          prompt,
          imageBase64,
          mimeType,
          temperature,
          maxTokens,
        });
        if (!keyState.ephemeral) this._recordSuccess(keyState);
        this.stats.geminiSuccess += 1;
        this.stats.totalRequests += 1;

        const parsed = this._parseJsonText(text);
        return {
          parsed,
          provider: `Gemini Vision (${this.geminiVisionModel}) [${keyState.ephemeral ? 'Store Key' : `Key #${keyState.index}`}]`,
        };
      } catch (err) {
        if (!keyState.ephemeral) this._recordFailure(keyState, err, err.isRateLimit);
        else console.warn(`[ai-fallback] Store Gemini vision key failed: ${err?.message || err}`);
      }
    }

    // Tier 2: Groq Vision (Llama 4 Scout)
    for (const keyState of groqCandidates) {
      try {
        const text = await this._callGroqVision(keyState, {
          systemPrompt,
          prompt,
          imageBase64,
          mimeType,
          temperature,
          maxTokens,
        });
        if (!keyState.ephemeral) this._recordSuccess(keyState);
        this.stats.groqSuccess += 1;
        this.stats.totalRequests += 1;

        const parsed = this._parseJsonText(text);
        return {
          parsed,
          provider: `Groq Vision (${this.groqVisionModel}) [${keyState.ephemeral ? 'Store Key' : `Key #${keyState.index}`}]`,
        };
      } catch (err) {
        if (!keyState.ephemeral) this._recordFailure(keyState, err, err.isRateLimit);
        else console.warn(`[ai-fallback] Store Groq vision key failed: ${err?.message || err}`);
      }
    }

    this.stats.localFallback += 1;
    return null;
  }

  /**
   * ULTRA-FAST CAMERA PRODUCT DIGITALIZER:
   * Point an article at the camera -> instantly captures clean product name, brand,
   * size/volume, category, barcode, SKU, wholesale/retail packaging hints, price tag OCR,
   * count in frame, tight crop bbox, and catalog duplicate match.
   */
  async aiDigitizeProductImage({
    imageBase64,
    mimeType = 'image/jpeg',
    catalog = [],
    categories = [],
    currency = 'XAF',
    language = 'en',
    barcodeHint = null,
    extraGeminiKeys = [],
    extraGroqKeys = [],
  }) {
    const langName = language === 'fr' ? 'French' : 'English';
    const systemPrompt = `You are MAGIDA Instant Product Digitalizer — an ultra-fast, precision retail & wholesale cataloguing AI for supermarkets, groceries, pharmacies, and depots (especially West/Central Africa & international FMCG brands).

YOUR MISSION:
The seller is pointing a camera at a product (or small stack/pack of the same product) to instantly add or match it in their POS catalog.
1. READ ALL PACKAGING TEXT via OCR: exact Brand, Product Name, Flavor/Variant, Net Weight/Volume/Size (e.g. "Mayonnaise Délice 500g", "Eau en sachet Sahel 50cl", "Lait Nido 400g", "Savon Azur 200g").
2. Keep the "name" concise, clear, and customer-ready for receipts (Brand + Product + Size, written naturally in ${langName} unless brand text is in another language).
3. Detect "brand", "size_label" (e.g. "500g", "1.5L", "Pack x12"), and normalized "unit" (one of: "pcs", "btl", "can", "pack", "box", "carton", "sachet", "jar", "kg", "g", "L", "pair").
4. Detect "packaging_type": "retail_unit" | "multi_pack" | "wholesale_carton" | "bulk", plus "units_per_pack" (e.g. 12 or 24 if a pack/carton label says x12/x24, otherwise 1).
5. Categorize into the best matching existing Store Category whenever possible; otherwise propose a clean, reusable retail category name in ${langName}.
6. Read any visible barcode digits (EAN-13 / UPC / Code128) into "barcode" (or keep barcode_hint if provided). Suggest a clean short "sku_suggestion" (6-14 uppercase alphanumeric chars, e.g. "DEL-MAY-500G").
7. Check if a printed PRICE STICKER or SHELF PRICE TAG is visible in the photo: if yes, read the exact number into "visible_price_tag" (in ${currency}); otherwise set "visible_price_tag" to null. Never hallucinate fake prices.
8. Count how many identical visible units of this hero article appear in the frame ("detected_count", integer >= 1).
9. Match against the provided Store Catalog if this exact item already exists (set "matched_product_id" to its integer id, else null).
10. Return a tight normalized bounding box "bbox": { "x", "y", "w", "h" } (0..1) around the main product so the app can crop a clean product thumbnail photo.
11. Return 2-5 bilingual search "tags" and a brief 1-line "description" in ${langName}.
12. Respond with STRICT JSON ONLY:
{
  "name": "Mayonnaise Délice 500g",
  "brand": "Délice",
  "size_label": "500g",
  "unit": "jar",
  "packaging_type": "retail_unit",
  "units_per_pack": 1,
  "category_name": "Mayonnaise",
  "barcode": null,
  "sku_suggestion": "DEL-MAY-500G",
  "description": "Jar of fine creamy mayonnaise (500g).",
  "visible_price_tag": null,
  "suggested_low_stock_threshold": 5,
  "detected_count": 1,
  "matched_product_id": null,
  "confidence": 0.94,
  "tags": ["mayonnaise", "delice", "condiment", "500g"],
  "bbox": { "x": 0.15, "y": 0.1, "w": 0.7, "h": 0.8 },
  "notes": "Short OCR or packaging note"
}`;

    const prompt = `Currency: ${currency}
Barcode detected by camera scanner: ${barcodeHint || 'none'}
Existing Store Categories: ${JSON.stringify(categories.slice(0, 60))}
Existing Store Catalog (id, name, category, unit, barcode): ${JSON.stringify(catalog.slice(0, 180))}
Digitize the main retail/wholesale article in this image now.`;

    const res = await this._runVisionJson({
      systemPrompt,
      prompt,
      imageBase64,
      mimeType,
      temperature: 0.1,
      maxTokens: 1100,
      extraGeminiKeys,
      extraGroqKeys,
    });
    if (!res) return null;
    return {
      product: res.parsed,
      provider: res.provider,
    };
  }

  /**
   * SMART RECEIPT & SUPPLIER INVOICE SCANNER:
   * Reads printed or handwritten wholesale receipts, delivery notes, operational expense bills,
   * and credit slips — extracting vendor, totals, payment/due balance, and routing every line
   * automatically to Stock (Restock / New Product), Operational Expenses, or Dues.
   */
  async aiScanReceiptImage({
    imageBase64,
    mimeType = 'image/jpeg',
    catalog = [],
    categories = [],
    suppliers = [],
    customers = [],
    currency = 'XAF',
    language = 'en',
    extraGeminiKeys = [],
    extraGroqKeys = [],
  }) {
    const langName = language === 'fr' ? 'French' : 'English';
    const systemPrompt = `You are MAGIDA Smart Receipt & Accounting AI — an expert retail accountant and inventory intake specialist for wholesale & retail shops (fluent in French & English printed and handwritten receipts, invoices, bons de livraison, factures, and credit notes).

YOUR MISSION:
Analyze this receipt/invoice image and extract EVERY financial and inventory detail so MAGIDA can automatically route everything to the right modules (Stock, New Products, Purchase Orders, Operational Expenses, and Supplier/Customer Dues).

CLASSIFICATION RULES:
1. Determine "document_type":
   - "supplier_purchase": Merchandise / stock bought from a wholesaler or supplier for resale.
   - "operational_expense": Non-resale business expenses ONLY (electricity/ENEO, water/CDE, rent, transport/taxi/moto, fuel/generator, packaging bags, cleaning supplies, repairs, airtime/internet, staff food).
   - "mixed": Contains BOTH merchandise for resale AND operational charges (e.g. wholesale food items + "Transport / Livraison / Manutention / Sachets" on the same receipt).
   - "customer_credit": A credit slip / "Bon / Dette Client" where a CUSTOMER bought goods from the store on credit and owes money to the store.
2. Read header & payment details accurately:
   - "vendor_name", "vendor_phone", "vendor_address" (supplier name, or customer name if customer_credit). Match against Existing Suppliers (or Existing Customers) if clearly the same entity.
   - "receipt_number" (invoice/facture/bon number if visible), "receipt_date" (YYYY-MM-DD if visible, else null).
   - "currency" (default "${currency}").
   - "subtotal", "tax", "discount", "total_amount".
   - Payment detection — VERY IMPORTANT: look carefully for words like "Avance", "Payé", "Versé", "Acompte", "Reste à payer", "Solde", "Crédit", "Non payé", "Balance due", "Paid", "Due date / Échéance":
     * If explicitly unpaid / credit / reste = total -> payment_status="unpaid", amount_paid=0, balance_due=total_amount.
     * If partial payment / avance / acompte shown -> payment_status="partial", amount_paid=<paid>, balance_due=<remaining>.
     * If fully paid / acquitté / cash receipt with no remaining balance -> payment_status="paid", amount_paid=total_amount, balance_due=0.
   - "payment_method": "cash" | "momo" | "om" | "card" | "credit" | "other".
   - "due_date": YYYY-MM-DD if an échéance/due date is written, else null.
3. Extract EVERY line item accurately in "lines":
   - For each line, decide smart "route_to":
     * "stock": merchandise to add to store inventory (food, drinks, cosmetics, wholesale cartons, goods for resale).
     * "expense": operational cost (transport, delivery, loading, bags, fuel, electricity, rent, fees, repairs).
   - For "stock" lines:
     * Match against Existing Store Catalog ("matched_product_id") if clearly the same item; otherwise null.
     * Clean "product_name" (expand messy abbreviations cleanly, e.g. "Mayon. Delice 500g" -> "Mayonnaise Délice 500g").
     * Assign "category_name" from Existing Store Categories if fitting, else a clean retail category in ${langName}.
     * Extract numeric "quantity", "unit" ("pcs", "carton", "pack", "sachet", "btl", "kg", "L", "box"), "unit_cost", and "line_total". Verify quantity * unit_cost ≈ line_total! If only line_total and quantity are printed, compute unit_cost = line_total / quantity.
     * Provide "suggested_retail_price": for unmatched new items, suggest a practical retail price (~20% markup rounded cleanly to nearest 25/50 in ${currency}) ONLY if unit_cost > 0; for matched products keep existing retail price or 0.
   - For "expense" lines:
     * Set "category_name" to a crisp expense category (e.g. "Transport", "Utilities", "Packaging", "Fuel", "Rent", "Maintenance", "Supplies", "General").
     * Set quantity=1, unit="pcs", unit_cost=line_total, line_total=<amount>.
4. Provide "summary" (1 concise sentence in ${langName}) and "accounting_notes" (1-4 short bullet insights in ${langName}, e.g. math reconciliation check, partial due detection, transport fee split).
5. NEVER invent items that aren't on the receipt. If text is partially illegible, extract what is readable and lower "confidence".
6. Respond with STRICT JSON ONLY:
{
  "document_type": "supplier_purchase",
  "confidence": 0.92,
  "summary": "Brief summary in ${langName}",
  "vendor_name": "Ets Kamga Distribution",
  "vendor_phone": "677001122",
  "vendor_address": null,
  "matched_supplier_id": null,
  "matched_customer_id": null,
  "receipt_number": "FAC-2026-041",
  "receipt_date": "2026-12-20",
  "currency": "${currency}",
  "subtotal": 45000,
  "tax": 0,
  "discount": 0,
  "total_amount": 45000,
  "amount_paid": 30000,
  "balance_due": 15000,
  "payment_status": "partial",
  "payment_method": "cash",
  "due_date": null,
  "accounting_notes": ["..."],
  "lines": [
    {
      "route_to": "stock",
      "raw_description": "Carton Mayonnaise Delice",
      "product_name": "Mayonnaise Délice",
      "matched_product_id": null,
      "category_name": "Mayonnaise",
      "quantity": 10,
      "unit": "pcs",
      "unit_cost": 1000,
      "line_total": 10000,
      "suggested_retail_price": 1200,
      "notes": null
    }
  ]
}`;

    const prompt = `Store Currency: ${currency}
Existing Suppliers (id, name, phone): ${JSON.stringify(suppliers.slice(0, 60))}
Existing Customers (id, name, phone): ${JSON.stringify(customers.slice(0, 60))}
Existing Categories: ${JSON.stringify(categories.slice(0, 60))}
Existing Store Catalog (id, name, category, unit, cost, price): ${JSON.stringify(catalog.slice(0, 180))}
Extract all receipt/invoice details and route every line item smartly.`;

    const res = await this._runVisionJson({
      systemPrompt,
      prompt,
      imageBase64,
      mimeType,
      temperature: 0.05,
      maxTokens: 3200,
      extraGeminiKeys,
      extraGroqKeys,
    });
    if (!res) return null;
    return {
      receipt: res.parsed,
      provider: res.provider,
    };
  }

  /**
   * Generates a concise executive outlook narrative strictly grounded in computed forecast metrics.
   */
  async aiGenerateForecastOutlook({ predictionSummary, language = 'en' }) {
    if (this.geminiState.length === 0 && this.groqState.length === 0) return null;

    const systemPrompt = `You are Magida Business Intelligence Advisor for a retail & wholesale store owner.
Given exact statistical forecast figures, write a concise 2-3 sentence executive forecast outlook and 2 concrete priorities.
NEVER invent figures outside the JSON provided. Respond in ${language === 'fr' ? 'French' : 'English'}.
Output JSON only:
{
  "headline": "Short 6-10 word forecast headline",
  "outlook": "2-3 sentence grounded executive summary",
  "priorities": ["Priority 1", "Priority 2"]
}`;

    try {
      const resp = await this.generateCompletion({
        systemPrompt,
        prompt: `Forecast Payload:\n${JSON.stringify(predictionSummary)}`,
        temperature: 0.2,
        maxTokens: 320,
        responseJson: true,
      });
      if (!resp.success || !resp.text) return null;
      let cleaned = resp.text.trim();
      if (cleaned.startsWith('```json')) cleaned = cleaned.replace(/^```json/, '').replace(/```$/, '').trim();
      else if (cleaned.startsWith('```')) cleaned = cleaned.replace(/^```/, '').replace(/```$/, '').trim();
      const parsed = JSON.parse(cleaned);
      return {
        headline: parsed.headline || null,
        outlook: parsed.outlook || null,
        priorities: Array.isArray(parsed.priorities) ? parsed.priorities.slice(0, 3) : [],
        provider: resp.provider,
      };
    } catch {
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
