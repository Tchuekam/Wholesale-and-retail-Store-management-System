/**
 * MAGIDA BRAIN — proactive insights engine.
 *
 * Takes numbers already read out of the database and turns them into a ranked
 * briefing: each insight carries a translation key (`code`), interpolation
 * `vars`, a `severity` and a one-tap `action`. No SQL, no I/O, no clock — every
 * function here is deterministic and unit testable. The route
 * (routes/reports.js → /insights) does the querying and hands the aggregates in.
 *
 * The demand maths lives in lib/forecast.js and is shared with procurement and
 * the copilot, so the feed can never disagree with the reorder screen.
 *
 * Why a translation KEY rather than a finished sentence: the till speaks five
 * languages. The server stays language-agnostic and emits `code` + `vars`; the
 * client renders the sentence from its own dictionary. One response serves every
 * language and nothing needs re-fetching when the user switches.
 */

const forecast = require('./forecast');

const DEFAULTS = {
  ...forecast.DEFAULTS,
  maxInsights: 6, // the feed is a briefing, not a report — keep it short
};

/** Severity ordering, highest first. Used for ranking the feed. */
const SEVERITY_WEIGHT = { critical: 3, warning: 2, good: 1, info: 0 };

// Re-exported so callers (and tests) have one import for the shared maths.
const { daysToStockout, recommendedReorder } = forecast;

/**
 * Per-product stockout risk, enriched with the supplier and the quantity to
 * order — an alert the merchant can act on rather than merely read.
 * `products` rows: { id, name, unit, stock_quantity, cost, units_sold_window,
 *                    supplier_id, supplier_name, lead_time_days }
 */
function stockoutInsights(products, cfg) {
  const out = [];
  for (const p of products) {
    const a = forecast.analyseProduct(p, cfg);
    if (a.status !== 'critical' && a.status !== 'out_of_stock' && a.status !== 'reorder') continue;
    if (a.suggested_quantity <= 0) continue;

    const urgent = a.status === 'critical' || a.status === 'out_of_stock';
    out.push({
      type: 'stockout_risk',
      severity: urgent ? 'critical' : 'warning',
      // Fewer days left = more urgent.
      sortValue: 10000 - (a.days_to_stockout == null ? 9999 : a.days_to_stockout),
      code: urgent ? 'insights.stockoutCritical' : 'insights.stockoutSoon',
      vars: {
        name: a.name,
        days: a.days_to_stockout == null ? 0 : Math.max(0, Math.round(a.days_to_stockout)),
        qty: a.suggested_quantity,
        unit: a.unit,
      },
      action: { kind: 'reorder', to: '/admin/purchasing', productId: a.product_id },
    });
  }
  return out;
}

/**
 * Dead stock: capital tied up in goods that have not sold in `deadDays`.
 * Takes a single pre-aggregated row { count, value } so the SQL stays cheap.
 */
function deadStockInsight(agg, cfg) {
  const count = Number(agg?.count) || 0;
  const value = Number(agg?.value) || 0;
  if (count <= 0 || value <= 0) return null;
  return {
    type: 'dead_stock',
    severity: 'warning',
    sortValue: Math.min(value, 9000),
    code: 'insights.deadStock',
    vars: { count, days: cfg.deadDays, value },
    action: { kind: 'review_stock', to: '/admin/inventory' },
  };
}

/**
 * Day-over-average revenue swing. Compares the last COMPLETE trading day against
 * the trailing daily average excluding that day, so a slow morning never reads
 * as a crash. Positive swings encourage; negative ones nudge.
 */
function dayTrendInsight({ lastDayRevenue, avgDayRevenue, weekday }, cfg) {
  const last = Number(lastDayRevenue) || 0;
  const avg = Number(avgDayRevenue) || 0;
  if (avg <= 0 || last <= 0) return null;
  const pct = Math.round(((last - avg) / avg) * 100);
  if (Math.abs(pct) < cfg.anomalyPct) return null;
  const up = pct > 0;
  return {
    type: up ? 'sales_up' : 'sales_down',
    severity: up ? 'good' : 'warning',
    sortValue: Math.abs(pct),
    code: up ? 'insights.salesUp' : 'insights.salesDown',
    vars: { percent: Math.abs(pct), weekday: weekday == null ? '' : weekday },
    action: { kind: 'view_reports', to: '/admin/reports' },
  };
}

