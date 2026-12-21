const express = require('express');
const pool = require('../db');
const { requireAuth, requireManager } = require('../middleware/auth');
const { buildBriefing } = require('../lib/briefing');
const { computeBusinessPredictions } = require('../lib/predictions');
const { aiPool } = require('../lib/aiFallbackPool');
const { wrapRouter, parsePositiveInt, isValidIsoDate } = require('../middleware/asyncHandler');

const router = express.Router();

// "Today" must mean today in the shop, not on the server. Set REPORT_TZ in .env
// to the store's IANA timezone.
const { STORE_TZ: TZ } = require('../lib/storeTime');

/** Local wall-clock timestamp for a column, e.g. localTs('s.created_at'). */
const localTs = (col) => `(${col} AT TIME ZONE '${TZ}')`;
const localDate = (col) => `${localTs(col)}::date`;
const today = () => `(now() AT TIME ZONE '${TZ}')::date`;

const GROUPS = { day: 'day', week: 'week', month: 'month' };

function formatDateInTz(date, timeZone = TZ) {
  try {
    // en-CA emits YYYY-MM-DD cleanly
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function dateRange(query) {
  const now = new Date();
  const defaultTo = formatDateInTz(now);
  const defaultFrom = formatDateInTz(new Date(now.getTime() - 29 * 86400000));
  const to = query.to && isValidIsoDate(String(query.to)) ? String(query.to).trim() : defaultTo;
  const from = query.from && isValidIsoDate(String(query.from)) ? String(query.from).trim() : defaultFrom;
  return { from, to };
}

/** Shared WHERE fragment: sales for this store inside [from, to] local dates. */
const IN_RANGE = `s.store_id = $1 AND ${localDate('s.created_at')} BETWEEN $2 AND $3`;

// ---------------------------------------------------------------------------
// GET /api/reports/dashboard — everything the owner needs at a glance
// ---------------------------------------------------------------------------
router.get('/dashboard', requireAuth, requireManager, async (req, res) => {
  const storeId = req.user.store_id;

  const [totals, cogs, lowStock, topProducts, bySeller, recentSales, inventory, payments, expensesRes, hourlyRes, duesRes] =
    await Promise.all([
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
        `SELECT COALESCE(u.name, 'Unknown Seller') AS seller_name, COUNT(*) AS sales_count, COALESCE(SUM(s.total), 0) AS revenue
         FROM sales s LEFT JOIN users u ON u.id = s.seller_id
         WHERE s.store_id = $1 AND ${localDate('s.created_at')} = ${today()}
         GROUP BY u.name ORDER BY revenue DESC`,
        [storeId]
      ),
      pool.query(
        `SELECT s.id, s.local_id, s.receipt_number, s.total, s.payment_method, s.created_at, COALESCE(u.name, 'Unknown Seller') AS seller_name,
                (SELECT COUNT(*) FROM sale_items WHERE sale_id = s.id) AS item_count
         FROM sales s LEFT JOIN users u ON u.id = s.seller_id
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
      pool.query(
        `SELECT COALESCE(SUM(amount), 0) AS total_expenses
         FROM expenses WHERE store_id = $1 AND ${localDate('created_at')} = ${today()}`,
        [storeId]
      ),
      pool.query(
        `SELECT FLOOR(EXTRACT(HOUR FROM ${localTs('s.created_at')}) / 2)::int AS slot,
                COALESCE(SUM(s.total), 0) AS revenue,
                COUNT(*) AS sales_count
         FROM sales s
         WHERE s.store_id = $1 AND ${localDate('s.created_at')} = ${today()}
         GROUP BY slot ORDER BY slot ASC`,
        [storeId]
      ),
      pool
        .query(
          `SELECT
             COALESCE(SUM(balance_due) FILTER (WHERE due_type = 'payable' AND status IN ('unpaid', 'partial')), 0) AS open_payable,
             COUNT(*) FILTER (WHERE due_type = 'payable' AND status IN ('unpaid', 'partial')) AS open_payable_count,
             COALESCE(SUM(balance_due) FILTER (WHERE due_type = 'receivable' AND status IN ('unpaid', 'partial')), 0) AS open_receivable,
             COUNT(*) FILTER (WHERE due_type = 'receivable' AND status IN ('unpaid', 'partial')) AS open_receivable_count,
             COUNT(*) FILTER (WHERE status IN ('unpaid', 'partial') AND due_date IS NOT NULL AND due_date < ${today()}) AS overdue_count
           FROM dues
           WHERE store_id = $1 AND status <> 'cancelled'`,
          [storeId]
        )
        .catch(() => ({
          rows: [{ open_payable: 0, open_payable_count: 0, open_receivable: 0, open_receivable_count: 0, overdue_count: 0 }],
        })),
    ]);

  const revenue = Number(totals.rows[0].revenue);
  const costOfGoods = Number(cogs.rows[0].cogs);
  const todayExpenses = Number(expensesRes.rows[0]?.total_expenses || 0);
  const grossProfit = revenue - costOfGoods;
  const netProfit = grossProfit - todayExpenses;

  // 12 real two-hour activity buckets (00:00..23:59 in store timezone)
  const hourlyMap = new Map(hourlyRes.rows.map((r) => [Number(r.slot), { revenue: Number(r.revenue), sales_count: Number(r.sales_count) }]));
  const hourlySales = Array.from({ length: 12 }, (_, slot) => ({
    slot,
    label: `${String(slot * 2).padStart(2, '0')}h`,
    revenue: hourlyMap.get(slot)?.revenue ?? 0,
    sales_count: hourlyMap.get(slot)?.sales_count ?? 0,
  }));

  res.json({
    today_revenue: revenue,
    today_sales_count: Number(totals.rows[0].sales_count),
    today_discount: Number(totals.rows[0].discount),
    today_gross_profit: grossProfit,
    today_net_profit: netProfit,
    today_profit: Math.max(0, netProfit),
    today_expenses: todayExpenses,
    today_units_sold: Number(cogs.rows[0].units_sold),
    hourly_sales: hourlySales,
    inventory_cost_value: Number(inventory.rows[0].cost_value),
    inventory_retail_value: Number(inventory.rows[0].retail_value),
    product_count: Number(inventory.rows[0].product_count),
    low_stock: lowStock.rows,
    top_products_today: topProducts.rows,
    by_seller_today: bySeller.rows,
    payment_methods_today: payments.rows,
    recent_sales: recentSales.rows,
    dues_summary: {
      open_payable: Number(duesRes.rows[0]?.open_payable || 0),
      open_payable_count: Number(duesRes.rows[0]?.open_payable_count || 0),
      open_receivable: Number(duesRes.rows[0]?.open_receivable || 0),
      open_receivable_count: Number(duesRes.rows[0]?.open_receivable_count || 0),
      overdue_count: Number(duesRes.rows[0]?.overdue_count || 0),
    },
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
  const insights = await buildBriefing(req.user.store_id);
  res.json({ generated_at: new Date().toISOString(), insights });
});

// ---------------------------------------------------------------------------
// GET /api/reports/predictions?horizon=7|30|90&lang=en|fr
// Full-business predictive forecasting combining sales, expenses, inventory,
// category trends, customer retention, pending POs, and payment liquidity.
// ---------------------------------------------------------------------------
router.get('/predictions', requireAuth, requireManager, async (req, res) => {
  const storeId = req.user.store_id;
  const rawHorizon = Number(req.query.horizon) || 30;
  const horizonDays = [7, 30, 90].includes(rawHorizon) ? rawHorizon : 30;
  const language = String(req.query.lang || 'en').toLowerCase().startsWith('fr') ? 'fr' : 'en';
  const todayIso = formatDateInTz(new Date());

  const [
    dailySalesRes,
    dailyExpensesRes,
    productsRes,
    categoriesRes,
    customersRes,
    paymentMixRes,
    pendingPoRes,
    invValRes,
  ] = await Promise.all([
    pool.query(
      `SELECT d.date, d.sales_count, d.revenue, d.discount,
              COALESCE(c.cogs, 0) AS cogs,
              COALESCE(c.units_sold, 0) AS units_sold
       FROM (
         SELECT to_char(${localDate('s.created_at')}, 'YYYY-MM-DD') AS date,
                COUNT(*) AS sales_count,
                COALESCE(SUM(s.total), 0) AS revenue,
                COALESCE(SUM(s.discount), 0) AS discount
         FROM sales s
         WHERE s.store_id = $1 AND ${localDate('s.created_at')} >= (${today()} - interval '89 days')::date
         GROUP BY 1
       ) d
       LEFT JOIN (
         SELECT to_char(${localDate('s.created_at')}, 'YYYY-MM-DD') AS date,
                COALESCE(SUM(si.cost_price * si.quantity), 0) AS cogs,
                COALESCE(SUM(si.quantity), 0) AS units_sold
         FROM sale_items si JOIN sales s ON s.id = si.sale_id
         WHERE s.store_id = $1 AND ${localDate('s.created_at')} >= (${today()} - interval '89 days')::date
         GROUP BY 1
       ) c ON c.date = d.date
       ORDER BY d.date ASC`,
      [storeId]
    ),
    pool.query(
      `SELECT to_char(${localDate('e.created_at')}, 'YYYY-MM-DD') AS date,
              COALESCE(SUM(e.amount), 0) AS amount
       FROM expenses e
       WHERE e.store_id = $1 AND ${localDate('e.created_at')} >= (${today()} - interval '89 days')::date
       GROUP BY 1
       ORDER BY 1 ASC`,
      [storeId]
    ),
    pool.query(
      `SELECT p.id, p.name, p.unit, p.price, p.cost, p.stock_quantity, p.low_stock_threshold,
              p.supplier_id, sup.name AS supplier_name, COALESCE(sup.lead_time_days, 3) AS lead_time_days,
              p.reorder_point, p.reorder_quantity,
              COALESCE(cat.name, 'Uncategorised') AS category_name,
              COALESCE(v.units_14d, 0) AS units_sold_window,
              CASE WHEN v.last_sale_at IS NULL THEN NULL
                   ELSE EXTRACT(EPOCH FROM (now() - v.last_sale_at)) / 86400.0 END AS days_since_last_sale
       FROM products p
       LEFT JOIN categories cat ON cat.id = p.category_id
       LEFT JOIN suppliers sup ON sup.id = p.supplier_id
       LEFT JOIN (
         SELECT si.product_id,
                SUM(CASE WHEN s.created_at >= now() - interval '14 days' THEN si.quantity ELSE 0 END) AS units_14d,
                MAX(s.created_at) AS last_sale_at
         FROM sale_items si JOIN sales s ON s.id = si.sale_id
         WHERE s.store_id = $1 AND si.product_id IS NOT NULL
         GROUP BY si.product_id
       ) v ON v.product_id = p.id
       WHERE p.store_id = $1 AND p.active = true`,
      [storeId]
    ),
    pool.query(
      `SELECT COALESCE(si.category_name, cat.name, 'Uncategorised') AS category_name,
              COALESCE(SUM(CASE WHEN s.created_at >= now() - interval '14 days' THEN si.subtotal ELSE 0 END), 0) AS revenue_recent_14d,
              COALESCE(SUM(CASE WHEN s.created_at >= now() - interval '28 days' AND s.created_at < now() - interval '14 days' THEN si.subtotal ELSE 0 END), 0) AS revenue_prev_14d,
              COALESCE(SUM(CASE WHEN s.created_at >= now() - interval '14 days' THEN si.quantity ELSE 0 END), 0) AS units_recent_14d
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       LEFT JOIN products p ON p.id = si.product_id
       LEFT JOIN categories cat ON cat.id = p.category_id
       WHERE s.store_id = $1 AND s.created_at >= now() - interval '28 days'
       GROUP BY 1`,
      [storeId]
    ),
    pool.query(
      `SELECT id, name, phone, total_spent, visit_count, last_purchase_at,
              CASE WHEN last_purchase_at IS NULL THEN NULL
                   ELSE EXTRACT(EPOCH FROM (now() - last_purchase_at)) / 86400.0 END AS days_since_last_purchase
       FROM customers
       WHERE store_id = $1 AND active = true`,
      [storeId]
    ),
    pool.query(
      `SELECT payment_method, COUNT(*) AS sales_count, COALESCE(SUM(total), 0) AS revenue
       FROM sales
       WHERE store_id = $1 AND created_at >= now() - interval '30 days'
       GROUP BY payment_method
       ORDER BY revenue DESC`,
      [storeId]
    ),
    pool.query(
      `SELECT COALESCE(SUM(expected_total), 0) AS pending_total
       FROM purchase_orders
       WHERE store_id = $1 AND status IN ('draft', 'sent', 'partial')`,
      [storeId]
    ),
    pool.query(
      `SELECT COALESCE(SUM(stock_quantity * cost), 0) AS cost_value,
              COALESCE(SUM(stock_quantity * price), 0) AS retail_value,
              COUNT(*) AS product_count
       FROM products
       WHERE store_id = $1 AND active = true`,
      [storeId]
    ),
  ]);

  const predictions = computeBusinessPredictions(
    {
      todayIso,
      dailySales: dailySalesRes.rows,
      dailyExpenses: dailyExpensesRes.rows,
      products: productsRes.rows,
      categoriesRecent: categoriesRes.rows,
      customers: customersRes.rows,
      paymentMix: paymentMixRes.rows,
      pendingPoTotal: Number(pendingPoRes.rows[0]?.pending_total || 0),
      inventoryValuation: invValRes.rows[0],
    },
    { horizonDays }
  );

  // Optional grounded AI executive outlook if AI provider keys are configured
  let aiOutlook = null;
  if (req.query.ai !== '0') {
    aiOutlook = await aiPool.aiGenerateForecastOutlook({
      predictionSummary: {
        horizon_days: predictions.horizon_days,
        health_score: predictions.health_score,
        confidence: predictions.confidence,
        kpis: predictions.kpis,
        peak_day: predictions.seasonality.peak_day_name,
        top_stockout_risks: predictions.stockout_risks.slice(0, 5).map((s) => ({
          name: s.name,
          days_left: s.days_to_stockout,
          at_risk_revenue: s.at_risk_revenue,
        })),
        customer_outlook: predictions.customer_outlook,
      },
      language,
    });
  }

  res.json({
    ...predictions,
    ai_outlook: aiOutlook,
  });
});

// ---------------------------------------------------------------------------
// GET /api/reports/summary?from&to&group=day|week|month
// ---------------------------------------------------------------------------
router.get('/summary', requireAuth, requireManager, async (req, res) => {
  const { from, to } = dateRange(req.query);
  const group = GROUPS[req.query.group] || 'day';
  const params = [req.user.store_id, from, to];

  const [series, totals, cogs, expensesRes] = await Promise.all([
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
    pool.query(
      `SELECT COALESCE(SUM(amount), 0) AS total_expenses
       FROM expenses
       WHERE store_id = $1 AND ${localDate('created_at')} BETWEEN $2 AND $3`,
      params
    ),
  ]);

  const revenue = Number(totals.rows[0].revenue);
  const costOfGoods = Number(cogs.rows[0].cogs);
  const expensesTotal = Number(expensesRes.rows[0]?.total_expenses || 0);
  const grossProfit = revenue - costOfGoods;
  const netProfit = grossProfit - expensesTotal;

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
      gross_profit: grossProfit,
      expenses: expensesTotal,
      net_profit: netProfit,
      profit: grossProfit,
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
      `SELECT u.id AS seller_id, COALESCE(u.name, 'Unassigned') AS seller_name, COUNT(*) AS sales_count,
              COALESCE(SUM(s.total), 0) AS revenue, COALESCE(SUM(s.discount), 0) AS discount
       FROM sales s LEFT JOIN users u ON u.id = s.seller_id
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
  const limit = Math.max(1, Math.min(Number(req.query.limit) || 25, 100));
  const offset = Math.max(0, Number(req.query.offset) || 0);

  const filters = ['s.store_id = $1'];
  const params = [req.user.store_id];

  if (req.query.from) {
    if (!isValidIsoDate(String(req.query.from))) return res.status(400).json({ error: 'Invalid from date (expected YYYY-MM-DD)' });
    params.push(String(req.query.from).trim());
    filters.push(`${localDate('s.created_at')} >= $${params.length}`);
  }
  if (req.query.to) {
    if (!isValidIsoDate(String(req.query.to))) return res.status(400).json({ error: 'Invalid to date (expected YYYY-MM-DD)' });
    params.push(String(req.query.to).trim());
    filters.push(`${localDate('s.created_at')} <= $${params.length}`);
  }
  if (req.query.seller_id) {
    const sid = parsePositiveInt(req.query.seller_id);
    if (!sid) return res.status(400).json({ error: 'Invalid seller_id' });
    params.push(sid);
    filters.push(`s.seller_id = $${params.length}`);
  }
  if (req.query.payment_method) {
    params.push(req.query.payment_method);
    filters.push(`s.payment_method = $${params.length}`);
  }
  if (req.query.flagged === 'discount') {
    filters.push('s.discount_over_limit');
  }
  if (req.query.q) {
    params.push(`%${String(req.query.q).trim()}%`);
    filters.push(
      `(s.receipt_number ILIKE $${params.length} OR CAST(s.id AS TEXT) ILIKE $${params.length} OR s.customer_name ILIKE $${params.length} OR s.customer_phone ILIKE $${params.length} OR s.payment_reference ILIKE $${params.length})`
    );
  }
  const where = filters.join(' AND ');

  const [rows, count] = await Promise.all([
    pool.query(
      `SELECT s.id, s.local_id, s.receipt_number, s.subtotal, s.discount, s.total, s.payment_method,
              s.amount_paid, s.status, s.created_at, s.synced_at, s.customer_name, s.customer_phone,
              s.discount_over_limit,
              COALESCE(u.name, 'Unknown Seller') AS seller_name,
              (SELECT COUNT(*) FROM sale_items WHERE sale_id = s.id) AS item_count
       FROM sales s LEFT JOIN users u ON u.id = s.seller_id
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
  const saleId = parsePositiveInt(req.params.id);
  if (!saleId) return res.status(400).json({ error: 'Invalid sale ID' });
  const sale = await pool.query(
    `SELECT s.*, COALESCE(u.name, 'Unknown Seller') AS seller_name FROM sales s LEFT JOIN users u ON u.id = s.seller_id
     WHERE s.id = $1 AND s.store_id = $2`,
    [saleId, req.user.store_id]
  );
  if (!sale.rows[0]) return res.status(404).json({ error: 'Sale not found' });
  if (req.user.role === 'seller' && sale.rows[0].seller_id !== req.user.id) {
    return res.status(403).json({ error: 'You can only view your own sales' });
  }
  const items = await pool.query(
    `SELECT product_id, product_name, category_name, quantity, unit_price, subtotal
     FROM sale_items WHERE sale_id = $1 ORDER BY id ASC`,
    [saleId]
  );
  res.json({ ...sale.rows[0], items: items.rows });
});

module.exports = wrapRouter(router);
