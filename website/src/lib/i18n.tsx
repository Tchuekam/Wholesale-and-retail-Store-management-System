import React, { createContext, useContext, useEffect, useState } from 'react';

export type Lang = 'en' | 'fr';

const STORAGE_KEY = 'magida_website_lang';

function detectInitialLang(): Lang {
  if (typeof window === 'undefined') return 'en';
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'fr') return saved;
  } catch {}
  const navLang = (navigator.language || 'en').toLowerCase();
  return navLang.startsWith('fr') ? 'fr' : 'en';
}

export interface SiteCopy {
  metaTitle: string;
  nav: {
    story: string;
    product: string;
    agent: string;
    offline: string;
    faq: string;
    signIn: string;
    launch: string;
    menuOpen: string;
    menuClose: string;
  };
  hero: {
    eyebrow: string;
    headlineLine1: string;
    headlineLine2: string;
    subheadline: string;
    ctaPrimary: string;
    ctaSecondary: string;
    ctaApk: string;
    scrollHint: string;
    telemetry: { label: string; value: string }[];
    hudNodes: { id: string; label: string; sub: string }[];
    hudCore: string;
    hudStatus: string;
  };
  story: {
    eyebrow: string;
    title: string;
    subtitle: string;
    scenes: {
      num: string;
      tag: string;
      title: string;
      body: string;
      highlights: string[];
    }[];
    chaosItems: { title: string; detail: string; status: string }[];
    intelMetrics: { label: string; value: string; delta: string }[];
    transformBeforeTitle: string;
    transformAfterTitle: string;
    sceneBadges: [string, string, string, string];
    sceneWatermark: string;
    transformRows: { before: string; after: string }[];
  };
  product: {
    eyebrow: string;
    title: string;
    subtitle: string;
    pos: {
      tag: string;
      title: string;
      body: string;
      points: string[];
      simTitle: string;
      online: string;
      offline: string;
      toggleOffline: string;
      restoreOnline: string;
      receiptMode: string;
      proformaMode: string;
      cartEmpty: string;
      addItem: string;
      total: string;
      checkoutBtn: string;
      queuedBanner: string;
      syncedBanner: string;
      proformaNote: string;
      payments: { id: string; label: string }[];
      catalog: { id: string; name: string; unit: string; price: number; stock: number }[];
    };
    vision: {
      tag: string;
      title: string;
      body: string;
      points: string[];
      modes: { id: string; label: string; badge: string; summary: string }[];
      detections: { id: string; label: string; count: number; status: string; x: number; y: number; w: number; h: number }[];
      engineBadge: string;
      detectedCount: string;
      tapHint: string;
    };
    predictions: {
      tag: string;
      title: string;
      body: string;
      horizonLabel: string;
      healthLabel: string;
      simHeading: string;
      sliderMargin: string;
      sliderStockout: string;
      sliderExpense: string;
      conservative: string;
      expected: string;
      optimistic: string;
      projectedNet: string;
      zReportNote: string;
    };
    suite: {
      tag: string;
      title: string;
      tabs: {
        id: 'purchasing' | 'dues' | 'multistore' | 'languages';
        label: string;
        headline: string;
        body: string;
        bullets: string[];
      }[];
      langPreviewHint: string;
      langSamples: {
        code: string;
        name: string;
        region: string;
        greeting: string;
        cta: string;
        offlineBadge: string;
      }[];
    };
  };
  agent: {
    eyebrow: string;
    title: string;
    subtitle: string;
    voiceBtn: string;
    voiceListening: string;
    playbooksLabel: string;
    pipelineTitle: string;
    routerBadge: string;
    toolsBadge: string;
    confirmTitle: string;
    confirmBtn: string;
    approvedBadge: string;
    spokenLabel: string;
    deliverableLabel: string;
    skillPacksTitle: string;
    skillPacksSubtitle: string;
    fallbackTitle: string;
    fallbackDesc: string;
    playbooks: {
      id: string;
      shortLabel: string;
      prompt: string;
      pack: string;
      tools: string[];
      kpis: { label: string; value: string }[];
      finding: string;
      confirmationSummary: string;
      deliverable: string;
      spokenReply: string;
    }[];
    skillPacks: { name: string; desc: string }[];
  };
  offline: {
    eyebrow: string;
    title: string;
    subtitle: string;
    modes: {
      id: 'cloud' | 'lan' | 'offline';
      label: string;
      badge: string;
      headline: string;
      desc: string;
      specs: { label: string; value: string }[];
    }[];
    pillars: { title: string; body: string; tag: string }[];
  };
  segments: {
    eyebrow: string;
    title: string;
    subtitle: string;
    cards: { title: string; subtitle: string; capabilities: string[] }[];
  };
  trust: {
    eyebrow: string;
    title: string;
    subtitle: string;
    items: { title: string; body: string }[];
  };
  access: {
    eyebrow: string;
    title: string;
    subtitle: string;
    paths: {
      badge: string;
      title: string;
      desc: string;
      bullets: string[];
      cta: string;
      kind: 'guest' | 'setup' | 'apk' | 'demo';
      featured?: boolean;
    }[];
  };
  faq: {
    eyebrow: string;
    title: string;
    items: { q: string; a: string }[];
  };
  finale: {
    eyebrow: string;
    titleLine1: string;
    titleLine2: string;
    subtitle: string;
    ctaPrimary: string;
    ctaDemo: string;
    ctaApk: string;
  };
  demoModal: {
    title: string;
    subtitle: string;
    nameLabel: string;
    namePlaceholder: string;
    businessLabel: string;
    businessPlaceholder: string;
    segmentLabel: string;
    segments: string[];
    deployLabel: string;
    deploys: string[];
    notesLabel: string;
    notesPlaceholder: string;
    copyBrief: string;
    copiedBrief: string;
    visitPortal: string;
    launchDirect: string;
    close: string;
  };
  footer: {
    tagline: string;
    colPlatform: string;
    colDeploy: string;
    colCompany: string;
    links: {
      webApp: string;
      setupWizard: string;
      downloadApk: string;
      signIn: string;
      localHub: string;
      cloudDeploy: string;
      sourceDocs: string;
      enterpriseDemo: string;
      companyPortal: string;
    };
    builtBy: string;
    rights: string;
  };
}

