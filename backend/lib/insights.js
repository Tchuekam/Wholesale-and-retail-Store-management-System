/**
 * MAGIDA BRAIN — proactive insights engine.
 *
 * This module contains ONLY pure decision logic: it takes numbers already read
 * out of the database and turns them into a ranked list of insights, each with
 * a translation key (`code`), interpolation `vars`, a `severity` and a one-tap
 * `action`. No SQL, no I/O, no clock — every function is deterministic and unit
 * testable. The route (routes/reports.js → /insights) does the querying and
 * hands the raw aggregates here.
 *
 * Why a translation KEY rather than a finished sentence: the till speaks five
 * languages. The server must stay language-agnostic, so it emits `code` + `vars`
 * and the client renders the sentence from its own locale dictionary. That also
 * means an insight never has to be re-fetched when the user switches language.
 */

const DEFAULTS = {
  windowDays: 14, // trailing days used to measure a product's sales velocity
  leadDays: 3, // assumed days to restock — a stockout inside this is "critical"
  coverDays: 14, // reorder enough to cover this many days of selling
  deadDays: 30, // no sale in this many days => capital sitting dead on the shelf
  anomalyPct: 15, // day-over-average swing (%) worth telling the owner about
  maxInsights: 6, // the feed is a briefing, not a report — keep it short
};

/** Severity ordering, highest first. Used for ranking the feed. */
const SEVERITY_WEIGHT = { critical: 3, warning: 2, good: 1, info: 0 };

/** Round up to a tidy reorder number; never suggest a negative or zero order. */
function recommendedReorder(dailyVelocity, stockQty, cfg) {
  const target = dailyVelocity * (cfg.coverDays + cfg.leadDays);
  return Math.max(0, Math.ceil(target - stockQty));
}

/**
 * Days of stock left at the current pace. `null` when the product is not selling
 * (velocity 0) — an unsold product cannot "run out", it is a dead-stock question
 * instead, handled separately.
 */
function daysToStockout(stockQty, dailyVelocity) {
  if (!(dailyVelocity > 0)) return null;
  if (stockQty <= 0) return 0;
  return stockQty / dailyVelocity;
}

/**
 * Per-product stockout risk. `products` rows:
 *   { id, name, unit, stock_quantity, units_sold_window }
 * Only products that are actually selling AND will run out within the cover
 * window surface. Critical when the runway is shorter than the restock lead time.
 */
function stockoutInsights(products, cfg) {
  const out = [];
  for (const p of products) {
    const stock = Number(p.stock_quantity) || 0;
    const sold = Number(p.units_sold_window) || 0;
    const dailyVelocity = sold / cfg.windowDays;
    const days = daysToStockout(stock, dailyVelocity);
    if (days === null || days > cfg.coverDays) continue;

    const reorder = recommendedReorder(dailyVelocity, stock, cfg);
    const critical = days <= cfg.leadDays;
    out.push({
      type: 'stockout_risk',
      severity: critical ? 'critical' : 'warning',
      // Sort key: fewer days left = more urgent.
      sortValue: 10000 - days,
      code: critical ? 'insights.stockoutCritical' : 'insights.stockoutSoon',
      vars: {
        name: p.name,
        days: Math.max(0, Math.round(days)),
        qty: reorder,
        unit: p.unit || '',
      },
      action: { kind: 'reorder', to: '/admin/inventory', productId: p.id },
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
 * the trailing daily average (excluding that day), so a slow morning never reads
 * as a crash. Positive swings are encouragement ("good"), negative ones a nudge.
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
    vars: { percent: Math.abs(pct), weekday: weekday || '' },
    action: { kind: 'view_reports', to: '/admin/reports' },
  };
}

/**
 * Below-floor selling: lines that synced under their price floor in the trailing
 * week. The data already exists (sale_items.below_min_price); this just surfaces
 * it for review. Evidence, not accusation — the copy says "review", not "fraud".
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
 * Assemble and rank the feed from raw aggregates.
 *
 * raw = {
 *   products:  [{ id, name, unit, stock_quantity, units_sold_window }],
 *   deadStock: { count, value },
 *   dayTrend:  { lastDayRevenue, avgDayRevenue, weekday },
 *   belowFloor:{ count },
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
  ].filter(Boolean);

  list.sort((a, b) => {
    const w = SEVERITY_WEIGHT[b.severity] - SEVERITY_WEIGHT[a.severity];
    return w !== 0 ? w : b.sortValue - a.sortValue;
  });

  const trimmed = list.slice(0, cfg.maxInsights).map(({ sortValue, ...rest }) => rest);

  if (trimmed.length === 0) {
    return [
      {
        type: 'all_clear',
        severity: 'good',
        code: 'insights.allClear',
        vars: {},
        action: null,
      },
    ];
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
  buildInsights,
};
