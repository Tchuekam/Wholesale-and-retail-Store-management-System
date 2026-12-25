/**
 * The morning briefing, in one place.
 *
 * Both the dashboard card (/api/reports/insights) and the copilot's "what should
 * I do today?" answer come from here. Two implementations would eventually drift
 * and tell the owner two different stories about the same shop.
 *
 * Queries live here; the ranking and wording rules live in lib/insights.js, and
 * the demand maths in lib/forecast.js.
 */

const pool = require('../db');
const forecast = require('./forecast');
const { buildInsights } = require('./insights');

const { STORE_TZ: TZ } = require('./storeTime');
const localDate = (col) => `(${col} AT TIME ZONE '${TZ}')::date`;
const today = () => `(now() AT TIME ZONE '${TZ}')::date`;

/**
 * Everything the briefing needs, in one round of parallel queries.
 * Returns the ranked insight list ready to send to a client.
 */
async function buildBriefing(storeId, options = {}) {
  const cfg = { ...forecast.DEFAULTS, ...options };

  const [velocity, deadStock, dayTrend, belowFloor, inactive, margin] = await Promise.all([
    // Per active product: units sold in the window, current stock, supplier lead
    // time. LEFT JOINs so a product with no sales still appears — the engine
    // decides what that means rather than the query hiding it.
    pool.query(
      `SELECT p.id, p.name, p.unit, p.stock_quantity, p.cost,
              p.reorder_point, p.reorder_quantity, p.supplier_id,
              sup.name AS supplier_name, sup.lead_time_days,
              COALESCE(w.units, 0) AS units_sold_window,
              EXTRACT(DAY FROM (now() - last.last_sold_at)) AS days_since_last_sale
       FROM products p
       LEFT JOIN suppliers sup ON sup.id = p.supplier_id
       LEFT JOIN (
         SELECT si.product_id, SUM(si.quantity) AS units
         FROM sale_items si JOIN sales s ON s.id = si.sale_id
         WHERE s.store_id = $1 AND s.status <> 'voided' AND ${localDate('s.created_at')} > ${today()} - $2::int
         GROUP BY si.product_id
       ) w ON w.product_id = p.id
       LEFT JOIN (
         SELECT si.product_id, MAX(s.created_at) AS last_sold_at
         FROM sale_items si JOIN sales s ON s.id = si.sale_id
         WHERE s.store_id = $1 AND s.status <> 'voided' GROUP BY si.product_id
       ) last ON last.product_id = p.id
       WHERE p.store_id = $1 AND p.active = true`,
      [storeId, cfg.windowDays]
    ),
    pool.query(
      `SELECT COUNT(*) AS count, COALESCE(SUM(p.stock_quantity * p.cost), 0) AS value
       FROM products p
       WHERE p.store_id = $1 AND p.active = true AND p.stock_quantity > 0
         AND NOT EXISTS (
           SELECT 1 FROM sale_items si JOIN sales s ON s.id = si.sale_id
           WHERE si.product_id = p.id AND s.store_id = p.store_id AND s.status <> 'voided'
             AND ${localDate('s.created_at')} > ${today()} - $2::int
         )`,
      [storeId, cfg.deadDays]
    ),
    // Last COMPLETE trading day vs the trailing average before it. Today is
    // excluded because its total is still moving.
    pool.query(
      `WITH days AS (
         SELECT ${localDate('s.created_at')} AS d, SUM(s.total) AS revenue
         FROM sales s
         WHERE s.store_id = $1 AND s.status <> 'voided'
           AND ${localDate('s.created_at')} < ${today()}
           AND ${localDate('s.created_at')} >= ${today()} - 28
         GROUP BY 1
       ),
       last_day AS (SELECT d, revenue FROM days ORDER BY d DESC LIMIT 1)
       SELECT (SELECT revenue FROM last_day) AS last_day_revenue,
              (SELECT AVG(revenue) FROM days WHERE d < (SELECT d FROM last_day)) AS avg_day_revenue,
              (SELECT EXTRACT(DOW FROM d) FROM last_day) AS weekday`,
      [storeId]
    ),
    pool.query(
      `SELECT COUNT(*) AS count
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE s.store_id = $1 AND s.status <> 'voided' AND si.below_min_price = true
         AND ${localDate('s.created_at')} > ${today()} - 7`,
      [storeId]
    ),
    pool.query(
      `SELECT c.total_spent,
              EXTRACT(DAY FROM (now() - c.last_purchase_at)) AS days_since_last_purchase,
              c.visit_count
       FROM customers c WHERE c.store_id = $1 AND c.active = true`,
      [storeId]
    ),
    // This week's margin against the four weeks before it.
    pool.query(
      `SELECT
         COALESCE(SUM(si.subtotal) FILTER (WHERE ${localDate('s.created_at')} > ${today()} - 7), 0) AS rev_now,
         COALESCE(SUM(si.cost_price*si.quantity) FILTER (WHERE ${localDate('s.created_at')} > ${today()} - 7), 0) AS cogs_now,
         COALESCE(SUM(si.subtotal) FILTER (WHERE ${localDate('s.created_at')} <= ${today()} - 7), 0) AS rev_before,
         COALESCE(SUM(si.cost_price*si.quantity) FILTER (WHERE ${localDate('s.created_at')} <= ${today()} - 7), 0) AS cogs_before
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE s.store_id = $1 AND s.status <> 'voided' AND ${localDate('s.created_at')} > ${today()} - 35`,
      [storeId]
    ),
  ]);

  const dt = dayTrend.rows[0] || {};

  // Customer segmentation runs through the same helper the customers screen
  // uses, so "at risk" means one thing across the product.
  const vipThreshold = forecast.vipThresholdFor(inactive.rows.map((r) => r.total_spent));
  const segmented = inactive.rows.map((r) => forecast.segmentCustomer(r, vipThreshold));
  const atRisk = segmented.filter((c) => c.segment === 'at_risk' || c.segment === 'lost');

  const m = margin.rows[0] || {};
  const marginPct = Number(m.rev_now) > 0 ? ((Number(m.rev_now) - Number(m.cogs_now)) / Number(m.rev_now)) * 100 : NaN;
  const prevMarginPct =
    Number(m.rev_before) > 0 ? ((Number(m.rev_before) - Number(m.cogs_before)) / Number(m.rev_before)) * 100 : NaN;

  return buildInsights(
    {
      products: velocity.rows.map((r) => ({
        id: r.id,
        name: r.name,
        unit: r.unit,
        stock_quantity: Number(r.stock_quantity),
        cost: Number(r.cost),
        units_sold_window: Number(r.units_sold_window),
        reorder_point: r.reorder_point == null ? null : Number(r.reorder_point),
        reorder_quantity: r.reorder_quantity == null ? null : Number(r.reorder_quantity),
        supplier_id: r.supplier_id,
        supplier_name: r.supplier_name,
        lead_time_days: r.lead_time_days == null ? null : Number(r.lead_time_days),
        days_since_last_sale: r.days_since_last_sale == null ? null : Number(r.days_since_last_sale),
      })),
      deadStock: { count: Number(deadStock.rows[0].count), value: Number(deadStock.rows[0].value) },
      dayTrend: {
        lastDayRevenue: dt.last_day_revenue == null ? 0 : Number(dt.last_day_revenue),
        avgDayRevenue: dt.avg_day_revenue == null ? 0 : Number(dt.avg_day_revenue),
        // 0 = Sunday .. 6 = Saturday, matching JS getDay() so the client names it.
        weekday: dt.weekday == null ? null : Number(dt.weekday),
      },
      belowFloor: { count: Number(belowFloor.rows[0].count) },
      inactiveCustomers: {
        count: atRisk.length,
        vipCount: atRisk.filter((c) => c.is_vip).length,
        days: cfg.inactiveDays,
      },
      margin: { marginPct, previousMarginPct: prevMarginPct },
    },
    cfg
  );
}

module.exports = { buildBriefing };