const EN: SiteCopy = {
  metaTitle: 'MAGIDA — The Intelligent Operating System for Modern Commerce',
  nav: {
    story: 'Story',
    product: 'Platform',
    agent: 'AI Agent',
    offline: 'Offline & Hub',
    faq: 'FAQ',
    signIn: 'Sign in',
    launch: 'Launch MAGIDA',
    menuOpen: 'Open menu',
    menuClose: 'Close menu',
  },
  hero: {
    eyebrow: 'AGENTIC COMMERCE OPERATING SYSTEM · V1.6',
    headlineLine1: 'Your business.',
    headlineLine2: 'Operating on pure intelligence.',
    subheadline:
      'MAGIDA unifies offline-first POS, AI Vision shelf counting, autonomous business execution, purchasing, customer dues, and multi-store forecasting — engineered for ambitious African retail and wholesale.',
    ctaPrimary: 'Try MAGIDA Free',
    ctaSecondary: 'Set Up My Store',
    ctaApk: 'Download Android APK',
    scrollHint: 'Scroll to experience the transformation',
    telemetry: [
      { label: 'AI Agent Architecture', value: '70+ Store-Isolated SQL Tools' },
      { label: 'Offline Continuity', value: '100% IndexedDB Till & Sync' },
      { label: 'Interface Languages', value: "EN · FR · Pidgin, Fe'efe'e & Fulfulde in beta" },
      { label: 'Deployment Freedom', value: 'Cloud · Local LAN PC · Android APK' },
    ],
    hudNodes: [
      { id: 'pos', label: 'Offline POS', sub: 'Idempotent UUID Sync' },
      { id: 'vision', label: 'AI Vision', sub: 'Camera Shelf Audit' },
      { id: 'purchasing', label: 'Purchasing', sub: 'Velocity Reorders' },
      { id: 'dues', label: 'Dues & CRM', sub: 'Receivables & WhatsApp' },
      { id: 'forecast', label: 'Predictions', sub: '7 / 30 / 90d Bands' },
      { id: 'stores', label: 'Multi-Store', sub: 'Unified Branches' },
    ],
    hudCore: 'MAGIDA INTELLIGENCE CORE',
    hudStatus: 'Autonomous · Store-Isolated · Offline-Ready',
  },
  story: {
    eyebrow: 'THE OPERATIONAL SHIFT',
    title: 'From fragmented counter chaos to autonomous clarity.',
    subtitle:
      'Follow how MAGIDA transforms a store running on paper ledgers, guesswork, and fragile connectivity into a calm, self-aware retail engine.',
    scenes: [
      {
        num: '01',
        tag: 'THE CHAOS',
        title: 'Running a growing shop blind costs more than you see.',
        body: 'Sales sit in one notebook, supplier invoices in a drawer, customer debts in memory, and shelf counts are only noticed once a bestseller runs dry. When the internet drops, modern cloud tills freeze right in front of a queue.',
        highlights: [
          'Stockouts discovered only when customers walk away',
          'Unrecorded discounts and quiet margin erosion',
          'Overdue credit forgotten across wholesale buyers',
          'Fragmented tills with zero real-time visibility',
        ],
      },
      {
        num: '02',
        tag: 'THE INTELLIGENCE',
        title: 'Every sale, shelf movement, and payment speaks one language.',
        body: 'MAGIDA connects the checkout counter, stock movement ledger, supplier lead times, shop expenses, and customer history into a single deterministic forecasting engine — running right on your hub with zero external delay.',
        highlights: [
          'Immutable cost & price snapshots on every receipt line',
          'Live Business Health Score and 7 / 30 / 90-day projections',
          'Proactive Magida Brain morning briefing with 1-tap actions',
          'Real-time net profit factoring COGS and daily shop expenses',
        ],
      },
      {
        num: '03',
        tag: 'THE AGENT',
        title: 'Speak an operational goal. Watch MAGIDA orchestrate the work.',
        body: 'Not a generic chatbot. MAGIDA embeds an autonomous execution agent backed by 14 domain skill packs and 70+ parameterized SQL tools. Ask in English or French — by text or voice — and approve verified actions with cryptographic safety.',
        highlights: [
          'Sub-millisecond zero-token skill routing across 14 packs',
          'Voice-to-execution with spoken executive summaries',
          'Drafts supplier POs, WhatsApp debt reminders & PDF packs',
          'Server-signed confirmation tokens protect every mutation',
        ],
      },
      {
        num: '04',
        tag: 'THE TRANSFORMATION',
        title: 'Calm command over one flagship counter — or an entire retail group.',
        body: 'Cashiers open the till in one tap. Phones sync silently over local Wi-Fi or cloud. Owners wake up to exact profit, cash reconciliation, reorder quantities, and branch comparisons — without spending evenings reconciling spreadsheets.',
        highlights: [
          'Zero lost sales during internet outages',
          'Cashier access in 1 tap; Admin PIN guards sensitive settings',
          'Daily Z-Report drawer reconciliation & atomic backups',
          'Seamless expansion from one shop to multi-branch operations',
        ],
      },
    ],
    chaosItems: [
      { title: 'Shelf Stockout', detail: 'Fast movers run empty before supplier lead time', status: 'Blind spot' },
      { title: 'Customer Credit', detail: 'Receivables scattered across paper invoices', status: 'Uncollected' },
      { title: 'Margin Drift', detail: 'Supplier cost rose; shelf price never updated', status: 'Leaking' },
      { title: 'Network Cut', detail: 'Cloud POS stalls mid-queue during rush hour', status: 'Halted' },
    ],
    intelMetrics: [
      { label: 'Sync Architecture', value: 'Idempotent', delta: 'UUID local_id' },
      { label: 'Forecast Horizon', value: '7 / 30 / 90d', delta: 'Multi-signal' },
      { label: 'Stock Integrity', value: 'Ledger-Locked', delta: 'FOR UPDATE' },
    ],
    transformBeforeTitle: 'Manual Operations',
    transformAfterTitle: 'With MAGIDA OS',
    sceneBadges: [
      '01 · UNCONNECTED OPERATIONS',
      '02 · MAGIDA BUSINESS BRAIN',
      '03 · AUTONOMOUS AGENT',
      '04 · CLARITY & SCALE',
    ],
    sceneWatermark: 'MAGIDA COMMERCE OPERATING SYSTEM',
    transformRows: [
      { before: 'Internet drops stop checkout', after: 'Full offline POS with automatic delta sync' },
      { before: 'Manual shelf counting after closing', after: 'AI Visual Counter & rapid barcode tally' },
      { before: 'Guessing what to reorder from suppliers', after: 'Velocity × lead-time PO plans grouped by supplier' },
      { before: 'Unstructured credit notebooks', after: 'Tracked receivables, partials & personalized WhatsApp links' },
    ],
  },
  product: {
    eyebrow: 'PRODUCT ARCHITECTURE',
    title: 'Engineered for the pace of real commerce.',
    subtitle:
      'Every module below corresponds directly to live capabilities inside MAGIDA v1.6. Interact directly with each experience.',
    pos: {
      tag: 'INTELLIGENT POS & PAYMENTS',
      title: 'The till that never stops selling.',
      body: 'Cashiers scan barcodes, search catalogs, apply role-capped discounts, accept Cash, MTN Mobile Money, Orange Money, or Card via Mercy Pay, and print receipts or 7-day Pro Forma quotes — even with zero internet.',
      points: [
        'Separate Pro Forma sequence (PRO-…) that never touches inventory',
        'MTN MoMo & Orange Money sheet with USSD string, QR, and Mercy Pay live gateway',
        'Persistent IndexedDB basket survives browser crash or battery loss',
      ],
      simTitle: 'Interactive Till Preview',
      online: 'Hub Connected',
      offline: 'Offline Mode · IndexedDB',
      toggleOffline: 'Simulate Network Cut',
      restoreOnline: 'Restore Connection',
      receiptMode: 'Sale Receipt',
      proformaMode: 'Pro Forma Quote',
      cartEmpty: 'Tap products on the left to build a live basket.',
      addItem: 'Add',
      total: 'Total Due',
      checkoutBtn: 'Complete & Queue',
      queuedBanner: 'Saved locally in Dexie salesQueue (UUID idempotent). Will sync automatically on reconnect.',
      syncedBanner: 'Transaction committed to PostgreSQL ledger & stock decremented atomically.',
      proformaNote: 'Quote PRO-A7F2-0007 · Valid 7 days · Zero stock deducted · Not proof of payment.',
      payments: [
        { id: 'cash', label: 'Cash' },
        { id: 'momo', label: 'MTN MoMo' },
        { id: 'om', label: 'Orange Money' },
        { id: 'card', label: 'Card / Mercy Pay' },
      ],
      catalog: [
        { id: '1', name: 'Palm Oil 5L Carton', unit: 'ctn', price: 18500, stock: 24 },
        { id: '2', name: 'Mineral Water 1.5L × 6', unit: 'pack', price: 2400, stock: 68 },
        { id: '3', name: 'Parboiled Rice 25kg', unit: 'bag', price: 16200, stock: 19 },
        { id: '4', name: 'Roasted Coffee Tin 250g', unit: 'tin', price: 3800, stock: 12 },
      ],
    },
    vision: {
      tag: 'AI VISUAL COUNTER & DIGITALIZER',
      title: 'Point a camera. Count, audit, and catalog your shelves.',
      body: 'Combine Cloud Multimodal AI Vision with on-device offline neural computer vision and rapid barcode tallying. Count stock, catch shelf price-tag mismatches, detect damaged items, or photograph new stock straight into your catalog.',
      points: [
        '5 camera inspection modes: Shelf Audit, Price Check, Expiry/Damage, Visual Checkout, Digitalizer',
        'Tap-to-pin +1 / -1 precision verification before transactional stocktake apply',
        'Receipt & Invoice Scanner turns paper supplier invoices directly into dues and stock',
      ],
      modes: [
        { id: 'audit', label: 'Shelf Audit', badge: 'Cloud + On-Device Vision', summary: '3 rows verified · 18 facings mapped · 0 critical gaps' },
        { id: 'price', label: 'Price Check', badge: 'Catalog Cross-Check', summary: 'Compares visible shelf tags directly against active catalog prices' },
        { id: 'digitize', label: 'Digitalizer', badge: 'Auto-Catalog', summary: 'Extracts product name, pack size, barcode & cropped thumbnail in one shot' },
      ],
      detections: [
        { id: 'd1', label: 'Beverage Glass Row', count: 8, status: 'Matched', x: 8, y: 12, w: 38, h: 22 },
        { id: 'd2', label: 'Cooking Oil 1L', count: 6, status: 'Low Alert', x: 9, y: 39, w: 36, h: 22 },
        { id: 'd3', label: 'Coffee Tins 250g', count: 5, status: 'Verified', x: 52, y: 40, w: 39, h: 21 },
        { id: 'd4', label: 'Dry Grain Pouches', count: 10, status: 'Cataloged', x: 43, y: 67, w: 49, h: 22 },
      ],
      engineBadge: 'MAGIDA VISION HUD · DUAL ENGINE',
      detectedCount: 'Units Counted',
      tapHint: 'Click any detected cluster to adjust +1',
    },
    predictions: {
      tag: 'MULTI-SIGNAL PREDICTIONS & Z-REPORT',
      title: 'See next month before it happens.',
      body: 'MAGIDA runs a statistical multi-signal forecasting engine across 90 days of sales, COGS, weekday seasonality, shop expenses, stockout exposure, and customer churn — with an interactive What-If Business Simulator and full Dexie offline fallback.',
      horizonLabel: 'Forecast Horizon',
      healthLabel: 'Business Health Score',
      simHeading: 'Interactive What-If Business Simulator',
      sliderMargin: 'Margin Optimization',
      sliderStockout: 'Stockout Recovery',
      sliderExpense: 'Expense Discipline',
      conservative: 'Conservative',
      expected: 'Expected',
      optimistic: 'Optimistic',
      projectedNet: 'Simulated Net Impact',
      zReportNote: 'Paired with Daily Z-Report cash drawer float reconciliation & shop expense ledger.',
    },
    suite: {
      tag: 'UNIFIED OPERATIONS SUITE',
      title: 'Every back-office workflow, precision-linked.',
      tabs: [
        {
          id: 'purchasing',
          label: 'Purchasing & POs',
          headline: 'Reorder quantities driven by actual velocity and supplier lead time.',
          body: 'MAGIDA computes reorder points using velocity × supplier lead time × 1.5, groups urgent SKUs by supplier, creates clean Purchase Orders, and locks receiving transactions with PostgreSQL FOR UPDATE so stock never double-counts.',
          bullets: [
            'Creating a PO never inflates shelf stock before arrival',
            'Supports partial deliveries with additive restock ledger entries',
            'Bulk CSV product import & export (up to 500 rows, FR/EN Excel)',
          ],
        },
        {
          id: 'dues',
          label: 'Dues & Retention',
          headline: 'Track supplier payables, customer credit, and VIP loyalty effortlessly.',
          body: 'Customers are resolved cleanly by phone number on sync — keeping offline checkout fast while building full spend history, automatic segments (New, Active, Loyal, At-Risk, Lost, VIP), partial dues payments, and personalized WhatsApp deep links.',
          bullets: [
            'Full Payables & Receivables ledger with overdue alerts & partial payments',
            'Scan supplier invoices to auto-log credit balances',
            'One-tap wa.me outreach campaigns — zero WhatsApp API monthly fees',
          ],
        },
        {
          id: 'multistore',
          label: 'Multi-Store Empire',
          headline: 'Run multiple branches from one executive login.',
          body: 'Every table is architected with strict store_id isolation. Switch branches instantly with StoreSwitcher, protect unsynced offline queues before switching, and generate side-by-side multi-store executive HTML/PDF or CSV reports.',
          bullets: [
            'Instant branch switching for owners & multi-store managers',
            'Safe fail-closed guard prevents losing unsynced local sales on switch',
            'Cross-branch revenue, margin, and stock comparison via AI Agent',
          ],
        },
        {
          id: 'languages',
          label: '2 Full Languages + 3 in Beta',
          headline: 'Speak the language of your shop floor — chosen per device.',
          body: 'One store can run a francophone cashier at the till and an anglophone or Pidgin-speaking manager in the back office. Every receipt, alert, and Magida Brain briefing adapts automatically per device, fully in English or French, with Cameroonian Pidgin, Fe\'efe\'e and Fulfulde available in beta.',
          bullets: [
            "English and Français complete; Pidgin, Fe'efe'e & Fulfulde in beta and growing",
            'Untranslated text falls back to English or French, never a blank label',
            'Shared receipts and Magida Brain insights render in the device language',
          ],
        },
      ],
      langPreviewHint: 'Select a device language to preview live MAGIDA till strings:',
      langSamples: [
        { code: 'en', name: 'English', region: 'Global / EN-GB', greeting: 'Ready to sell — catalog synced', cta: 'Complete Sale', offlineBadge: 'Offline queue protected' },
        { code: 'fr', name: 'Français', region: 'Cameroun / CEMAC', greeting: 'Prêt à vendre — catalogue synchronisé', cta: 'Valider la vente', offlineBadge: 'File hors-ligne sécurisée' },
        { code: 'pcm', name: 'Pidgin (Kamtok)', region: 'Cameroon', greeting: 'Shop ready for sell — goods dem dey', cta: 'Finish Sale', offlineBadge: 'Work fine even without network' },
        { code: 'nuf', name: "Fe'efe'e", region: 'Ouest Cameroun', greeting: 'Nkwēn mbēh — mɑ̄h lɑh', cta: 'Kɑh mbēh', offlineBadge: 'Zīh netwɔk pēh lɑh' },
        { code: 'fub', name: 'Fulfulde', region: 'Nord Cameroun', greeting: 'Filu heɓii — kareeji ngoodi', cta: 'Timmin soodugo', offlineBadge: 'Huutortoo tawa internet walaa' },
      ],
    },
  },
  agent: {
    eyebrow: 'AUTONOMOUS AI EXECUTION',
    title: 'Not a chatbot. An autonomous business operator.',
    subtitle:
      'Give MAGIDA a real operational instruction by text or voice. Watch its sub-millisecond Skill Router select the exact SQL tools, diagnose live store data, prepare verified deliverables, and pause for your cryptographic approval before modifying anything.',
    voiceBtn: 'Simulate Voice Command',
    voiceListening: 'Listening & Routing…',
    playbooksLabel: 'Select a real MAGIDA executive playbook',
    pipelineTitle: 'Live Execution Trace',
    routerBadge: 'Zero-Token Skill Router (< 1ms)',
    toolsBadge: 'Parallel Store-Isolated SQL Tools',
    confirmTitle: 'Cryptographic Confirmation Gate (JWT HS256)',
    confirmBtn: 'Approve & Commit Action',
    approvedBadge: 'Approved · Logged to audit_logs',
    spokenLabel: 'Spoken Voice Summary',
    deliverableLabel: 'Generated Deliverable',
    skillPacksTitle: '14 Specialized Domain Skill Packs',
    skillPacksSubtitle: 'Dynamically loaded on demand — slashing token latency while spanning every store workflow.',
    fallbackTitle: 'Resilient Multi-Provider Cascade + Zero-Token Offline Engine',
    fallbackDesc:
      'Supports Gemini, Groq, OpenRouter, Cerebras, Mistral & GitHub Models with automatic key rotation — plus deterministic SQL playbooks that run locally with zero cloud dependency.',
    playbooks: [
      {
        id: 'replenish',
        shortLabel: 'Replenishment Plan',
        prompt: "Magida, prepare tomorrow's stock replenishment plan across our suppliers.",
        pack: 'executive + inventory',
        tools: ['build_replenishment_plan', 'get_reorder_list', 'list_suppliers'],
        kpis: [
          { label: 'Critical SKUs', value: '9 items' },
          { label: 'Suppliers Grouped', value: '3 orders' },
          { label: 'Est. Replenishment', value: '348,500 XAF' },
        ],
        finding:
          'Calculated 14-day sales velocity against supplier lead times (×1.5 safety factor) and checked open payables. Drafted 3 supplier-grouped Purchase Orders prioritized by stockout horizon (< 48h).',
        confirmationSummary: 'Create 3 draft Purchase Orders (total 348,500 XAF) without moving shelf stock until receiving.',
        deliverable: 'RFQ & Reorder Plan · HTML/PDF + CSV',
        spokenReply:
          'Nine fast-moving items are approaching stockout within 48 hours. I grouped them into three supplier purchase orders totaling 348,500 XAF ready for your approval.',
      },
      {
        id: 'leaks',
        shortLabel: 'Diagnose Profit Leaks',
        prompt: 'Find products losing us money, check discount anomalies, and tell me what to fix.',
        pack: 'executive + forensics',
        tools: ['diagnose_profit_leaks', 'detect_anomalies', 'get_stock_history'],
        kpis: [
          { label: 'Shrinking Margins', value: '4 SKUs' },
          { label: 'Below-Floor Alerts', value: '2 sales' },
          { label: 'Shrinkage Logged', value: '14 units' },
        ],
        finding:
          'Detected 4 SKUs whose recent supplier receiving cost rose above current retail price, plus 2 cashier transactions hitting discount thresholds and 14 damage/loss stock movements.',
        confirmationSummary: 'Review 4 margin-recovery price updates & export Loss Prevention Audit PDF.',
        deliverable: 'Profit Leak & Forensics Audit · PDF',
        spokenReply:
          'Four products have negative or compressed margins after recent supplier cost increases. I have prepared exact price adjustments and your full audit pack.',
      },
      {
        id: 'debt',
        shortLabel: 'Prioritize Debt Collection',
        prompt: 'Find overdue customer receivables, rank by risk, and prepare WhatsApp reminders.',
        pack: 'executive + finance + customers',
        tools: ['prioritize_debt_collection', 'list_dues', 'search_customers'],
        kpis: [
          { label: 'Overdue Accounts', value: '7 clients' },
          { label: 'Receivables Open', value: '612,000 XAF' },
          { label: 'WhatsApp Links', value: '7 ready' },
        ],
        finding:
          'Ranked open receivables by days overdue and purchase frequency, separating loyal wholesale accounts from high-risk balances, and generated personalized French/English wa.me reminders.',
        confirmationSummary: 'Open personalized WhatsApp reminder queue & export Dues Statement PDF.',
        deliverable: 'Receivables Risk Statement + wa.me Links',
        spokenReply:
          'Seven customer accounts are past due totaling 612,000 XAF. Your highest-priority reminders are drafted with one-tap WhatsApp links.',
      },
      {
        id: 'pricing',
        shortLabel: 'Optimize Pricing',
        prompt: 'Simulate safe product price optimizations to protect margin without losing competitiveness.',
        pack: 'executive + catalog',
        tools: ['optimize_product_pricing', 'analyze_category_performance', 'calculate_pricing'],
        kpis: [
          { label: 'SKUs Simulated', value: '11 items' },
          { label: 'Max Increase Cap', value: '+6.0%' },
          { label: 'Floor Protected', value: '100%' },
        ],
        finding:
          'Simulated conservative adjustments capped at +6% strictly on under-margined products while respecting minimum floor prices and protecting top basket-driver staples.',
        confirmationSummary: 'Apply 11 approved price updates transactionally with full audit trail.',
        deliverable: 'Margin Simulation & Price Sheet · CSV',
        spokenReply:
          'Eleven products can safely move toward target margin with increases capped at six percent, leaving your core traffic-driving items untouched.',
      },
      {
        id: 'daily',
        shortLabel: 'Prepare Tomorrow',
        prompt: 'Prepare the business for tomorrow and tell me the top priorities to handle today.',
        pack: 'executive + analytics',
        tools: ['run_executive_playbook', 'get_daily_briefing', 'get_z_report'],
        kpis: [
          { label: 'Z-Report Cash Net', value: 'Balanced' },
          { label: 'Urgent Actions', value: '3 tasks' },
          { label: 'Token Cost', value: '0 tokens' },
        ],
        finding:
          'Executed deterministic multi-step executive playbook: verified today’s cash/MoMo/OM mix, flagged imminent stockouts, surfaced 2 quiet VIP customers, and compiled tomorrow’s opening brief.',
        confirmationSummary: 'Generate Executive Morning Briefing Pack & queue replenishment review.',
        deliverable: 'Executive Daily Prep Pack · HTML/PDF',
        spokenReply:
          'Your cash drawer reconciles cleanly. Focus tomorrow morning on three urgent stock reorders and reaching out to two quiet VIP wholesale accounts.',
      },
    ],
    skillPacks: [
      { name: 'Executive Playbooks', desc: 'Daily prep, profit recovery, stock takeover & VIP protection' },
      { name: 'Analytics & Z-Report', desc: 'Revenue, COGS, net profit, period comparisons & receipts' },
      { name: 'Loss Forensics', desc: 'Below-floor checks, discount audits, shrinkage & audit logs' },
      { name: 'Merchandising & ABC', desc: 'Market-basket pairs, peak hour heatmaps & Pareto tiers' },
      { name: 'Predictions & What-If', desc: '7/30/90d forecasts, health score & margin simulations' },
      { name: 'Multi-Store Empire', desc: 'Cross-branch comparisons & consolidated empire reports' },
      { name: 'Catalog & Bulk CSV', desc: 'Product management, floor pricing & promo bundles' },
      { name: 'Inventory & Auto-PO', desc: 'Ledger adjustments, supplier POs & atomic receiving' },
      { name: 'CRM & WhatsApp', desc: 'VIP/churn segments, loyalty points & wa.me campaigns' },
      { name: 'Finance, Dues & FX', desc: 'Payables, receivables, shop expenses & live FX rates' },
      { name: 'Vision & File Analysis', desc: 'Receipt photos, shelf snapshots & spreadsheet parsing' },
      { name: 'Web Deep Research', desc: 'Multi-angle market benchmarks & live page reading' },
      { name: 'Document Studio', desc: 'Print-ready Executive PDFs, RFQs, Proformas & Excel CSVs' },
      { name: 'Memory & Fleet Control', desc: 'Persistent store rules, staff access & device revocation' },
    ],
  },
  offline: {
    eyebrow: 'BUILT FOR REAL INFRASTRUCTURE',
    title: 'Cloud when you want it. Unstoppable when the internet disappears.',
    subtitle:
      'MAGIDA was architected from line one for real African retail conditions — unreliable power, metered mobile data, shared counter phones, and Mobile Money at checkout.',
    modes: [
      {
        id: 'offline',
        label: '100% Offline Till',
        badge: 'Zero Internet Needed',
        headline: 'Sell, print receipts, and sign in without a single bar of signal.',
        desc: 'Client-side PBKDF2-SHA256 verifiers unlock cashiers offline. Sales commit to IndexedDB with UUID local_id deduplication and decrement local stock immediately. When connectivity returns, delta sync flushes every sale cleanly.',
        specs: [
          { label: 'Local Engine', value: 'Dexie IndexedDB' },
          { label: 'Duplicate Protection', value: 'Idempotent UUID' },
          { label: 'Offline Auth Window', value: '30-Day Verifier' },
        ],
      },
      {
        id: 'lan',
        label: 'Local Counter PC Hub',
        badge: 'Zero Monthly Hosting',
        headline: 'One shop computer. Every phone connects over local Wi-Fi.',
        desc: 'Run PostgreSQL + the MAGIDA Hub directly on one Windows counter PC. Built-in UDP discovery beacons (port 4001) and DHCP auto-healing automatically reconnect phones even if the router restarts and changes IP.',
        specs: [
          { label: 'Auto-Discovery', value: 'UDP Beacon :4001' },
          { label: 'Router Resilience', value: 'DHCP Auto-Healing' },
          { label: 'Device Pairing', value: 'QR + 6-Digit Token' },
        ],
      },
      {
        id: 'cloud',
        label: 'Cloud & Multi-Store',
        badge: 'Anywhere Executive Access',
        headline: 'Monitor every branch live from anywhere on Earth.',
        desc: 'Deploy the unified full-stack Hub on cloud infrastructure with PostgreSQL, HTTPS PWA auto-updates, Google Sign-In, native Android APK sideload distribution, and live Mercy Pay merchant webhooks.',
        specs: [
          { label: 'Android Package', value: 'Capacitor Native APK' },
          { label: 'Web Install', value: 'Offline-Ready PWA' },
          { label: 'Payment Gateway', value: 'Mercy Pay · MoMo · OM' },
        ],
      },
    ],
    pillars: [
      {
        tag: 'PAYMENTS',
        title: 'Cash, MTN MoMo, Orange Money & Mercy Pay',
        body: 'Dedicated payment breakdown through to every report, offline USSD + QR sheets, and optional live Mercy Pay merchant wallets, payouts, and refunds.',
      },
      {
        tag: 'PAIRING',
        title: 'Cryptographic QR & 6-Digit Pairing',
        body: 'Connect new cashier phones in seconds with 10-minute temporary handshakes and 365-day revocable device tokens managed from Connection Center.',
      },
      {
        tag: 'RECOVERY',
        title: '1-Click SHA-256 Backup & Atomic Restore',
        body: 'Export your complete catalog, sales, suppliers, customers, and stock ledger with integrity checksums, or restore atomically in one ACID transaction.',
      },
    ],
  },
  segments: {
    eyebrow: 'DESIGNED FOR AMBITIOUS COMMERCE',
    title: 'Built for the operators moving goods every day.',
    subtitle:
      'Whether running a busy neighborhood supermarket or coordinating wholesale cartons across multiple branches, MAGIDA fits the way your team actually works.',
    cards: [
      {
        title: 'Supermarkets & Minimarkets',
        subtitle: 'High-speed checkout under pressure',
        capabilities: [
          '1-tap cashier profile till entry',
          'Barcode scanner & AI Vision shelf counts',
          'Daily Z-Report cash float reconciliation',
        ],
      },
      {
        title: 'Wholesale & Distribution Depots',
        subtitle: 'Credit control, cartons & quotes',
        capabilities: [
          '7-day Pro Forma quotes (PRO-…) before payment',
          'Customer receivables & partial payment ledger',
          'Supplier Purchase Orders & partial receiving',
        ],
      },
      {
        title: 'Multi-Branch Retail Groups',
        subtitle: 'Centralized oversight, local autonomy',
        capabilities: [
          'Instant branch switcher with strict store isolation',
          'Cross-store comparison & Executive PDF packs',
          'Per-staff discount ceilings & full audit logs',
        ],
      },
      {
        title: 'Specialty, Hardware & Consumer Retail',
        subtitle: 'Margin protection & repeat clients',
        capabilities: [
          'Hard minimum floor price enforcement at checkout',
          'VIP & at-risk customer segmentation + loyalty',
          'Bulk CSV import & Product Digitalizer camera setup',
        ],
      },
    ],
  },
  trust: {
    eyebrow: 'ENGINEERING & SECURITY RIGOR',
    title: 'Truthful architecture. Zero shortcuts.',
    subtitle:
      'Business owners trust MAGIDA with real money and inventory. Every safeguard is built directly into the database, cryptography, and sync protocol.',
    items: [
      {
        title: 'Strict Store Isolation',
        body: 'Every query and every AI agent tool is parameterized and strictly scoped to store_id.',
      },
      {
        title: '210,000-Round PBKDF2 Admin PIN',
        body: 'Cashiers open the till smoothly; sensitive actions are gated by a salted PBKDF2-SHA256 PIN with escalating lockout.',
      },
      {
        title: 'Immutable Financial Ledger',
        body: 'Every sale line freezes product name, unit price, and cost snapshot; every stock change writes a stock_movements row.',
      },
      {
        title: 'Confirmation-Gated AI',
        body: 'High-impact agent mutations require an explicit server-signed JWT confirmation token and write to audit_logs.',
      },
    ],
  },
  access: {
    eyebrow: 'START TODAY',
    title: 'Experience MAGIDA directly — no gatekeepers.',
    subtitle:
      'Explore the live platform immediately in Guest Mode, initialize your real store in under 60 seconds, or install the Android APK on your counter devices.',
    paths: [
      {
        badge: 'INSTANT EXPLORATION',
        title: 'Try Live in Browser',
        desc: 'Open MAGIDA immediately in Guest Mode to test the POS till, AI Vision counter, predictions, and Admin Hub.',
        bullets: [
          'No credit card or sales call required',
          'Full interactive POS + Admin Hub experience',
          'Convert seamlessly into a real store anytime',
        ],
        cta: 'Launch Guest Mode',
        kind: 'guest',
      },
      {
        badge: 'READY IN < 60 SECONDS',
        title: 'Set Up Your Store',
        desc: 'Run the 4-step Setup Wizard or sign in with Google to create your real store, Admin PIN, and cashier profiles.',
        bullets: [
          'Works on Cloud or Local LAN Counter PC',
          'English & French (+3 languages in beta), Pro Formas & Offline Sync',
          'Connect unlimited cashier phones via QR pairing',
        ],
        cta: 'Set Up My Store',
        kind: 'setup',
        featured: true,
      },
      {
        badge: 'DEVICES & ENTERPRISE',
        title: 'Android APK & Multi-Store Rollout',
        desc: 'Install the signed native Android app on counter phones/tablets or plan a custom multi-branch deployment with our team.',
        bullets: [
          'Direct Android APK + full-screen PWA support',
          'Local Windows Counter PC Hub guidance',
          'Dedicated onboarding for multi-store & wholesale teams',
        ],
        cta: 'Request Enterprise Demo',
        kind: 'demo',
      },
    ],
  },
  faq: {
    eyebrow: 'QUESTIONS & ANSWERS',
    title: 'Everything operators ask before switching.',
    items: [
      {
        q: 'Does MAGIDA really work without internet?',
        a: 'Yes. Cashiers can sign in offline using local PBKDF2-SHA256 verifiers, scan products, apply capped discounts, take payment, and print receipts while completely disconnected. Sales queue in IndexedDB with unique local_id keys and sync automatically without duplicates once the connection returns.',
      },
      {
        q: 'Can we run MAGIDA on our own shop computer with no monthly cloud hosting?',
        a: 'Yes. MAGIDA supports a zero-internet Local Store Hub mode running PostgreSQL and the Node/Express Hub on a single Windows counter PC. Staff phones auto-discover the hub over your shop Wi-Fi via UDP beacons (port 4001) with automatic DHCP IP healing.',
      },
      {
        q: 'Can the AI Agent modify prices or stock without my permission?',
        a: 'Never on high-impact changes. Read-only analysis runs safely within your store_id scope, while consequential mutations (bulk price updates, price optimizations, staff changes, receiving orders, store settings) pause behind a server-signed JWT confirmation card that requires your explicit approval and logs to audit_logs.',
      },
      {
        q: 'How are MTN Mobile Money, Orange Money, and Cards handled?',
        a: 'Cash, MTN MoMo, Orange Money, Card, and Other are tracked distinctly from checkout through Z-Reports. Offline MoMo/OM sheets display your store merchant number, amount, USSD dial string, and QR; online stores can also connect Mercy Pay for live Mobile Money & Visa/Mastercard merchant wallets, payouts, and refunds.',
      },
      {
        q: 'Which devices and languages does MAGIDA support?',
        a: "MAGIDA runs on Android (installable signed APK + PWA), iOS, Windows, macOS, and Linux tablets or desktops. Each device independently selects English or French, or, in beta, Cameroonian Pidgin (Kamtok), Bamiléké Fe'efe'e or Fulfulde.",
      },
      {
        q: 'How do I protect my store data and prevent cashier misuse?',
        a: 'Cashiers can only reach the POS till and are constrained by per-seller discount caps and hard minimum floor prices. Sensitive settings, staff accounts, backups, and deletions require the owner Admin PIN (PBKDF2-SHA256, 210,000 iterations, escalating lockout). Full JSON snapshots with SHA-256 checksums can be exported in one click.',
      },
    ],
  },
  finale: {
    eyebrow: 'THE NEXT ERA OF AFRICAN COMMERCE',
    titleLine1: 'Stop managing chaos.',
    titleLine2: 'Operate with intelligence.',
    subtitle:
      'Step onto a commerce platform engineered for speed at the counter, truth in the ledger, and autonomous execution across your entire business.',
    ctaPrimary: 'Launch MAGIDA Free',
    ctaDemo: 'Request Enterprise Demo',
    ctaApk: 'Download Android APK',
  },
  demoModal: {
    title: 'Plan your MAGIDA deployment',
    subtitle:
      'Prepare a structured brief for a live walkthrough, multi-store architecture review, or local LAN Hub installation with the GianTech Empire team.',
    nameLabel: 'Your name',
    namePlaceholder: 'e.g. Jean-Paul Kamga',
    businessLabel: 'Store or company name',
    businessPlaceholder: 'e.g. Marché Central Distribution',
    segmentLabel: 'Business profile',
    segments: ['Supermarket / Minimarket', 'Wholesale / Distribution Depot', 'Multi-Branch Retail Group', 'Specialty / Pharmacy / Hardware'],
    deployLabel: 'Preferred deployment',
    deploys: ['Cloud + Android APK', 'Local Counter PC LAN Hub (Offline-First)', 'Hybrid Multi-Store Cloud'],
    notesLabel: 'Operational goals (optional)',
    notesPlaceholder: 'Number of tills, branches, or specific workflows you want to see…',
    copyBrief: 'Copy Deployment Brief',
    copiedBrief: 'Brief Copied',
    visitPortal: 'Continue on tchuekam.com',
    launchDirect: 'Or try MAGIDA live right now',
    close: 'Close modal',
  },
  footer: {
    tagline:
      'Offline-first retail & wholesale operating system combining intelligent POS, AI Vision inventory, forecasting, and autonomous business execution.',
    colPlatform: 'Platform',
    colDeploy: 'Access & Devices',
    colCompany: 'Company',
    links: {
      webApp: 'Launch Web App',
      setupWizard: '60-Second Store Setup',
      downloadApk: 'Download Android APK',
      signIn: 'Staff & Owner Sign In',
      localHub: 'Offline & LAN Architecture',
      cloudDeploy: 'AI Agent Studio',
      sourceDocs: 'GitHub Repository',
      enterpriseDemo: 'Request Enterprise Demo',
      companyPortal: 'GianTech Empire (tchuekam.com)',
    },
    builtBy: 'Built by GianTech Empire',
    rights: 'MAGIDA Commerce Operating System.',
  },
};

