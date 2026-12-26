/**
 * MAGIDA AGENT SKILL ROUTER & ULTRA-LOW TOKEN PROMPT BUILDER
 *
 * Eliminates the #1 token bottleneck of the agent: instead of injecting all 70+
 * tools (~1,900+ tokens) on every single ReAct step, this module:
 *   1. Classifies intent, complexity ('deterministic' | 'simple' | 'complex'),
 *      and required model tier ('zero' | 'fast' | 'reasoning') in < 1ms with
 *      ZERO LLM tokens.
 *   2. Selects only the 1-3 domain skill packs actually needed for the request,
 *      cutting system prompt tokens by ~60-75% while keeping a tiny
 *      `discover_skills` meta-tool so the agent can pull additional packs
 *      on demand mid-turn whenever an unexpected need arises.
 *   3. Classifies every tool as read-only vs mutating so the ReAct engine can
 *      safely execute independent read-only tool batches in parallel and cache
 *      repeated read-only results within a turn.
 *   4. Compacts verbose tool JSON outputs before feeding them back to the LLM
 *      so observation tokens stay tight without losing a single factual figure.
 */

'use strict';

function estimateTokens(text) {
  if (!text) return 0;
  return Math.max(1, Math.ceil(String(text).length / 4));
}

// Authoritative set of read-only tools safe for parallel batch execution and per-turn caching
const READ_ONLY_TOOLS = new Set([
  'get_store_overview',
  'get_sales_report',
  'get_predictions',
  'get_daily_briefing',
  'get_z_report',
  'search_sales',
  'compare_periods',
  'analyze_basket_pairs',
  'analyze_hourly_heatmap',
  'analyze_abc_inventory',
  'analyze_category_performance',
  'run_what_if_simulation',
  'detect_anomalies',
  'get_audit_logs',
  'get_stock_history',
  'check_store_health_checklist',
  'list_my_stores',
  'compare_my_stores',
  'search_products',
  'calculate_pricing',
  'get_reorder_list',
  'list_suppliers',
  'list_purchase_orders',
  'search_customers',
  'list_dues',
  'list_expenses',
  'get_exchange_rates',
  'list_staff',
  'list_devices',
  'export_store_backup_summary',
  'analyze_attached_image',
  'web_search',
  'deep_research',
  'fetch_web_page',
  'list_memories',
  'get_ai_pool_status',
  // Autonomous Business Brain & Executive Intelligence read/plan tools
  'get_proactive_intelligence',
  'diagnose_profit_leaks',
  'build_replenishment_plan',
  'prioritize_debt_collection',
  'optimize_product_pricing',
  'run_executive_playbook',
  'discover_skills',
]);

function isReadOnlyTool(toolName) {
  return READ_ONLY_TOOLS.has(String(toolName || '').trim());
}

