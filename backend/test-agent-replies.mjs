import assert from 'node:assert';
import { createRequire } from 'node:module';

// =============================================================================
//  UNIT SUITE: the replies Magida writes without an AI model
//
//  Quick answers (sales today, what to reorder, who owes money…), basic mode
//  (no AI key connected) and the playbooks all answer without a model, so
//  their wording is what the user reads. These checks hold them to the same
//  standard as the model's answers: the answer first, plain words, Markdown
//  the chat renders, correct singular and plural, numbers formatted for the
//  language, shop data never read as formatting, and no internal jargon.
// =============================================================================

const require = createRequire(import.meta.url);
process.env.DATABASE_URL ||= 'postgresql://unused:unused@127.0.0.1:1/unused';
const R = require('./lib/agentReplies.js');
const { playbookSummaries: P } = require('./lib/agentBusinessBrain.js');

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  \u2713 ${name}`);
  } catch (err) {
    failed++;
    console.log(`  \u2717 ${name}\n      ${String(err?.message || err).split('\n').join('\n      ')}`);
  }
}

// Words that belong to the code, not to a shop owner.
const JARGON = /\bSKUs?\b|\(\d+d\)|fallback|\bpool\b|\btiers?\b|\bundefined\b|\bNaN\b|\bnull\b|\[object|RFQ|receivables|headroom|deterministic|executive pack|_[a-z]+_[a-z]/i;
const EN = { isFr: false };
const FR = { isFr: true };
// fr-FR groups thousands with a narrow no-break space; \s matches it.
const frNum = (s) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s'), 'u');

const overview = (o = {}) => ({
  period: 'Today',
  currency: 'XAF',
  revenue: 12500,
  sales_count: 3,
  gross_profit: 4100,
  expenses: 1000,
  net_profit: 3100,
  inventory: { low_stock_count: '2', out_of_stock_count: '1' },
  ...o,
});

console.log('====================================================');
console.log(' RUNNING MAGIDA BUILT-IN REPLIES SUITE');
console.log('====================================================\n');

test('sales today: the answer first, the key figure in bold, then the details', () => {
  const r = R.overviewReply(overview(), EN);
  assert.ok(r.startsWith("Today you've made **12,500 XAF** from 3 sales."), r);
  assert.ok(r.includes('- Net profit: **3,100 XAF**'), r);
  assert.ok(/2 products are running low \(1 already out of stock\)/.test(r), r);
});

test('…in French, with French number formatting', () => {
  const r = R.overviewReply(overview(), FR);
  assert.ok(frNum("Aujourd'hui, vous avez vendu pour **12 500 XAF** (3 ventes).").test(r), r);
  assert.ok(r.includes('Bénéfice net'), r);
  assert.ok(/2 produits sont bientôt en rupture \(dont 1 déjà épuisé\)/.test(r), r);
});

test('…other periods read naturally', () => {
  assert.ok(R.overviewReply(overview({ period: 'Yesterday' }), EN).startsWith('Yesterday you made **12,500 XAF**'));
  assert.ok(R.overviewReply(overview({ period: 'Last 7 days' }), EN).startsWith('In the last 7 days you made'));
  assert.ok(R.overviewReply(overview({ period: 'Last 30 days' }), FR).startsWith('Sur les 30 derniers jours, vous avez vendu'));
});

test('…one sale and no sales are worded correctly', () => {
  assert.ok(R.overviewReply(overview({ sales_count: 1 }), EN).includes('from 1 sale.'));
  assert.ok(R.overviewReply(overview({ sales_count: 1 }), FR).includes('(1 vente)'));
  const none = R.overviewReply(overview({ sales_count: 0, revenue: 0, expenses: 0, inventory: {} }), EN);
  assert.strictEqual(none, 'No sales yet today.');
  assert.strictEqual(R.overviewReply(overview({ sales_count: 0, revenue: 0, inventory: {} }), EN), 'No sales yet today.\nExpenses recorded: **1,000 XAF**.');
  assert.strictEqual(R.overviewReply(overview({ sales_count: 0, period: 'Yesterday', inventory: {}, expenses: 0 }), FR), 'Aucune vente hier.');
});

test('what to reorder: a list with what is left and how much to order', () => {
  const items = Array.from({ length: 10 }, (_, i) => ({ name: `Riz ${i + 1}`, stock: i === 0 ? 0 : 2, suggested_quantity: 18, unit: 'bags' }));
  const r = R.reorderReply(items, EN);
  assert.ok(r.startsWith('**10 products** need restocking:'), r);
  assert.ok(r.includes('- **Riz 1**: out of stock, order 18'), r);
  assert.ok(r.includes('- **Riz 2**: 2 bags left, order 18'), r);
  assert.ok(r.endsWith('…and 2 more.'), r);
  assert.ok(R.reorderReply([{ name: 'Huile', stock: 1, suggested_quantity: 5 }], FR).includes('- **Huile** : il en reste 1, commandez-en 5'));
  assert.ok(/^Nothing needs restocking/.test(R.reorderReply([], EN)));
});

test('shop data is shown as text, never read as formatting or links', () => {
  const r = R.reorderReply([{ name: 'Riz *promo* [clic](javascript:alert(1)) | `x`', stock: 1, suggested_quantity: 2 }], EN);
  assert.ok(r.includes('Riz \\*promo\\* \\[clic\\](javascript:alert(1)) \\| \\`x\\`'), r);
  assert.ok(!/\[clic\]\(/.test(r.replace(/\\\[clic\\\]/g, '')), r);
});

test('who owes money: total first, then who to contact, with their names', () => {
  const r = R.debtReply(
    {
      account_count: 2,
      total_receivables_exposure: 75000,
      high_risk_count: 1,
      whatsapp_ready_count: 2,
      prioritized_dues: [
        { party_name: 'Paul Debtor', balance_due: 50000, risk_tier: 'High', overdue_days: 12 },
        { party_name: 'Awa', balance_due: 25000, risk_tier: 'Low', overdue_days: 1 },
      ],
    },
    'XAF',
    EN
  );
  assert.ok(r.startsWith('2 customers owe you **75,000 XAF** in total (1 high-risk).'), r);
  assert.ok(r.includes('1. **Paul Debtor**: 50,000 XAF (high risk, 12 days overdue)'), r);
  assert.ok(r.includes('2. **Awa**: 25,000 XAF (low risk, 1 day overdue)'), r);
  assert.ok(r.includes('2 WhatsApp reminders'), r);
  assert.strictEqual(R.debtReply({ account_count: 0 }, 'XAF', EN), 'No customer owes you money right now.');
});

test('price suggestions only mention the approval button when one is waiting', () => {
  const base = { candidates_count: 3, target_margin_pct: 25, max_increase_pct: 15, projected_monthly_profit_lift: 42000 };
  assert.ok(R.pricingReply(base, 'XAF', { ...EN, staged: true }).includes('**Approve & Run**'));
  assert.ok(!R.pricingReply(base, 'XAF', { ...EN, staged: false }).includes('Approve'));
  assert.ok(R.pricingReply(base, 'XAF', { ...FR, staged: true }).includes('**Approuver et exécuter**'));
});

test('profit leaks: only the problems that exist are listed', () => {
  const r = R.profitLeaksReply(
    { total_identified_leak: 30000, money_losers_count: 1, below_floor_loss: 0, shrinkage_loss: 5000, supplier_cost_hikes: [], recommendations: ['Raise the price of Sugar 1kg.'] },
    'XAF',
    { ...EN, staged: true }
  );
  assert.ok(r.startsWith('In the last 30 days I found about **30,000 XAF** in lost profit:'), r);
  assert.ok(r.includes('- 1 product sells for less than it costs'), r);
  assert.ok(!r.includes('minimum price'), r);
  assert.ok(r.includes('1. Raise the price of Sugar 1kg.'), r);
  assert.ok(/^Good news/.test(R.profitLeaksReply({ total_identified_leak: 0, money_losers_count: 0, supplier_cost_hikes: [] }, 'XAF', EN)));
});

test('restock plan: says what fits the budget and what can wait', () => {
  const r = R.replenishmentReply(
    { total_skus_needed: 5, allocated_count: 3, deferred_count: 2, allocated_cost: 95000, by_supplier: [{ supplier_name: 'Sodecoton', line_count: 3, total_cost: 95000 }] },
    'XAF',
    EN
  );
  assert.ok(r.includes('**5 products** should be ordered in the next 2 weeks. 3 of them fit your budget, for a total of **95,000 XAF**; the other 2 can wait'), r);
  assert.ok(r.includes('- **Sodecoton**: 3 products, 95,000 XAF'), r);
});

test('AI status lists only connected providers, in plain words', () => {
  const r = R.aiStatusReply({ openai: { healthyKeys: 1, totalKeys: 1 }, gemini: { healthyKeys: 1, totalKeys: 2 }, groq: { healthyKeys: 0, totalKeys: 0 }, mistral: { totalKeys: 1 } }, EN);
  assert.ok(r.includes('- **OpenAI**: 1 of 1 key working'), r);
  assert.ok(r.includes('- **Gemini**: 1 of 2 keys working'), r);
  assert.ok(r.includes('- **Mistral**: 1 key'), r);
  assert.ok(!r.includes('Groq'), r);
  assert.ok(/basic mode/.test(R.aiStatusReply({}, EN)) && /\*\*AI settings\*\*/.test(R.aiStatusReply({}, EN)));
});

test('exchange rates: francs CFA without decimals', () => {
  assert.strictEqual(R.fxReply({ amount: 100, base: 'USD', target: 'XAF', converted: 61234.56, rate: 612.3456 }, EN), '**100 USD = 61,235 XAF** at the current rate (1 USD = 612.3456 XAF).');
  assert.ok(frNum('**100 USD = 61 235 XAF** au taux actuel').test(R.fxReply({ amount: 100, base: 'USD', target: 'XAF', converted: 61234.56, rate: 612.3456 }, FR)));
});

test('memories: the note itself, and its name only when it adds something', () => {
  const r = R.memoriesReply(
    [
      { memory_key: 'note_ab12', memory_value: 'Close at 8pm on Sundays' },
      { memory_key: 'preferred_supplier', memory_value: 'Sodecoton' },
    ],
    { ...EN, isAutoKey: (m) => m.memory_key.startsWith('note_') }
  );
  assert.ok(r.includes('1. Close at 8pm on Sundays'), r);
  assert.ok(r.includes('2. **preferred supplier**: Sodecoton'), r);
  assert.ok(R.memorySavedReply('Close at 8pm', EN).startsWith('Got it, I’ll remember that'));
});

test('basic mode greets, thanks and explains itself like a person', () => {
  assert.ok(R.basicModeOpening('Hello', { ...EN, storeName: 'Chez Awa' }).startsWith('Hello! Here’s how Chez Awa is doing'));
  assert.ok(R.basicModeOpening('bonsoir', { ...FR, storeName: 'Chez Awa' }).startsWith('Bonjour !'));
  assert.ok(/basic mode/.test(R.basicModeOpening('Write me a poem', { ...EN, storeName: 'X' })));
  assert.ok(R.isThanks('Thanks!') && R.isThanks('merci beaucoup') && !R.isThanks('thanksgiving sales'));
  assert.ok(/AI settings/.test(R.basicModeNote(EN)) && /Réglages IA/.test(R.basicModeNote(FR)));
});

test('playbook briefing: headline list, then the most important things first', () => {
  const r = P.briefingSummary({
    mode: 'daily_prep',
    storeName: 'Chez Awa',
    proactive: { alert_count: 3, critical_count: 1, alerts: [{ severity: 'critical', title: 'Rice almost out', recommended_action: 'Order 20 bags today.' }] },
    plan: { allocated_count: 4, allocated_cost: 80000 },
    debt: { total_receivables_exposure: 75000, whatsapp_ready_count: 2 },
    pricing: { candidates_count: 2 },
    cur: 'XAF',
    isFr: false,
  });
  assert.ok(r.startsWith('Here’s what to get ready for tomorrow at Chez Awa:'), r);
  assert.ok(r.includes('- **3 alerts** to look at (1 urgent)'), r);
  assert.ok(r.includes('1. **Rice almost out** (urgent): Order 20 bags today.'), r);
  const quiet = P.briefingSummary({ mode: 'daily_prep', storeName: 'X', proactive: { alert_count: 0, alerts: [] }, plan: {}, debt: {}, pricing: {}, cur: 'XAF', isFr: false });
  assert.ok(quiet.includes('- No urgent alerts') && quiet.includes('- No customer owes you money'), quiet);
});

test('the other playbooks', () => {
  const pr = P.profitRecoverySummary({ leaks: { total_identified_leak: 20000, money_losers_count: 2, shrinkage_loss: 0 }, pricing: { candidates_count: 2, projected_monthly_profit_lift: 9000 }, staged: true, cur: 'XAF', isFr: false });
  assert.ok(pr.startsWith('I found about **20,000 XAF** in lost profit in the last 30 days: 2 products sell at a loss.'), pr);
  assert.ok(pr.includes('**Approve & Run**'), pr);
  const st = P.stockTakeoverSummary({ plan: { total_skus_needed: 3, allocated_count: 3, allocated_cost: 45000, by_supplier: [{}, {}] }, deadStock: 1, hasDocument: true, cur: 'XAF', isFr: false });
  assert.ok(st.startsWith('**3 products need restocking.** 3 fit your budget, for **45,000 XAF**, from 2 suppliers.'), st);
  const vip = P.vipSummary({ customers: 4, atRisk: [{ product_name: 'Riz 25kg' }, { product_name: 'Riz 25kg' }], isFr: false });
  assert.ok(vip.includes('**1 product they often buy is low or out of stock**') && vip.includes('- Riz 25kg'), vip);
});

test('no reply, in either language, uses internal jargon or shows a missing value', () => {
  const samples = [];
  for (const L of [EN, FR]) {
    samples.push(
      R.overviewReply(overview(), L),
      R.overviewReply(overview({ sales_count: 0, inventory: undefined }), L),
      R.reorderReply([{ name: 'Sel', stock: 3, suggested_quantity: 4 }], L),
      R.reorderReply([], L),
      R.profitLeaksReply({ total_identified_leak: 1000, money_losers_count: 2, below_floor_loss: 300, shrinkage_loss: 200, supplier_cost_hikes: [1], recommendations: [] }, 'XAF', { ...L, staged: true }),
      R.replenishmentReply({ total_skus_needed: 2, allocated_count: 0, by_supplier: [] }, 'XAF', L),
      R.replenishmentReply({ total_skus_needed: 0 }, 'XAF', L),
      R.debtReply({ account_count: 1, total_receivables_exposure: 5000, prioritized_dues: [{ party_name: 'Jo', balance_due: 5000, risk_tier: 'Medium' }] }, 'XAF', L),
      R.pricingReply({ candidates_count: 0, target_margin_pct: 25 }, 'XAF', L),
      R.anomaliesReply({ currency: 'XAF', below_floor_count: 1, below_floor_revenue_lost: 500, over_limit_discounts_count: 2, shrinkage_events: 1, shrinkage_value: 900, negative_margin_products: [1, 2], missing_cost_products_count: 1 }, L),
      R.anomaliesReply({ currency: 'XAF', negative_margin_products: [] }, L),
      R.basketReply({ window_days: 60, pairs: [{ item_a: 'Pain', item_b: 'Beurre', pair_count: 7 }] }, L),
      R.basketReply({ pairs: [] }, L),
      R.peakTimesReply({ peak_day: 'Sat', peak_hour: '18:00', window_days: 30 }, L),
      R.peakTimesReply({}, L),
      R.abcReply({ currency: 'XAF', summary: { A: { count: 4 }, B: { count: 6 }, C: { count: 9, stock_value: 120000 } } }, L),
      R.healthReply({ health_score_pct: 78, passed: 7, total: 9, checks: [{ item: 'Admin PIN set', ok: false }] }, L),
      R.storesReply({ branch_count: 2, branches: [{ name: 'A', revenue: 1, net_profit: 1, currency: 'XAF', low_stock_count: 2 }] }, L),
      R.executivePackReply(L),
      R.documentReply('dues_statement', 'csv', L),
      R.documentReply('z_report', 'html', L),
      R.rfqReply(L),
      R.aiStatusReply({ gemini: { healthyKeys: 2, totalKeys: 2 } }, L),
      R.fileReceivedReply('stock.csv', 40, L),
      R.photoReadReply('receipt', L),
      R.navigateReply('Products', L),
      R.researchReply('rice prices', 'Rice is up 4% this month.', 3, { ...L, deep: true }),
      R.researchReply('rice prices', '', 0, L),
      R.thanksReply(L),
      P.stockTakeoverSummary({ plan: { total_skus_needed: 0 }, deadStock: 2, hasDocument: false, cur: 'XAF', isFr: L.isFr }),
      P.vipSummary({ customers: 0, atRisk: [], isFr: L.isFr })
    );
  }
  for (const s of samples) {
    assert.ok(typeof s === 'string' && s.trim().length > 0, `empty reply: ${JSON.stringify(s)}`);
    assert.ok(!JARGON.test(s), `jargon or missing value in: ${s}`);
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
