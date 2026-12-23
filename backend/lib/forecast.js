/**
 * MAGIDA FORECAST — the demand math shared by every intelligence surface.
 *
 * The insight feed, the procurement engine and the copilot must never disagree
 * about how fast a product sells or how much to order. They all call in here.
 *
 * Pure functions only: no SQL, no clock, no I/O. Callers pass numbers already
 * read out of the database and get numbers back, which makes every rule here
 * unit-testable and keeps the same answer reproducible on a counter PC with no
 * internet — there is no model to download and nothing to call out to.
 */

const DEFAULTS = {
  windowDays: 14, // trailing days used to measure sales velocity
  leadDays: 3, // fallback restock lead time when the supplier has none set
  coverDays: 14, // how many days of selling a reorder should cover
  deadDays: 30, // no sale in this many days => dead stock
  slowMoverMaxUnits: 2, // sold this few in the window => slow mover
  anomalyPct: 15, // day-vs-average swing worth reporting
  inactiveDays: 30, // customer silent this long => at risk
  vipPercentile: 0.2, // top fifth of customers by spend are "high value"
  maxInsights: 6,
};

/** Average units sold per day across the measurement window. */
function dailyVelocity(unitsSoldInWindow, windowDays = DEFAULTS.windowDays) {
  const units = Number(unitsSoldInWindow) || 0;
  const days = Number(windowDays) || DEFAULTS.windowDays;
  if (days <= 0) return 0;
  return units / days;
}

/**
 * Days of stock left at the current pace. `null` when the product is not selling
 * — an unsold product cannot "run out"; that is a dead-stock question instead.
 */
function daysToStockout(stockQty, velocity) {
  if (!(velocity > 0)) return null;
  const stock = Number(stockQty) || 0;
  if (stock <= 0) return 0;
  return stock / velocity;
}

/**
 * The stock level at which an order must be placed to avoid running dry while
 * the delivery is in transit: what sells during the lead time, plus a half-lead
 * buffer for the ordinary case where demand is lumpier than the average.
 */
function reorderPoint(velocity, leadDays = DEFAULTS.leadDays) {
  const v = Math.max(0, Number(velocity) || 0);
  const lead = Math.max(0, Number(leadDays) || 0);
  return Math.ceil(v * lead * 1.5);
}

/** How much to order: enough to cover lead + cover days, less what is on hand. */
function recommendedReorder(velocity, stockQty, cfg = DEFAULTS) {
  const target = Math.max(0, Number(velocity) || 0) * (cfg.coverDays + cfg.leadDays);
  return Math.max(0, Math.ceil(target - (Number(stockQty) || 0)));
}

/**
 * Full per-product procurement picture. One product in, one decision out.
 *
 * `p` = { id, name, unit, stock_quantity, cost, units_sold_window,
 *         days_since_last_sale, supplier_id, supplier_name, lead_time_days,
 *         reorder_point, reorder_quantity }
 *
 * A per-product override (reorder_point / reorder_quantity) always wins over the
 * forecast: a shopkeeper who has typed a number knows something the data doesn't.
 */
function analyseProduct(p, options = {}) {
  const cfg = { ...DEFAULTS, ...options };
  const stock = Number(p.stock_quantity) || 0;
  const leadDays = Number(p.lead_time_days) > 0 ? Number(p.lead_time_days) : cfg.leadDays;
  const velocity = dailyVelocity(p.units_sold_window, cfg.windowDays);
  const days = daysToStockout(stock, velocity);

  const autoPoint = reorderPoint(velocity, leadDays);
  const point = p.reorder_point == null ? autoPoint : Number(p.reorder_point);
  const autoQty = recommendedReorder(velocity, stock, { ...cfg, leadDays });
  const suggestedQty = p.reorder_quantity == null ? autoQty : Number(p.reorder_quantity);

  const soldInWindow = Number(p.units_sold_window) || 0;
  const daysSinceSale = p.days_since_last_sale == null ? null : Number(p.days_since_last_sale);
  const ageDays = p.age_days == null ? null : Number(p.age_days);
  const oldEnoughToBeDead = ageDays === null || !Number.isFinite(ageDays) || ageDays >= cfg.deadDays;

  // Classification is ordered: the most urgent true statement wins.
  let status = 'healthy';
  if (stock <= 0 && velocity > 0) status = 'out_of_stock';
  else if (days !== null && days <= leadDays) status = 'critical';
  else if (stock <= point && velocity > 0) status = 'reorder';
  else if (
    stock > 0 &&
    soldInWindow === 0 &&
    ((daysSinceSale !== null && daysSinceSale >= cfg.deadDays) || (daysSinceSale === null && oldEnoughToBeDead))
  ) {
    status = 'dead';
  } else if (stock > 0 && velocity > 0 && soldInWindow <= cfg.slowMoverMaxUnits) status = 'slow';

  return {
    product_id: p.id,
    name: p.name,
    unit: p.unit || '',
    stock,
    velocity: Number(velocity.toFixed(3)),
    days_to_stockout: days === null ? null : Number(days.toFixed(1)),
    reorder_point: point,
    suggested_quantity: suggestedQty,
    lead_time_days: leadDays,
    status,
    // Only a reorder-worthy line carries a cost estimate; the UI shows it on the
    // draft purchase order.
    unit_cost: Number(p.cost) || 0,
    estimated_cost: Number(((Number(p.cost) || 0) * suggestedQty).toFixed(2)),
    supplier_id: p.supplier_id || null,
    supplier_name: p.supplier_name || null,
    days_since_last_sale: daysSinceSale,
    units_sold_window: soldInWindow,
    idle_value: Number(((Number(p.cost) || 0) * stock).toFixed(2)),
  };
}