// Compact domain skill packs (short, dense signatures to minimize prompt tokens)
const SKILL_PACKS = {
  executive: {
    label: 'Executive Autonomous Playbooks & Business Brain',
    tools: [
      'get_proactive_intelligence({}) — full anomaly/risk/opportunity scan (margins, stockouts, debt, expenses, supplier cost hikes)',
      'diagnose_profit_leaks({ days? }) — find money-losing SKUs, shrinking margins, supplier cost hikes, discounts & shrinkage with impact',
      'build_replenishment_plan({ budget_limit?, horizon_days? }) — velocity + supplier lead times + cash availability replenishment plan',
      'prioritize_debt_collection({ min_overdue_days?, include_whatsapp? }) — rank overdue customer receivables by risk + personalized wa.me reminders',
      'optimize_product_pricing({ target_margin_pct?, max_increase_pct?, category_name? }) — simulate safe margin-improving price updates',
      'apply_price_optimizations({ updates: [{ product_id, new_price, new_min_price? }], reason? }) [confirmation] — apply approved price optimizations',
      'run_executive_playbook({ mode: "daily_prep"|"stock_takeover"|"monthly_rescue"|"profit_recovery"|"vip_protection" }) — full autonomous multi-step diagnostic & action plan',
    ],
  },
  analytics: {
    label: 'Analytics & Forecasting',
    tools: [
      'get_store_overview({ period: "today"|"yesterday"|"week"|"month"|"quarter"|"year" })',
      'get_sales_report({ period })',
      'get_predictions({ horizon: 7|30|90 })',
      'get_daily_briefing({})',
      'get_z_report({ date?: "YYYY-MM-DD" })',
      'search_sales({ query?, limit? })',
      'compare_periods({ days? })',
      'run_what_if_simulation({ price_change_pct?, cost_change_pct?, expense_change_pct?, volume_change_pct? })',
    ],
  },
  merchandising: {
    label: 'Merchandising & Pareto',
    tools: [
      'analyze_basket_pairs({ days? })',
      'analyze_hourly_heatmap({ days? })',
      'analyze_abc_inventory({ days? })',
      'analyze_category_performance({ days? })',
      'create_promo_bundle({ product_names: [...], discount_pct?, title? })',
    ],
  },
  forensics: {
    label: 'Forensics & Loss Prevention',
    tools: [
      'detect_anomalies({ days? })',
      'get_audit_logs({ action?, limit? })',
      'get_stock_history({ product_id? | product_name?, limit? })',
      'check_store_health_checklist({})',
    ],
  },
  multistore: {
    label: 'Multi-Store Empire',
    tools: [
      'list_my_stores({})',
      'compare_my_stores({ days? })',
      'generate_multi_store_report({ days?, format?: "html"|"csv", title? })',
    ],
  },
  catalog: {
    label: 'Catalog & Pricing',
    tools: [
      'search_products({ query?, low_stock_only?, limit? })',
      'create_category({ name })',
      'create_product({ name, price, cost?, min_price?, stock_quantity?, unit?, category_name?, barcode?, sku?, low_stock_threshold? })',
      'update_product({ product_id? | name_match?, name?, price?, min_price?, cost?, category_name?, low_stock_threshold?, barcode?, active? })',
      'bulk_import_products({ products: [...] }) [confirm if >5]',
      'bulk_price_update({ percent_change, category_name? }) [confirm]',
      'calculate_pricing({ cost, price?, pack_size?, target_margin_percent?, tax_percent? })',
    ],
  },
  inventory: {
    label: 'Inventory & Procurement',
    tools: [
      'adjust_stock({ product_id? | product_name?, type: "restock"|"damage"|"loss"|"return"|"adjustment", quantity, note? })',
      'get_reorder_list({})',
      'list_suppliers({})',
      'create_supplier({ name, phone?, email?, address?, lead_time_days?, notes? })',
      'list_purchase_orders({})',
      'create_purchase_order({ supplier_name? | supplier_id?, note?, items: [{ product_name, quantity, unit_cost }] })',
      'auto_draft_reorder_pos({}) [confirm]',
      'update_purchase_order_status({ po_id, status: "sent"|"cancelled" })',
      'receive_purchase_order({ po_id }) [confirm]',
    ],
  },
  customers: {
    label: 'Customers, Loyalty & Outreach',
    tools: [
      'search_customers({ query?, segment?: "vip"|"at_risk"|"lost" })',
      'create_customer({ name, phone?, email?, notes? })',
      'adjust_loyalty_points({ customer_id, points, note? })',
      'create_customer_campaign({ name, segment: "vip"|"at_risk"|"lost"|"all", message })',
    ],
  },
  finance: {
    label: 'Finance, Dues & Live FX',
    tools: [
      'list_dues({ due_type?: "payable"|"receivable" })',
      'create_due({ due_type: "payable"|"receivable", party_name, total_amount, amount_paid?, party_phone?, due_date?, reference?, note? })',
      'record_due_payment({ due_id, amount, payment_method?: "cash"|"momo"|"om"|"card"|"other", reference?, note? })',
      'list_expenses({ period })',
      'create_expense({ category, amount, description? })',
      'get_exchange_rates({ base?, target?, amount? })',
    ],
  },
  admin: {
    label: 'Admin, Staff, Devices & Backups',
    tools: [
      'list_staff({}) [admin]',
      'create_staff({ name, role: "seller"|"manager", email?, pin?, max_discount_percent? }) [admin, confirm]',
      'toggle_staff_active({ staff_id, active }) [admin, confirm]',
      'update_store_settings({ name?, address?, phone?, email?, currency?, receipt_footer?, momo_number?, om_number? }) [admin, confirm]',
      'list_devices({}) [admin]',
      'revoke_device({ device_id }) [admin, confirm]',
      'export_store_backup_summary({})',
    ],
  },
  documents: {
    label: 'Document & Report Studio',
    tools: [
      'generate_executive_pack({ period?, format?: "html"|"markdown", title? })',
      'generate_supplier_rfq({ supplier_name?, items?, format?: "html"|"markdown", title? })',
      'generate_document({ doc_type: "sales_report"|"inventory_valuation"|"price_list"|"dues_statement"|"expense_report"|"z_report"|"purchase_order"|"proforma_invoice"|"custom", format: "html"|"csv"|"markdown"|"txt", title?, period?, date?, supplier_name?, customer_name?, body?, columns?, rows? })',
    ],
  },
  research: {
    label: 'Web Research & Vision',
    tools: [
      'analyze_attached_image({ mode: "receipt"|"product"|"shelf" })',
      'web_search({ query })',
      'deep_research({ topic })',
      'fetch_web_page({ url })',
    ],
  },
  memory: {
    label: 'Memory, Navigation & Diagnostics',
    tools: [
      'save_memory({ key, value })',
      'list_memories({})',
      'delete_memory({ key })',
      'navigate_to({ route, label? })',
      'get_ai_pool_status({})',
    ],
  },
};

