const express = require('express');
const pool = require('../db');
const { requireAuth, requireManager } = require('../middleware/auth');
const { buildInsights, DEFAULTS } = require('../lib/insights');

const router = express.Router();

// "Today" must mean today in the shop, not on the server. Set REPORT_TZ in .env
// to the store's IANA timezone.
const RAW_TZ = process.env.REPORT_TZ || 'Africa/Douala';
const TZ = /^[A-Za-z0-9_+\-/]{1,64}$/.test(RAW_TZ) ? RAW_TZ : 'UTC';

/** Local wall-clock timestamp for a column, e.g. localTs('s.created_at'). */
const localTs = (col) => `(${col} AT TIME ZONE '${TZ}')`;
const localDate = (col) => `${localTs(col)}::date`;
const today = () => `(now() AT TIME ZONE '${TZ}')::date`;

const GROUPS = { day: 'day', week: 'week', month: 'month' };

function dateRange(query) {
  const to = query.to || new Date().toISOString().slice(0, 10);
  const from = query.from || new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
  return { from, to };
}

/** Shared WHERE fragment: sales for this store inside [from, to] local dates. */
const IN_RANGE = `s.store_id = $1 AND ${localDate('s.created_at')} BETWEEN $2 AND $3`;

// ---------------------------------------------------------------------------
// GET /api/reports/dashboard — everything the owner needs at a glance
// ---------------------------------------------------------------------------
router.get('/dashboard', requireAuth, requireManager, async (req, res) => {
  const storeId = req.user.store_id;

  const [totals, cogs, lowStock, topProducts, bySeller, recentSales, inventory, payments] = await Promise.all([
    pool.query(
      `SELECT COALESCE(SUM(total), 0) AS revenue,
              COUNT(*) AS sales_count,
              COALESCE(SUM(discount), 0) AS discount
       FROM sales s WHERE s.store_id = $1 AND ${localDate('s.created_at')} = ${today()}`,
      [storeId]
    ),
    pool.query(
      `SELECT COALESCE(SUM(si.cost_price * si.quantity), 0) AS cogs,
              COALESCE(SUM(si.quantity), 0) AS units_sold
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE s.store_id = $1 AND ${localDate('s.created_at')} = ${today()}`,
      [storeId]
    ),
    pool.query(
      `SELECT id, name, stock_quantity, low_stock_threshold, unit
       FROM products
       WHERE store_id = $1 AND active = true AND stock_quantity <= low_stock_threshold
       ORDER BY stock_quantity ASC LIMIT 20`,
      [storeId]
    ),
    pool.query(
      `SELECT si.product_name, SUM(si.quantity) AS units_sold, SUM(si.subtotal) AS revenue
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE s.store_id = $1 AND ${localDate('s.created_at')} = ${today()}
       GROUP BY si.product_name ORDER BY revenue DESC LIMIT 5`,
      [storeId]
    ),
    pool.query(
      `SELECT u.name AS seller_name, COUNT(*) AS sales_count, COALESCE(SUM(s.total), 0) AS revenue
       FROM sales s JOIN users u ON u.id = s.seller_id
       WHERE s.store_id = $1 AND ${localDate('s.created_at')} = ${today()}
       GROUP BY u.name ORDER BY revenue DESC`,
      [storeId]
    ),
    pool.query(
      `SELECT s.id, s.receipt_number, s.total, s.payment_method, s.created_at, u.name AS seller_name,
              (SELECT COUNT(*) FROM sale_items WHERE sale_id = s.id) AS item_count
       FROM sales s JOIN users u ON u.id = s.seller_id
       WHERE s.store_id = $1 ORDER BY s.created_at DESC LIMIT 8`,
      [storeId]
    ),
    pool.query(
      `SELECT COALESCE(SUM(stock_quantity * cost), 0) AS cost_value,
              COALESCE(SUM(stock_quantity * price), 0) AS retail_value,
              COUNT(*) AS product_count
       FROM products WHERE store_id = $1 AND active = true`,
      [storeId]
    ),
    pool.query(
      `SELECT payment_method, COUNT(*) AS sales_count, COALESCE(SUM(total), 0) AS revenue
       FROM sales s WHERE s.store_id = $1 AND ${localDate('s.created_at')} = ${today()}
       GROUP BY payment_method ORDER BY revenue DESC`,
      [storeId]
    ),
  ]);

  const revenue = Number(totals.rows[0].revenue);
  const costOfGoods = Number(cogs.rows[0].cogs);

  res.json({
    today_revenue: revenue,
    today_sales_count: Number(totals.rows[0].sales_count),
    today_discount: Number(totals.rows[0].discount),
    today_profit: revenue - costOfGoods,
    today_units_sold: Number(cogs.rows[0].units_sold),
    inventory_cost_value: Number(inventory.rows[0].cost_value),
    inventory_retail_value: Number(inventory.rows[0].retail_value),
    product_count: Number(inventory.rows[0].product_count),
    low_stock: lowStock.rows,
    top_products_today: topProducts.rows,
    by_seller_today: bySeller.rows,
    payment_methods_today: payments.rows,
    recent_sales: recentSales.rows,
  });
});

