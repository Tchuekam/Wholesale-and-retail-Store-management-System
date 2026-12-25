const express = require('express');
const pool = require('../db');
const { requireAuth, requireUserSession, requireManager } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');
const { applyStockMovement } = require('../lib/stock');
const { buildBriefing } = require('../lib/briefing');
const { computeBusinessPredictions } = require('../lib/predictions');
const { pointsForSale } = require('../lib/forecast');
const { linkCustomer } = require('./sync');
const { aiPool } = require('../lib/aiFallbackPool');
const { resolveExecutionPlan } = require('../lib/ai/credentialStore');
const { wrapRouter, parsePositiveInt, isValidIsoDate } = require('../middleware/asyncHandler');

const router = express.Router();

const receiptEditLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 100,
  message: 'Too many receipt edits. Please wait a moment and try again.',
});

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

/** Shared WHERE fragment: completed sales for this store inside [from, to] local dates. */
const COMPLETED = `COALESCE(s.status, 'completed') = 'completed'`;
const IN_RANGE = `s.store_id = $1 AND ${COMPLETED} AND ${localDate('s.created_at')} BETWEEN $2 AND $3`;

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
         FROM sales s WHERE s.store_id = $1 AND ${COMPLETED} AND ${localDate('s.created_at')} = ${today()}`,
        [storeId]
      ),
      pool.query(
        `SELECT COALESCE(SUM(si.cost_price * si.quantity), 0) AS cogs,
                COALESCE(SUM(si.quantity), 0) AS units_sold
         FROM sale_items si JOIN sales s ON s.id = si.sale_id
         WHERE s.store_id = $1 AND ${COMPLETED} AND ${localDate('s.created_at')} = ${today()}`,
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
         WHERE s.store_id = $1 AND ${COMPLETED} AND ${localDate('s.created_at')} = ${today()}
         GROUP BY si.product_name ORDER BY revenue DESC LIMIT 5`,
        [storeId]
      ),
      pool.query(
        `SELECT u.id AS seller_id, COALESCE(u.name, 'Unknown Seller') AS seller_name, COUNT(*) AS sales_count, COALESCE(SUM(s.total), 0) AS revenue
         FROM sales s LEFT JOIN users u ON u.id = s.seller_id
         WHERE s.store_id = $1 AND ${COMPLETED} AND ${localDate('s.created_at')} = ${today()}
         GROUP BY u.id, u.name ORDER BY revenue DESC`,
        [storeId]
      ),
      pool.query(
        `SELECT s.id, s.local_id, s.receipt_number, s.total, s.payment_method, s.created_at, COALESCE(u.name, 'Unknown Seller') AS seller_name,
                (SELECT COUNT(*) FROM sale_items WHERE sale_id = s.id) AS item_count
         FROM sales s LEFT JOIN users u ON u.id = s.seller_id
         WHERE s.store_id = $1 AND ${COMPLETED} ORDER BY s.created_at DESC LIMIT 8`,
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
         FROM sales s WHERE s.store_id = $1 AND ${COMPLETED} AND ${localDate('s.created_at')} = ${today()}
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
         WHERE s.store_id = $1 AND ${COMPLETED} AND ${localDate('s.created_at')} = ${today()}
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
    today_profit: netProfit,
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
         WHERE s.store_id = $1 AND ${COMPLETED} AND ${localDate('s.created_at')} >= (${today()} - interval '89 days')::date
         GROUP BY 1
       ) d
       LEFT JOIN (
         SELECT to_char(${localDate('s.created_at')}, 'YYYY-MM-DD') AS date,
                COALESCE(SUM(si.cost_price * si.quantity), 0) AS cogs,
                COALESCE(SUM(si.quantity), 0) AS units_sold
         FROM sale_items si JOIN sales s ON s.id = si.sale_id
         WHERE s.store_id = $1 AND ${COMPLETED} AND ${localDate('s.created_at')} >= (${today()} - interval '89 days')::date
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
              p.reorder_point, p.reorder_quantity, p.created_at,
              EXTRACT(EPOCH FROM (now() - p.created_at)) / 86400.0 AS age_days,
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
         WHERE s.store_id = $1 AND ${COMPLETED} AND si.product_id IS NOT NULL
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
       WHERE s.store_id = $1 AND ${COMPLETED} AND s.created_at >= now() - interval '28 days'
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
       FROM sales s
       WHERE s.store_id = $1 AND ${COMPLETED} AND s.created_at >= now() - interval '30 days'
       GROUP BY payment_method
       ORDER BY revenue DESC`,
      [storeId]
    ),
    pool.query(
      `SELECT COALESCE(SUM(GREATEST(0, (i.quantity_ordered - i.quantity_received) * i.unit_cost)), 0) AS pending_total
       FROM purchase_orders po
       JOIN purchase_order_items i ON i.purchase_order_id = po.id
       WHERE po.store_id = $1 AND po.status IN ('draft', 'sent', 'partial')`,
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
    // Same credential rules as the assistant: the caller's AI mode decides
    // whose key writes the outlook, and platform calls count against the
    // store's daily allowance. A BYOK-only user without a key gets no outlook.
    const outlookPlan = await resolveExecutionPlan({
      storeId: req.user.store_id,
      userId: req.user.id,
      purpose: 'chat',
      routingTier: 'fast',
      aiPool,
    }).catch(() => ({ mode: 'auto', storeId: req.user.store_id, steps: [], error: null }));
    aiOutlook = outlookPlan.error ? null : await aiPool.aiGenerateForecastOutlook({
      plan: outlookPlan,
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
  const limit = Math.max(1, Math.min(Math.floor(Number(req.query.limit) || 25), 100));
  const offset = Math.max(0, Math.floor(Number(req.query.offset) || 0));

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
              s.amount_paid, s.payment_reference, s.status, s.created_at, s.synced_at, s.updated_at,
              s.edit_reason, s.customer_name, s.customer_phone, s.discount_over_limit,
              COALESCE(u.name, 'Unknown Seller') AS seller_name,
              eu.name AS edited_by_name,
              (SELECT COUNT(*) FROM sale_items WHERE sale_id = s.id) AS item_count
       FROM sales s
       LEFT JOIN users u ON u.id = s.seller_id
       LEFT JOIN users eu ON eu.id = s.edited_by
       WHERE ${where}
       ORDER BY s.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    ),
    pool.query(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(s.total) FILTER (WHERE s.status <> 'voided'), 0) AS revenue
       FROM sales s WHERE ${where}`,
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
router.get('/my-sales', requireAuth, requireUserSession, async (req, res) => {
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
  const activeRows = rows.filter((r) => r.status !== 'voided');
  res.json({
    sales: rows,
    total_today: activeRows.reduce((sum, r) => sum + Number(r.total), 0),
    count_today: activeRows.length,
  });
});

// GET /api/reports/sales/:id — one transaction with its lines (receipt detail).
// Sellers may only open their own and never receive wholesale cost_price.
router.get('/sales/:id', requireAuth, requireUserSession, async (req, res) => {
  const saleId = parsePositiveInt(req.params.id);
  if (!saleId) return res.status(400).json({ error: 'Invalid sale ID' });
  const sale = await pool.query(
    `SELECT s.*, COALESCE(u.name, 'Unknown Seller') AS seller_name, eu.name AS edited_by_name
     FROM sales s
     LEFT JOIN users u ON u.id = s.seller_id
     LEFT JOIN users eu ON eu.id = s.edited_by
     WHERE s.id = $1 AND s.store_id = $2`,
    [saleId, req.user.store_id]
  );
  if (!sale.rows[0]) return res.status(404).json({ error: 'Sale not found' });
  const isManagerOrAdmin = req.user.role === 'admin' || req.user.role === 'manager';
  if (!isManagerOrAdmin && Number(sale.rows[0].seller_id) !== Number(req.user.id)) {
    return res.status(403).json({ error: 'You can only view your own sales' });
  }
  const items = await pool.query(
    `SELECT id, product_id, product_name, category_name, quantity, unit_price, cost_price, subtotal
     FROM sale_items WHERE sale_id = $1 ORDER BY id ASC`,
    [saleId]
  );
  const safeItems = isManagerOrAdmin
    ? items.rows
    : items.rows.map(({ cost_price: _omit, ...rest }) => rest);
  res.json({ ...sale.rows[0], items: safeItems });
});

// PUT /api/reports/sales/:id — Edit an already-saved receipt/sale safely.
// Atomically reconciles inventory stock deltas, linked customer spend, and
// writes a full before/after audit trail in `audit_logs`.
router.put('/sales/:id', requireAuth, requireManager, receiptEditLimiter, async (req, res) => {
  const saleId = parsePositiveInt(req.params.id);
  if (!saleId) return res.status(400).json({ error: 'Invalid sale ID' });

  const storeId = req.user.store_id;
  const userId = req.user.id;
  const body = req.body || {};

  const VALID_METHODS = ['cash', 'momo', 'om', 'card', 'credit', 'other'];
  const MAX_MONEY = 999999999.99;
  const MAX_QTY = 1000000;
  const clamp = (v, fb = 0) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(Math.round(n * 100) / 100, MAX_MONEY)) : fb;
  };
  const cleanText = (v, max) => {
    if (typeof v !== 'string') return null;
    const s = v.replace(/\s+/g, ' ').trim().slice(0, max);
    return s || null;
  };

  if (!Array.isArray(body.items) || body.items.length === 0) {
    return res.status(400).json({ error: 'Receipt must contain at least one item' });
  }
  if (body.items.length > 200) {
    return res.status(400).json({ error: 'Too many line items (maximum 200)' });
  }

  const nextItems = [];
  for (const raw of body.items) {
    const name = cleanText(raw?.product_name, 200);
    const rawQty = Number(raw?.quantity);
    if (!name || !Number.isFinite(rawQty) || rawQty <= 0) continue;
    const roundedQty = Math.round(Math.min(rawQty, MAX_QTY) * 100) / 100;
    if (roundedQty <= 0) continue;
    const unitPrice = clamp(raw?.unit_price, 0);
    const subtotal = clamp(Math.round(unitPrice * roundedQty * 100) / 100, 0);
    const pid = Number.isInteger(Number(raw?.product_id)) && Number(raw?.product_id) > 0 ? Number(raw.product_id) : null;
    nextItems.push({
      product_id: pid,
      product_name: name,
      category_name: cleanText(raw?.category_name, 100),
      quantity: roundedQty,
      unit_price: unitPrice,
      cost_price:
        raw?.cost_price !== undefined && raw?.cost_price !== null && raw?.cost_price !== ''
          ? clamp(raw.cost_price, 0)
          : null,
      subtotal,
    });
  }
  if (nextItems.length === 0) {
    return res.status(400).json({ error: 'At least one item with positive quantity is required' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const saleRes = await client.query(
      `SELECT * FROM sales WHERE id = $1 AND store_id = $2 FOR UPDATE`,
      [saleId, storeId]
    );
    const existingSale = saleRes.rows[0];
    if (!existingSale) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Sale not found' });
    }
    if (existingSale.status && existingSale.status !== 'completed') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `Cannot edit a sale with status '${existingSale.status}'` });
    }

    const oldItemsRes = await client.query(
      `SELECT id, product_id, product_name, category_name, quantity, unit_price, cost_price, subtotal
       FROM sale_items WHERE sale_id = $1 ORDER BY id ASC`,
      [saleId]
    );
    const oldItems = oldItemsRes.rows;

    // Validate all referenced product_ids belong to this store and fetch cost/floor/category
    const referencedIds = [
      ...new Set([
        ...oldItems.map((i) => (i.product_id ? Number(i.product_id) : null)).filter(Boolean),
        ...nextItems.map((i) => i.product_id).filter(Boolean),
      ]),
    ];
    const prodMap = new Map();
    if (referencedIds.length > 0) {
      const prodRes = await client.query(
        `SELECT p.id, p.cost, p.min_price, c.name AS category_name
         FROM products p LEFT JOIN categories c ON c.id = p.category_id
         WHERE p.id = ANY($1::int[]) AND p.store_id = $2`,
        [referencedIds, storeId]
      );
      for (const r of prodRes.rows) prodMap.set(Number(r.id), r);
    }

    // Preserve historical cost_price for items already on the receipt (including unlinked lines)
    const oldCostByProduct = new Map();
    const oldCostByName = new Map();
    const oldQtyByProduct = new Map();
    for (const oi of oldItems) {
      const pid = oi.product_id ? Number(oi.product_id) : null;
      const cVal = Number(oi.cost_price ?? 0);
      if (oi.product_name && !oldCostByName.has(oi.product_name.toLowerCase())) {
        oldCostByName.set(oi.product_name.toLowerCase(), cVal);
      }
      if (pid && prodMap.has(pid)) {
        oldQtyByProduct.set(pid, (oldQtyByProduct.get(pid) || 0) + Number(oi.quantity));
        if (!oldCostByProduct.has(pid)) oldCostByProduct.set(pid, cVal);
      }
    }

    const newQtyByProduct = new Map();
    for (const ni of nextItems) {
      if (ni.product_id && prodMap.has(ni.product_id)) {
        newQtyByProduct.set(ni.product_id, (newQtyByProduct.get(ni.product_id) || 0) + ni.quantity);
      } else {
        ni.product_id = null;
      }
    }

    // Check actual net stock previously moved by this sale so editing an
    // oversold/clamped receipt never creates phantom inventory out of thin air.
    const movedRes = await client.query(
      `SELECT product_id, COALESCE(SUM(quantity), 0) AS net_moved
       FROM stock_movements WHERE store_id = $1 AND sale_id = $2
       GROUP BY product_id`,
      [storeId, saleId]
    );
    const actualDeductedByProduct = new Map(
      movedRes.rows.map((r) => [Number(r.product_id), Math.max(0, -Number(r.net_moved || 0))])
    );

    // Reconcile stock ledger per product in deterministic sorted order to prevent deadlocks.
    const stockDeltas = [];
    const allProductIds = [...new Set([...oldQtyByProduct.keys(), ...newQtyByProduct.keys()])].sort((a, b) => a - b);
    for (const pid of allProductIds) {
      const oldQ = oldQtyByProduct.get(pid) || 0;
      const newQ = newQtyByProduct.get(pid) || 0;
      const rawDelta = Math.round((oldQ - newQ) * 100) / 100;
      if (Math.abs(rawDelta) < 0.001) continue;
      const maxReturnable = actualDeductedByProduct.has(pid) ? actualDeductedByProduct.get(pid) : oldQ;
      const delta = rawDelta > 0 ? Math.min(rawDelta, maxReturnable) : rawDelta;
      if (Math.abs(delta) < 0.001) continue;
      await applyStockMovement(client, {
        productId: pid,
        storeId,
        type: delta > 0 ? 'return' : 'sale',
        quantity: delta,
        note: `Receipt ${existingSale.receipt_number || `#${saleId}`} edited (${oldQ} -> ${newQ})`,
        userId,
        saleId,
      });
      stockDeltas.push({ product_id: pid, old_qty: oldQ, new_qty: newQ, delta });
    }

    const subtotal = clamp(nextItems.reduce((s, i) => s + i.subtotal, 0), 0);
    const discount = Math.min(clamp(body.discount ?? existingSale.discount, 0), subtotal);
    const total = clamp(Math.max(0, subtotal - discount), 0);
    const paymentMethod = VALID_METHODS.includes(body.payment_method)
      ? body.payment_method
      : existingSale.payment_method;
    const amountPaid = body.amount_paid !== undefined && body.amount_paid !== null && body.amount_paid !== ''
      ? clamp(body.amount_paid, total)
      : Math.max(total, Number(existingSale.amount_paid ?? total));
    const customerName =
      body.customer_name !== undefined ? cleanText(body.customer_name, 120) : existingSale.customer_name;
    const customerPhone =
      body.customer_phone !== undefined ? cleanText(body.customer_phone, 40) : existingSale.customer_phone;
    const paymentReference =
      body.payment_reference !== undefined ? cleanText(body.payment_reference, 120) : existingSale.payment_reference;
    const editReason = cleanText(body.edit_reason, 240);

    // Recompute discount_over_limit against the original seller's limit rather
    // than blindly clearing an audit flag during non-discount edits.
    let nextDiscountOverLimit = Boolean(existingSale.discount_over_limit);
    if (existingSale.seller_id) {
      const sRes = await client.query('SELECT role, max_discount_percent FROM users WHERE id = $1', [
        existingSale.seller_id,
      ]);
      const seller = sRes.rows[0];
      if (seller) {
        const maxPct = seller.role === 'admin' || seller.role === 'manager' ? 100 : Number(seller.max_discount_percent ?? 0);
        const maxAllowed = Math.round(((subtotal * maxPct) / 100) * 100) / 100;
        nextDiscountOverLimit = discount > maxAllowed + 0.005;
      }
    }

    // Replace line items cleanly
    await client.query('DELETE FROM sale_items WHERE sale_id = $1', [saleId]);
    const savedItems = [];
    for (const ni of nextItems) {
      const prod = ni.product_id ? prodMap.get(ni.product_id) : null;
      const floor = prod?.min_price != null ? Number(prod.min_price) : null;
      const belowFloor = floor != null && ni.unit_price < floor - 0.001;
      const resolvedCost =
        ni.cost_price !== null
          ? ni.cost_price
          : ni.product_id && oldCostByProduct.has(ni.product_id)
            ? oldCostByProduct.get(ni.product_id)
            : oldCostByName.has(ni.product_name.toLowerCase())
              ? oldCostByName.get(ni.product_name.toLowerCase())
              : prod?.cost != null
                ? Number(prod.cost)
                : 0;
      const resolvedCategory = ni.category_name || prod?.category_name || null;

      const ins = await client.query(
        `INSERT INTO sale_items
           (sale_id, product_id, product_name, category_name, quantity, unit_price,
            cost_price, subtotal, min_price, below_min_price)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         RETURNING id, product_id, product_name, category_name, quantity, unit_price, cost_price, subtotal`,
        [
          saleId,
          ni.product_id,
          ni.product_name,
          resolvedCategory,
          ni.quantity,
          ni.unit_price,
          resolvedCost,
          ni.subtotal,
          floor,
          belowFloor,
        ]
      );
      savedItems.push(ins.rows[0]);
    }

    const updRes = await client.query(
      `UPDATE sales
       SET subtotal = $1,
           discount = $2,
           total = $3,
           payment_method = $4,
           amount_paid = $5,
           payment_reference = $6,
           customer_name = $7,
           customer_phone = $8,
           discount_over_limit = $9,
           updated_at = now(),
           edited_by = $10,
           edit_reason = $11
       WHERE id = $12 AND store_id = $13
       RETURNING *`,
      [
        subtotal,
        discount,
        total,
        paymentMethod,
        amountPaid,
        paymentReference,
        customerName,
        customerPhone,
        nextDiscountOverLimit,
        userId,
        editReason,
        saleId,
        storeId,
      ]
    );

    // Keep linked customer spend AND loyalty points accurate across total/phone edits
    const storeRow = await client.query(
      'SELECT loyalty_enabled, loyalty_points_per_currency FROM stores WHERE id = $1',
      [storeId]
    );
    const storeSettings = storeRow.rows[0] || null;
    const oldPhone = existingSale.customer_phone || null;
    const phoneChanged = (oldPhone || '') !== (customerPhone || '');
    const oldTotal = Number(existingSale.total || 0);
    const totalDelta = Math.round((total - oldTotal) * 100) / 100;

    if (phoneChanged) {
      if (existingSale.customer_id) {
        await client.query(
          `UPDATE customers
           SET total_spent = GREATEST(0, total_spent - $1),
               visit_count = GREATEST(0, visit_count - 1)
           WHERE id = $2 AND store_id = $3`,
          [oldTotal, existingSale.customer_id, storeId]
        );
        const earnedRes = await client.query(
          `SELECT COALESCE(SUM(points), 0) AS net_pts FROM loyalty_events WHERE store_id = $1 AND sale_id = $2`,
          [storeId, saleId]
        );
        const prevPts = Number(earnedRes.rows[0]?.net_pts || 0);
        if (prevPts > 0) {
          const bal = await client.query(
            `UPDATE customers SET loyalty_points = GREATEST(0, loyalty_points - $1) WHERE id = $2 AND store_id = $3 RETURNING loyalty_points`,
            [prevPts, existingSale.customer_id, storeId]
          );
          if (bal.rows[0]) {
            await client.query(
              `INSERT INTO loyalty_events (store_id, customer_id, sale_id, points, type, note, balance_after, created_by)
               VALUES ($1,$2,$3,$4,'adjustment',$5,$6,$7)`,
              [storeId, existingSale.customer_id, saleId, -prevPts, 'Receipt customer changed', bal.rows[0].loyalty_points, userId]
            );
          }
        }
        await client.query('UPDATE sales SET customer_id = NULL WHERE id = $1', [saleId]);
        updRes.rows[0].customer_id = null;
      }
      if (customerPhone) {
        const linkedId = await linkCustomer(client, {
          storeId,
          saleId,
          name: customerName,
          phone: customerPhone,
          total,
          store: storeSettings,
          saleCreatedAt: existingSale.created_at,
        });
        updRes.rows[0].customer_id = linkedId;
      }
    } else if (existingSale.customer_id && Math.abs(totalDelta) >= 0.01) {
      await client.query(
        `UPDATE customers SET total_spent = GREATEST(0, total_spent + $1) WHERE id = $2 AND store_id = $3`,
        [totalDelta, existingSale.customer_id, storeId]
      );
      if (storeSettings?.loyalty_enabled) {
        const earnedRes = await client.query(
          `SELECT COALESCE(SUM(points), 0) AS net_pts FROM loyalty_events WHERE store_id = $1 AND sale_id = $2`,
          [storeId, saleId]
        );
        const prevPts = Number(earnedRes.rows[0]?.net_pts || 0);
        const targetPts = pointsForSale(total, storeSettings);
        const ptsDelta = Math.round((targetPts - prevPts) * 100) / 100;
        if (Math.abs(ptsDelta) >= 0.01) {
          const bal = await client.query(
            `UPDATE customers SET loyalty_points = GREATEST(0, loyalty_points + $1) WHERE id = $2 AND store_id = $3 RETURNING loyalty_points`,
            [ptsDelta, existingSale.customer_id, storeId]
          );
          if (bal.rows[0]) {
            await client.query(
              `INSERT INTO loyalty_events (store_id, customer_id, sale_id, points, type, note, balance_after, created_by)
               VALUES ($1,$2,$3,$4,'adjustment',$5,$6,$7)`,
              [storeId, existingSale.customer_id, saleId, ptsDelta, 'Receipt edited', bal.rows[0].loyalty_points, userId]
            );
          }
        }
      }
    }

    // Immutable audit trail of receipt correction
    await client.query(
      `INSERT INTO audit_logs (store_id, user_id, action, details)
       VALUES ($1, $2, 'sale_edited', $3)`,
      [
        storeId,
        userId,
        JSON.stringify({
          sale_id: saleId,
          receipt_number: existingSale.receipt_number,
          reason: editReason,
          before: {
            subtotal: Number(existingSale.subtotal),
            discount: Number(existingSale.discount),
            total: Number(existingSale.total),
            payment_method: existingSale.payment_method,
            item_count: oldItems.length,
          },
          after: {
            subtotal,
            discount,
            total,
            payment_method: paymentMethod,
            item_count: savedItems.length,
          },
          stock_deltas: stockDeltas,
        }),
      ]
    );

    const namesRes = await client.query(
      `SELECT COALESCE(u.name, 'Unknown Seller') AS seller_name, eu.name AS edited_by_name
       FROM sales s
       LEFT JOIN users u ON u.id = s.seller_id
       LEFT JOIN users eu ON eu.id = s.edited_by
       WHERE s.id = $1`,
      [saleId]
    );

    await client.query('COMMIT');
    res.json({
      ...updRes.rows[0],
      seller_name: namesRes.rows[0]?.seller_name || 'Unknown Seller',
      edited_by_name: namesRes.rows[0]?.edited_by_name || null,
      items: savedItems,
      stock_deltas: stockDeltas,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
});

module.exports = wrapRouter(router);