/** Products that need ordering, most urgent first. */
function reorderList(products, options = {}) {
  const cfg = { ...DEFAULTS, ...options };
  const NEEDS = new Set(['out_of_stock', 'critical', 'reorder']);
  return products
    .map((p) => analyseProduct(p, cfg))
    .filter((a) => NEEDS.has(a.status) && a.suggested_quantity > 0)
    .sort((a, b) => {
      const rank = { out_of_stock: 0, critical: 1, reorder: 2 };
      const r = rank[a.status] - rank[b.status];
      if (r !== 0) return r;
      const ad = a.days_to_stockout == null ? Infinity : a.days_to_stockout;
      const bd = b.days_to_stockout == null ? Infinity : b.days_to_stockout;
      return ad - bd;
    });
}

/** Capital parked in stock that is not moving. */
function deadStockList(products, options = {}) {
  const cfg = { ...DEFAULTS, ...options };
  return products
    .map((p) => analyseProduct(p, cfg))
    .filter((a) => a.status === 'dead' || a.status === 'slow')
    .sort((a, b) => b.idle_value - a.idle_value);
}

/**
 * Group reorder lines by supplier so the output is a set of orders that can
 * actually be placed, rather than a flat list somebody has to sort by hand.
 * Products with no supplier land under a single `null` group.
 */
function groupBySupplier(lines) {
  const groups = new Map();
  for (const line of lines) {
    const key = line.supplier_id == null ? 'none' : String(line.supplier_id);
    if (!groups.has(key)) {
      groups.set(key, {
        supplier_id: line.supplier_id,
        supplier_name: line.supplier_name,
        lines: [],
        estimated_total: 0,
      });
    }
    const g = groups.get(key);
    g.lines.push(line);
    g.estimated_total = Number((g.estimated_total + line.estimated_cost).toFixed(2));
  }
  return [...groups.values()].sort((a, b) => b.estimated_total - a.estimated_total);
}

/**
 * Customer segmentation from rollups the sync path already maintains.
 * `c` = { id, name, phone, total_spent, visit_count, last_purchase_at,
 *         days_since_last_purchase }
 *
 * `vipThreshold` is the spend level at or above which a customer counts as high
 * value — computed once by the caller from the whole customer base.
 */
function segmentCustomer(c, vipThreshold, options = {}) {
  const cfg = { ...DEFAULTS, ...options };
  const spent = Number(c.total_spent) || 0;
  const visits = Number(c.visit_count) || 0;
  const idle = c.days_since_last_purchase == null ? null : Number(c.days_since_last_purchase);
  const isVip = vipThreshold > 0 && spent >= vipThreshold;

  let segment = 'active';
  if (visits === 0) segment = 'prospect';
  else if (idle !== null && idle >= cfg.inactiveDays * 3) segment = 'lost';
  else if (idle !== null && idle >= cfg.inactiveDays) segment = 'at_risk';
  else if (visits === 1) segment = 'new';
  else if (visits >= 5) segment = 'loyal';

  return {
    ...c,
    total_spent: spent,
    visit_count: visits,
    days_since_last_purchase: idle,
    average_basket: visits > 0 ? Number((spent / visits).toFixed(2)) : 0,
    is_vip: isVip,
    segment,
  };
}

/**
 * The spend level that separates the top `vipPercentile` of customers from the
 * rest. Returns 0 when there is not enough history to be meaningful, which the
 * caller reads as "nobody is VIP yet" rather than "everybody is".
 */
function vipThresholdFor(spendValues, options = {}) {
  const cfg = { ...DEFAULTS, ...options };
  const sorted = spendValues.map(Number).filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => b - a);
  if (sorted.length < 5) return 0;
  const idx = Math.max(0, Math.floor(sorted.length * cfg.vipPercentile) - 1);
  return sorted[idx];
}

/** Points earned by a sale under the store's loyalty settings. */
function pointsForSale(total, store) {
  if (!store?.loyalty_enabled) return 0;
  const rate = Number(store.loyalty_points_per_currency);
  if (!Number.isFinite(rate) || rate <= 0) return 0;
  const points = (Number(total) || 0) * rate;
  return points > 0 ? Number(points.toFixed(2)) : 0;
}

module.exports = {
  DEFAULTS,
  dailyVelocity,
  daysToStockout,
  reorderPoint,
  recommendedReorder,
  analyseProduct,
  reorderList,
  deadStockList,
  groupBySupplier,
  segmentCustomer,
  vipThresholdFor,
  pointsForSale,
};