// ---------------------------------------------------------------------------
// GET /api/reports/insights — the "Magida Brain" proactive briefing.
//
// Turns the data the shop already generates — sales velocity, the stock ledger,
// the price-floor flag — into a short, ranked list of things the owner should
// know and act on, each with a one-tap action. Read-only: it computes, it never
// writes. All the language-specific wording lives on the client; this endpoint
// speaks in translation keys + variables so one response serves all five
// languages and never needs re-fetching when the language changes.
// ---------------------------------------------------------------------------
router.get('/insights', requireAuth, requireManager, async (req, res) => {
  const storeId = req.user.store_id;
  const cfg = DEFAULTS;

  const [velocity, deadStock, dayTrend, belowFloor] = await Promise.all([
    // Per active product: units sold in the trailing velocity window, joined to
    // current stock. LEFT JOIN so a product with no recent sales still appears
    // (units_sold_window = 0) — the engine simply skips it for stockout risk.
    pool.query(
      `SELECT p.id, p.name, p.unit, p.stock_quantity,
              COALESCE(SUM(si.quantity), 0) AS units_sold_window
       FROM products p
       LEFT JOIN sale_items si ON si.product_id = p.id
       LEFT JOIN sales s ON s.id = si.sale_id
         AND s.store_id = p.store_id
         AND ${localDate('s.created_at')} > ${today()} - $2::int
       WHERE p.store_id = $1 AND p.active = true
       GROUP BY p.id, p.name, p.unit, p.stock_quantity`,
      [storeId, cfg.windowDays]
    ),
    // Active products holding stock that has not sold within the dead-stock
    // window — count and the capital tied up (at cost).
    pool.query(
      `SELECT COUNT(*) AS count,
              COALESCE(SUM(p.stock_quantity * p.cost), 0) AS value
       FROM products p
       WHERE p.store_id = $1 AND p.active = true AND p.stock_quantity > 0
         AND NOT EXISTS (
           SELECT 1 FROM sale_items si JOIN sales s ON s.id = si.sale_id
           WHERE si.product_id = p.id AND s.store_id = p.store_id
             AND ${localDate('s.created_at')} > ${today()} - $2::int
         )`,
      [storeId, cfg.deadDays]
    ),
    // Last COMPLETE trading day's revenue vs the trailing daily average that
    // precedes it (both in shop-local dates), plus that day's weekday index for
    // the client to name. Excludes today, whose total is still moving.
    pool.query(
      `WITH days AS (
         SELECT ${localDate('s.created_at')} AS d, SUM(s.total) AS revenue
         FROM sales s
         WHERE s.store_id = $1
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
    // Lines that synced below their price floor in the trailing week.
    pool.query(
      `SELECT COUNT(*) AS count
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE s.store_id = $1 AND si.below_min_price = true
         AND ${localDate('s.created_at')} > ${today()} - 7`,
      [storeId]
    ),
  ]);

  const dt = dayTrend.rows[0] || {};
  const insights = buildInsights({
    products: velocity.rows.map((r) => ({
      id: r.id,
      name: r.name,
      unit: r.unit,
      stock_quantity: Number(r.stock_quantity),
      units_sold_window: Number(r.units_sold_window),
    })),
    deadStock: { count: Number(deadStock.rows[0].count), value: Number(deadStock.rows[0].value) },
    dayTrend: {
      lastDayRevenue: dt.last_day_revenue == null ? 0 : Number(dt.last_day_revenue),
      avgDayRevenue: dt.avg_day_revenue == null ? 0 : Number(dt.avg_day_revenue),
      // 0 = Sunday .. 6 = Saturday, matching JS getDay() so the client can name it.
      weekday: dt.weekday == null ? null : Number(dt.weekday),
    },
    belowFloor: { count: Number(belowFloor.rows[0].count) },
  });

  res.json({ generated_at: new Date().toISOString(), insights });
});

// ---------------------------------------------------------------------------
// GET /api/reports/summary?from&to&group=day|week|month
// ---------------------------------------------------------------------------
router.get('/summary', requireAuth, requireManager, async (req, res) => {
  const { from, to } = dateRange(req.query);
  const group = GROUPS[req.query.group] || 'day';
  const params = [req.user.store_id, from, to];

  const [series, totals, cogs] = await Promise.all([
    // Buckets are emitted as plain YYYY-MM-DD text. A DATE would come back as a
    // JS Date at UTC midnight and shift a day for any client behind UTC.
    pool.query(
      `SELECT b.bucket, b.sales_count, b.revenue, b.discount, COALESCE(c.cogs, 0) AS cogs
       FROM (
         SELECT to_char(date_trunc('${group}', ${localTs('s.created_at')}), 'YYYY-MM-DD') AS bucket,
                COUNT(*) AS sales_count, SUM(s.total) AS revenue, SUM(s.discount) AS discount
         FROM sales s WHERE ${IN_RANGE} GROUP BY 1
       ) b
       LEFT JOIN (
         SELECT to_char(date_trunc('${group}', ${localTs('s.created_at')}), 'YYYY-MM-DD') AS bucket,
                SUM(si.cost_price * si.quantity) AS cogs
         FROM sale_items si JOIN sales s ON s.id = si.sale_id
         WHERE ${IN_RANGE} GROUP BY 1
       ) c ON c.bucket = b.bucket
       ORDER BY b.bucket ASC`,
      params
    ),
    pool.query(
      `SELECT COUNT(*) AS sales_count, COALESCE(SUM(s.total), 0) AS revenue,
              COALESCE(SUM(s.discount), 0) AS discount
       FROM sales s WHERE ${IN_RANGE}`,
      params
    ),
    pool.query(
      `SELECT COALESCE(SUM(si.cost_price * si.quantity), 0) AS cogs,
              COALESCE(SUM(si.quantity), 0) AS units_sold
       FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE ${IN_RANGE}`,
      params
    ),
  ]);

  const revenue = Number(totals.rows[0].revenue);
  const costOfGoods = Number(cogs.rows[0].cogs);

  res.json({
    from,
    to,
    group,
    series: series.rows.map((r) => ({
      bucket: r.bucket,
      sales_count: Number(r.sales_count),
      revenue: Number(r.revenue),
      discount: Number(r.discount),
      profit: Number(r.revenue) - Number(r.cogs),
    })),
    totals: {
      sales_count: Number(totals.rows[0].sales_count),
      revenue,
      discount: Number(totals.rows[0].discount),
      units_sold: Number(cogs.rows[0].units_sold),
      cost_of_goods: costOfGoods,
      profit: revenue - costOfGoods,
      average_sale: Number(totals.rows[0].sales_count) ? revenue / Number(totals.rows[0].sales_count) : 0,
    },
  });
});

// ---------------------------------------------------------------------------
// GET /api/reports/breakdown?from&to — seller / product / category / payment
// ---------------------------------------------------------------------------
router.get('/breakdown', requireAuth, requireManager, async (req, res) => {
  const { from, to } = dateRange(req.query);
  const params = [req.user.store_id, from, to];

  const [bySeller, byProduct, byCategory, byPayment] = await Promise.all([
    pool.query(
      `SELECT u.id AS seller_id, u.name AS seller_name, COUNT(*) AS sales_count,
              COALESCE(SUM(s.total), 0) AS revenue, COALESCE(SUM(s.discount), 0) AS discount
       FROM sales s JOIN users u ON u.id = s.seller_id
       WHERE ${IN_RANGE} GROUP BY u.id, u.name ORDER BY revenue DESC`,
      params
    ),
    pool.query(
      `SELECT si.product_name, si.product_id,
              SUM(si.quantity) AS units_sold,
              SUM(si.subtotal) AS revenue,
              SUM(si.subtotal - si.cost_price * si.quantity) AS profit
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE ${IN_RANGE}
       GROUP BY si.product_name, si.product_id
       ORDER BY revenue DESC LIMIT 50`,
      params
    ),
    pool.query(
      `SELECT COALESCE(si.category_name, p.category_name_now, 'Uncategorised') AS category_name,
              SUM(si.quantity) AS units_sold, SUM(si.subtotal) AS revenue
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       LEFT JOIN (
         SELECT p.id, c.name AS category_name_now FROM products p LEFT JOIN categories c ON c.id = p.category_id
       ) p ON p.id = si.product_id
       WHERE ${IN_RANGE}
       GROUP BY 1 ORDER BY revenue DESC`,
      params
    ),
    pool.query(
      `SELECT s.payment_method, COUNT(*) AS sales_count, COALESCE(SUM(s.total), 0) AS revenue
       FROM sales s WHERE ${IN_RANGE} GROUP BY s.payment_method ORDER BY revenue DESC`,
      params
    ),
  ]);

  res.json({
    from,
    to,
    by_seller: bySeller.rows,
    by_product: byProduct.rows,
    by_category: byCategory.rows,
    by_payment_method: byPayment.rows,
  });
});

// ---------------------------------------------------------------------------
// Sales history
// ---------------------------------------------------------------------------

// GET /api/reports/sales/list?from&to&seller_id&payment_method&q&limit&offset
router.get('/sales/list', requireAuth, requireManager, async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 25, 100);
  const offset = Number(req.query.offset) || 0;

  const filters = ['s.store_id = $1'];
  const params = [req.user.store_id];

  if (req.query.from) {
    params.push(req.query.from);
    filters.push(`${localDate('s.created_at')} >= $${params.length}`);
  }
  if (req.query.to) {
    params.push(req.query.to);
    filters.push(`${localDate('s.created_at')} <= $${params.length}`);
  }
  if (req.query.seller_id) {
    params.push(req.query.seller_id);
    filters.push(`s.seller_id = $${params.length}`);
  }
  if (req.query.payment_method) {
    params.push(req.query.payment_method);
    filters.push(`s.payment_method = $${params.length}`);
  }
  if (req.query.q) {
    params.push(`%${String(req.query.q).trim()}%`);
    filters.push(`(s.receipt_number ILIKE $${params.length} OR CAST(s.id AS TEXT) ILIKE $${params.length})`);
  }
  const where = filters.join(' AND ');

  const [rows, count] = await Promise.all([
    pool.query(
      `SELECT s.id, s.receipt_number, s.subtotal, s.discount, s.total, s.payment_method,
              s.amount_paid, s.status, s.created_at, s.synced_at, s.customer_name, s.customer_phone, u.name AS seller_name,
              (SELECT COUNT(*) FROM sale_items WHERE sale_id = s.id) AS item_count
       FROM sales s JOIN users u ON u.id = s.seller_id
       WHERE ${where}
       ORDER BY s.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    ),
    pool.query(
      `SELECT COUNT(*) AS total, COALESCE(SUM(s.total), 0) AS revenue FROM sales s WHERE ${where}`,
      params
    ),
  ]);

  res.json({
    sales: rows.rows,
    total: Number(count.rows[0].total),
    revenue: Number(count.rows[0].revenue),
    limit,
    offset,
  });
});

