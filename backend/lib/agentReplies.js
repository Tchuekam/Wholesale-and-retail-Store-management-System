'use strict';

/**
 * The replies Magida writes itself, without an AI model: the quick answers to
 * common questions (sales today, what to reorder, who owes money…) and basic
 * mode, used when no AI key is connected.
 *
 * They read like the assistant's other answers: the answer first, plain words,
 * the key figure in bold, lists in Markdown (the chat renders it), and no
 * internal terms (SKU, tiers, pools, tool names). English or French.
 */

function num(n, isFr, maxFrac = 0) {
  const v = Number(n);
  return new Intl.NumberFormat(isFr ? 'fr-FR' : 'en-US', { maximumFractionDigits: maxFrac }).format(Number.isFinite(v) ? v : 0);
}

function money(n, cur, isFr) {
  return `${num(Math.round(Number(n) || 0), isFr)} ${cur || 'XAF'}`;
}

/** "1 sale" / "3 sales"; in French 0 and 1 take the singular. */
function count(n, one, many, isFr) {
  const v = Number(n) || 0;
  const singular = isFr ? Math.abs(v) < 2 : v === 1;
  return `${num(v, isFr)} ${singular ? one : many}`;
}

/** Shop data (product, customer, supplier names) shown as text, never as formatting. */
function md(text) {
  return String(text ?? '').replace(/([\\*`[\]|~])/g, '\\$1');
}

const PERIODS = {
  Today: ['Today', 'today', "Aujourd'hui", "aujourd'hui"],
  Yesterday: ['Yesterday', 'yesterday', 'Hier', 'hier'],
  'Last 7 days': ['In the last 7 days', 'in the last 7 days', 'Sur les 7 derniers jours', 'sur les 7 derniers jours'],
  'Last 30 days': ['In the last 30 days', 'in the last 30 days', 'Sur les 30 derniers jours', 'sur les 30 derniers jours'],
  'Last 90 days': ['In the last 90 days', 'in the last 90 days', 'Sur les 90 derniers jours', 'sur les 90 derniers jours'],
  'Last 365 days': ['In the last 12 months', 'in the last 12 months', 'Sur les 12 derniers mois', 'sur les 12 derniers mois'],
};

function periodWords(label, isFr) {
  const p = PERIODS[label] || ['In this period', 'in this period', 'Sur cette période', 'sur cette période'];
  return isFr ? { start: p[2], inline: p[3] } : { start: p[0], inline: p[1] };
}

const DAYS = {
  Sun: ['Sunday', 'dimanche'],
  Mon: ['Monday', 'lundi'],
  Tue: ['Tuesday', 'mardi'],
  Wed: ['Wednesday', 'mercredi'],
  Thu: ['Thursday', 'jeudi'],
  Fri: ['Friday', 'vendredi'],
  Sat: ['Saturday', 'samedi'],
};

const APPROVE = (isFr) => (isFr ? '**Approuver et exécuter**' : '**Approve & Run**');
const AI_SETTINGS = (isFr) => (isFr ? '**Réglages IA**' : '**AI settings**');

// ---------------------------------------------------------------------------
// Sales and the shop at a glance
// ---------------------------------------------------------------------------

function overviewReply(ov, { isFr }) {
  const cur = ov.currency;
  const pw = periodWords(ov.period, isFr);
  const isToday = ov.period === 'Today';
  const sales = Number(ov.sales_count) || 0;
  const low = Number(ov.inventory?.low_stock_count) || 0;
  const out = Number(ov.inventory?.out_of_stock_count) || 0;
  const lines = [];

  if (sales === 0) {
    lines.push(
      isFr
        ? isToday
          ? "Pas encore de vente aujourd'hui."
          : `Aucune vente ${pw.inline}.`
        : isToday
          ? 'No sales yet today.'
          : `No sales ${pw.inline}.`
    );
    if (Number(ov.expenses) > 0) {
      lines.push(isFr ? `Dépenses enregistrées : **${money(ov.expenses, cur, isFr)}**.` : `Expenses recorded: **${money(ov.expenses, cur, isFr)}**.`);
    }
  } else {
    lines.push(
      isFr
        ? `${pw.start}, vous avez vendu pour **${money(ov.revenue, cur, isFr)}** (${count(sales, 'vente', 'ventes', isFr)}).`
        : `${pw.start} you${isToday ? "'ve" : ''} made **${money(ov.revenue, cur, isFr)}** from ${count(sales, 'sale', 'sales', isFr)}.`
    );
    lines.push('');
    lines.push(isFr ? `- Bénéfice brut : ${money(ov.gross_profit, cur, isFr)}` : `- Gross profit: ${money(ov.gross_profit, cur, isFr)}`);
    lines.push(isFr ? `- Dépenses : ${money(ov.expenses, cur, isFr)}` : `- Expenses: ${money(ov.expenses, cur, isFr)}`);
    lines.push(isFr ? `- Bénéfice net : **${money(ov.net_profit, cur, isFr)}**` : `- Net profit: **${money(ov.net_profit, cur, isFr)}**`);
  }

  if (low > 0) {
    lines.push('');
    lines.push(
      isFr
        ? `${count(low, 'produit est', 'produits sont', isFr)} bientôt en rupture${out > 0 ? ` (dont ${num(out, isFr)} déjà épuisé${out > 1 ? 's' : ''})` : ''}. Demandez-moi « que dois-je recommander ? » pour les voir.`
        : `${count(low, 'product is', 'products are', isFr)} running low${out > 0 ? ` (${num(out, isFr)} already out of stock)` : ''}. Ask me “what should I reorder?” to see them.`
    );
  }
  return lines.join('\n');
}

function reorderReply(items, { isFr, total = null } = {}) {
  const list = Array.isArray(items) ? items : [];
  const n = total ?? list.length;
  if (list.length === 0) {
    return isFr
      ? 'Rien à réapprovisionner pour le moment : tous les produits sont au-dessus de leur seuil de stock bas.'
      : 'Nothing needs restocking right now: every product is above its low-stock level.';
  }
  const shown = list.slice(0, 8);
  const lines = shown.map((it) => {
    const stock = Number(it.stock ?? it.stock_quantity ?? 0);
    const unit = it.unit ? ` ${md(it.unit)}` : '';
    const suggested = Number(it.suggested_quantity) || 0;
    if (isFr) {
      const left = stock <= 0 ? 'épuisé' : `il en reste ${num(stock, isFr)}${unit}`;
      return `- **${md(it.name)}** : ${left}${suggested > 0 ? `, commandez-en ${num(suggested, isFr)}` : ''}`;
    }
    const left = stock <= 0 ? 'out of stock' : `${num(stock, isFr)}${unit} left`;
    return `- **${md(it.name)}**: ${left}${suggested > 0 ? `, order ${num(suggested, isFr)}` : ''}`;
  });
  const more = n > shown.length ? `\n\n${isFr ? `… et ${num(n - shown.length, isFr)} de plus.` : `…and ${num(n - shown.length, isFr)} more.`}` : '';
  const head = isFr
    ? `**${count(n, 'produit', 'produits', isFr)}** à réapprovisionner :`
    : `**${count(n, 'product', 'products', isFr)}** ${n === 1 ? 'needs' : 'need'} restocking:`;
  return `${head}\n\n${lines.join('\n')}${more}`;
}

// ---------------------------------------------------------------------------
// Business advice the hub works out itself
// ---------------------------------------------------------------------------

function profitLeaksReply(r, cur, { isFr, staged = false }) {
  const total = Number(r.total_identified_leak) || 0;
  const losers = Number(r.money_losers_count) || 0;
  const below = Number(r.below_floor_loss) || 0;
  const shrink = Number(r.shrinkage_loss) || 0;
  const hikes = Array.isArray(r.supplier_cost_hikes) ? r.supplier_cost_hikes.length : 0;
  const recs = Array.isArray(r.recommendations) ? r.recommendations.filter(Boolean) : [];
  if (total <= 0 && losers === 0 && hikes === 0) {
    return isFr
      ? 'Bonne nouvelle : je n’ai trouvé aucune fuite de profit sur les 30 derniers jours.'
      : 'Good news: I found no profit leaks in the last 30 days.';
  }
  const bullets = [];
  if (losers > 0) {
    bullets.push(
      isFr
        ? `- ${count(losers, 'produit vendu', 'produits vendus', isFr)} moins cher qu’il ne coûte`
        : `- ${losers === 1 ? '1 product sells for less than it costs' : `${num(losers, isFr)} products sell for less than they cost`}`
    );
  }
  if (below > 0) bullets.push(isFr ? `- ${money(below, cur, isFr)} perdus sur des ventes sous le prix minimum` : `- ${money(below, cur, isFr)} lost on sales below the minimum price`);
  if (shrink > 0) bullets.push(isFr ? `- ${money(shrink, cur, isFr)} de marchandise abîmée ou perdue` : `- ${money(shrink, cur, isFr)} in damaged or lost stock`);
  if (hikes > 0) {
    bullets.push(
      isFr
        ? `- ${count(hikes, 'hausse de prix chez un fournisseur', 'hausses de prix chez vos fournisseurs', isFr)}`
        : `- ${count(hikes, 'supplier price increase', 'supplier price increases', isFr)}`
    );
  }
  const parts = [
    total > 0
      ? isFr
        ? `Sur les 30 derniers jours, j’ai repéré environ **${money(total, cur, isFr)}** de profit perdu :`
        : `In the last 30 days I found about **${money(total, cur, isFr)}** in lost profit:`
      : isFr
        ? 'Voici ce qui pèse sur vos marges ces 30 derniers jours :'
        : 'Here’s what is eating into your margins in the last 30 days:',
    '',
    bullets.join('\n'),
  ];
  if (recs.length > 0) {
    parts.push('', isFr ? '**Ce que je vous conseille :**' : '**What I’d do:**', '', recs.map((x, i) => `${i + 1}. ${x}`).join('\n'));
  }
  if (staged) {
    parts.push(
      '',
      isFr
        ? `J’ai préparé la correction des prix des produits vendus à perte. Vérifiez-la ci-dessous, puis appuyez sur ${APPROVE(isFr)}.`
        : `I’ve prepared price fixes for the products sold at a loss. Check them below, then press ${APPROVE(isFr)} to apply them.`
    );
  }
  return parts.join('\n');
}

function replenishmentReply(r, cur, { isFr }) {
  const need = Number(r.total_skus_needed) || 0;
  if (need === 0) {
    return isFr
      ? 'Rien à commander pour les 2 prochaines semaines, d’après vos ventes récentes.'
      : 'Nothing needs ordering for the next 2 weeks, based on your recent sales.';
  }
  const fit = Number(r.allocated_count) || 0;
  const deferred = Number(r.deferred_count) || Math.max(0, need - fit);
  const cost = money(r.allocated_cost, cur, isFr);
  let budget;
  if (isFr) {
    budget =
      fit === 0
        ? 'Votre budget actuel ne permet pas encore de les commander.'
        : fit >= need
          ? `${need === 1 ? 'Il rentre' : 'Tous rentrent'} dans votre budget, pour un total de **${cost}**.`
          : `${num(fit, isFr)} ${fit === 1 ? 'rentre' : 'rentrent'} dans votre budget, pour un total de **${cost}** ; ${count(deferred, 'autre peut', 'autres peuvent', isFr)} attendre d’avoir plus de trésorerie.`;
  } else {
    budget =
      fit === 0
        ? 'Your current budget doesn’t cover any of them yet.'
        : fit >= need
          ? `${need === 1 ? 'It fits' : 'All of them fit'} your budget, for a total of **${cost}**.`
          : `${num(fit, isFr)} of them fit your budget, for a total of **${cost}**; the other ${num(deferred, isFr)} can wait until there’s more cash.`;
  }
  const head = isFr
    ? `D’après vos ventes récentes, **${count(need, 'produit', 'produits', isFr)}** ${need === 1 ? 'devrait être commandé' : 'devraient être commandés'} dans les 2 prochaines semaines. ${budget}`
    : `Based on your recent sales, **${count(need, 'product', 'products', isFr)}** should be ordered in the next 2 weeks. ${budget}`;
  const groups = (Array.isArray(r.by_supplier) ? r.by_supplier : [])
    .slice(0, 4)
    .map((g) => {
      const name = md(g.supplier_name || (isFr ? 'Sans fournisseur' : 'No supplier'));
      return isFr
        ? `- **${name}** : ${count(g.line_count, 'produit', 'produits', isFr)}, ${money(g.total_cost, cur, isFr)}`
        : `- **${name}**: ${count(g.line_count, 'product', 'products', isFr)}, ${money(g.total_cost, cur, isFr)}`;
    });
  if (groups.length === 0) return head;
  return `${head}\n\n${isFr ? 'Par fournisseur :' : 'By supplier:'}\n\n${groups.join('\n')}`;
}

const RISK = {
  High: ['high risk', 'risque élevé'],
  Medium: ['medium risk', 'risque moyen'],
  Low: ['low risk', 'risque faible'],
};

function debtReply(r, cur, { isFr }) {
  const accounts = Number(r.account_count) || 0;
  if (accounts === 0) return isFr ? 'Aucun client ne vous doit d’argent en ce moment.' : 'No customer owes you money right now.';
  const high = Number(r.high_risk_count) || 0;
  const head = isFr
    ? `${count(accounts, 'client vous doit', 'clients vous doivent', isFr)} au total **${money(r.total_receivables_exposure, cur, isFr)}**${high > 0 ? `, dont ${num(high, isFr)} à risque élevé` : ''}. Voici qui relancer en premier :`
    : `${count(accounts, 'customer owes', 'customers owe', isFr)} you **${money(r.total_receivables_exposure, cur, isFr)}** in total${high > 0 ? ` (${num(high, isFr)} high-risk)` : ''}. Here’s who to contact first:`;
  const top = (Array.isArray(r.prioritized_dues) ? r.prioritized_dues : []).slice(0, 5).map((d, i) => {
    const risk = RISK[d.risk_tier]?.[isFr ? 1 : 0] || String(d.risk_tier || '').toLowerCase();
    const days = Number(d.overdue_days) || 0;
    const late = days > 0 ? (isFr ? `, en retard de ${count(days, 'jour', 'jours', isFr)}` : `, ${count(days, 'day', 'days', isFr)} overdue`) : '';
    return `${i + 1}. **${md(d.party_name)}**${isFr ? ' :' : ':'} ${money(d.balance_due, cur, isFr)} (${risk}${late})`;
  });
  const ready = Number(r.whatsapp_ready_count) || 0;
  const wa =
    ready > 0
      ? isFr
        ? `\n\nJ’ai préparé ${count(ready, 'rappel WhatsApp', 'rappels WhatsApp', isFr)} : touchez un nom ci-dessous pour l’envoyer.`
        : `\n\nI’ve written ${count(ready, 'WhatsApp reminder', 'WhatsApp reminders', isFr)} for you: tap a name below to send it.`
      : '';
  return `${head}\n\n${top.join('\n')}${wa}`;
}

function pricingReply(r, cur, { isFr, staged = false }) {
  const n = Number(r.candidates_count) || 0;
  if (n === 0) {
    return isFr
      ? `Tous vos produits qui ont un prix d’achat atteignent déjà une marge de ${num(r.target_margin_pct, isFr)} % : aucun changement de prix n’est nécessaire.`
      : `All your products with a cost price already make at least a ${num(r.target_margin_pct, isFr)}% margin, so no price changes are needed.`;
  }
  const lift = money(r.projected_monthly_profit_lift, cur, isFr);
  const next = staged
    ? isFr
      ? `C’est une estimation : aucun prix n’a encore changé. Vérifiez les nouveaux prix ci-dessous, puis appuyez sur ${APPROVE(isFr)} pour les appliquer.`
      : `This is an estimate: no prices have changed yet. Check the new prices below, then press ${APPROVE(isFr)} to apply them.`
    : isFr
      ? 'C’est une estimation : aucun prix n’a changé.'
      : 'This is an estimate: no prices have changed.';
  return isFr
    ? `Je propose un nouveau prix pour **${count(n, 'produit', 'produits', isFr)}**, pour atteindre une marge de ${num(r.target_margin_pct, isFr)} % (hausse de ${num(r.max_increase_pct, isFr)} % au plus, sauf pour les produits vendus à perte). Cela pourrait rapporter environ **${lift}** de bénéfice en plus chaque mois.\n\n${next}`
    : `I suggest new prices for **${count(n, 'product', 'products', isFr)}** to reach a ${num(r.target_margin_pct, isFr)}% margin (rising ${num(r.max_increase_pct, isFr)}% at most, except products sold at a loss). That could add about **${lift}** in profit each month.\n\n${next}`;
}

function anomaliesReply(a, { isFr }) {
  const cur = a.currency;
  const items = [];
  const belowCount = Number(a.below_floor_count) || 0;
  const discounts = Number(a.over_limit_discounts_count) || 0;
  const shrinkEvents = Number(a.shrinkage_events) || 0;
  const negative = Array.isArray(a.negative_margin_products) ? a.negative_margin_products.length : 0;
  const missing = Number(a.missing_cost_products_count) || 0;
  if (belowCount > 0) {
    items.push(
      isFr
        ? `- ${count(belowCount, 'vente', 'ventes', isFr)} sous le prix minimum (${money(a.below_floor_revenue_lost, cur, isFr)} perdus)`
        : `- ${count(belowCount, 'sale', 'sales', isFr)} below the minimum price (${money(a.below_floor_revenue_lost, cur, isFr)} lost)`
    );
  }
  if (discounts > 0) {
    items.push(isFr ? `- ${count(discounts, 'remise', 'remises', isFr)} au-delà de la limite autorisée` : `- ${count(discounts, 'discount', 'discounts', isFr)} above the allowed limit`);
  }
  if (shrinkEvents > 0) {
    items.push(
      isFr
        ? `- ${count(shrinkEvents, 'perte ou casse enregistrée', 'pertes ou casses enregistrées', isFr)}, pour ${money(a.shrinkage_value, cur, isFr)}`
        : `- ${count(shrinkEvents, 'loss or breakage', 'losses or breakages', isFr)} recorded, worth ${money(a.shrinkage_value, cur, isFr)}`
    );
  }
  if (negative > 0) {
    items.push(
      isFr
        ? `- ${count(negative, 'produit vendu', 'produits vendus', isFr)} à perte`
        : `- ${negative === 1 ? '1 product sells for less than it costs' : `${num(negative, isFr)} products sell for less than they cost`}`
    );
  }
  if (missing > 0) {
    items.push(
      isFr
        ? `- ${count(missing, 'produit n’a', 'produits n’ont', isFr)} pas de prix d’achat : impossible de calculer ${missing === 1 ? 'son' : 'leur'} bénéfice`
        : `- ${count(missing, 'product has', 'products have', isFr)} no cost price, so ${missing === 1 ? 'its' : 'their'} profit can’t be measured`
    );
  }
  if (items.length === 0) {
    return isFr
      ? 'Rien d’anormal sur les 30 derniers jours : aucune vente sous le prix minimum, aucune remise excessive et aucune perte enregistrée.'
      : 'Nothing unusual in the last 30 days: no sales below the minimum price, no excessive discounts and no recorded losses.';
  }
  return `${isFr ? 'Voici ce qui mérite votre attention sur les 30 derniers jours :' : 'Here’s what needs your attention from the last 30 days:'}\n\n${items.join('\n')}`;
}

function basketReply(bp, { isFr }) {
  const pairs = Array.isArray(bp.pairs) ? bp.pairs : [];
  if (pairs.length === 0) {
    return isFr
      ? 'Il n’y a pas encore assez de ventes de plusieurs articles pour voir quels produits s’achètent ensemble.'
      : 'There aren’t enough sales with several items yet to see which products are bought together.';
  }
  const days = Number(bp.window_days) || 60;
  const top = pairs
    .slice(0, 5)
    .map((p) => `- **${md(p.item_a)}** + **${md(p.item_b)}**${isFr ? ' :' : ':'} ${count(p.pair_count, isFr ? 'fois' : 'time', isFr ? 'fois' : 'times', isFr)}`);
  return isFr
    ? `Ces produits sont souvent achetés ensemble (${num(days, isFr)} derniers jours). Ils feraient de bons lots promotionnels, ou de bons voisins en rayon :\n\n${top.join('\n')}`
    : `These products are often bought together (last ${num(days, isFr)} days). They make good combo deals, or good neighbours on the shelf:\n\n${top.join('\n')}`;
}

function peakTimesReply(hm, { isFr }) {
  if (!hm.peak_day) {
    return isFr
      ? 'Enregistrez encore quelques ventes et je vous montrerai vos jours et vos heures les plus chargés.'
      : 'Record a few more sales and I’ll show you your busiest days and hours.';
  }
  const day = DAYS[hm.peak_day]?.[isFr ? 1 : 0] || hm.peak_day;
  const days = Number(hm.window_days) || 30;
  return isFr
    ? `Votre jour le plus chargé est le **${day}**${hm.peak_hour ? `, avec un pic vers **${hm.peak_hour}**` : ''} (${num(days, isFr)} derniers jours). Prévoyez le personnel et remplissez les rayons avant ce moment.`
    : `Your busiest day is **${day}**${hm.peak_hour ? `, and the busiest time is around **${hm.peak_hour}**` : ''} (last ${num(days, isFr)} days). Plan your staff and restock the shelves ahead of it.`;
}

function abcReply(abc, { isFr }) {
  const A = Number(abc.summary?.A?.count) || 0;
  const B = Number(abc.summary?.B?.count) || 0;
  const C = Number(abc.summary?.C?.count) || 0;
  const value = money(abc.summary?.C?.stock_value, abc.currency, isFr);
  return isFr
    ? `Sur les 60 derniers jours, **${count(A, 'produit fait', 'produits font', isFr)} 80 % de vos ventes** : ne les laissez jamais manquer. ${count(B, 'autre se vend', 'autres se vendent', isFr)} régulièrement, et ${count(C, 'produit se vend', 'produits se vendent', isFr)} lentement en immobilisant **${value}** de stock.`
    : `In the last 60 days, **${count(A, 'product brings', 'products bring', isFr)} in 80% of your sales**: never let ${A === 1 ? 'it' : 'them'} run out. ${count(B, 'other product sells', 'other products sell', isFr)} steadily, and ${count(C, 'slow seller holds', 'slow sellers hold', isFr)} **${value}** of stock.`;
}

function healthReply(hc, { isFr }) {
  const pct = Number(hc.health_score_pct) || 0;
  const head = isFr
    ? `Votre boutique est prête à **${num(pct, isFr)} %** (${num(hc.passed, isFr)} contrôles réussis sur ${num(hc.total, isFr)}).`
    : `Your shop is **${num(pct, isFr)}% ready** (${num(hc.passed, isFr)} of ${num(hc.total, isFr)} checks passed).`;
  const todo = (Array.isArray(hc.checks) ? hc.checks : []).filter((c) => !c.ok).map((c) => `- ${md(c.item)}`);
  if (todo.length === 0) return `${head} ${isFr ? 'Tout est en ordre.' : 'Everything is in order.'}`;
  return `${head}\n\n${isFr ? 'Encore à faire :' : 'Still to do:'}\n\n${todo.join('\n')}`;
}

function storesReply(comp, { isFr }) {
  const branches = Array.isArray(comp.branches) ? comp.branches : [];
  if (branches.length === 0) return isFr ? 'Je ne trouve pas d’autre boutique liée à votre compte.' : 'I can’t find any other shop linked to your account.';
  const lines = branches.map((b) => {
    const low = Number(b.low_stock_count) || 0;
    return isFr
      ? `- **${md(b.name)}** : ${money(b.revenue, b.currency, isFr)} de ventes, ${money(b.net_profit, b.currency, isFr)} de bénéfice net${low > 0 ? `, ${count(low, 'produit', 'produits', isFr)} bientôt en rupture` : ''}`
      : `- **${md(b.name)}**: ${money(b.revenue, b.currency, isFr)} in sales, ${money(b.net_profit, b.currency, isFr)} net profit${low > 0 ? `, ${count(low, 'product', 'products', isFr)} running low` : ''}`;
  });
  const n = Number(comp.branch_count) || branches.length;
  return `${isFr ? `Voici vos ${count(n, 'boutique', 'boutiques', isFr)} sur les 30 derniers jours :` : `Here’s how your ${count(n, 'shop', 'shops', isFr)} did in the last 30 days:`}\n\n${lines.join('\n')}`;
}

// ---------------------------------------------------------------------------
// Small answers
// ---------------------------------------------------------------------------

function fxReply(fx, { isFr }) {
  const dec = ['XAF', 'XOF'].includes(String(fx.target).toUpperCase()) ? 0 : 2;
  const converted = `${num(fx.converted, isFr, dec)} ${fx.target}`;
  const rate = `1 ${fx.base} = ${num(fx.rate, isFr, 4)} ${fx.target}`;
  return isFr
    ? `**${num(fx.amount, isFr, 2)} ${fx.base} = ${converted}** au taux actuel (${rate}).`
    : `**${num(fx.amount, isFr, 2)} ${fx.base} = ${converted}** at the current rate (${rate}).`;
}

function memorySavedReply(value, { isFr }) {
  return isFr ? `C’est noté, je m’en souviendrai : « ${md(value)} »` : `Got it, I’ll remember that: “${md(value)}”`;
}

/** isAutoKey(memory) is true when the key was made from the note itself. */
function memoriesReply(list, { isFr, isAutoKey = () => false }) {
  const items = Array.isArray(list) ? list : [];
  if (items.length === 0) {
    return isFr
      ? 'Je n’ai encore rien mémorisé pour cette boutique. Dites « Retiens que … » et je m’en souviendrai.'
      : 'I haven’t saved anything for this shop yet. Say “Remember that …” and I’ll keep it in mind.';
  }
  const lines = items.slice(0, 15).map((m, i) => {
    const key = String(m.memory_key || '');
    const label = key && !isAutoKey(m) ? `**${md(key.replace(/_/g, ' '))}**${isFr ? ' :' : ':'} ` : '';
    return `${i + 1}. ${label}${md(m.memory_value)}`;
  });
  return `${isFr ? 'Voici ce que je retiens pour cette boutique :' : 'Here’s what I remember for this shop:'}\n\n${lines.join('\n')}`;
}

function executivePackReply({ isFr }) {
  return isFr
    ? 'Votre rapport mensuel est prêt : chiffres clés, courbe des ventes, meilleurs produits et contrôle des pertes. Téléchargez-le ci-dessous, ou imprimez-le en PDF.'
    : 'Your monthly business report is ready: key figures, a sales chart, your best sellers and a loss check. Download it below, or print it as a PDF.';
}

const DOCS = {
  sales_report: ['sales report', 'rapport des ventes'],
  inventory_valuation: ['stock valuation', 'valorisation du stock'],
  price_list: ['price list', 'liste de prix'],
  dues_statement: ['statement of money owed', 'relevé des dettes'],
  z_report: ['end-of-day (Z) report', 'rapport de fin de journée (Z)'],
  expense_report: ['expense report', 'rapport des dépenses'],
  purchase_order: ['purchase order', 'bon de commande'],
};

function documentReply(docType, format, { isFr }) {
  const name = DOCS[docType]?.[isFr ? 1 : 0] || String(docType).replace(/_/g, ' ');
  if (format === 'csv') {
    return isFr
      ? `Votre ${name} est prêt en tableur (CSV), à partir des données de la boutique. Téléchargez-le ci-dessous.`
      : `Your ${name} is ready as a spreadsheet (CSV), made from your shop’s data. Download it below.`;
  }
  return isFr
    ? `Votre ${name} est prêt, à partir des données de la boutique. Téléchargez-le ci-dessous, ou imprimez-le en PDF.`
    : `Your ${name} is ready, made from your shop’s data. Download it below, or print it as a PDF.`;
}

function rfqReply({ isFr }) {
  return isFr
    ? 'Votre demande de prix est prête, avec les produits à réapprovisionner. Envoyez-la à vos fournisseurs, ou imprimez-la ci-dessous.'
    : 'Your request for quotation is ready, listing the products you need to restock. Send it to your suppliers, or print it below.';
}

const PROVIDER_NAMES = [
  ['openai', 'OpenAI'],
  ['gemini', 'Gemini'],
  ['anthropic', 'Claude'],
  ['groq', 'Groq'],
  ['openrouter', 'OpenRouter'],
  ['cerebras', 'Cerebras'],
  ['mistral', 'Mistral'],
  ['github', 'GitHub Models'],
];

function aiStatusReply(st, { isFr }) {
  const rows = PROVIDER_NAMES.map(([id, name]) => [name, st?.[id]]).filter(([, s]) => s && Number(s.totalKeys) > 0);
  if (rows.length === 0) {
    return isFr
      ? `Aucune clé IA n’est connectée : je fonctionne en mode de base. Ajoutez-en une dans les ${AI_SETTINGS(isFr)} (Gemini a une offre gratuite) pour des réponses complètes.`
      : `No AI key is connected, so I’m working in basic mode. Add one in ${AI_SETTINGS(isFr)} (Gemini has a free tier) for full answers.`;
  }
  const lines = rows.map(([name, s]) => {
    const total = Number(s.totalKeys) || 0;
    if (typeof s.healthyKeys !== 'number') return `- **${name}**${isFr ? ' :' : ':'} ${count(total, isFr ? 'clé' : 'key', isFr ? 'clés' : 'keys', isFr)}`;
    const ok = s.healthyKeys;
    return isFr
      ? `- **${name}** : ${num(ok, isFr)} ${ok > 1 ? 'clés fonctionnent' : 'clé fonctionne'} sur ${num(total, isFr)}`
      : `- **${name}**: ${num(ok, isFr)} of ${count(total, 'key', 'keys', isFr)} working`;
  });
  return `${isFr ? 'Voici l’état de vos clés IA :' : 'Here’s the state of your AI keys:'}\n\n${lines.join('\n')}`;
}

// ---------------------------------------------------------------------------
// Basic mode (no AI key connected)
// ---------------------------------------------------------------------------

const GREETING = /^(?:hi|hello|hey|hiya|good (?:morning|afternoon|evening)|bonjour|bonsoir|salut|coucou|allo|hola|how far|wetin dey)\b/i;
const THANKS = /^(?:thanks?|thank you|thx|merci|ok merci|super merci|great,? thanks?)\b/i;

const isThanks = (message) => THANKS.test(String(message || '').trim());

function thanksReply({ isFr }) {
  return isFr ? 'Avec plaisir ! Autre chose pour la boutique ?' : 'You’re welcome! Anything else for the shop?';
}

/** The opening line of a basic-mode answer to a message it could not match. */
function basicModeOpening(message, { isFr, storeName }) {
  const text = String(message || '').trim();
  if (GREETING.test(text)) {
    return isFr ? `Bonjour ! Voici où en est ${md(storeName)} :` : `Hello! Here’s how ${md(storeName)} is doing:`;
  }
  return isFr
    ? 'Je fonctionne en mode de base pour l’instant, je ne peux donc répondre qu’aux questions simples sur la boutique. Voici où vous en êtes :'
    : 'I’m in basic mode right now, so I can only answer simple questions about the shop. Here’s where things stand:';
}

function basicModeNote({ isFr }) {
  return isFr
    ? `_Pour des réponses complètes à toutes vos questions, ajoutez une clé IA dans les ${AI_SETTINGS(isFr)}._`
    : `_For full answers to any question, connect an AI key in ${AI_SETTINGS(isFr)}._`;
}

function fileReceivedReply(name, lines, { isFr }) {
  return isFr
    ? `J’ai bien reçu **${md(name)}** (${count(lines, 'ligne', 'lignes', isFr)}). En mode de base, je ne peux pas le lire ni l’importer pour vous : ajoutez une clé IA dans les ${AI_SETTINGS(isFr)} et je transformerai ses lignes en produits automatiquement.`
    : `I’ve received **${md(name)}** (${count(lines, 'line', 'lines', isFr)}). In basic mode I can’t read or import it for you: connect an AI key in ${AI_SETTINGS(isFr)} and I’ll turn its rows into products automatically.`;
}

function photoReadReply(mode, { isFr }) {
  const what = {
    receipt: ['the receipt', 'le reçu'],
    shelf: ['the shelf photo', 'la photo du rayon'],
    product: ['the product photo', 'la photo du produit'],
  }[mode] || ['the photo', 'la photo'];
  return isFr
    ? `J’ai lu ${what[1]}. Ouvrez le Compteur visuel pour vérifier les détails et les enregistrer.`
    : `I’ve read ${what[0]}. Open the Visual Counter to check the details and save them.`;
}

function navigateReply(label, { isFr }) {
  return isFr ? `Bien sûr, voici **${md(label)}**.` : `Sure, here’s **${md(label)}**.`;
}

function researchReply(topic, summary, sources, { isFr, deep = false }) {
  if (!summary) {
    return isFr
      ? 'Je n’arrive pas à joindre les sources en ligne pour le moment. Réessayez dans un instant.'
      : 'I can’t reach the online sources right now. Please try again in a moment.';
  }
  const n = Number(sources) || 0;
  const src = deep && n > 0 ? (isFr ? ` (${count(n, 'source', 'sources', isFr)})` : ` (${count(n, 'source', 'sources', isFr)})`) : '';
  return isFr
    ? `Voici ce que j’ai trouvé sur « ${md(topic)} »${src} :\n\n${summary}`
    : `Here’s what I found about “${md(topic)}”${src}:\n\n${summary}`;
}

module.exports = {
  num,
  money,
  count,
  md,
  periodWords,
  overviewReply,
  reorderReply,
  profitLeaksReply,
  replenishmentReply,
  debtReply,
  pricingReply,
  anomaliesReply,
  basketReply,
  peakTimesReply,
  abcReply,
  healthReply,
  storesReply,
  fxReply,
  memorySavedReply,
  memoriesReply,
  executivePackReply,
  documentReply,
  rfqReply,
  aiStatusReply,
  isThanks,
  thanksReply,
  basicModeOpening,
  basicModeNote,
  fileReceivedReply,
  photoReadReply,
  navigateReply,
  researchReply,
};