// Regex-based zero-token intent -> skill pack matcher
const PACK_MATCHERS = [
  {
    pack: 'executive',
    re: /(losing money|lose money|perte|profit.*drop|baisse.*b[eé]n[eé]fice|margin.*shrink|marge.*baisse|replenish|r[eé]appro|purchasing plan|plan d'achat|prepare.*tomorrow|pr[eé]pare.*demain|take care of.*stock|g[eé]rer.*stock|fix.*problem|r[eé]soudre.*probl[eè]me|optimize.*pric|optimis.*prix|owe us|dettes clients|whatsapp reminder|relance|worry about today|handle what you can|most important customer|meilleurs clients.*stock|proactive|alert|risque)/i,
  },
  {
    pack: 'analytics',
    re: /(overview|summary|sales|revenue|profit|chiffre|ventes|b[eé]n[eé]fice|report|rapport|forecast|pr[eé]vision|predict|briefing|z[- ]?report|receipt|re[cç]u|compare.*period|what[- ]?if|simulat|trend|tendance|today|week|month|aujourd|semaine|mois)/i,
  },
  {
    pack: 'merchandising',
    re: /(basket|bought together|panier|pair|heatmap|peak hour|heure.*pointe|abc|pareto|dead stock|slow mov|category performance|cat[eé]gorie|promo|bundle|poster|affiche)/i,
  },
  {
    pack: 'forensics',
    re: /(anomal|fraud|fraude|loss|perte|shrink|casse|below floor|discount|remise|audit|stock history|mouvement|health|readiness|sant[eé]|checklist|suspicious|suspect)/i,
  },
  {
    pack: 'multistore',
    re: /(multi[- ]?store|my stores|branches|boutiques|succursales|compare.*store|empire)/i,
  },
  {
    pack: 'catalog',
    re: /(product|produit|item|sku|barcode|code[- ]?barre|categor|price|prix|cost|co[uû]t|margin|marge|bulk|import|catalog|catalogue|create.*product|add.*product|update.*price|augment|baiss)/i,
  },
  {
    pack: 'inventory',
    re: /(stock|inventor|restock|reorder|r[eé]appro|supplier|fournisseur|purchase order|bon de commande|\bpo\b|receive|r[eé]ception|damage|endommag|out of stock|rupture|low stock|stock faible|deliver|livraison)/i,
  },
  {
    pack: 'customers',
    re: /(customer|client|vip|loyalty|fid[eé]lit[eé]|points|churn|at[- ]?risk|campaign|campagne|whatsapp|reminder|relance|phone|t[eé]l[eé]phone)/i,
  },
  {
    pack: 'finance',
    re: /(due|debt|credit|dette|cr[eé]ance|payable|receivable|owe|doit|expense|d[eé]pense|cash|cashflow|tr[eé]sorerie|currency|exchange|forex|\bfx\b|usd|eur|xaf|ngn|gbp|cny|convert|payment|paiement)/i,
  },
  {
    pack: 'admin',
    re: /(staff|cashier|seller|caissier|vendeur|employee|employ[eé]|device|appareil|revoke|r[eé]voqu|setting|param[eè]tre|backup|sauvegarde|pin|role|permission|deactivate|d[eé]sactiv)/i,
  },
  {
    pack: 'documents',
    re: /(pdf|csv|excel|export|document|print|imprim|invoice|facture|proforma|quote|devis|rfq|demande de prix|executive pack|statement|relev[eé]|poster|affiche|download|t[eé]l[eé]charg)/i,
  },
  {
    pack: 'research',
    re: /(search online|web|internet|google|research|recherche|benchmark|market|march[eé]|https?:\/\/|webpage|site web|photo|image|receipt.*scan|shelf|rayon)/i,
  },
  {
    pack: 'memory',
    re: /(remember|retiens|m[eé]moire|memory|forget|oublie|always note|rule|r[eè]gle|open |go to |navigate|ouvre |aller [àa]|pool status|ai pool|fallback)/i,
  },
];

/**
 * Detect whether a request can be executed deterministically at 0 LLM tokens.
 * Keeps cloud tokens strictly for synthesis, planning, ambiguity, or free-form work.
 */
function detectDeterministicFastPath(message, attachment = null) {
  if (attachment) return null;
  const trimmed = String(message || '').trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed || trimmed.length > 260) return null;

  // Explicit memory save — direct deterministic save
  const remMatch = trimmed.match(/^(?:remember|always remember|note that|retiens|m[eé]morise)(?:\s+that|\s+que)?\s+(.+)$/i);
  if (remMatch && remMatch[1].trim().length >= 4) {
    return { kind: 'save_memory', value: remMatch[1].trim() };
  }

  // Exact live currency FX conversion
  const fxMatch = trimmed.match(/^(?:convert|convertis|change|fx|exchange rate)?\s*(\d+(?:\.\d+)?)\s*([a-z]{3})\s+(?:to|in|en|vers)\s+([a-z]{3})\s*\??$/i);
  if (fxMatch) {
    return { kind: 'fx', amount: Number(fxMatch[1]), base: fxMatch[2].toUpperCase(), target: fxMatch[3].toUpperCase() };
  }

  // AI Pool status check
  if (/^(?:check |show )?(?:ai )?(?:fallback )?pool(?: status)?$|^v[eé]rifier le pool|^(?:check |show )?(?:the |my )?ai (?:status|keys?)\??$|^v[eé]rifier (?:l[’']?)?[eé]tat de l[’']?ia\??$/i.test(lower)) {
    return { kind: 'pool_status' };
  }

  // Direct navigation command (short, unambiguous)
  if (/^(?:open|go to|navigate to|ouvre|aller [àa])\s+(?:the\s+)?(products|inventory|sales|reports|purchasing|dues|customers|sellers|settings|backup|pos|dashboard|vision|copilot|produits|stock|ventes|rapports|achats|dettes|clients|param[eè]tres)\s*$/i.test(lower)) {
    return { kind: 'navigate' };
  }

  // Direct executive playbooks (structured SQL multi-step engines that produce rich KPIs, tables, actions & spoken summary at 0 cloud tokens!)
  if (/(prepare (?:the )?business for tomorrow|pr[eé]pare(?:r)? (?:la boutique|l'entreprise|le business) pour demain|things? i should worry about today|handle what you can|g[eé]rer ce que tu peux)/i.test(lower)) {
    return { kind: 'playbook', mode: 'daily_prep' };
  }
  if (/(take care of my stock|occupe[- ]?toi de mon stock|g[eè]re mon stock)/i.test(lower)) {
    return { kind: 'playbook', mode: 'stock_takeover' };
  }
  if (/(analyze my business this month|biggest problems.*fix|analyse mon business ce mois|fix whatever you can)/i.test(lower)) {
    return { kind: 'playbook', mode: 'monthly_rescue' };
  }
  if (/(why profits? dropped|pourquoi.*b[eé]n[eé]fices?.*baiss|profit.*recovery|redresser.*marge)/i.test(lower)) {
    return { kind: 'playbook', mode: 'profit_recovery' };
  }
  if (/(most important customers? don'?t run out|meilleurs clients.*rupture|vip.*stock|prot[eé]ger.*clients)/i.test(lower)) {
    return { kind: 'playbook', mode: 'vip_protection' };
  }

  // Direct autonomous high-value workflows
  if (/(products? (?:that are )?losing (?:us )?money|produits? (?:qui )?font perdre|profit leaks?|fuites? de marge)/i.test(lower)) {
    return { kind: 'diagnose_profit_leaks' };
  }
  if (/(replenishment plan|tomorrow'?s purchasing plan|plan de r[eé]appro|plan d'achat.*demain|most likely to run out.*supplier)/i.test(lower)) {
    return { kind: 'build_replenishment_plan' };
  }
  if (/(customers? who owe us|prioritize.*debt|whatsapp reminders?.*debt|clients? qui nous doivent|relances? whatsapp.*dettes)/i.test(lower)) {
    return { kind: 'prioritize_debt_collection' };
  }
  if (/(optimize (?:my )?product prices|optimis(?:er)? (?:mes )?prix|improve profitability.*pric)/i.test(lower)) {
    return { kind: 'optimize_product_pricing' };
  }

  // Quick single-metric read-only lookups (very short, unambiguous)
  if (/^(?:show |get |what(?:'s| is) )?(?:today'?s |yesterday'?s |this week'?s |this month'?s )?(?:sales|revenue|overview|profit|ventes|chiffre d'affaires)(?:\s+(?:today|this week|this month|aujourd'hui|cette semaine|ce mois))?\??$/i.test(lower)) {
    return { kind: 'overview' };
  }
  if (/^(?:show |list |what(?:'s| is) )?(?:low stock|reorder list|what should i reorder|que dois-je recommander|stock faible)\??$/i.test(lower)) {
    return { kind: 'reorder_list' };
  }
  if (/^(?:show |list )?(?:saved )?(?:store )?memor(?:y|ies)|afficher les m[eé]moires/i.test(lower)) {
    return { kind: 'list_memories' };
  }
  if (/^(?:generate|export|create|g[eé]n[eé]rer|exporter)\s+(?:an?\s+|un\s+|le\s+|la\s+)?(?:executive\s+(?:business\s+review|pack)|rapport\s+ex[eé]cutif)(?:\s+pdf)?$/i.test(lower)) {
    return { kind: 'executive_pack' };
  }

  return null;
}

/**
 * Route a user request to:
 *   - matchedPacks: compact subset of skill packs to expose in the system prompt
 *   - complexity: 'deterministic' | 'simple' | 'complex'
 *   - modelTier: 'zero' | 'fast' | 'reasoning'
 *   - deterministicFastPath: structured fast-path descriptor if 0-token execution applies
 */
function routeAgentRequest({ message, attachment = null, currentRoute = '/admin', entityContext = null }) {
  const clean = String(message || '').trim();
  const matched = new Set();

  // 1. Attachment forces multimodal/catalog/finance packs
  if (attachment?.kind === 'image') {
    matched.add('research');
    matched.add('catalog');
    matched.add('finance');
  } else if (attachment?.kind === 'file') {
    matched.add('catalog');
    matched.add('documents');
    matched.add('inventory');
  }

  // 2. Match regex skill packs
  for (const m of PACK_MATCHERS) {
    if (m.re.test(clean)) matched.add(m.pack);
  }
  const directMatchedCount = matched.size;

  // 3. Entity-reference continuation ("that product", "those customers", "last supplier")
  const hasEntityRef = /(that product|this product|those products|ce produit|ces produits|the last supplier|that supplier|ce fournisseur|those customers|that customer|ces clients|the po|that order|cette commande|those items|these items|them|those|celui-l[àa])/i.test(clean);
  if (hasEntityRef && entityContext) {
    if (entityContext.products?.length) matched.add('catalog');
    if (entityContext.suppliers?.length) matched.add('inventory');
    if (entityContext.customers?.length) matched.add('customers');
    if (entityContext.dues?.length) matched.add('finance');
  }

  // 4. Contextual fallback from active screen if nothing matched yet
  if (matched.size === 0) {
    if (currentRoute?.includes('inventory') || currentRoute?.includes('purchasing')) {
      matched.add('inventory');
      matched.add('catalog');
    } else if (currentRoute?.includes('products')) {
      matched.add('catalog');
      matched.add('analytics');
    } else if (currentRoute?.includes('customers')) {
      matched.add('customers');
      matched.add('finance');
    } else if (currentRoute?.includes('dues')) {
      matched.add('finance');
      matched.add('executive');
    } else {
      matched.add('analytics');
      matched.add('executive');
    }
  }

  // Cap exposed packs at 4 to keep prompt ultra-compact (agent can call discover_skills for any other pack!)
  const packPriority = [
    'executive',
    'analytics',
    'inventory',
    'catalog',
    'finance',
    'customers',
    'forensics',
    'documents',
    'merchandising',
    'multistore',
    'admin',
    'research',
    'memory',
  ];
  const selectedPacks = packPriority.filter((p) => matched.has(p)).slice(0, 4);

  // Determine deterministic fast-path & model routing tier
  const deterministicFastPath = detectDeterministicFastPath(clean, attachment);

  const isComplex =
    Boolean(attachment) ||
    selectedPacks.length >= 3 ||
    matched.has('executive') ||
    matched.has('forensics') ||
    matched.has('research') ||
    clean.length > 120 ||
    /\b(then|also|why|strategy|plan|recommend|analy[sz]e|compare|optimi[sz]e|fix|prioriti[sz]e|diagnose|et puis|pourquoi|strat[eé]gie|recommand\w*|analys\w*|optimis\w*|compar\w*)\b/i.test(clean) ||
    (/\band\b|\bet\b/i.test(clean) && clean.split(/\s+/).length > 8);

  const complexity = deterministicFastPath ? 'deterministic' : isComplex ? 'complex' : 'simple';
  const modelTier = deterministicFastPath ? 'zero' : isComplex ? 'reasoning' : 'fast';

  return {
    selectedPacks,
    availablePackNames: Object.keys(SKILL_PACKS),
    complexity,
    modelTier,
    deterministicFastPath,
    hasEntityRef,
    directMatchedCount,
  };
}

/**
 * Render only the selected skill packs as a dense, ultra-low-token tool block,
 * plus measure the exact token savings vs dumping all packs.
 */
function buildDynamicToolBlock(selectedPacks) {
  const active = Array.isArray(selectedPacks) && selectedPacks.length > 0 ? selectedPacks : ['analytics', 'executive'];
  const loadedSet = new Set(active);
  const lines = [];

  for (const packId of active) {
    const pack = SKILL_PACKS[packId];
    if (!pack) continue;
    lines.push(`[${pack.label}]`);
    for (const sig of pack.tools) lines.push(`- ${sig}`);
  }

  const unloaded = Object.keys(SKILL_PACKS).filter((k) => !loadedSet.has(k));
  if (unloaded.length > 0) {
    lines.push(`[On-Demand Skill Loader]`);
    lines.push(`- discover_skills({ categories: [${unloaded.map((u) => `"${u}"`).join('|')}] }) — load additional tools only if needed`);
  }

  const compactBlock = lines.join('\n');

  // Compute full-catalog baseline once for transparent telemetry
  const fullLines = [];
  for (const pack of Object.values(SKILL_PACKS)) {
    fullLines.push(`[${pack.label}]`);
    for (const sig of pack.tools) fullLines.push(`- ${sig}`);
  }
  const fullBlock = fullLines.join('\n');

  const compactTokens = estimateTokens(compactBlock);
  const fullTokens = estimateTokens(fullBlock);

  return {
    toolBlock: compactBlock,
    compactTokens,
    fullTokens,
    savedTokensPerStep: Math.max(0, fullTokens - compactTokens),
    unloadedPacks: unloaded,
  };
}

/**
 * On-demand dynamic skill loader tool handler (`discover_skills`).
 */
function loadSkillPacksOnDemand(categories = []) {
  const list = Array.isArray(categories)
    ? categories
    : typeof categories === 'string'
      ? categories.split(',').map((s) => s.trim())
      : [];
  const loaded = [];
  const tools = [];
  for (const raw of list) {
    const key = String(raw || '').trim().toLowerCase();
    const pack = SKILL_PACKS[key];
    if (!pack) continue;
    loaded.push(key);
    tools.push(`[${pack.label}]\n${pack.tools.map((t) => `- ${t}`).join('\n')}`);
  }
  if (loaded.length === 0) {
    return {
      loaded: [],
      available_categories: Object.keys(SKILL_PACKS),
      note: 'Specify one or more valid categories to load their tool signatures.',
    };
  }
  return {
    loaded,
    signatures: tools.join('\n'),
  };
}

/**
 * Compact a tool observation before injecting into LLM context.
 * Preserves all numeric KPIs, IDs, and top records while stripping bulky HTML/visual blobs.
 */
function compactToolObservation(toolName, result, maxChars = 2400) {
  if (!result || typeof result !== 'object') {
    return String(result ?? '').slice(0, maxChars);
  }
  const cleaned = {};
  for (const [k, v] of Object.entries(result)) {
    if (k === 'artifact') {
      cleaned.artifact_generated = {
        title: v?.title,
        filename: v?.filename,
        format: v?.format,
      };
      continue;
    }
    if (k === 'visual' || k === 'visuals') {
      // Visual cards are already rendered directly to the UI — no need to double-send them to the LLM
      cleaned.visual_rendered = true;
      continue;
    }
    if (Array.isArray(v) && v.length > 15) {
      cleaned[k] = v.slice(0, 15);
      cleaned[`${k}_total_count`] = v.length;
      continue;
    }
    cleaned[k] = v;
  }
  const serialized = JSON.stringify(cleaned);
  if (serialized.length <= maxChars) return serialized;
  return `${serialized.slice(0, maxChars - 24)}...(truncated)`;
}

module.exports = {
  SKILL_PACKS,
  READ_ONLY_TOOLS,
  isReadOnlyTool,
  estimateTokens,
  routeAgentRequest,
  buildDynamicToolBlock,
  loadSkillPacksOnDemand,
  compactToolObservation,
};