// GET /api/reports/my-sales — a seller's own sales as the server has them
router.get('/my-sales', requireAuth, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT s.id, s.local_id, s.receipt_number, s.total, s.discount, s.payment_method,
            s.created_at, s.status,
            (SELECT COUNT(*) FROM sale_items WHERE sale_id = s.id) AS item_count
     FROM sales s
     WHERE s.seller_id = $1 AND s.store_id = $2
       AND ${localDate('s.created_at')} = ${today()}
     ORDER BY s.created_at DESC`,
    [req.user.id, req.user.store_id]
  );
  res.json({
    sales: rows,
    total_today: rows.reduce((sum, r) => sum + Number(r.total), 0),
    count_today: rows.length,
  });
});

// GET /api/reports/sales/:id — one transaction with its lines (receipt detail).
// Sellers may only open their own.
router.get('/sales/:id', requireAuth, async (req, res) => {
  const sale = await pool.query(
    `SELECT s.*, u.name AS seller_name FROM sales s JOIN users u ON u.id = s.seller_id
     WHERE s.id = $1 AND s.store_id = $2`,
    [req.params.id, req.user.store_id]
  );
  if (!sale.rows[0]) return res.status(404).json({ error: 'Sale not found' });
  if (req.user.role === 'seller' && sale.rows[0].seller_id !== req.user.id) {
    return res.status(403).json({ error: 'You can only view your own sales' });
  }
  const items = await pool.query(
    `SELECT product_id, product_name, category_name, quantity, unit_price, subtotal
     FROM sale_items WHERE sale_id = $1 ORDER BY id ASC`,
    [req.params.id]
  );
  res.json({ ...sale.rows[0], items: items.rows });
});

module.exports = router;
