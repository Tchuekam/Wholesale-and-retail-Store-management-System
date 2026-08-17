/**
 * MAGIDA COPILOT — question understanding.
 *
 * This is NOT a chatbot and it does not call out to a language model. A shop's
 * hub runs on a counter PC that is frequently offline and pays for every
 * megabyte, so the copilot has to answer from the shop's own database with no
 * network round-trip and no per-question cost.
 *
 * What it does instead: classify the owner's question into one of a fixed set of
 * business intents, extract the time period being asked about, and let the route
 * answer it with a real SQL query. Every answer is therefore grounded in actual
 * sales — the class of question is guessed, never the numbers.
 *
 * Matching runs over English and French keywords together. Cameroon is
 * francophone-majority with an anglophone minority, tills run in both, and
 * Pidgin questions read close enough to English to hit the same keywords.
 *
 * Pure logic: no SQL, no I/O, no clock. Fully unit testable.
 */

/** Strip accents and case so "combien j'ai vendu" matches "vendu". */
function normalise(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // combining accents
    .replace(/[^a-z0-9\s']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Time periods the owner can ask about. `days` is the trailing window;
 * `today: true` means the current trading day only.
 */
const PERIODS = [
  { id: 'today', today: true, patterns: ["aujourd hui", 'aujourd hui', 'today', 'tiday', 'this day', 'ce jour'] },
  { id: 'yesterday', days: 1, offset: 1, patterns: ['yesterday', 'hier'] },
  { id: 'week', days: 7, patterns: ['this week', 'cette semaine', 'week', 'semaine', '7 days', '7 jours'] },
  { id: 'month', days: 30, patterns: ['this month', 'ce mois', 'month', 'mois', '30 days', '30 jours'] },
  { id: 'quarter', days: 90, patterns: ['90 days', '90 jours', 'quarter', 'trimestre'] },
  { id: 'year', days: 365, patterns: ['this year', 'cette annee', 'year', 'annee', 'an'] },
];

const DEFAULT_PERIOD = { id: 'today', today: true };

/**
 * Intents, most specific first. `must` terms are required (any one of them);
 * `any` terms add score. Order matters only for ties — scoring decides the rest.
 */
const INTENTS = [
  {
    id: 'daily_briefing',
    phrases: [
      'what should i do', 'what do i do', 'what should i focus', 'brief me', 'briefing',
      'que dois je faire', 'quoi faire', 'que faire', 'mes priorites', 'priorites',
      'what needs my attention', 'anything i should know', 'how is my business',
      'comment va mon business', 'comment va ma boutique',
    ],
    any: ['today', 'now', "aujourd hui", 'maintenant'],
  },
  {
    id: 'reorder',
    phrases: [
      'what should i reorder', 'what should i order', 'what to order', 'what do i need to buy',
      'que dois je commander', 'quoi commander', 'que commander', 'quoi acheter', 'que dois je acheter',
      'need to restock', 'what to restock', 'reapprovisionner', 'commande a passer',
    ],
    any: ['reorder', 'restock', 'order', 'buy', 'purchase', 'commander', 'acheter', 'commande', 'reappro'],
    must: ['reorder', 'restock', 'order', 'buy', 'purchase', 'commander', 'acheter', 'commande', 'reappro', 'stock'],
  },
  {
    id: 'slow_moving',
    phrases: [
      'slow moving', 'slow movers', 'not selling', 'dead stock', 'dont sell', 'not sold',
      'produits lents', 'invendus', 'ne se vend pas', 'stock mort', 'rotation lente',
      'which products are slow', 'quels produits se vendent mal',
    ],
    any: ['slow', 'dead', 'idle', 'lent', 'invendu', 'mort', 'dormant'],
    must: ['slow', 'dead', 'idle', 'lent', 'invendu', 'mort', 'dormant', 'not selling', 'ne se vend'],
  },
  {
    id: 'low_stock',
    phrases: [
      'low stock', 'running out', 'running low', 'stock faible', 'rupture', 'bientot fini',
      'what is running out', 'quels produits vont manquer', 'out of stock',
    ],
    any: ['low', 'running out', 'rupture', 'faible', 'manquer', 'finish', 'epuise'],
    must: ['stock', 'rupture', 'running out', 'manquer', 'epuise', 'inventory', 'inventaire'],
  },
  {
    id: 'inactive_customers',
    phrases: [
      'customers stopped', 'stopped buying', 'stopped coming', 'not returned', 'not come back',
      'inactive customers', 'lost customers', 'clients inactifs', 'clients perdus',
      'clients qui ne viennent plus', 'ne reviennent pas', 'which customers should i contact',
      'who should i contact', 'qui contacter',
    ],
    any: ['inactive', 'stopped', 'lost', 'returned', 'inactif', 'perdu', 'revient', 'reviennent', 'contact'],
    must: ['customer', 'client', 'buyer', 'acheteur'],
  },
  {
    id: 'top_customers',
    phrases: [
      'best customers', 'top customers', 'biggest customers', 'meilleurs clients',
      'who spends the most', 'qui depense le plus', 'my best customers', 'plus gros clients',
    ],
    any: ['best', 'top', 'biggest', 'meilleur', 'gros', 'depense', 'loyal', 'fidele'],
    must: ['customer', 'client', 'buyer', 'acheteur'],
  },
  {
    id: 'margin',
    phrases: [
      'most profitable', 'best margin', 'highest margin', 'profit', 'plus rentable',
      'meilleure marge', 'marge', 'benefice', 'which products make the most money',
      'what makes me the most money', 'ce qui rapporte le plus', 'qui rapporte le plus',
    ],
    any: ['profit', 'margin', 'profitable', 'marge', 'benefice', 'rentable', 'rapporte', 'gagne'],
    must: ['profit', 'margin', 'profitable', 'marge', 'benefice', 'rentable', 'rapporte'],
  },
  {
    id: 'seller_performance',
    phrases: [
      'how much did', 'who sold the most', 'best seller staff', 'my staff', 'per seller',
      'combien a vendu', 'qui a vendu le plus', 'mon personnel', 'par vendeur', 'performance du personnel',
      'staff performance', 'cashier performance',
    ],
    any: ['seller', 'staff', 'cashier', 'employee', 'vendeur', 'caissier', 'personnel', 'employe'],
    must: ['seller', 'staff', 'cashier', 'employee', 'vendeur', 'caissier', 'personnel', 'employe'],
  },
  {
    id: 'sales_drop',
    phrases: [
      'why did sales fall', 'why are sales down', 'why did revenue fall', 'sales dropped',
      'pourquoi les ventes ont baisse', 'pourquoi mes ventes baissent', 'ventes en baisse',
      'why is business slow', 'revenue fell', 'chiffre en baisse',
    ],
    any: ['why', 'fall', 'fell', 'drop', 'down', 'decline', 'pourquoi', 'baisse', 'chute', 'diminue'],
    must: ['why', 'fall', 'fell', 'drop', 'down', 'decline', 'pourquoi', 'baisse', 'chute', 'diminue'],
  },
  {
    id: 'top_products',
    phrases: [
      'what sold the most', 'best selling', 'best sellers', 'top products', 'most sold',
      'what sells best', 'qu est ce qui s est le plus vendu', 'meilleures ventes',
      'produits les plus vendus', 'qui se vend le mieux', 'top produits',
    ],
    any: ['sold', 'selling', 'sell', 'best', 'top', 'most', 'vendu', 'vend', 'meilleur', 'plus'],
    must: ['sold', 'selling', 'sell', 'product', 'vendu', 'vend', 'produit', 'article'],
  },
  {
    id: 'revenue',
    phrases: [
      'how much did i make', 'how much did i sell', 'how much money', 'what is my revenue',
      'total sales', 'my sales', 'combien j ai gagne', 'combien j ai vendu', 'combien j ai fait',
      "chiffre d affaires", 'mon chiffre', 'recettes', 'total des ventes', 'how are sales',
      'comment vont les ventes',
    ],
    any: ['revenue', 'money', 'total', 'sales', 'earn', 'make', 'gagne', 'chiffre', 'recette', 'vente', 'argent'],
  },
];

/**
 * Does the normalised question contain this term?
 *
 * Whole words only, with prefix matching for terms of four characters or more
 * so "vend" still catches "vendre" and "vendu". A plain substring test would be
 * a trap in French: "an" (year) sits inside "demain", and "mois" inside
 * "moisson" — short terms have to match a whole word or nothing.
 */
function contains(haystack, term) {
  if (!term) return false;
  if (term.includes(' ')) return ` ${haystack} `.includes(` ${term} `);
  const words = haystack.split(' ');
  return words.some((w) => w === term || (term.length >= 4 && w.startsWith(term)));
}

/** Which period is the question about? */
function detectPeriod(normalised) {
  for (const period of PERIODS) {
    for (const p of period.patterns) {
      if (contains(normalised, p)) {
        const { patterns, ...rest } = period;
        return rest;
      }
    }
  }
  return { ...DEFAULT_PERIOD };
}

/**
 * A quoted or trailing proper name, used by seller questions
 * ("how much did Marie sell this week" → "marie").
 */
function detectSubject(normalised, original) {
  const quoted = String(original || '').match(/["']([^"']{2,40})["']/);
  if (quoted) return quoted[1].trim();
  // "how much did <name> sell" / "combien <name> a vendu"
  const m =
    normalised.match(/(?:how much did|how much has)\s+([a-z]+)/) ||
    normalised.match(/combien\s+(?:de\s+)?([a-z]+)\s+a\s+vendu/);
  const STOPWORDS = new Set(['i', 'we', 'you', 'the', 'my', 'he', 'she', 'they', 'it', 'je', 'on', 'nous']);
  if (m && !STOPWORDS.has(m[1])) return m[1];
  return null;
}

/**
 * Classify a question.
 * Returns { intent, confidence, period, subject, matched }.
 * Confidence is 0..1; the route falls back to the daily briefing below ~0.3 so
 * an unrecognised question still gets a useful answer instead of a shrug.
 */
function parseQuestion(question) {
  const text = normalise(question);
  if (!text) {
    return { intent: 'daily_briefing', confidence: 0, period: { ...DEFAULT_PERIOD }, subject: null, matched: [] };
  }

  const period = detectPeriod(text);
  let best = null;

  for (const intent of INTENTS) {
    let score = 0;
    const matched = [];

    // A full phrase match is strong evidence and effectively decides the intent.
    let phraseHit = false;
    for (const phrase of intent.phrases || []) {
      if (contains(text, phrase)) {
        score += 10;
        matched.push(phrase);
        phraseHit = true;
        break;
      }
    }

    for (const term of intent.any || []) {
      if (contains(text, term)) {
        score += 2;
        matched.push(term);
      }
    }

    // A gating term keeps "best customers" out of "best products". It only
    // applies when no phrase matched: "how much did Marie sell" names no staff
    // keyword at all, and the phrase is already proof enough of what was asked.
    if (!phraseHit && intent.must && intent.must.length) {
      const gated = intent.must.some((term) => contains(text, term));
      if (!gated) score = 0;
      else score += 1;
    }

    if (score > 0 && (!best || score > best.score)) best = { id: intent.id, score, matched };
  }

  if (!best) {
    return { intent: 'daily_briefing', confidence: 0, period, subject: null, matched: [] };
  }

  return {
    intent: best.id,
    // 12+ points (a phrase hit plus a keyword) reads as certain.
    confidence: Math.min(1, Number((best.score / 12).toFixed(2))),
    period,
    subject: best.id === 'seller_performance' ? detectSubject(text, question) : null,
    matched: best.matched,
  };
}

/** Questions offered in the UI as starting points, by intent. */
const SUGGESTIONS = [
  { intent: 'daily_briefing', key: 'copilot.qBriefing' },
  { intent: 'top_products', key: 'copilot.qTopProducts' },
  { intent: 'reorder', key: 'copilot.qReorder' },
  { intent: 'margin', key: 'copilot.qMargin' },
  { intent: 'slow_moving', key: 'copilot.qSlowMoving' },
  { intent: 'inactive_customers', key: 'copilot.qInactive' },
  { intent: 'sales_drop', key: 'copilot.qSalesDrop' },
  { intent: 'seller_performance', key: 'copilot.qSellers' },
];

module.exports = { normalise, parseQuestion, detectPeriod, detectSubject, INTENTS, PERIODS, SUGGESTIONS };