/**
 * Below-floor selling: lines that synced under their price floor this week. The
 * data already exists (sale_items.below_min_price); this surfaces it for review.
 * Evidence, not accusation — the copy says "review", never "fraud".
 */
function belowFloorInsight(agg) {
  const count = Number(agg?.count) || 0;
  if (count <= 0) return null;
  return {
    type: 'below_floor',
    severity: 'warning',
    sortValue: 5000 + count,
    code: 'insights.belowFloor',
    vars: { count },
    action: { kind: 'review_sales', to: '/admin/sales' },
  };
}

/**
 * Customers who have gone quiet. The retention loop starts here: a shop that
 * never notices a regular stopped coming can never win them back.
 * `agg` = { count, vipCount, days }
 */
function inactiveCustomersInsight(agg, cfg) {
  const count = Number(agg?.count) || 0;
  if (count <= 0) return null;
  const vip = Number(agg?.vipCount) || 0;
  return {
    type: 'inactive_customers',
    // Losing proven high-value customers is worth more attention than losing
    // one-time walk-ins, so the severity follows the VIP count.
    severity: vip > 0 ? 'warning' : 'info',
    sortValue: 4000 + count + vip * 100,
    code: vip > 0 ? 'insights.inactiveCustomersVip' : 'insights.inactiveCustomers',
    vars: { count, vip, days: agg?.days ?? cfg.inactiveDays },
    action: { kind: 'review_customers', to: '/admin/customers?segment=at_risk' },
  };
}

/** A margin that has slipped against the trailing average is a quiet leak. */
function marginInsight({ marginPct, previousMarginPct }, cfg) {
  const now = Number(marginPct);
  const before = Number(previousMarginPct);
  if (!Number.isFinite(now) || !Number.isFinite(before) || before <= 0) return null;
  const drop = before - now;
  if (drop < 3) return null; // percentage points — below this is noise
  return {
    type: 'margin_drop',
    severity: 'warning',
    sortValue: 3000 + drop,
    code: 'insights.marginDrop',
    vars: { now: now.toFixed(1), before: before.toFixed(1) },
    action: { kind: 'view_reports', to: '/admin/reports' },
  };
}

/**
 * Assemble and rank the feed from raw aggregates.
 *
 * raw = {
 *   products:   [{ id, name, unit, stock_quantity, cost, units_sold_window, ... }],
 *   deadStock:  { count, value },
 *   dayTrend:   { lastDayRevenue, avgDayRevenue, weekday },
 *   belowFloor: { count },
 *   inactiveCustomers: { count, vipCount, days },
 *   margin:     { marginPct, previousMarginPct },
 * }
 * Returns at most cfg.maxInsights insights, most urgent first. When nothing
 * needs attention it returns a single "all clear" so the card is never blank.
 */
function buildInsights(raw = {}, options = {}) {
  const cfg = { ...DEFAULTS, ...options };
  const list = [
    ...stockoutInsights(raw.products || [], cfg),
    deadStockInsight(raw.deadStock, cfg),
    dayTrendInsight(raw.dayTrend || {}, cfg),
    belowFloorInsight(raw.belowFloor),
    inactiveCustomersInsight(raw.inactiveCustomers, cfg),
    marginInsight(raw.margin || {}, cfg),
  ].filter(Boolean);

  list.sort((a, b) => {
    const w = SEVERITY_WEIGHT[b.severity] - SEVERITY_WEIGHT[a.severity];
    return w !== 0 ? w : b.sortValue - a.sortValue;
  });

  // A briefing of six identical stockout lines is a worse briefing than one that
  // covers six different problems, so each type beyond the first is held back
  // until every other type has had a turn.
  const seen = new Map();
  const primary = [];
  const overflow = [];
  for (const item of list) {
    const n = seen.get(item.type) || 0;
    seen.set(item.type, n + 1);
    (n === 0 ? primary : overflow).push(item);
  }

  const trimmed = [...primary, ...overflow]
    .slice(0, cfg.maxInsights)
    .map(({ sortValue, ...rest }) => rest);

  if (trimmed.length === 0) {
    return [{ type: 'all_clear', severity: 'good', code: 'insights.allClear', vars: {}, action: null }];
  }
  return trimmed;
}

module.exports = {
  DEFAULTS,
  daysToStockout,
  recommendedReorder,
  stockoutInsights,
  deadStockInsight,
  dayTrendInsight,
  belowFloorInsight,
  inactiveCustomersInsight,
  marginInsight,
  buildInsights,
};