const FR: SiteCopy = {
  metaTitle: "MAGIDA — Le Système d'Exploitation Intelligent du Commerce Moderne",
  nav: {
    story: 'Histoire',
    product: 'Plateforme',
    agent: 'Agent IA',
    offline: 'Hors-Ligne & Hub',
    faq: 'FAQ',
    signIn: 'Connexion',
    launch: 'Ouvrir MAGIDA',
    menuOpen: 'Ouvrir le menu',
    menuClose: 'Fermer le menu',
  },
  hero: {
    eyebrow: "SYSTÈME D'EXPLOITATION COMMERCIAL AGENTIQUE · V1.6",
    headlineLine1: 'Votre commerce.',
    headlineLine2: "Propulsé par l'intelligence pure.",
    subheadline:
      "MAGIDA réunit caisse POS hors-ligne, comptage visuel IA par caméra, agent d'exécution autonome, achats, dettes clients et prévisions multi-boutiques — conçu pour le commerce africain ambitieux.",
    ctaPrimary: 'Essayer MAGIDA gratuitement',
    ctaSecondary: 'Configurer ma boutique',
    ctaApk: "Télécharger l'APK Android",
    scrollHint: 'Faites défiler pour vivre la transformation',
    telemetry: [
      { label: 'Architecture Agent IA', value: '70+ Outils SQL isolés par boutique' },
      { label: 'Continuité Hors-Ligne', value: 'Caisse IndexedDB & Sync Idempotente' },
      { label: 'Langues Intégrées', value: "FR · EN · Pidgin, Fe'efe'e et Fulfulde en bêta" },
      { label: 'Liberté de Déploiement', value: 'Cloud · PC Local LAN · APK Android' },
    ],
    hudNodes: [
      { id: 'pos', label: 'POS Hors-Ligne', sub: 'Sync UUID Idempotente' },
      { id: 'vision', label: 'Vision IA', sub: 'Audit Rayon Caméra' },
      { id: 'purchasing', label: 'Achats & PO', sub: 'Réappro par Vélocité' },
      { id: 'dues', label: 'Dettes & CRM', sub: 'Créances & WhatsApp' },
      { id: 'forecast', label: 'Prévisions', sub: 'Courbes 7 / 30 / 90j' },
      { id: 'stores', label: 'Multi-Boutiques', sub: 'Succursales Unifiées' },
    ],
    hudCore: "CŒUR D'INTELLIGENCE MAGIDA",
    hudStatus: 'Autonome · Isolé par Boutique · Prêt Hors-Ligne',
  },
  story: {
    eyebrow: 'LE CHANGEMENT OPÉRATIONNEL',
    title: 'Du chaos manuel au comptoir vers la maîtrise autonome.',
    subtitle:
      "Découvrez comment MAGIDA transforme un commerce piloté par cahiers, approximations et réseaux instables en une machine opérationnelle sereine et intelligente.",
    scenes: [
      {
        num: '01',
        tag: 'LE CHAOS',
        title: "Piloter un commerce à l'aveugle coûte bien plus qu'on ne le voit.",
        body: "Les ventes dorment dans un cahier, les factures fournisseurs dans un tiroir, les crédits clients de mémoire, et les ruptures ne se remarquent qu'une fois le rayon vide. Dès qu'internet coupe, les caisses cloud classiques figent devant la file d'attente.",
        highlights: [
          'Ruptures découvertes seulement quand le client repart',
          'Remises incontrôlées et érosion silencieuse des marges',
          'Créances clients oubliées chez les acheteurs grossistes',
          'Appareils déconnectés sans visibilité en temps réel',
        ],
      },
      {
        num: '02',
        tag: "L'INTELLIGENCE",
        title: 'Chaque vente, mouvement de stock et paiement parle le même langage.',
        body: "MAGIDA unifie la caisse, le grand livre des stocks, les délais fournisseurs, les dépenses boutique et l'historique client dans un seul moteur statistique de prévision — exécuté directement sur votre Hub sans latence.",
        highlights: [
          'Prix de vente et coût figés de façon immuable sur chaque reçu',
          'Score de Santé Business et projections 7 / 30 / 90 jours',
          'Briefing matinal proactif Magida Brain avec actions en 1 clic',
          'Bénéfice net réel intégrant coût des marchandises et dépenses',
        ],
      },
      {
        num: '03',
        tag: "L'AGENT IA",
        title: 'Formulez un objectif métier. MAGIDA orchestre la suite.',
        body: "Bien plus qu'un chatbot. MAGIDA intègre un agent d'exécution autonome doté de 14 packs de compétences et plus de 70 outils SQL paramétrés. Parlez ou écrivez en français ou en anglais, puis approuvez chaque action sensible en toute sécurité.",
        highlights: [
          'Routage intelligent (< 1 ms, 0 token) sur 14 packs métiers',
          'Commande vocale vers exécution avec synthèse audio',
          'Prépare bons de commande, relances WhatsApp et rapports PDF',
          'Validation cryptographique obligatoire pour toute modification critique',
        ],
      },
      {
        num: '04',
        tag: 'LA TRANSFORMATION',
        title: 'Un contrôle serein sur votre boutique — ou sur tout votre réseau.',
        body: 'Les caissiers ouvrent la caisse en un geste. Les téléphones se synchronisent sur Wi-Fi local ou Cloud. Les dirigeants commencent la journée avec leurs marges exactes, leurs réapprovisionnements et leurs alertes — sans nuits blanches sur Excel.',
        highlights: [
          'Zéro vente perdue lors des coupures internet',
          'Accès caissier en 1 clic ; PIN Admin réservé aux réglages critiques',
          'Rapport Z quotidien de caisse et sauvegardes atomiques SHA-256',
          "Passage fluide d'une boutique unique à un groupe multi-succursales",
        ],
      },
    ],
    chaosItems: [
      { title: 'Rupture Rayon', detail: 'Produits phares épuisés avant le délai fournisseur', status: 'Angle mort' },
      { title: 'Crédits Clients', detail: 'Créances dispersées sur des reçus papier', status: 'Impayés' },
      { title: 'Fuite de Marge', detail: 'Coût fournisseur en hausse, prix rayon inchangé', status: 'Érosion' },
      { title: 'Coupure Réseau', detail: 'La caisse cloud bloque en pleine heure de pointe', status: 'Arrêt' },
    ],
    intelMetrics: [
      { label: 'Synchronisation', value: 'Idempotente', delta: 'UUID local_id' },
      { label: 'Horizon Prévision', value: '7 / 30 / 90j', delta: 'Multi-signaux' },
      { label: 'Intégrité Stock', value: 'Verrouillée', delta: 'FOR UPDATE' },
    ],
    transformBeforeTitle: 'Gestion Manuelle',
    transformAfterTitle: 'Avec MAGIDA OS',
    sceneBadges: [
      '01 · OPÉRATIONS FRAGMENTÉES',
      '02 · MAGIDA BUSINESS BRAIN',
      '03 · AGENT AUTONOME',
      '04 · CLARTÉ & CROISSANCE',
    ],
    sceneWatermark: "SYSTÈME D'EXPLOITATION COMMERCIAL MAGIDA",
    transformRows: [
      { before: "Une coupure internet bloque l'encaissement", after: 'Caisse 100 % hors-ligne avec sync delta automatique' },
      { before: 'Inventaire manuel tard le soir après fermeture', after: 'Compteur Visuel IA par caméra et scan code-barres rapide' },
      { before: 'Commandes fournisseurs estimées au hasard', after: 'Plans de réappro (vélocité × délai) groupés par fournisseur' },
      { before: 'Cahiers de crédits difficiles à suivre', after: 'Créances suivies, paiements partiels & relances WhatsApp' },
    ],
  },
  product: {
    eyebrow: 'ARCHITECTURE PRODUIT',
    title: 'Conçu pour le rythme réel du commerce.',
    subtitle:
      'Chaque module ci-dessous reflète des fonctionnalités réelles présentes dans MAGIDA v1.6. Interagissez directement avec chaque démonstration.',
    pos: {
      tag: 'CAISSE POS INTELLIGENTE & PAIEMENTS',
      title: "La caisse qui n'arrête jamais de vendre.",
      body: 'Vos vendeurs scannent les codes-barres, appliquent des remises plafonnées, encaissent en Espèces, MTN Mobile Money, Orange Money ou Carte via Mercy Pay, et impriment reçus ou devis Pro Forma 7 jours — même sans internet.',
      points: [
        'Numérotation Pro Forma séparée (PRO-…) qui ne touche jamais au stock',
        'Fiche MTN MoMo & Orange Money avec code USSD, QR et passerelle live Mercy Pay',
        'Panier persistant IndexedDB protégé contre les redémarrages',
      ],
      simTitle: 'Aperçu Caisse Interactif',
      online: 'Hub Connecté',
      offline: 'Mode Hors-Ligne · IndexedDB',
      toggleOffline: 'Simuler une coupure réseau',
      restoreOnline: 'Rétablir la connexion',
      receiptMode: 'Reçu de Vente',
      proformaMode: 'Devis Pro Forma',
      cartEmpty: 'Cliquez sur les produits à gauche pour composer un panier.',
      addItem: 'Ajouter',
      total: 'Total à payer',
      checkoutBtn: 'Valider & Synchroniser',
      queuedBanner: 'Enregistré en local dans Dexie salesQueue (UUID idempotent). Synchronisation auto au retour du réseau.',
      syncedBanner: 'Transaction validée dans PostgreSQL et stock décrémenté atomiquement.',
      proformaNote: 'Devis PRO-A7F2-0007 · Valable 7 jours · Aucun stock déduit · Ne vaut pas preuve de paiement.',
      payments: [
        { id: 'cash', label: 'Espèces' },
        { id: 'momo', label: 'MTN MoMo' },
        { id: 'om', label: 'Orange Money' },
        { id: 'card', label: 'Carte / Mercy Pay' },
      ],
      catalog: [
        { id: '1', name: 'Huile Végétale 5L Carton', unit: 'ctn', price: 18500, stock: 24 },
        { id: '2', name: 'Eau Minérale 1.5L × 6', unit: 'pack', price: 2400, stock: 68 },
        { id: '3', name: 'Riz Étuvé 25kg', unit: 'sac', price: 16200, stock: 19 },
        { id: '4', name: 'Café Moulu Boîte 250g', unit: 'boîte', price: 3800, stock: 12 },
      ],
    },
    vision: {
      tag: 'COMPTEUR VISUEL IA & DIGITALISEUR',
      title: 'Pointez la caméra. Comptez, auditez et référencez vos rayons.',
      body: 'Combinez Vision IA Multimodale Cloud, vision neuronale embarquée hors-ligne et comptage code-barres rapide. Comptez un rayon, détectez les écarts d’étiquettes de prix ou créez vos fiches produits en une photo.',
      points: [
        '5 modes caméra : Audit Rayon, Vérif Prix, Péremption/Casse, Caisse Visuelle, Digitaliseur',
        'Ajustement tactile +1 / -1 avant application transactionnelle au stock',
        'Scanner de factures papier convertissant vos reçus fournisseurs en dettes et stock',
      ],
      modes: [
        { id: 'audit', label: 'Audit Rayon', badge: 'Vision Cloud + Locale', summary: '3 étagères vérifiées · 18 facings détectés · 0 anomalie critique' },
        { id: 'price', label: 'Vérif Prix', badge: 'Comparaison Catalogue', summary: 'Compare les prix affichés en rayon aux prix actifs de votre base' },
        { id: 'digitize', label: 'Digitaliseur', badge: 'Auto-Catalogue', summary: 'Extrait nom, format, code-barres et miniature recadrée en un seul cliché' },
      ],
      detections: [
        { id: 'd1', label: 'Boissons Verre', count: 8, status: 'Correspond', x: 8, y: 12, w: 38, h: 22 },
        { id: 'd2', label: 'Huile Cuisine 1L', count: 6, status: 'Stock Bas', x: 9, y: 39, w: 36, h: 22 },
        { id: 'd3', label: 'Boîtes Café 250g', count: 5, status: 'Vérifié', x: 52, y: 40, w: 39, h: 21 },
        { id: 'd4', label: 'Sachets Céréales', count: 10, status: 'Catalogué', x: 43, y: 67, w: 49, h: 22 },
      ],
      engineBadge: 'MAGIDA VISION HUD · DOUBLE MOTEUR',
      detectedCount: 'Unités Comptées',
      tapHint: 'Cliquez sur une zone détectée pour ajuster +1',
    },
    predictions: {
      tag: 'PRÉVISIONS MULTI-SIGNAUX & RAPPORT Z',
      title: 'Anticipez le mois prochain dès aujourd’hui.',
      body: 'MAGIDA combine 90 jours de ventes, coût d’achat, saisonnalité par jour de semaine, dépenses boutique, risque de rupture et rétention client — avec un simulateur What-If interactif et un repli hors-ligne complet.',
      horizonLabel: 'Horizon de Prévision',
      healthLabel: 'Score de Santé Business',
      simHeading: 'Simulateur Interactif What-If',
      sliderMargin: 'Optimisation Marge',
      sliderStockout: 'Récupération Ruptures',
      sliderExpense: 'Maîtrise Dépenses',
      conservative: 'Prudent',
      expected: 'Attendu',
      optimistic: 'Optimiste',
      projectedNet: 'Impact Net Simulé',
      zReportNote: 'Couplé au Rapport Z quotidien de caisse (écarts de fond de caisse) et au journal des dépenses.',
    },
    suite: {
      tag: 'SUITE OPÉRATIONNELLE UNIFIÉE',
      title: 'Chaque processus back-office, relié avec précision.',
      tabs: [
        {
          id: 'purchasing',
          label: 'Achats & Fournisseurs',
          headline: 'Des quantités commandées basées sur la vitesse réelle de vente et les délais.',
          body: 'MAGIDA calcule le seuil de réappro (vélocité × délai fournisseur × 1,5), regroupe les produits urgents par fournisseur, génère les Bons de Commande et verrouille la réception (FOR UPDATE) pour éviter tout double ajout.',
          bullets: [
            'Créer un bon de commande ne modifie jamais le stock avant réception',
            'Livraisons partielles gérées de façon additive dans le grand livre',
            'Import/Export CSV en masse (jusqu’à 500 lignes, Excel francophone ; / ,)',
          ],
        },
        {
          id: 'dues',
          label: 'Dettes & Fidélisation',
          headline: 'Maîtrisez dettes fournisseurs, crédits clients et relances WhatsApp.',
          body: 'Les clients sont identifiés par numéro de téléphone à la synchronisation — gardant la caisse ultra-rapide hors-ligne tout en construisant l’historique d’achat, la segmentation (VIP, Fidèle, À risque) et les liens WhatsApp personnalisés.',
          bullets: [
            'Suivi Dettes & Créances avec paiements partiels et alertes de retard',
            'Scan de factures fournisseurs enregistrant automatiquement les soldes dus',
            'Campagnes et relances via wa.me sans abonnement WhatsApp Business API',
          ],
        },
        {
          id: 'multistore',
          label: 'Multi-Boutiques',
          headline: 'Pilotez plusieurs succursales depuis un seul compte dirigeant.',
          body: 'Chaque table est strictement isolée par store_id. Basculez de boutique instantanément avec StoreSwitcher, protégez les ventes hors-ligne en attente avant changement, et générez des rapports comparatifs consolidés.',
          bullets: [
            'Changement de boutique instantané pour propriétaires et managers',
            'Garde-fou empêchant de perdre des ventes non synchronisées au changement',
            'Comparaison inter-boutiques des marges et stocks via l’Agent IA',
          ],
        },
        {
          id: 'languages',
          label: '2 Langues Complètes + 3 en Bêta',
          headline: 'Parlez la langue de votre équipe — choisie appareil par appareil.',
          body: 'Une même boutique peut fonctionner avec un caissier francophone au comptoir et un gérant anglophone ou pidginophone au bureau. Reçus, alertes et briefings s’adaptent automatiquement, entièrement en français ou en anglais, avec le pidgin camerounais, le fe\'efe\'e et le fulfulde en bêta.',
          bullets: [
            "Français et anglais complets ; pidgin, fe'efe'e et fulfulde en bêta, en cours de traduction",
            'Le texte non traduit s’affiche en français ou en anglais, jamais vide',
            'Reçus partagés et alertes Magida Brain rendus dans la langue du poste',
          ],
        },
      ],
      langPreviewHint: 'Sélectionnez une langue pour prévisualiser les textes réels de la caisse MAGIDA :',
      langSamples: [
        { code: 'fr', name: 'Français', region: 'Cameroun / CEMAC', greeting: 'Prêt à vendre — catalogue synchronisé', cta: 'Valider la vente', offlineBadge: 'File hors-ligne sécurisée' },
        { code: 'en', name: 'English', region: 'Global / EN-GB', greeting: 'Ready to sell — catalog synced', cta: 'Complete Sale', offlineBadge: 'Offline queue protected' },
        { code: 'pcm', name: 'Pidgin (Kamtok)', region: 'Cameroun', greeting: 'Shop ready for sell — goods dem dey', cta: 'Finish Sale', offlineBadge: 'Work fine even without network' },
        { code: 'nuf', name: "Fe'efe'e", region: 'Ouest Cameroun', greeting: 'Nkwēn mbēh — mɑ̄h lɑh', cta: 'Kɑh mbēh', offlineBadge: 'Zīh netwɔk pēh lɑh' },
        { code: 'fub', name: 'Fulfulde', region: 'Nord Cameroun', greeting: 'Filu heɓii — kareeji ngoodi', cta: 'Timmin soodugo', offlineBadge: 'Huutortoo tawa internet walaa' },
      ],
    },
  },
  agent: {
    eyebrow: 'EXÉCUTION IA AUTONOME',
    title: "Pas un chatbot. Un opérateur autonome pour votre entreprise.",
    subtitle:
      "Donnez une instruction métier réelle à MAGIDA par texte ou par voix. Son routeur de compétences (< 1 ms) sélectionne les bons outils SQL, analyse vos données réelles, prépare des livrables et attend votre approbation cryptographique avant toute action sensible.",
    voiceBtn: 'Simuler une commande vocale',
    voiceListening: 'Écoute & Routage…',
    playbooksLabel: 'Testez un playbook exécutif réel de MAGIDA',
    pipelineTitle: "Trace d'Exécution en Direct",
    routerBadge: 'Routeur 0-Token (< 1 ms)',
    toolsBadge: 'Outils SQL Parallèles Isolés',
    confirmTitle: 'Porte de Confirmation Cryptographique (JWT HS256)',
    confirmBtn: 'Approuver & Exécuter',
    approvedBadge: 'Approuvé · Journalisé dans audit_logs',
    spokenLabel: 'Synthèse Vocale Exécutive',
    deliverableLabel: 'Livrable Généré',
    skillPacksTitle: '14 Packs de Compétences Métiers',
    skillPacksSubtitle: 'Chargés dynamiquement à la demande — réduisant la latence tout en couvrant chaque opération.',
    fallbackTitle: 'Cascade Multi-Fournisseurs + Moteur Déterministe Hors-Ligne',
    fallbackDesc:
      'Compatible Gemini, Groq, OpenRouter, Cerebras, Mistral et GitHub Models avec rotation automatique de clés — complété par des playbooks SQL déterministes fonctionnant à 0 token.',
    playbooks: [
      {
        id: 'replenish',
        shortLabel: 'Plan de Réappro',
        prompt: 'Magida, prépare le plan de réapprovisionnement de demain chez nos fournisseurs.',
        pack: 'executive + inventory',
        tools: ['build_replenishment_plan', 'get_reorder_list', 'list_suppliers'],
        kpis: [
          { label: 'Articles Critiques', value: '9 réf.' },
          { label: 'Fournisseurs Groupés', value: '3 bons' },
          { label: 'Budget Estimé', value: '348 500 XAF' },
        ],
        finding:
          'Calcul de la vélocité sur 14 jours face aux délais fournisseurs (facteur ×1,5) et vérification des dettes ouvertes. 3 Bons de Commande prêts par fournisseur pour les ruptures < 48h.',
        confirmationSummary: 'Créer 3 brouillons de Bons de Commande (348 500 XAF) sans modifier le stock avant réception.',
        deliverable: 'Demande de Prix & Plan Réappro · PDF + CSV',
        spokenReply:
          'Neuf références rapides risquent la rupture sous 48 heures. J’ai préparé trois bons de commande fournisseurs pour 348 500 XAF, prêts pour validation.',
      },
      {
        id: 'leaks',
        shortLabel: 'Fuites de Marge',
        prompt: 'Trouve les produits qui nous font perdre de l’argent, audite les remises et propose les corrections.',
        pack: 'executive + forensics',
        tools: ['diagnose_profit_leaks', 'detect_anomalies', 'get_stock_history'],
        kpis: [
          { label: 'Marges Comprimées', value: '4 réf.' },
          { label: 'Ventes sous Plancher', value: '2 alertes' },
          { label: 'Casse / Pertes', value: '14 unités' },
        ],
        finding:
          '4 références identifiées dont le dernier coût fournisseur dépasse le prix rayon, plus 2 remises caissiers inhabituelles et 14 unités sorties en casse/perte.',
        confirmationSummary: 'Valider 4 ajustements de marge et exporter le Rapport Audit Pertes PDF.',
        deliverable: 'Audit Fuites de Marge & Forensics · PDF',
        spokenReply:
          'Quatre produits vendent à marge réduite suite aux hausses fournisseurs. Les ajustements sûrs et votre rapport d’audit complet sont prêts.',
      },
      {
        id: 'debt',
        shortLabel: 'Recouvrement Dettes',
        prompt: 'Identifie les clients en retard de paiement, classe par risque et prépare les relances WhatsApp.',
        pack: 'executive + finance + customers',
        tools: ['prioritize_debt_collection', 'list_dues', 'search_customers'],
        kpis: [
          { label: 'Comptes en Retard', value: '7 clients' },
          { label: 'Créances Ouvertes', value: '612 000 XAF' },
          { label: 'Liens WhatsApp', value: '7 prêts' },
        ],
        finding:
          'Classement des créances par ancienneté et fidélité client, distinguant les grossistes réguliers des risques élevés, avec liens wa.me personnalisés en un clic.',
        confirmationSummary: 'Ouvrir la file de relances WhatsApp et exporter le Relevé des Créances PDF.',
        deliverable: 'Relevé Créances & Liens wa.me',
        spokenReply:
          'Sept comptes clients cumulent 612 000 XAF de retard. Vos messages de relance personnalisés sont prêts à être envoyés depuis votre WhatsApp.',
      },
      {
        id: 'pricing',
        shortLabel: 'Optimiser les Prix',
        prompt: 'Simule des ajustements de prix sûrs pour améliorer la rentabilité sans perdre en compétitivité.',
        pack: 'executive + catalog',
        tools: ['optimize_product_pricing', 'analyze_category_performance', 'calculate_pricing'],
        kpis: [
          { label: 'Produits Simulés', value: '11 réf.' },
          { label: 'Plafond Hausse', value: '+6,0 %' },
          { label: 'Prix Plancher', value: '100 % protégé' },
        ],
        finding:
          'Simulation conservatrice plafonnée à +6 % uniquement sur les produits sous-margés, en protégeant les produits d’appel stratégiques et les prix planchers.',
        confirmationSummary: 'Appliquer 11 nouveaux prix en transaction atomique avec journalisation complète.',
        deliverable: 'Simulation Marges & Grille Tarifaire · CSV',
        spokenReply:
          'Onze articles peuvent gagner en rentabilité avec une hausse plafonnée à six pour cent, sans toucher à vos produits d’appel.',
      },
      {
        id: 'daily',
        shortLabel: 'Préparer Demain',
        prompt: 'Prépare la boutique pour demain et indique les priorités immédiates à traiter aujourd’hui.',
        pack: 'executive + analytics',
        tools: ['run_executive_playbook', 'get_daily_briefing', 'get_z_report'],
        kpis: [
          { label: 'Caisse Rapport Z', value: 'Équilibrée' },
          { label: 'Priorités Clés', value: '3 actions' },
          { label: 'Coût Tokens', value: '0 token' },
        ],
        finding:
          'Exécution du playbook déterministe : vérification du mix Espèces/MoMo/OM du jour, ruptures imminentes, 2 clients VIP silencieux et compilation du brief d’ouverture.',
        confirmationSummary: 'Générer le Pack Exécutif Matinal et ouvrir la revue de réappro.',
        deliverable: 'Briefing Exécutif Quotidien · HTML/PDF',
        spokenReply:
          'Votre caisse est équilibrée. Demain matin, priorisez trois réapprovisionnements critiques et reprenez contact avec deux clients VIP.',
      },
    ],
    skillPacks: [
      { name: 'Playbooks Exécutifs', desc: 'Prépa quotidienne, reprise marges, stock & protection VIP' },
      { name: 'Analytics & Rapport Z', desc: 'Chiffre, COGS, bénéfice net, comparatifs & reçus' },
      { name: 'Audit & Pertes', desc: 'Ventes sous plancher, remises, casse & audit_logs' },
      { name: 'Merchandising & ABC', desc: 'Paniers associés, heures de pointe & classement Pareto' },
      { name: 'Prévisions & What-If', desc: 'Projections 7/30/90j, score santé & simulations' },
      { name: 'Empire Multi-Boutiques', desc: 'Comparaison succursales & rapports consolidés' },
      { name: 'Catalogue & CSV', desc: 'Gestion produits, prix planchers & packs promo' },
      { name: 'Stock & Auto-PO', desc: 'Grand livre, bons fournisseurs & réception atomique' },
      { name: 'CRM & WhatsApp', desc: 'Segments VIP/à risque, fidélité & campagnes wa.me' },
      { name: 'Finance, Dettes & FX', desc: 'Dettes, créances, dépenses boutique & taux de change' },
      { name: 'Vision & Fichiers', desc: 'Photos factures, rayons & analyse de fichiers CSV' },
      { name: 'Recherche Web Profonde', desc: 'Benchmarks marché multi-angles & lecture de pages' },
      { name: 'Studio Documents', desc: 'PDF Exécutifs, RFQ, Proformas & exports Excel CSV' },
      { name: 'Mémoire & Flotte', desc: 'Règles durables, gestion personnel & révocation appareils' },
    ],
  },
  offline: {
    eyebrow: 'CONÇU POUR LA RÉALITÉ DU TERRAIN',
    title: 'Cloud quand vous voulez. Imparable quand internet coupe.',
    subtitle:
      "MAGIDA a été pensé dès la première ligne pour le terrain africain : réseaux mobiles variables, téléphones partagés au comptoir, PC boutique local et paiements Mobile Money.",
    modes: [
      {
        id: 'offline',
        label: 'Caisse 100 % Hors-Ligne',
        badge: 'Zéro Internet Requis',
        headline: 'Vendez, imprimez et connectez vos caissiers sans aucun signal.',
        desc: 'Des vérificateurs locaux PBKDF2-SHA256 ouvrent la caisse hors-ligne. Chaque vente est enregistrée dans IndexedDB avec déduplication UUID local_id et décrémente immédiatement le stock local.',
        specs: [
          { label: 'Moteur Local', value: 'Dexie IndexedDB' },
          { label: 'Anti-Doublon', value: 'UUID Idempotent' },
          { label: 'Auth Hors-Ligne', value: 'Validité 30 jours' },
        ],
      },
      {
        id: 'lan',
        label: 'Hub PC Comptoir Local',
        badge: 'Zéro Abonnement Hébergement',
        headline: 'Un ordinateur en boutique. Tous les téléphones connectés sur Wi-Fi local.',
        desc: 'Exécutez PostgreSQL et le Hub MAGIDA sur un simple PC Windows au comptoir. Les balises UDP (port 4001) et l’auto-réparation DHCP reconnectent automatiquement les téléphones si le routeur change d’IP.',
        specs: [
          { label: 'Découverte Auto', value: 'Balise UDP :4001' },
          { label: 'Résilience Routeur', value: 'Auto-DHCP LAN' },
          { label: 'Appairage', value: 'QR + Code 6 chiffres' },
        ],
      },
      {
        id: 'cloud',
        label: 'Cloud & Multi-Boutiques',
        badge: 'Pilotage à Distance',
        headline: 'Supervisez toutes vos succursales en direct où que vous soyez.',
        desc: 'Déployez le Hub complet sur infrastructure cloud avec PostgreSQL, PWA HTTPS à mise à jour automatique, connexion Google, distribution APK Android signée et webhooks marchands Mercy Pay.',
        specs: [
          { label: 'App Android', value: 'APK Natif Capacitor' },
          { label: 'Web Installable', value: 'PWA Hors-Ligne' },
          { label: 'Paiements', value: 'Mercy Pay · MoMo · OM' },
        ],
      },
    ],
    pillars: [
      {
        tag: 'PAIEMENTS',
        title: 'Espèces, MTN MoMo, Orange Money & Mercy Pay',
        body: 'Ventilation dédiée de la caisse jusqu’aux rapports, fiches USSD + QR hors-ligne, et intégration marchande Mercy Pay pour portefeuilles, retraits et remboursements.',
      },
      {
        tag: 'APPAIRAGE',
        title: 'Appairage Cryptographique QR & 6 Chiffres',
        body: 'Connectez un nouveau téléphone caissier en quelques secondes grâce à des jetons temporaires (10 min) et des accès révocables valables 365 jours.',
      },
      {
        tag: 'SAUVEGARDE',
        title: 'Export SHA-256 en 1 Clic & Restauration Atomique',
        body: 'Sauvegardez catalogue, ventes, fournisseurs, clients et mouvements de stock avec empreinte d’intégrité, et restaurez en une transaction ACID complète.',
      },
    ],
  },
  segments: {
    eyebrow: 'POUR LE COMMERCE AMBITIEUX',
    title: 'Pensé pour ceux qui font tourner le commerce au quotidien.',
    subtitle:
      "D'une supérette de quartier à un dépôt grossiste ou un réseau multi-boutiques, MAGIDA s'adapte à votre organisation réelle.",
    cards: [
      {
        title: 'Supermarchés & Supérettes',
        subtitle: 'Encaissement rapide aux heures de pointe',
        capabilities: [
          'Ouverture caisse caissier en un geste',
          'Scan code-barres & Compteur Visuel IA',
          'Rapport Z quotidien et écarts de caisse',
        ],
      },
      {
        title: 'Grossistes & Dépôts de Distribution',
        subtitle: 'Crédits, cartons & devis pro forma',
        capabilities: [
          'Devis Pro Forma 7 jours (PRO-…) avant paiement',
          'Grand livre des créances et paiements partiels',
          'Bons de commande et réceptions partielles',
        ],
      },
      {
        title: 'Groupes Multi-Succursales',
        subtitle: 'Vision centrale, autonomie locale',
        capabilities: [
          'Sélecteur de boutique avec isolation stricte',
          'Comparatif inter-boutiques & Packs PDF Exécutifs',
          'Plafonds de remise par vendeur et audit complet',
        ],
      },
      {
        title: 'Boutiques Spécialisées & Quincailleries',
        subtitle: 'Protection des marges & fidélisation',
        capabilities: [
          'Blocage des prix planchers directement en caisse',
          'Segmentation VIP / clients à risque & fidélité',
          'Import CSV en masse et Digitaliseur par caméra',
        ],
      },
    ],
  },
  trust: {
    eyebrow: 'RIGUEUR TECHNIQUE & SÉCURITÉ',
    title: 'Une architecture honnête. Zéro compromis.',
    subtitle:
      'Les commerçants confient à MAGIDA leur trésorerie et leur stock. Chaque protection est ancrée dans la base de données, la cryptographie et le protocole de synchronisation.',
    items: [
      {
        title: 'Isolation Stricte par Boutique',
        body: 'Chaque requête SQL et chaque outil de l’Agent IA est paramétré et cloisonné sur votre store_id.',
      },
      {
        title: 'PIN Admin PBKDF2 (210 000 tours)',
        body: 'Les vendeurs encaissent sans friction ; les réglages sensibles exigent un PIN salé avec verrouillage progressif.',
      },
      {
        title: 'Grand Livre Immuable',
        body: 'Chaque ligne de vente fige nom, prix et coût d’achat ; chaque variation de stock écrit une entrée stock_movements.',
      },
      {
        title: 'IA Sous Validation Explicite',
        body: 'Toute mutation sensible exige un jeton JWT signé serveur et s’inscrit dans audit_logs.',
      },
    ],
  },
  access: {
    eyebrow: 'DÉMARRER AUJOURD’HUI',
    title: 'Découvrez MAGIDA en direct — sans barrière.',
    subtitle:
      'Testez immédiatement la plateforme en mode Invité, configurez votre boutique réelle en moins de 60 secondes ou installez l’APK Android sur vos appareils.',
    paths: [
      {
        badge: 'EXPLORATION IMMÉDIATE',
        title: 'Essayer dans le Navigateur',
        desc: 'Ouvrez MAGIDA instantanément en mode Invité pour tester la caisse POS, la Vision IA, les prévisions et le Hub Admin.',
        bullets: [
          'Aucune carte bancaire ni prise de rendez-vous requise',
          'Accès complet à la caisse et au tableau de bord',
          'Conversion fluide en boutique réelle à tout moment',
        ],
        cta: 'Ouvrir en Mode Invité',
        kind: 'guest',
      },
      {
        badge: 'PRÊT EN < 60 SECONDES',
        title: 'Configurer ma Boutique',
        desc: 'Lancez l’assistant en 4 étapes ou connectez-vous avec Google pour créer votre boutique, PIN Admin et équipe.',
        bullets: [
          'Fonctionne en Cloud ou sur PC Comptoir LAN',
          'Français et anglais (+3 langues en bêta), Pro Formas et Sync Hors-Ligne',
          'Appairez vos téléphones caissiers par QR Code',
        ],
        cta: 'Créer ma Boutique',
        kind: 'setup',
        featured: true,
      },
      {
        badge: 'APPAREILS & ENTREPRISE',
        title: 'APK Android & Déploiement Réseau',
        desc: 'Installez l’application Android signée sur vos téléphones/tablettes ou planifiez un déploiement multi-boutiques avec notre équipe.',
        bullets: [
          'Téléchargement direct APK Android + PWA plein écran',
          'Accompagnement Hub Local Windows sans internet',
          'Intégration dédiée pour grossistes et réseaux',
        ],
        cta: 'Demander une Démo Entreprise',
        kind: 'demo',
      },
    ],
  },
  faq: {
    eyebrow: 'QUESTIONS FRÉQUENTES',
    title: 'Tout ce que les dirigeants vérifient avant de passer à MAGIDA.',
    items: [
      {
        q: 'MAGIDA fonctionne-t-il réellement sans connexion internet ?',
        a: 'Oui. Les caissiers se connectent hors-ligne via des vérificateurs PBKDF2-SHA256 locaux, scannent les produits, appliquent leurs remises plafonnées, encaissent et impriment les reçus sans aucun réseau. Les ventes attendent dans IndexedDB avec un UUID local_id unique et se synchronisent sans doublon dès le retour de la connexion.',
      },
      {
        q: 'Peut-on utiliser MAGIDA sur un ordinateur en boutique sans abonnement serveur ?',
        a: 'Oui. MAGIDA intègre un mode Hub Local sans internet sur un seul PC Windows au comptoir (PostgreSQL + API Node). Les téléphones du magasin détectent automatiquement le PC sur votre Wi-Fi via balise UDP (port 4001) avec auto-réparation DHCP.',
      },
      {
        q: 'L’Agent IA peut-il modifier mes prix ou mon stock sans mon accord ?',
        a: 'Jamais pour les opérations critiques. Les analyses en lecture seule restent strictement cloisonnées sur votre store_id, tandis que toute action sensible (modification de prix, personnel, commandes, paramètres) ouvre une carte de confirmation signée JWT exigeant votre validation explicite.',
      },
      {
        q: 'Comment sont gérés MTN Mobile Money, Orange Money et les cartes ?',
        a: 'Espèces, MTN MoMo, Orange Money, Carte et Autre restent distincts de la caisse jusqu’aux Rapports Z. Hors-ligne, la fiche affiche numéro marchand, montant, code USSD et QR ; en ligne, la passerelle Mercy Pay permet d’encaisser en direct, suivre les portefeuilles, retirer et rembourser.',
      },
      {
        q: 'Quels appareils et quelles langues sont pris en charge ?',
        a: "MAGIDA fonctionne sur Android (APK signé + PWA), iOS, Windows, macOS et Linux. Chaque appareil choisit indépendamment le français ou l’anglais, ou, en bêta, le pidgin camerounais (Kamtok), le fe'efe'e bamiléké ou le fulfulde.",
      },
      {
        q: 'Comment protéger mes données et éviter les erreurs en caisse ?',
        a: 'Les vendeurs n’accèdent qu’à la caisse, dans le respect de leur plafond de remise et des prix planchers du catalogue. Les réglages sensibles, sauvegardes et suppressions exigent le PIN Admin (PBKDF2-SHA256, 210 000 tours). Un export JSON complet avec empreinte SHA-256 se fait en un clic.',
      },
    ],
  },
  finale: {
    eyebrow: 'LA NOUVELLE ÈRE DU COMMERCE AFRICAIN',
    titleLine1: 'Ne subissez plus la gestion.',
    titleLine2: "Pilotez par l'intelligence.",
    subtitle:
      'Passez sur un système d’exploitation commercial pensé pour la vitesse au comptoir, la vérité financière et l’exécution autonome.',
    ctaPrimary: 'Ouvrir MAGIDA gratuitement',
    ctaDemo: 'Demander une Démo Entreprise',
    ctaApk: "Télécharger l'APK Android",
  },
  demoModal: {
    title: 'Planifier votre déploiement MAGIDA',
    subtitle:
      'Préparez une fiche structurée pour une démonstration guidée, une architecture multi-boutiques ou une installation Hub LAN local avec l’équipe GianTech Empire.',
    nameLabel: 'Votre nom',
    namePlaceholder: 'ex. Jean-Paul Kamga',
    businessLabel: 'Nom de votre boutique ou entreprise',
    businessPlaceholder: 'ex. Distribution Marché Central',
    segmentLabel: 'Type de commerce',
    segments: ['Supermarché / Supérette', 'Grossiste / Dépôt Distribution', 'Groupe Multi-Boutiques', 'Boutique Spécialisée / Quincaillerie'],
    deployLabel: 'Mode de déploiement souhaité',
    deploys: ['Cloud + APK Android', 'Hub PC Comptoir Local (Hors-Ligne)', 'Hybride Multi-Boutiques Cloud'],
    notesLabel: 'Objectifs opérationnels (optionnel)',
    notesPlaceholder: 'Nombre de caisses, de succursales ou besoins prioritaires…',
    copyBrief: 'Copier la fiche projet',
    copiedBrief: 'Fiche copiée',
    visitPortal: 'Continuer sur tchuekam.com',
    launchDirect: 'Ou tester MAGIDA en direct maintenant',
    close: 'Fermer la fenêtre',
  },
  footer: {
    tagline:
      'Système d’exploitation hors-ligne pour le commerce de détail et de gros : caisse POS intelligente, Vision IA, prévisions et exécution autonome.',
    colPlatform: 'Plateforme',
    colDeploy: 'Accès & Appareils',
    colCompany: 'Entreprise',
    links: {
      webApp: "Ouvrir l'application Web",
      setupWizard: 'Configuration en 60s',
      downloadApk: "Télécharger l'APK Android",
      signIn: 'Connexion Boutique',
      localHub: 'Architecture Hors-Ligne & LAN',
      cloudDeploy: 'Studio Agent IA',
      sourceDocs: 'Dépôt GitHub',
      enterpriseDemo: 'Demander une Démo',
      companyPortal: 'GianTech Empire (tchuekam.com)',
    },
    builtBy: 'Conçu par GianTech Empire',
    rights: 'MAGIDA Commerce Operating System.',
  },
};

const DICTIONARIES: Record<Lang, SiteCopy> = { en: EN, fr: FR };

interface I18nContextValue {
  lang: Lang;
  setLang: (next: Lang) => void;
  copy: SiteCopy;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<Lang>(detectInitialLang);

  const setLang = (next: Lang) => {
    setLangState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {}
  };

  const copy = DICTIONARIES[lang];

  useEffect(() => {
    document.documentElement.lang = lang;
    document.title = copy.metaTitle;
  }, [lang, copy.metaTitle]);

  return <I18nContext.Provider value={{ lang, setLang, copy }}>{children}</I18nContext.Provider>;
}

export function useSiteCopy() {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useSiteCopy must be used inside I18nProvider');
  return ctx;
}
