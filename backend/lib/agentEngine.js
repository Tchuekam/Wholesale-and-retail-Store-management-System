/**
 * MAGIDA OMNIPRESENT AI AGENT ENGINE
 *
 * Turns MAGIDA's Copilot into a full-capability, store-isolated autonomous agent
 * that can inspect live store data, perform real operational tasks, research
 * the web, generate print-ready PDF/HTML, CSV, Markdown & WhatsApp documents,
 * perform retail math, and navigate anywhere inside the app.
 *
 * Security & Reliability:
 *   - Every tool runs strictly scoped to `ctx.storeId` with parameterized SQL.
 *   - Admin-only tools enforce `ctx.role === 'admin'`.
 *   - High-impact mutations return a server-signed confirmation token for
 *     explicit user approval (`POST /api/agent/confirm`) before executing.
 *   - Multi-provider, multi-key, multi-model fallback cascade ensures free-tier
 *     quotas never block the user — plus a deterministic local offline router
 *     when every cloud provider is unavailable or unconfigured.
 */

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('../db');
const { aiPool } = require('./aiFallbackPool');
const { applyStockMovement, signedQuantity } = require('./stock');
const { buildBriefing } = require('./briefing');
const forecast = require('./forecast');
const { computeBusinessPredictions } = require('./predictions');
const { performWebResearch } = require('./webResearch');
const { generateArtifact } = require('./documentGenerator');
const { executeAdvancedTool, listStoreMemories } = require('./agentAdvancedTools');
const { STORE_TZ: TZ, storeToday } = require('./storeTime');
const { pinProblem } = require('./pinPolicy');
const { JWT_SECRET } = require('../middleware/auth');

const localDate = (col) => `(${col} AT TIME ZONE '${TZ}')::date`;
const todaySql = () => `(now() AT TIME ZONE '${TZ}')::date`;
const MAX_AGENT_STEPS = 6;

const VALID_NAV_ROUTES = new Set([
  '/admin',
  '/admin/copilot',
  '/admin/products',
  '/admin/inventory',
  '/admin/vision',
  '/admin/sales',
  '/admin/reports',
  '/admin/purchasing',
  '/admin/dues',
  '/admin/customers',
  '/admin/sellers',
  '/admin/connection',
  '/admin/backup',
  '/admin/settings',
  '/pos',
]);

const SKILLS_CATALOG = [
  { id: 'analytics', category: 'Intelligence', name: 'Store Overview & Period Comparisons', description: 'Live revenue, profit, COGS, top sellers, period growth comparisons, Z-Report, and receipt lookup.' },
  { id: 'forensics', category: 'Audit', name: 'Fraud, Loss & Anomaly Detection', description: 'Scan below-floor sales, excessive discounts, damage/loss shrinkage, negative margins, and audit logs.' },
  { id: 'merchandising', category: 'Intelligence', name: 'Basket Pairs, Peak Hours & ABC Pareto', description: 'Market-basket co-purchase pairs, hourly & weekday sales heatmaps, category margins, and ABC inventory tiers.' },
  { id: 'predictions', category: 'Intelligence', name: 'Forecasting & What-If Simulator', description: '7/30/90-day forecasts, health score, stockout & churn predictions, and price/cost/expense simulations.' },
  { id: 'multistore', category: 'Empire', name: 'Multi-Store & Readiness Audit', description: 'Compare all your linked branches side by side, generate empire reports, and score store readiness.' },
  { id: 'catalog', category: 'Catalog', name: 'Catalog, Bulk Import & Promo Bundles', description: 'Create/update products, bulk import from CSV/text, preview bulk price updates, and design combo posters.' },
  { id: 'inventory', category: 'Inventory', name: 'Stock Ledger, Auto-POs & Receiving', description: 'Adjust stock, inspect ledger history, auto-draft supplier POs, send/receive POs straight into stock.' },
  { id: 'customers', category: 'Customers', name: 'CRM, Loyalty & WhatsApp Campaigns', description: 'Segment VIP & at-risk clients, adjust points, launch campaigns with personalized wa.me links.' },
  { id: 'finance', category: 'Finance', name: 'Expenses, Dues & Live Currency FX', description: 'Log operating expenses, manage supplier payables & credit, record payments, and convert live FX rates.' },
  { id: 'multimodal', category: 'Vision', name: 'Photo, Receipt & File Analysis', description: 'Attach supplier receipts, shelf photos, product images, or CSV/text files directly in chat.' },
  { id: 'web_search', category: 'Research', name: 'Deep Research & Web Page Reader', description: 'Multi-angle online research with Google Search grounding, DuckDuckGo, Wikipedia, and safe HTTPS page reading.' },
  { id: 'documents', category: 'Documents', name: 'Executive PDF Packs, Posters & RFQs', description: 'Generate chart-rich Executive Reviews, Multi-Store PDFs, Promo Posters, Supplier RFQs, Invoices & Excel CSVs.' },
  { id: 'memory', category: 'Memory', name: 'Store Memory, Staff & Device Control', description: 'Remember permanent store rules across chats, manage staff accounts, inspect/revoke paired POS devices.' },
];

function splitKeys(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
}

async function getStoreAiKeys(storeId) {
  try {
    const r = await pool.query('SELECT vision_gemini_key, vision_groq_key FROM stores WHERE id = $1', [storeId]);
    const row = r.rows[0] || {};
    return {
      extraGeminiKeys: splitKeys(row.vision_gemini_key),
      extraGroqKeys: splitKeys(row.vision_groq_key),
    };
  } catch (err) {
    if (err?.code === '42703') return { extraGeminiKeys: [], extraGroqKeys: [] };
    throw err;
  }
}

async function getStoreProfile(storeId) {
  const r = await pool.query(
    'SELECT id, name, address, phone, email, currency, receipt_footer, momo_number, om_number, loyalty_enabled FROM stores WHERE id = $1',
    [storeId]
  );
  return r.rows[0] || { id: storeId, name: 'MAGIDA Store', currency: 'XAF' };
}

function logAgentAudit(storeId, userId, tool, details) {
  pool
    .query(
      "INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, 'ai_agent_action', $3)",
      [storeId, userId || null, JSON.stringify({ tool, ...details })]
    )
    .catch(() => {});
}

function signConfirmToken({ storeId, userId, role, tool, args, summary }) {
  return jwt.sign(
    {
      type: 'magida_agent_confirm',
      jti: crypto.randomUUID(),
      store_id: storeId,
      user_id: userId,
      role,
      tool,
      args,
      summary,
    },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '15m' }
  );
}

function verifyConfirmToken(token) {
  if (typeof token !== 'string' || !token.trim()) return null;
  try {
    const payload = jwt.verify(token.trim(), JWT_SECRET, { algorithms: ['HS256'] });
    if (payload?.type !== 'magida_agent_confirm' || !payload.tool || !payload.store_id) return null;
    return payload;
  } catch {
    return null;
  }
}

function periodDays(period) {
  switch (String(period || 'today').toLowerCase()) {
    case 'today': return { today: true, label: 'Today', days: 1 };
    case 'yesterday': return { offset: 1, label: 'Yesterday', days: 1 };
    case 'week':
    case '7d': return { days: 7, label: 'Last 7 days' };
    case 'month':
    case '30d': return { days: 30, label: 'Last 30 days' };
    case 'quarter':
    case '90d': return { days: 90, label: 'Last 90 days' };
    case 'year':
    case '365d': return { days: 365, label: 'Last 365 days' };
    default: return { days: Math.max(1, Math.min(365, Number(period) || 7)), label: 'Recent period' };
  }
}

function sqlDateWhere(p, col = 's.created_at') {
  if (p.today) return `${localDate(col)} = ${todaySql()}`;
  if (p.offset) return `${localDate(col)} = ${todaySql()} - ${Number(p.offset)}::int`;
  return `${localDate(col)} > ${todaySql()} - ${Number(p.days)}::int`;
}

async function resolveCategoryId(client, storeId, categoryName) {
  const clean = String(categoryName || '').trim().slice(0, 80);
  if (!clean) return null;
  const existing = await client.query(
    'SELECT id FROM categories WHERE store_id = $1 AND lower(name) = lower($2) LIMIT 1',
    [storeId, clean]
  );
  if (existing.rows[0]) return existing.rows[0].id;
  const ins = await client.query(
    'INSERT INTO categories (store_id, name) VALUES ($1, $2) RETURNING id',
    [storeId, clean]
  );
  return ins.rows[0].id;
}

// =============================================================================
// Tool Implementations (strictly scoped to ctx.storeId)
// =============================================================================

async function executeTool(toolName, rawArgs, ctx, { confirmed = false } = {}) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const { storeId, userId, role, language } = ctx;

  switch (toolName) {
    // -------------------------------------------------------------------------
    // ANALYTICS & INTELLIGENCE
    // -------------------------------------------------------------------------
    case 'get_store_overview': {
      const p = periodDays(args.period || 'today');
      const [sales, cogs, expenses, dues, stock, payMethods] = await Promise.all([
        pool.query(
          `SELECT COALESCE(SUM(total),0) AS revenue, COUNT(*) AS sales_count, COALESCE(SUM(discount),0) AS discounts
           FROM sales s WHERE s.store_id = $1 AND ${sqlDateWhere(p)}`,
          [storeId]
        ),
        pool.query(
          `SELECT COALESCE(SUM(si.cost_price * si.quantity),0) AS cogs
           FROM sale_items si JOIN sales s ON s.id = si.sale_id
           WHERE s.store_id = $1 AND ${sqlDateWhere(p)}`,
          [storeId]
        ),
        pool.query(
          `SELECT COALESCE(SUM(amount),0) AS total, COUNT(*) AS count
           FROM expenses s WHERE s.store_id = $1 AND ${sqlDateWhere(p)}`,
          [storeId]
        ),
        pool.query(
          `SELECT due_type, COALESCE(SUM(balance_due),0) AS remaining, COUNT(*) AS count
           FROM dues WHERE store_id = $1 AND status IN ('unpaid','partial') GROUP BY due_type`,
          [storeId]
        ).catch(() => ({ rows: [] })),
        pool.query(
          `SELECT COUNT(*) AS active_products,
                  COALESCE(SUM(stock_quantity * COALESCE(cost, 0)), 0) AS cost_value,
                  COALESCE(SUM(stock_quantity * price), 0) AS retail_value,
                  COUNT(*) FILTER (WHERE stock_quantity <= low_stock_threshold) AS low_stock_count,
                  COUNT(*) FILTER (WHERE stock_quantity <= 0) AS out_of_stock_count
           FROM products WHERE store_id = $1 AND active = true`,
          [storeId]
        ),
        pool.query(
          `SELECT payment_method, COALESCE(SUM(total),0) AS total, COUNT(*) AS count
           FROM sales s WHERE s.store_id = $1 AND ${sqlDateWhere(p)} GROUP BY payment_method ORDER BY total DESC`,
          [storeId]
        ),
      ]);
      const revenue = Number(sales.rows[0].revenue);
      const grossProfit = revenue - Number(cogs.rows[0].cogs);
      const expenseTotal = Number(expenses.rows[0].total);
      return {
        period: p.label,
        currency: ctx.store.currency,
        revenue,
        sales_count: Number(sales.rows[0].sales_count),
        discounts: Number(sales.rows[0].discounts),
        gross_profit: grossProfit,
        expenses: expenseTotal,
        net_profit: grossProfit - expenseTotal,
        payment_breakdown: payMethods.rows,
        inventory: stock.rows[0],
        open_dues: dues.rows,
      };
    }

    case 'get_sales_report': {
      const p = periodDays(args.period || 'week');
      const [top, sellers, daily] = await Promise.all([
        pool.query(
          `SELECT si.product_name, SUM(si.quantity) AS units, SUM(si.subtotal) AS revenue,
                  SUM(si.subtotal - si.cost_price * si.quantity) AS profit
           FROM sale_items si JOIN sales s ON s.id = si.sale_id
           WHERE s.store_id = $1 AND ${sqlDateWhere(p)}
           GROUP BY si.product_name ORDER BY revenue DESC LIMIT 12`,
          [storeId]
        ),
        pool.query(
          `SELECT COALESCE(u.name, 'Unknown') AS seller, COUNT(*) AS sales_count, COALESCE(SUM(s.total),0) AS revenue
           FROM sales s LEFT JOIN users u ON u.id = s.seller_id
           WHERE s.store_id = $1 AND ${sqlDateWhere(p)}
           GROUP BY COALESCE(u.name, 'Unknown') ORDER BY revenue DESC`,
          [storeId]
        ),
        pool.query(
          `SELECT ${localDate('s.created_at')}::text AS day, COUNT(*) AS count, COALESCE(SUM(s.total),0) AS revenue
           FROM sales s WHERE s.store_id = $1 AND ${sqlDateWhere(p)}
           GROUP BY day ORDER BY day DESC LIMIT 14`,
          [storeId]
        ),
      ]);
      return { period: p.label, currency: ctx.store.currency, top_products: top.rows, sellers: sellers.rows, daily_trend: daily.rows };
    }

    case 'get_predictions': {
      const horizonDays = [7, 30, 90].includes(Number(args.horizon)) ? Number(args.horizon) : 30;
      const todayIso = storeToday();
      const [dailySalesRes, dailyExpensesRes, productsRes, categoriesRes, customersRes, paymentMixRes, pendingPoRes, invValRes] =
        await Promise.all([
          pool.query(
            `SELECT d.date, d.sales_count, d.revenue, d.discount,
                    COALESCE(c.cogs, 0) AS cogs, COALESCE(c.units_sold, 0) AS units_sold
             FROM (
               SELECT to_char(${localDate('s.created_at')}, 'YYYY-MM-DD') AS date,
                      COUNT(*) AS sales_count, COALESCE(SUM(s.total), 0) AS revenue,
                      COALESCE(SUM(s.discount), 0) AS discount
               FROM sales s WHERE s.store_id = $1 AND ${localDate('s.created_at')} >= (${todaySql()} - interval '89 days')::date
               GROUP BY 1
             ) d
             LEFT JOIN (
               SELECT to_char(${localDate('s.created_at')}, 'YYYY-MM-DD') AS date,
                      COALESCE(SUM(si.cost_price * si.quantity), 0) AS cogs, COALESCE(SUM(si.quantity), 0) AS units_sold
               FROM sale_items si JOIN sales s ON s.id = si.sale_id
               WHERE s.store_id = $1 AND ${localDate('s.created_at')} >= (${todaySql()} - interval '89 days')::date
               GROUP BY 1
             ) c ON c.date = d.date ORDER BY d.date ASC`,
            [storeId]
          ),
          pool.query(
            `SELECT to_char(${localDate('e.created_at')}, 'YYYY-MM-DD') AS date, COALESCE(SUM(e.amount), 0) AS amount
             FROM expenses e WHERE e.store_id = $1 AND ${localDate('e.created_at')} >= (${todaySql()} - interval '89 days')::date
             GROUP BY 1 ORDER BY 1 ASC`,
            [storeId]
          ),
          pool.query(
            `SELECT p.id, p.name, p.unit, p.price, p.cost, p.stock_quantity, p.low_stock_threshold,
                    p.supplier_id, sup.name AS supplier_name, COALESCE(sup.lead_time_days, 3) AS lead_time_days,
                    p.reorder_point, p.reorder_quantity, COALESCE(cat.name, 'Uncategorised') AS category_name,
                    COALESCE(v.units_14d, 0) AS units_sold_window,
                    CASE WHEN v.last_sale_at IS NULL THEN NULL ELSE EXTRACT(EPOCH FROM (now() - v.last_sale_at)) / 86400.0 END AS days_since_last_sale
             FROM products p
             LEFT JOIN categories cat ON cat.id = p.category_id
             LEFT JOIN suppliers sup ON sup.id = p.supplier_id
             LEFT JOIN (
               SELECT si.product_id, SUM(CASE WHEN s.created_at >= now() - interval '14 days' THEN si.quantity ELSE 0 END) AS units_14d,
                      MAX(s.created_at) AS last_sale_at
               FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE s.store_id = $1 AND si.product_id IS NOT NULL
               GROUP BY si.product_id
             ) v ON v.product_id = p.id WHERE p.store_id = $1 AND p.active = true`,
            [storeId]
          ),
          pool.query(
            `SELECT COALESCE(si.category_name, cat.name, 'Uncategorised') AS category_name,
                    COALESCE(SUM(CASE WHEN s.created_at >= now() - interval '14 days' THEN si.subtotal ELSE 0 END), 0) AS revenue_recent_14d,
                    COALESCE(SUM(CASE WHEN s.created_at >= now() - interval '28 days' AND s.created_at < now() - interval '14 days' THEN si.subtotal ELSE 0 END), 0) AS revenue_prev_14d,
                    COALESCE(SUM(CASE WHEN s.created_at >= now() - interval '14 days' THEN si.quantity ELSE 0 END), 0) AS units_recent_14d
             FROM sale_items si JOIN sales s ON s.id = si.sale_id
             LEFT JOIN products p ON p.id = si.product_id LEFT JOIN categories cat ON cat.id = p.category_id
             WHERE s.store_id = $1 AND s.created_at >= now() - interval '28 days' GROUP BY 1`,
            [storeId]
          ),
          pool.query(
            `SELECT id, name, phone, total_spent, visit_count, last_purchase_at,
                    CASE WHEN last_purchase_at IS NULL THEN NULL ELSE EXTRACT(EPOCH FROM (now() - last_purchase_at)) / 86400.0 END AS days_since_last_purchase
             FROM customers WHERE store_id = $1 AND active = true`,
            [storeId]
          ),
          pool.query(
            `SELECT payment_method, COUNT(*) AS sales_count, COALESCE(SUM(total), 0) AS revenue
             FROM sales WHERE store_id = $1 AND created_at >= now() - interval '30 days' GROUP BY payment_method ORDER BY revenue DESC`,
            [storeId]
          ),
          pool.query(
            `SELECT COALESCE(SUM(expected_total), 0) AS pending_total FROM purchase_orders
             WHERE store_id = $1 AND status IN ('draft', 'sent', 'partial')`,
            [storeId]
          ),
          pool.query(
            `SELECT COALESCE(SUM(stock_quantity * cost), 0) AS cost_value, COALESCE(SUM(stock_quantity * price), 0) AS retail_value,
                    COUNT(*) AS product_count FROM products WHERE store_id = $1 AND active = true`,
            [storeId]
          ),
        ]);
      const preds = computeBusinessPredictions(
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
      return {
        horizon_days: horizonDays,
        health_score: preds.health_score,
        confidence: preds.confidence,
        kpis: preds.kpis,
        totals: preds.kpis,
        stockout_risks: preds.stockout_risks?.slice?.(0, 6) || [],
        risks: preds.stockout_risks?.slice?.(0, 6) || [],
        signals: preds.signals?.slice?.(0, 6) || [],
        opportunities: (preds.signals || [])
          .filter((s) => s.severity === 'opportunity' || s.severity === 'positive')
          .slice(0, 6),
        navigate: '/admin/reports',
      };
    }

    case 'get_daily_briefing': {
      const insights = await buildBriefing(storeId);
      return { insights };
    }

    case 'get_z_report': {
      const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(String(args.date || '')) ? String(args.date) : storeToday();
      const [totals, methods, expenses] = await Promise.all([
        pool.query(
          `SELECT COUNT(*) AS count, COALESCE(SUM(total),0) AS revenue, COALESCE(SUM(discount),0) AS discounts
           FROM sales WHERE store_id = $1 AND ${localDate('created_at')} = $2::date`,
          [storeId, dateStr]
        ),
        pool.query(
          `SELECT payment_method, COUNT(*) AS count, COALESCE(SUM(total),0) AS total
           FROM sales WHERE store_id = $1 AND ${localDate('created_at')} = $2::date
           GROUP BY payment_method ORDER BY total DESC`,
          [storeId, dateStr]
        ),
        pool.query(
          `SELECT category, COALESCE(SUM(amount),0) AS total, COUNT(*) AS count
           FROM expenses WHERE store_id = $1 AND ${localDate('created_at')} = $2::date
           GROUP BY category ORDER BY total DESC`,
          [storeId, dateStr]
        ),
      ]);
      const cashSales = Number(methods.rows.find((m) => m.payment_method === 'cash')?.total || 0);
      const totalExp = expenses.rows.reduce((s, r) => s + Number(r.total), 0);
      return { date: dateStr, currency: ctx.store.currency, sales: totals.rows[0], payment_methods: methods.rows, expenses: expenses.rows, expected_cash_net: cashSales - totalExp };
    }

    case 'search_sales': {
      const q = String(args.query || '').trim();
      const limit = Math.min(25, Math.max(1, Number(args.limit) || 10));
      const { rows } = await pool.query(
        `SELECT s.id, s.receipt_number, s.total, s.discount, s.payment_method, s.customer_name, s.customer_phone,
                s.created_at, COALESCE(u.name, 'Unknown') AS seller_name
         FROM sales s LEFT JOIN users u ON u.id = s.seller_id
         WHERE s.store_id = $1
           AND ($2 = '' OR s.receipt_number ILIKE '%' || $2 || '%' OR s.customer_name ILIKE '%' || $2 || '%'
                OR s.customer_phone ILIKE '%' || $2 || '%' OR s.payment_method ILIKE '%' || $2 || '%')
         ORDER BY s.created_at DESC LIMIT $3`,
        [storeId, q, limit]
      );
      return { sales: rows };
    }

    // -------------------------------------------------------------------------
    // CATALOG & PRODUCTS
    // -------------------------------------------------------------------------
    case 'search_products': {
      const q = String(args.query || '').trim();
      const lowOnly = Boolean(args.low_stock_only);
      const limit = Math.min(50, Math.max(1, Number(args.limit) || 20));
      const { rows } = await pool.query(
        `SELECT p.id, p.name, p.sku, p.barcode, p.price, p.min_price, p.cost, p.stock_quantity,
                p.unit, p.low_stock_threshold, c.name AS category_name, p.active
         FROM products p LEFT JOIN categories c ON c.id = p.category_id
         WHERE p.store_id = $1
           AND ($2 = '' OR p.name ILIKE '%' || $2 || '%' OR p.barcode ILIKE '%' || $2 || '%'
                OR p.sku ILIKE '%' || $2 || '%' OR c.name ILIKE '%' || $2 || '%')
           AND (NOT $3::boolean OR p.stock_quantity <= p.low_stock_threshold)
         ORDER BY p.active DESC, p.name ASC LIMIT $4`,
        [storeId, q, lowOnly, limit]
      );
      return { count: rows.length, products: rows };
    }

    case 'create_category': {
      const name = String(args.name || '').trim().slice(0, 80);
      if (!name) return { error: 'Category name is required' };
      const existing = await pool.query('SELECT id, name FROM categories WHERE store_id = $1 AND lower(name) = lower($2)', [storeId, name]);
      if (existing.rows[0]) return { status: 'already_exists', category: existing.rows[0] };
      const ins = await pool.query('INSERT INTO categories (store_id, name) VALUES ($1, $2) RETURNING id, name', [storeId, name]);
      logAgentAudit(storeId, userId, toolName, { category: ins.rows[0] });
      return { status: 'created', category: ins.rows[0], navigate: '/admin/products' };
    }

    case 'create_product': {
      const name = String(args.name || '').trim().slice(0, 160);
      const price = Number(args.price);
      if (!name || !Number.isFinite(price) || price < 0) {
        return { error: 'Product name and valid non-negative price are required.' };
      }
      const cost = Math.max(0, Number(args.cost) || 0);
      const minPrice = args.min_price !== undefined ? Math.max(0, Number(args.min_price) || 0) : price;
      const stockQty = Math.max(0, Number(args.stock_quantity) || 0);
      const threshold = Math.max(0, Number(args.low_stock_threshold) || 5);
      const unit = String(args.unit || 'pcs').trim().slice(0, 24) || 'pcs';
      const barcode = args.barcode ? String(args.barcode).trim().slice(0, 80) : null;
      const sku = args.sku ? String(args.sku).trim().slice(0, 80) : null;

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const categoryId = args.category_name ? await resolveCategoryId(client, storeId, args.category_name) : null;
        const ins = await client.query(
          `INSERT INTO products (local_id, store_id, name, barcode, sku, category_id, price, min_price, cost, stock_quantity, unit, low_stock_threshold, active)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, $10, $11, true)
           RETURNING *`,
          [crypto.randomUUID(), storeId, name, barcode, sku, categoryId, price, minPrice, cost, unit, threshold]
        );
        let prod = ins.rows[0];
        if (stockQty > 0) {
          prod = await applyStockMovement(client, {
            productId: prod.id,
            storeId,
            type: 'initial',
            quantity: stockQty,
            note: 'Initial stock via AI Agent',
            userId,
          });
        }
        await client.query('COMMIT');
        logAgentAudit(storeId, userId, toolName, { product_id: prod.id, name, price, stock_quantity: stockQty });
        return { status: 'created', product: prod, navigate: '/admin/products' };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    case 'update_product': {
      const prodId = Number(args.product_id);
      let existingRes;
      if (Number.isInteger(prodId) && prodId > 0) {
        existingRes = await pool.query('SELECT * FROM products WHERE id = $1 AND store_id = $2', [prodId, storeId]);
      } else if (args.name_match) {
        existingRes = await pool.query(
          "SELECT * FROM products WHERE store_id = $1 AND name ILIKE '%' || $2 || '%' ORDER BY active DESC LIMIT 1",
          [storeId, String(args.name_match).trim()]
        );
      } else {
        return { error: 'Provide product_id or name_match' };
      }
      const existing = existingRes.rows[0];
      if (!existing) return { error: 'Product not found in this store.' };

      const newPrice = args.price !== undefined ? Number(args.price) : Number(existing.price);
      const deactivating = args.active === false && existing.active === true;
      const oldPrice = Number(existing.price);
      const bigPriceChange = oldPrice > 0 && args.price !== undefined && Math.abs(newPrice - oldPrice) / oldPrice > 0.2;

      if (!confirmed && (deactivating || bigPriceChange)) {
        const summary = deactivating
          ? `Deactivate product "${existing.name}"`
          : `Change price of "${existing.name}" from ${oldPrice} to ${newPrice} ${ctx.store.currency}`;
        return {
          needs_confirmation: true,
          summary,
          tool: toolName,
          args: { ...args, product_id: existing.id },
          preview: { before: { name: existing.name, price: oldPrice, active: existing.active }, after: { price: newPrice, active: args.active ?? existing.active } },
        };
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const categoryId = args.category_name ? await resolveCategoryId(client, storeId, args.category_name) : existing.category_id;
        const nextPriceVal =
          args.price !== undefined && Number.isFinite(Number(args.price)) ? Math.max(0, Number(args.price)) : Number(existing.price);
        const rawMinVal =
          args.min_price !== undefined && Number.isFinite(Number(args.min_price))
            ? Math.max(0, Number(args.min_price))
            : existing.min_price != null
              ? Number(existing.min_price)
              : nextPriceVal;
        const clampedMinVal = Math.min(rawMinVal, nextPriceVal);

        const upd = await client.query(
          `UPDATE products SET
             name = COALESCE($1, name),
             price = $2,
             min_price = $3,
             cost = COALESCE($4, cost),
             low_stock_threshold = COALESCE($5, low_stock_threshold),
             barcode = COALESCE($6, barcode),
             active = COALESCE($7, active),
             category_id = $8,
             updated_at = now()
           WHERE id = $9 AND store_id = $10 RETURNING *`,
          [
            args.name ? String(args.name).trim().slice(0, 160) : null,
            nextPriceVal,
            clampedMinVal,
            args.cost !== undefined && Number.isFinite(Number(args.cost)) ? Math.max(0, Number(args.cost)) : null,
            args.low_stock_threshold !== undefined ? Math.max(0, Number(args.low_stock_threshold)) : null,
            args.barcode !== undefined ? String(args.barcode).trim().slice(0, 80) : null,
            args.active !== undefined ? Boolean(args.active) : null,
            categoryId,
            existing.id,
            storeId,
          ]
        );
        await client.query('COMMIT');
        logAgentAudit(storeId, userId, toolName, { product_id: existing.id, changes: args });
        return { status: 'updated', product: upd.rows[0], navigate: '/admin/products' };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    case 'bulk_price_update': {
      const pct = Number(args.percent_change);
      const categoryName = String(args.category_name || '').trim();
      if (!Number.isFinite(pct) || pct === 0 || Math.abs(pct) > 50) {
        return { error: 'percent_change must be a non-zero number between -50 and +50.' };
      }
      const matchRes = await pool.query(
        `SELECT p.id, p.name, p.price FROM products p
         LEFT JOIN categories c ON c.id = p.category_id
         WHERE p.store_id = $1 AND p.active = true
           AND ($2 = '' OR lower(c.name) = lower($2))`,
        [storeId, categoryName]
      );
      if (matchRes.rows.length === 0) return { error: 'No matching active products found.' };

      if (!confirmed) {
        const factor = 1 + pct / 100;
        return {
          needs_confirmation: true,
          summary: `Adjust prices by ${pct > 0 ? '+' : ''}${pct}% for ${matchRes.rows.length} product(s)${categoryName ? ` in "${categoryName}"` : ''}`,
          tool: toolName,
          args: { percent_change: pct, category_name: categoryName },
          preview: matchRes.rows.slice(0, 8).map((p) => ({
            name: p.name,
            old_price: Number(p.price),
            new_price: Math.max(0, Math.round(Number(p.price) * factor)),
          })),
        };
      }

      const factor = 1 + pct / 100;
      const upd = await pool.query(
        `UPDATE products p SET
           price = GREATEST(0, ROUND((p.price * $1)::numeric, 2)),
           min_price = LEAST(
             GREATEST(0, ROUND((COALESCE(p.min_price, p.price) * $1)::numeric, 2)),
             GREATEST(0, ROUND((p.price * $1)::numeric, 2))
           ),
           updated_at = now()
         WHERE p.id = ANY($2::int[]) AND p.store_id = $3`,
        [factor, matchRes.rows.map((r) => r.id), storeId]
      );
      logAgentAudit(storeId, userId, toolName, { percent_change: pct, category_name: categoryName, count: upd.rowCount });
      return { status: 'updated', updated_count: upd.rowCount, navigate: '/admin/products' };
    }

    // -------------------------------------------------------------------------
    // INVENTORY & PURCHASING
    // -------------------------------------------------------------------------
    case 'adjust_stock': {
      const qty = Number(args.quantity);
      const validTypes = ['initial', 'restock', 'return', 'damage', 'loss', 'adjustment'];
      const type = validTypes.includes(args.type) ? args.type : 'adjustment';
      if (!Number.isFinite(qty) || qty === 0) return { error: 'Quantity must be a non-zero number.' };

      let prodRes;
      if (Number.isInteger(Number(args.product_id)) && Number(args.product_id) > 0) {
        prodRes = await pool.query('SELECT id, name FROM products WHERE id = $1 AND store_id = $2', [Number(args.product_id), storeId]);
      } else if (args.product_name) {
        prodRes = await pool.query(
          "SELECT id, name FROM products WHERE store_id = $1 AND name ILIKE '%' || $2 || '%' ORDER BY active DESC LIMIT 1",
          [storeId, String(args.product_name).trim()]
        );
      } else {
        return { error: 'Provide product_id or product_name.' };
      }
      if (!prodRes.rows[0]) return { error: 'Product not found in this store.' };

      const delta = type === 'adjustment' ? qty : signedQuantity(type, qty);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const updated = await applyStockMovement(client, {
          productId: prodRes.rows[0].id,
          storeId,
          type,
          quantity: delta,
          note: String(args.note || 'Adjusted via AI Agent').slice(0, 200),
          userId,
        });
        await client.query('COMMIT');
        logAgentAudit(storeId, userId, toolName, { product_id: updated.id, delta, type, new_stock: updated.stock_quantity });
        return { status: 'adjusted', product_id: updated.id, name: updated.name, delta, new_stock: Number(updated.stock_quantity), navigate: '/admin/inventory' };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    case 'get_reorder_list': {
      const { rows } = await pool.query(
        `SELECT p.id, p.name, p.unit, p.stock_quantity, p.cost, p.reorder_point, p.reorder_quantity,
                p.supplier_id, sup.name AS supplier_name, sup.lead_time_days,
                COALESCE(w.units, 0) AS units_sold_window,
                EXTRACT(DAY FROM (now() - last.last_sold_at)) AS days_since_last_sale
         FROM products p
         LEFT JOIN suppliers sup ON sup.id = p.supplier_id
         LEFT JOIN (
           SELECT si.product_id, SUM(si.quantity) AS units
           FROM sale_items si JOIN sales s ON s.id = si.sale_id
           WHERE s.store_id = $1 AND ${localDate('s.created_at')} > ${todaySql()} - 14::int
           GROUP BY si.product_id
         ) w ON w.product_id = p.id
         LEFT JOIN (
           SELECT si.product_id, MAX(s.created_at) AS last_sold_at
           FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE s.store_id = $1 GROUP BY si.product_id
         ) last ON last.product_id = p.id
         WHERE p.store_id = $1 AND p.active = true`,
        [storeId]
      );
      const lines = forecast.reorderList(rows);
      return { count: lines.length, items: lines.slice(0, 20), suppliers: forecast.groupBySupplier(lines).length };
    }

    case 'list_suppliers': {
      const { rows } = await pool.query(
        'SELECT id, name, phone, email, address, lead_time_days, active FROM suppliers WHERE store_id = $1 ORDER BY active DESC, name ASC LIMIT 50',
        [storeId]
      );
      return { suppliers: rows };
    }

    case 'create_supplier': {
      const name = String(args.name || '').trim().slice(0, 120);
      if (!name) return { error: 'Supplier name is required.' };
      const ins = await pool.query(
        `INSERT INTO suppliers (store_id, name, phone, email, address, lead_time_days, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [
          storeId,
          name,
          args.phone ? String(args.phone).trim().slice(0, 40) : null,
          args.email ? String(args.email).trim().slice(0, 120) : null,
          args.address ? String(args.address).trim().slice(0, 200) : null,
          Math.max(1, Math.min(90, Number(args.lead_time_days) || 3)),
          args.notes ? String(args.notes).trim().slice(0, 300) : null,
        ]
      );
      logAgentAudit(storeId, userId, toolName, { supplier_id: ins.rows[0].id, name });
      return { status: 'created', supplier: ins.rows[0], navigate: '/admin/purchasing' };
    }

    case 'list_purchase_orders': {
      const { rows } = await pool.query(
        `SELECT po.id, po.reference, po.status, po.expected_total, po.created_at, sup.name AS supplier_name
         FROM purchase_orders po LEFT JOIN suppliers sup ON sup.id = po.supplier_id
         WHERE po.store_id = $1 ORDER BY po.created_at DESC LIMIT 20`,
        [storeId]
      );
      return { purchase_orders: rows };
    }

    case 'create_purchase_order': {
      const itemsInput = Array.isArray(args.items) ? args.items.slice(0, 50) : [];
      if (itemsInput.length === 0) return { error: 'Provide at least one item ({ product_name, quantity, unit_cost }).' };

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        let supplierId = Number.isInteger(Number(args.supplier_id)) && Number(args.supplier_id) > 0
          ? Number(args.supplier_id)
          : null;
        if (supplierId) {
          const supCheck = await client.query('SELECT id FROM suppliers WHERE id = $1 AND store_id = $2 LIMIT 1', [
            supplierId,
            storeId,
          ]);
          if (!supCheck.rows[0]) supplierId = null;
        }
        if (!supplierId && args.supplier_name) {
          const sRes = await client.query(
            'SELECT id FROM suppliers WHERE store_id = $1 AND lower(name) = lower($2) LIMIT 1',
            [storeId, String(args.supplier_name).trim()]
          );
          if (sRes.rows[0]) {
            supplierId = sRes.rows[0].id;
          } else {
            const insSup = await client.query('INSERT INTO suppliers (store_id, name) VALUES ($1, $2) RETURNING id', [
              storeId,
              String(args.supplier_name).trim().slice(0, 120),
            ]);
            supplierId = insSup.rows[0].id;
          }
        }

        const sanitizedLines = [];
        for (const it of itemsInput) {
          const rawQty = Number(it.quantity);
          if (!Number.isFinite(rawQty) || rawQty <= 0) continue;
          const qty = Math.round(Math.min(rawQty, 999999) * 100) / 100;
          const cost = Math.max(0, Math.min(Math.round((Number(it.unit_cost) || 0) * 100) / 100, 999999999.99));
          let pid = null;
          let pname = String(it.product_name || 'Item').trim().slice(0, 160);
          if (it.product_id && Number.isInteger(Number(it.product_id)) && Number(it.product_id) > 0) {
            const pr = await client.query('SELECT id, name FROM products WHERE id = $1 AND store_id = $2', [
              Number(it.product_id),
              storeId,
            ]);
            if (pr.rows[0]) {
              pid = pr.rows[0].id;
              pname = pr.rows[0].name;
            }
          } else {
            const pr = await client.query(
              "SELECT id, name FROM products WHERE store_id = $1 AND name ILIKE '%' || $2 || '%' LIMIT 1",
              [storeId, pname]
            );
            if (pr.rows[0]) {
              pid = pr.rows[0].id;
              pname = pr.rows[0].name;
            }
          }
          sanitizedLines.push({ product_id: pid, product_name: pname, quantity: qty, unit_cost: cost });
        }
        if (sanitizedLines.length === 0) {
          await client.query('ROLLBACK');
          return { error: 'No valid positive-quantity lines to order.' };
        }

        const ref = `PO-AI-${Date.now().toString().slice(-6)}`;
        const expectedTotal = Math.round(sanitizedLines.reduce((s, it) => s + it.quantity * it.unit_cost, 0) * 100) / 100;
        const poRes = await client.query(
          `INSERT INTO purchase_orders (store_id, supplier_id, reference, status, note, expected_total, created_by)
           VALUES ($1, $2, $3, 'draft', $4, $5, $6) RETURNING *`,
          [storeId, supplierId, ref, String(args.note || 'Drafted by AI Agent').slice(0, 300), expectedTotal, userId]
        );
        const po = poRes.rows[0];
        for (const it of sanitizedLines) {
          await client.query(
            `INSERT INTO purchase_order_items (purchase_order_id, product_id, product_name, quantity_ordered, unit_cost)
             VALUES ($1, $2, $3, $4, $5)`,
            [po.id, it.product_id, it.product_name, it.quantity, it.unit_cost]
          );
        }
        await client.query('COMMIT');
        logAgentAudit(storeId, userId, toolName, { po_id: po.id, reference: ref, expected_total: expectedTotal });
        return { status: 'created', purchase_order: po, items_count: sanitizedLines.length, navigate: '/admin/purchasing' };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    // -------------------------------------------------------------------------
    // CUSTOMERS, LOYALTY & DUES
    // -------------------------------------------------------------------------
    case 'search_customers': {
      const q = String(args.query || '').trim();
      const segment = String(args.segment || '').trim().toLowerCase();
      const { rows } = await pool.query(
        `SELECT id, name, phone, email, loyalty_points, total_spent, visit_count, last_purchase_at,
                EXTRACT(DAY FROM (now() - last_purchase_at)) AS days_since_last_purchase
         FROM customers WHERE store_id = $1 AND active = true
           AND ($2 = '' OR name ILIKE '%' || $2 || '%' OR phone ILIKE '%' || $2 || '%' OR email ILIKE '%' || $2 || '%')
         ORDER BY total_spent DESC LIMIT 40`,
        [storeId, q]
      );
      const threshold = forecast.vipThresholdFor(rows.map((r) => r.total_spent));
      let segmented = rows.map((r) => forecast.segmentCustomer(r, threshold));
      if (segment === 'vip') segmented = segmented.filter((c) => c.is_vip);
      else if (segment === 'at_risk' || segment === 'lost') segmented = segmented.filter((c) => c.segment === segment);
      return { count: segmented.length, customers: segmented.slice(0, 20) };
    }

    case 'create_customer': {
      const name = String(args.name || '').trim().slice(0, 120);
      if (!name) return { error: 'Customer name is required.' };
      const ins = await pool.query(
        `INSERT INTO customers (store_id, name, phone, email, notes)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [
          storeId,
          name,
          args.phone ? String(args.phone).trim().slice(0, 40) : null,
          args.email ? String(args.email).trim().slice(0, 120) : null,
          args.notes ? String(args.notes).trim().slice(0, 300) : null,
        ]
      );
      logAgentAudit(storeId, userId, toolName, { customer_id: ins.rows[0].id, name });
      return { status: 'created', customer: ins.rows[0], navigate: '/admin/customers' };
    }

    case 'adjust_loyalty_points': {
      const custId = Number(args.customer_id);
      const points = Number(args.points);
      if (!Number.isInteger(custId) || !Number.isFinite(points) || points === 0) {
        return { error: 'Provide valid customer_id and non-zero points delta.' };
      }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const cur = await client.query(
          'SELECT id, name, loyalty_points FROM customers WHERE id = $1 AND store_id = $2 FOR UPDATE',
          [custId, storeId]
        );
        if (!cur.rows[0]) {
          await client.query('ROLLBACK');
          return { error: 'Customer not found.' };
        }
        const prevPts = Number(cur.rows[0].loyalty_points || 0);
        const upd = await client.query(
          `UPDATE customers SET loyalty_points = GREATEST(0, loyalty_points + $1)
           WHERE id = $2 AND store_id = $3 RETURNING id, name, loyalty_points`,
          [points, custId, storeId]
        );
        const appliedPts = Math.round((Number(upd.rows[0].loyalty_points) - prevPts) * 100) / 100;
        await client.query(
          `INSERT INTO loyalty_events (store_id, customer_id, points, type, note, balance_after, created_by)
           VALUES ($1, $2, $3, 'adjustment', $4, $5, $6)`,
          [storeId, custId, appliedPts, String(args.note || 'AI Agent adjustment').slice(0, 200), upd.rows[0].loyalty_points, userId]
        );
        await client.query('COMMIT');
        logAgentAudit(storeId, userId, toolName, { customer_id: custId, points: appliedPts });
        return { status: 'updated', customer: upd.rows[0], navigate: '/admin/customers' };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    case 'list_dues': {
      const dueType = ['payable', 'receivable'].includes(args.due_type) ? args.due_type : null;
      const { rows } = await pool.query(
        `SELECT id, due_type, party_name, party_phone, total_amount, amount_paid, balance_due, status, due_date, reference
         FROM dues
         WHERE store_id = $1 AND status <> 'cancelled'
           AND ($2::text IS NULL OR due_type = $2)
         ORDER BY (status IN ('unpaid','partial')) DESC, due_date ASC NULLS LAST, created_at DESC LIMIT 30`,
        [storeId, dueType]
      );
      return { count: rows.length, dues: rows };
    }

    case 'create_due': {
      const party = String(args.party_name || '').trim().slice(0, 120);
      const total = Math.round((Number(args.total_amount) || 0) * 100) / 100;
      const paid = Math.round(Math.max(0, Math.min(total || 0, Number(args.amount_paid) || 0)) * 100) / 100;
      const dueType = args.due_type === 'receivable' ? 'receivable' : 'payable';
      if (!party || !Number.isFinite(total) || total <= 0) {
        return { error: 'Provide party_name and positive total_amount.' };
      }
      const balance = Number((total - paid).toFixed(2));
      const status = balance <= 0 ? 'paid' : paid > 0 ? 'partial' : 'unpaid';
      const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(String(args.due_date || '')) ? String(args.due_date) : null;
      const refStr = args.reference ? String(args.reference).trim().slice(0, 80) : null;
      const method = ['cash', 'momo', 'om', 'card', 'other'].includes(args.payment_method) ? args.payment_method : 'cash';
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const ins = await client.query(
          `INSERT INTO dues (local_id, store_id, due_type, party_name, party_phone, reference, total_amount, amount_paid, balance_due, status, due_date, note, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
          [
            crypto.randomUUID(),
            storeId,
            dueType,
            party,
            args.party_phone ? String(args.party_phone).trim().slice(0, 40) : null,
            refStr,
            total,
            paid,
            balance,
            status,
            dueDate,
            args.note ? String(args.note).trim().slice(0, 300) : 'Recorded via AI Agent',
            userId,
          ]
        );
        if (paid > 0) {
          await client.query(
            `INSERT INTO due_payments (store_id, due_id, amount, payment_method, reference, note, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [storeId, ins.rows[0].id, paid, method, refStr, 'Initial payment (AI Agent)', userId]
          );
        }
        await client.query('COMMIT');
        logAgentAudit(storeId, userId, toolName, { due_id: ins.rows[0].id, due_type: dueType, party, total });
        return { status: 'created', due: ins.rows[0], navigate: '/admin/dues' };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    case 'record_due_payment': {
      const dueId = Number(args.due_id);
      const amount = Number(args.amount);
      if (!Number.isInteger(dueId) || !Number.isFinite(amount) || amount <= 0) {
        return { error: 'Provide valid due_id and positive payment amount.' };
      }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const dr = await client.query('SELECT * FROM dues WHERE id = $1 AND store_id = $2 FOR UPDATE', [dueId, storeId]);
        const due = dr.rows[0];
        if (!due) {
          await client.query('ROLLBACK');
          return { error: 'Due record not found.' };
        }
        if (due.status === 'paid' || due.status === 'cancelled') {
          await client.query('ROLLBACK');
          return { error: `This due is already ${due.status}.` };
        }
        const remaining = Number(due.balance_due);
        if (amount > remaining + 0.01) {
          await client.query('ROLLBACK');
          return { error: `Amount exceeds remaining balance (${remaining}).` };
        }
        const paidNow = Math.round(Math.min(remaining, amount) * 100) / 100;
        const newPaid = Math.round((Number(due.amount_paid) + paidNow) * 100) / 100;
        const newBalance = Math.max(0, Math.round((Number(due.total_amount) - newPaid) * 100) / 100);
        const newStatus = newBalance <= 0.01 ? 'paid' : 'partial';
        const method = ['cash', 'momo', 'om', 'card', 'other'].includes(args.payment_method) ? args.payment_method : 'cash';
        await client.query(
          `INSERT INTO due_payments (store_id, due_id, amount, payment_method, reference, note, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [storeId, dueId, paidNow, method, args.reference || null, args.note || 'Recorded via AI Agent', userId]
        );
        const upd = await client.query(
          'UPDATE dues SET amount_paid = $1, balance_due = $2, status = $3, updated_at = now() WHERE id = $4 RETURNING *',
          [newPaid, newBalance <= 0.01 ? 0 : newBalance, newStatus, dueId]
        );
        await client.query('COMMIT');
        logAgentAudit(storeId, userId, toolName, { due_id: dueId, paid: paidNow, new_status: newStatus });
        return { status: 'recorded', due: upd.rows[0], navigate: '/admin/dues' };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    // -------------------------------------------------------------------------
    // EXPENSES
    // -------------------------------------------------------------------------
    case 'list_expenses': {
      const p = periodDays(args.period || 'month');
      const { rows } = await pool.query(
        `SELECT id, category, amount, description, created_at
         FROM expenses s WHERE s.store_id = $1 AND ${sqlDateWhere(p)}
         ORDER BY created_at DESC LIMIT 30`,
        [storeId]
      );
      return { period: p.label, total: rows.reduce((s, r) => s + Number(r.amount), 0), expenses: rows };
    }

    case 'create_expense': {
      const amount = Number(args.amount);
      const category = String(args.category || 'General').trim().slice(0, 60);
      if (!Number.isFinite(amount) || amount <= 0) return { error: 'Expense amount must be greater than 0.' };
      const desc = args.description ? String(args.description).trim().slice(0, 240) : null;
      const ins = await pool.query(
        `INSERT INTO expenses (local_id, store_id, category, amount, description, seller_id)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [crypto.randomUUID(), storeId, category, amount, desc, userId]
      );
      logAgentAudit(storeId, userId, toolName, { expense_id: ins.rows[0].id, category, amount });
      return { status: 'created', expense: ins.rows[0], navigate: '/admin/reports' };
    }

    // -------------------------------------------------------------------------
    // ADMIN / STAFF / STORE SETTINGS
    // -------------------------------------------------------------------------
    case 'list_staff': {
      if (role !== 'admin') return { error: 'Admin access required to view staff roster.' };
      const { rows } = await pool.query(
        `SELECT u.id, u.name, u.email, u.role, u.active, u.max_discount_percent,
                COALESCE(p.sales_count, 0) AS sales_count_30d, COALESCE(p.revenue, 0) AS revenue_30d
         FROM users u
         LEFT JOIN (
           SELECT seller_id, COUNT(*) AS sales_count, SUM(total) AS revenue
           FROM sales WHERE store_id = $1 AND created_at >= now() - interval '30 days' GROUP BY seller_id
         ) p ON p.seller_id = u.id
         WHERE u.store_id = $1 AND u.role <> 'admin' ORDER BY u.active DESC, u.name ASC`,
        [storeId]
      );
      return { staff: rows };
    }

    case 'create_staff': {
      if (role !== 'admin') return { error: 'Admin access required to add staff.' };
      const name = String(args.name || '').trim().slice(0, 120);
      const staffRole = args.role === 'manager' ? 'manager' : 'seller';
      const email = args.email
        ? String(args.email).trim().toLowerCase()
        : `staff_${storeId}_${crypto.randomBytes(4).toString('hex')}@store.local`;
      if (!name) return { error: 'Staff name is required.' };
      if (args.pin && pinProblem(String(args.pin))) return { error: pinProblem(String(args.pin)) };
      if (!confirmed) {
        // Hash PIN before signing confirmation JWT so plaintext PIN never leaves the server
        const preHashedPin = args.pin ? await bcrypt.hash(String(args.pin).trim(), 10) : null;
        return {
          needs_confirmation: true,
          summary: `Add new ${staffRole} "${name}" (${email})`,
          tool: toolName,
          args: {
            name,
            role: staffRole,
            email,
            max_discount_percent: Number(args.max_discount_percent) || (staffRole === 'manager' ? 20 : 10),
            pin_hash: preHashedPin,
          },
          preview: { name, role: staffRole, email },
        };
      }
      const randPass = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);
      const pinHash = args.pin_hash || (args.pin ? await bcrypt.hash(String(args.pin).trim(), 10) : null);
      const ins = await pool.query(
        `INSERT INTO users (store_id, name, email, password_hash, pin_hash, pin_set_at, role, max_discount_percent, active, is_passwordless, is_preset)
         VALUES ($1,$2,$3,$4,$5,CASE WHEN $5::text IS NULL THEN NULL ELSE now() END,$6,$7,true,true,false)
         RETURNING id, name, email, role, active`,
        [storeId, name, email, randPass, pinHash, staffRole, Math.min(100, Math.max(0, Number(args.max_discount_percent) || 10))]
      );
      if (staffRole === 'manager') {
        await pool.query(
          `INSERT INTO store_memberships (user_id, store_id, role) VALUES ($1,$2,'manager') ON CONFLICT (user_id, store_id) DO NOTHING`,
          [ins.rows[0].id, storeId]
        );
      }
      logAgentAudit(storeId, userId, toolName, { staff_id: ins.rows[0].id, name, role: staffRole });
      return { status: 'created', staff: ins.rows[0], navigate: '/admin/sellers' };
    }

    case 'toggle_staff_active': {
      if (role !== 'admin') return { error: 'Admin access required.' };
      const staffId = Number(args.staff_id);
      const active = Boolean(args.active);
      if (!Number.isInteger(staffId) || staffId <= 0) return { error: 'Valid staff_id is required.' };
      const sr = await pool.query("SELECT id, name, role FROM users WHERE id = $1 AND store_id = $2 AND role <> 'admin'", [staffId, storeId]);
      if (!sr.rows[0]) return { error: 'Staff member not found.' };
      if (!confirmed) {
        return {
          needs_confirmation: true,
          summary: `${active ? 'Activate' : 'Deactivate'} staff account "${sr.rows[0].name}"`,
          tool: toolName,
          args: { staff_id: staffId, active },
          preview: { name: sr.rows[0].name, new_status: active ? 'active' : 'inactive' },
        };
      }
      await pool.query(
        'UPDATE users SET active = $1, token_version = COALESCE(token_version, 1) + 1 WHERE id = $2 AND store_id = $3',
        [active, staffId, storeId]
      );
      if (!active) {
        await pool.query('DELETE FROM store_memberships WHERE user_id = $1 AND store_id = $2', [staffId, storeId]);
      }
      logAgentAudit(storeId, userId, toolName, { staff_id: staffId, active });
      return { status: 'updated', staff_id: staffId, active, navigate: '/admin/sellers' };
    }

    case 'update_store_settings': {
      if (role !== 'admin') return { error: 'Admin access required to update store settings.' };
      const allowedFields = ['name', 'address', 'phone', 'email', 'currency', 'receipt_footer', 'momo_number', 'om_number'];
      const updates = {};
      for (const k of allowedFields) {
        if (args[k] !== undefined && args[k] !== null) updates[k] = String(args[k]).trim().slice(0, k === 'receipt_footer' ? 300 : 160);
      }
      if (Object.keys(updates).length === 0) return { error: 'No valid store settings fields provided.' };
      if (!confirmed) {
        return {
          needs_confirmation: true,
          summary: `Update store settings (${Object.keys(updates).join(', ')})`,
          tool: toolName,
          args: updates,
          preview: updates,
        };
      }
      const cols = Object.keys(updates);
      const vals = cols.map((c) => updates[c]);
      const setSql = cols.map((c, i) => `${c} = $${i + 1}`).join(', ');
      const upd = await pool.query(
        `UPDATE stores SET ${setSql} WHERE id = $${cols.length + 1} RETURNING id, name, address, phone, email, currency, receipt_footer, momo_number, om_number`,
        [...vals, storeId]
      );
      logAgentAudit(storeId, userId, toolName, { updated_fields: cols });
      return { status: 'updated', store: upd.rows[0], navigate: '/admin/settings' };
    }

    // -------------------------------------------------------------------------
    // LIVE WEB RESEARCH
    // -------------------------------------------------------------------------
    case 'web_search': {
      const query = String(args.query || '').trim();
      const research = await performWebResearch(query, {
        language,
        extraGeminiKeys: ctx.extraGeminiKeys,
      });
      return research;
    }

    // -------------------------------------------------------------------------
    // DOCUMENT & REPORT GENERATION
    // -------------------------------------------------------------------------
    case 'generate_document': {
      const docType = String(args.doc_type || 'sales_report').toLowerCase();
      const format = ['html', 'csv', 'markdown', 'txt'].includes(args.format) ? args.format : 'html';
      const store = ctx.store;

      if (docType === 'sales_report') {
        const p = periodDays(args.period || 'month');
        const ov = await executeTool('get_store_overview', { period: args.period || 'month' }, ctx);
        const rep = await executeTool('get_sales_report', { period: args.period || 'month' }, ctx);
        const artifact = generateArtifact({
          format,
          title: args.title || `Sales & Profit Report (${p.label})`,
          subtitle: store.name,
          store,
          summaryCards: [
            { label: 'Revenue', value: ov.revenue, money: true },
            { label: 'Gross Profit', value: ov.gross_profit, money: true },
            { label: 'Expenses', value: ov.expenses, money: true },
            { label: 'Net Profit', value: ov.net_profit, money: true },
          ],
          columns: [
            { key: 'product_name', label: 'Product' },
            { key: 'units', label: 'Units', align: 'right' },
            { key: 'revenue', label: 'Revenue', align: 'right', money: true },
            { key: 'profit', label: 'Profit', align: 'right', money: true },
          ],
          rows: rep.top_products,
          notes: [`Total completed sales: ${ov.sales_count}`, `Discounts given: ${ov.discounts} ${store.currency}`],
        });
        return { artifact };
      }

      if (docType === 'inventory_valuation' || docType === 'price_list') {
        const { rows } = await pool.query(
          `SELECT p.name, COALESCE(c.name, 'Uncategorized') AS category, p.unit, p.stock_quantity,
                  p.cost, p.price, (p.stock_quantity * COALESCE(p.cost,0)) AS cost_value, p.low_stock_threshold
           FROM products p LEFT JOIN categories c ON c.id = p.category_id
           WHERE p.store_id = $1 AND p.active = true ORDER BY c.name ASC NULLS LAST, p.name ASC`,
          [storeId]
        );
        const totalCostVal = rows.reduce((s, r) => s + Number(r.cost_value || 0), 0);
        const lowCount = rows.filter((r) => Number(r.stock_quantity) <= Number(r.low_stock_threshold)).length;
        const artifact = generateArtifact({
          format,
          title: args.title || (docType === 'price_list' ? 'Product Price List' : 'Inventory Valuation Report'),
          subtitle: store.name,
          store,
          summaryCards: docType === 'price_list'
            ? [{ label: 'Active Products', value: rows.length }]
            : [
                { label: 'Active SKUs', value: rows.length },
                { label: 'Low Stock SKUs', value: lowCount },
                { label: 'Inventory Cost Value', value: totalCostVal, money: true },
              ],
          columns: docType === 'price_list'
            ? [
                { key: 'name', label: 'Product' },
                { key: 'category', label: 'Category' },
                { key: 'unit', label: 'Unit' },
                { key: 'price', label: 'Price', align: 'right', money: true },
              ]
            : [
                { key: 'name', label: 'Product' },
                { key: 'category', label: 'Category' },
                { key: 'stock_quantity', label: 'Stock', align: 'right' },
                { key: 'cost', label: 'Cost', align: 'right', money: true },
                { key: 'price', label: 'Price', align: 'right', money: true },
                { key: 'cost_value', label: 'Value', align: 'right', money: true },
              ],
          rows,
        });
        return { artifact };
      }

      if (docType === 'dues_statement') {
        const duesRes = await executeTool('list_dues', {}, ctx);
        const payables = duesRes.dues.filter((d) => d.due_type === 'payable' && d.status !== 'paid').reduce((s, d) => s + Number(d.balance_due), 0);
        const receivables = duesRes.dues.filter((d) => d.due_type === 'receivable' && d.status !== 'paid').reduce((s, d) => s + Number(d.balance_due), 0);
        const artifact = generateArtifact({
          format,
          title: args.title || 'Dues & Credit Statement',
          subtitle: store.name,
          store,
          summaryCards: [
            { label: 'Supplier Payables', value: payables, money: true },
            { label: 'Customer Receivables', value: receivables, money: true },
          ],
          columns: [
            { key: 'due_type', label: 'Type' },
            { key: 'party_name', label: 'Party' },
            { key: 'status', label: 'Status' },
            { key: 'total_amount', label: 'Total', align: 'right', money: true },
            { key: 'balance_due', label: 'Balance', align: 'right', money: true },
            { key: 'due_date', label: 'Due Date' },
          ],
          rows: duesRes.dues,
        });
        return { artifact };
      }

      if (docType === 'z_report') {
        const zr = await executeTool('get_z_report', { date: args.date }, ctx);
        const artifact = generateArtifact({
          format,
          title: args.title || `Daily Z-Report (${zr.date})`,
          subtitle: store.name,
          store,
          summaryCards: [
            { label: 'Sales Count', value: Number(zr.sales.count) },
            { label: 'Gross Revenue', value: Number(zr.sales.revenue), money: true },
            { label: 'Discounts', value: Number(zr.sales.discounts), money: true },
            { label: 'Expected Net Cash', value: zr.expected_cash_net, money: true },
          ],
          columns: [
            { key: 'payment_method', label: 'Payment Method' },
            { key: 'count', label: 'Transactions', align: 'right' },
            { key: 'total', label: 'Amount', align: 'right', money: true },
          ],
          rows: zr.payment_methods,
          notes: zr.expenses.map((e) => `Expense - ${e.category}: ${e.total} ${store.currency}`),
          signatureLabels: ['Cashier Signature', 'Manager Verification'],
        });
        return { artifact };
      }

      if (docType === 'expense_report') {
        const ex = await executeTool('list_expenses', { period: args.period || 'month' }, ctx);
        const artifact = generateArtifact({
          format,
          title: args.title || `Operating Expenses Report (${ex.period})`,
          subtitle: store.name,
          store,
          summaryCards: [{ label: 'Total Expenses', value: ex.total, money: true }, { label: 'Entries', value: ex.expenses.length }],
          columns: [
            { key: 'created_at', label: 'Date' },
            { key: 'category', label: 'Category' },
            { key: 'description', label: 'Description' },
            { key: 'amount', label: 'Amount', align: 'right', money: true },
          ],
          rows: ex.expenses.map((e) => ({ ...e, created_at: String(e.created_at).slice(0, 10) })),
        });
        return { artifact };
      }

      if (docType === 'purchase_order') {
        let rows = Array.isArray(args.rows) ? args.rows : [];
        let supplierName = args.supplier_name || 'Supplier';
        if (rows.length === 0) {
          const reorder = await executeTool('get_reorder_list', {}, ctx);
          rows = reorder.items.map((it) => ({
            item: it.name,
            qty: it.suggested_quantity,
            unit: it.unit || 'pcs',
            unit_cost: it.estimated_cost && it.suggested_quantity ? Number((it.estimated_cost / it.suggested_quantity).toFixed(2)) : 0,
            total: it.estimated_cost || 0,
          }));
        }
        const grandTotal = rows.reduce((s, r) => s + Number(r.total || (Number(r.qty || 1) * Number(r.unit_cost || 0))), 0);
        const artifact = generateArtifact({
          format,
          title: args.title || 'Purchase Order / Bon de Commande',
          subtitle: `Supplier: ${supplierName}`,
          reference: `PO-${Date.now().toString().slice(-6)}`,
          store,
          summaryCards: [{ label: 'Line Items', value: rows.length }, { label: 'Estimated Total', value: grandTotal, money: true }],
          columns: [
            { key: 'item', label: 'Product' },
            { key: 'qty', label: 'Qty', align: 'right' },
            { key: 'unit', label: 'Unit' },
            { key: 'unit_cost', label: 'Unit Cost', align: 'right', money: true },
            { key: 'total', label: 'Line Total', align: 'right', money: true },
          ],
          rows: rows.map((r) => ({ ...r, total: r.total ?? Number(r.qty || 1) * Number(r.unit_cost || 0) })),
          signatureLabels: ['Prepared By', 'Supplier Confirmation'],
        });
        return { artifact };
      }

      if (docType === 'proforma_invoice' || docType === 'quote') {
        const rows = (Array.isArray(args.rows) ? args.rows : []).map((r) => ({
          item: r.item || r.name || 'Item',
          qty: Number(r.qty || r.quantity || 1),
          unit_price: Number(r.unit_price || r.price || 0),
          total: Number(r.qty || r.quantity || 1) * Number(r.unit_price || r.price || 0),
        }));
        const total = rows.reduce((s, r) => s + r.total, 0);
        const artifact = generateArtifact({
          format,
          title: args.title || 'Proforma Invoice / Devis',
          subtitle: args.customer_name ? `Client: ${args.customer_name}` : 'Proforma Estimate',
          reference: `PRO-${Date.now().toString().slice(-6)}`,
          store,
          summaryCards: [{ label: 'Estimated Total', value: total, money: true }],
          columns: [
            { key: 'item', label: 'Description' },
            { key: 'qty', label: 'Qty', align: 'right' },
            { key: 'unit_price', label: 'Unit Price', align: 'right', money: true },
            { key: 'total', label: 'Total', align: 'right', money: true },
          ],
          rows,
          notes: ['This is a proforma quote, not a final tax invoice. Prices valid for 7 days.'],
          signatureLabels: ['Store Stamp & Signature', 'Client Acceptance'],
        });
        return { artifact };
      }

      // Custom document (business plans, letters, policies, WhatsApp promos, research briefs)
      const artifact = generateArtifact({
        format,
        title: args.title || 'MAGIDA Document',
        subtitle: args.subtitle || store.name,
        store,
        bodyText: String(args.body || args.content || ''),
        columns: Array.isArray(args.columns) ? args.columns : [],
        rows: Array.isArray(args.rows) ? args.rows : [],
        notes: Array.isArray(args.notes) ? args.notes : [],
        signatureLabels: Array.isArray(args.signature_labels) ? args.signature_labels : [],
      });
      return { artifact };
    }

    // -------------------------------------------------------------------------
    // CALCULATOR, NAVIGATION & DIAGNOSTICS
    // -------------------------------------------------------------------------
    case 'calculate_pricing': {
      const cost = Number(args.cost) || 0;
      const price = Number(args.price) || 0;
      const taxPct = Number(args.tax_percent ?? 0);
      const packQty = Math.max(1, Number(args.pack_size) || 1);
      const targetMarginPct = args.target_margin_percent !== undefined ? Number(args.target_margin_percent) : null;
      const unitCost = cost / packQty;
      const effectivePrice = targetMarginPct !== null && targetMarginPct < 100
        ? unitCost / (1 - targetMarginPct / 100)
        : price;
      const profit = effectivePrice - unitCost;
      const marginPct = effectivePrice > 0 ? (profit / effectivePrice) * 100 : 0;
      const markupPct = unitCost > 0 ? (profit / unitCost) * 100 : 0;
      const priceWithTax = effectivePrice * (1 + taxPct / 100);
      return {
        unit_cost: Number(unitCost.toFixed(2)),
        selling_price: Number(effectivePrice.toFixed(2)),
        price_with_tax: Number(priceWithTax.toFixed(2)),
        unit_profit: Number(profit.toFixed(2)),
        margin_percent: Number(marginPct.toFixed(2)),
        markup_percent: Number(markupPct.toFixed(2)),
        currency: ctx.store.currency,
      };
    }

    case 'navigate_to': {
      const route = String(args.route || '/admin').trim();
      if (!VALID_NAV_ROUTES.has(route)) {
        return { error: `Unknown route. Allowed: ${Array.from(VALID_NAV_ROUTES).join(', ')}` };
      }
      return { navigate: route, label: args.label || route };
    }

    case 'get_ai_pool_status': {
      return aiPool.getPoolStatus();
    }

    default: {
      const adv = await executeAdvancedTool(toolName, args, ctx, {
        confirmed,
        executeCoreTool: (tName, tArgs, tCtx, tOpts) => executeTool(tName, tArgs, tCtx, tOpts),
      });
      if (adv !== null) return adv;
      return { error: `Unknown tool: ${toolName}` };
    }
  }
}

// =============================================================================
// System Prompt for the Autonomous ReAct Loop
// =============================================================================

function buildAgentSystemPrompt(ctx) {
  const isFr = ctx.language === 'fr';
  const memoryBlock =
    Array.isArray(ctx.memories) && ctx.memories.length > 0
      ? `\nPERSISTENT STORE MEMORY (always honor these saved facts & rules):\n${ctx.memories
          .map((m) => `- ${m.memory_key}: ${m.memory_value}`)
          .join('\n')}\n`
      : '';
  let attachmentBlock = '';
  if (ctx.attachment?.kind === 'image') {
    attachmentBlock = `\nATTACHED IMAGE: "${ctx.attachment.name}" (${ctx.attachment.mimeType}). Call analyze_attached_image({ mode: "receipt"|"product"|"shelf" }) to read and extract structured data from it.\n`;
  } else if (ctx.attachment?.kind === 'file') {
    attachmentBlock = `\nATTACHED FILE: "${ctx.attachment.name}" (${ctx.attachment.text.length} chars). Preview:\n---\n${ctx.attachment.text.slice(0, 6000)}\n---\nYou can parse rows from this file and use bulk_import_products, create_supplier, create_expense, or generate a clean report.\n`;
  }

  return `You are MAGIDA Super-Agent — an omnipresent, autonomous retail & wholesale business operator embedded inside the MAGIDA Store Management & POS app.
Store: "${ctx.store.name}" | Currency: ${ctx.store.currency} | User role: ${ctx.role} | Current screen: ${ctx.currentRoute || '/admin'} | Today: ${storeToday()}
${memoryBlock}${attachmentBlock}
Respond in STRICT JSON ONLY on every turn — either call a tool OR return your final answer:

To call a tool:
{ "action": "tool", "tool": "<tool_name>", "args": { ... }, "thought": "short reason" }

To finish and answer the user:
{ "action": "final", "reply": "Clear, helpful, well-structured response in ${isFr ? 'French' : 'English'} (match user's language: French, English, or Cameroonian Pidgin)", "suggestions": ["short follow-up 1", "short follow-up 2"] }

AVAILABLE TOOLS (65 skills):
[Analytics & Forecasting]
- get_store_overview({ period: "today"|"yesterday"|"week"|"month"|"quarter"|"year" })
- get_sales_report({ period })
- get_predictions({ horizon: 7|30|90 })
- get_daily_briefing({})
- get_z_report({ date?: "YYYY-MM-DD" })
- search_sales({ query?, limit? })
- compare_periods({ days? })
- analyze_basket_pairs({ days? })
- analyze_hourly_heatmap({ days? })
- analyze_abc_inventory({ days? })
- analyze_category_performance({ days? })
- run_what_if_simulation({ price_change_pct?, cost_change_pct?, expense_change_pct?, volume_change_pct? })

[Forensics & Loss Prevention]
- detect_anomalies({ days? })
- get_audit_logs({ action?, limit? })
- get_stock_history({ product_id? | product_name?, limit? })
- check_store_health_checklist({})

[Multi-Store Empire]
- list_my_stores({})
- compare_my_stores({ days? })

[Catalog, Pricing & Promotions]
- search_products({ query?, low_stock_only?, limit? })
- create_category({ name })
- create_product({ name, price, cost?, min_price?, stock_quantity?, unit?, category_name?, barcode?, sku?, low_stock_threshold? })
- update_product({ product_id? | name_match?, name?, price?, min_price?, cost?, category_name?, low_stock_threshold?, barcode?, active? })
- bulk_import_products({ products: [{ name, price, cost?, stock_quantity?, unit?, category_name?, barcode?, sku?, low_stock_threshold? }] }) [confirmation if >5 rows]
- bulk_price_update({ percent_change, category_name? }) [confirmation]
- create_promo_bundle({ product_names: [...], discount_pct?, title? }) — computes margin + generates printable A4 Promo Poster
- calculate_pricing({ cost, price?, pack_size?, target_margin_percent?, tax_percent? })

[Inventory & Autonomous Procurement]
- adjust_stock({ product_id? | product_name?, type: "restock"|"damage"|"loss"|"return"|"adjustment", quantity, note? })
- get_reorder_list({})
- list_suppliers({})
- create_supplier({ name, phone?, email?, address?, lead_time_days?, notes? })
- list_purchase_orders({})
- create_purchase_order({ supplier_name? | supplier_id?, note?, items: [{ product_name, quantity, unit_cost }] })
- auto_draft_reorder_pos({}) [confirmation] — auto-groups all low-stock SKUs by supplier and drafts POs
- update_purchase_order_status({ po_id, status: "sent"|"cancelled" })
- receive_purchase_order({ po_id }) [confirmation] — receives PO items directly into live stock

[Customers, Loyalty & WhatsApp Outreach]
- search_customers({ query?, segment?: "vip"|"at_risk"|"lost" })
- create_customer({ name, phone?, email?, notes? })
- adjust_loyalty_points({ customer_id, points, note? })
- create_customer_campaign({ name, segment: "vip"|"at_risk"|"lost"|"all", message }) — saves campaign & creates personalized wa.me links

[Finance, Dues & Live Currency FX]
- list_dues({ due_type?: "payable"|"receivable" })
- create_due({ due_type: "payable"|"receivable", party_name, total_amount, amount_paid?, party_phone?, due_date?, reference?, note? })
- record_due_payment({ due_id, amount, payment_method?: "cash"|"momo"|"om"|"card"|"other", reference?, note? })
- list_expenses({ period })
- create_expense({ category, amount, description? })
- get_exchange_rates({ base?, target?, amount? }) — live zero-key FX rates (USD, EUR, XAF, NGN, GBP, CNY, etc.)

[Admin, Staff, Devices & Backups]
- list_staff({}) [admin]
- create_staff({ name, role: "seller"|"manager", email?, pin?, max_discount_percent? }) [admin, confirmation]
- toggle_staff_active({ staff_id, active }) [admin, confirmation]
- update_store_settings({ name?, address?, phone?, email?, currency?, receipt_footer?, momo_number?, om_number? }) [admin, confirmation]
- list_devices({})
- revoke_device({ device_id }) [admin, confirmation]
- export_store_backup_summary({})

[Multimodal Vision, Deep Online Research & Persistent Memory]
- analyze_attached_image({ mode: "receipt"|"product"|"shelf" })
- web_search({ query }) — fast live search
- deep_research({ topic }) — multi-angle research + reads top HTTPS source
- fetch_web_page({ url }) — read text of any public HTTPS webpage
- save_memory({ key, value }) — permanently remember a store rule, supplier note, or target
- list_memories({})
- delete_memory({ key })

[Document & Report Studio]
- generate_executive_pack({ period?, format?: "html"|"markdown", title? }) — rich PDF with embedded SVG chart, KPIs, ABC & loss audit
- generate_multi_store_report({ days?, format?: "html"|"csv", title? }) — multi-branch comparison PDF/CSV with chart
- generate_supplier_rfq({ supplier_name?, items?, format?: "html"|"markdown", title? }) — Request for Quotation PDF
- generate_document({ doc_type: "sales_report"|"inventory_valuation"|"price_list"|"dues_statement"|"expense_report"|"z_report"|"purchase_order"|"proforma_invoice"|"custom", format: "html"|"csv"|"markdown"|"txt", title?, subtitle?, period?, date?, supplier_name?, customer_name?, body?, columns?, rows?, notes?, signature_labels? })

[Navigation & Diagnostics]
- navigate_to({ route, label? }) — routes: ${Array.from(VALID_NAV_ROUTES).join(', ')}
- get_ai_pool_status({})

RULES:
1. NEVER invent or hallucinate store numbers. Always call tools first when answering about sales, stock, profit, anomalies, branches, customers, staff, or dues.
2. You can chain up to ${MAX_AGENT_STEPS} tool calls in one turn (e.g., check reorder list + fetch FX rates + generate RFQ PDF).
3. When a tool returns "needs_confirmation": true, immediately return a clear "final" reply telling the user what is queued for approval and that they can press Approve to run it.
4. When the user says "remember..." / "always note..." / "retiens...", call save_memory so it persists across future sessions.
5. For document requests ("PDF", "executive pack", "poster", "RFQ", "report", "invoice", "quote", "CSV", "Excel"), call the matching document generator tool.
6. For external facts, supplier benchmarks, regulations, or market analysis, call web_search, deep_research, or fetch_web_page.
7. Keep replies concise, crisp, and actionable. Do not output raw JSON inside "reply".`;
}

// =============================================================================
// Deterministic Local Offline Fallback (Zero API Keys / All Quotas Exhausted)
// =============================================================================

async function runOfflineFallbackAgent(message, ctx) {
  const lower = String(message || '').toLowerCase();
  const isFr = ctx.language === 'fr';
  const executedTools = [];
  const artifacts = [];
  const citations = [];
  const actions = [];
  const visuals = [];

  const run = async (tool, args = {}) => {
    const res = await executeTool(tool, args, ctx);
    executedTools.push({ tool, status: res?.error ? 'error' : 'ok', summary: res?.status || 'done' });
    if (res?.artifact) artifacts.push(res.artifact);
    if (res?.visual) visuals.push(res.visual);
    if (Array.isArray(res?.results)) citations.push(...res.results);
    if (res?.navigate && !actions.some((a) => a.to === res.navigate)) {
      actions.push({ kind: 'navigate', to: res.navigate, label: res.label || res.navigate });
    }
    return res;
  };

  // Attached image analysis
  if (ctx.attachment?.kind === 'image') {
    const mode = /(receipt|invoice|facture|reçu|recu|bill)/i.test(lower)
      ? 'receipt'
      : /(shelf|count|compter|rayon|stock)/i.test(lower)
        ? 'shelf'
        : 'product';
    const res = await run('analyze_attached_image', { mode });
    return {
      reply: res.error
        ? res.error
        : isFr
          ? `Image analysée en mode ${mode} via ${res.provider}.`
          : `Analyzed attached image in ${mode} mode via ${res.provider}.`,
      provider: res.provider || 'Local Agent Engine',
      tier: 7,
      executed_tools: executedTools,
      artifacts,
      citations,
      actions,
      visuals,
      suggestions: isFr ? ['Créer ce produit', 'Ouvrir Compteur Visuel'] : ['Open Visual Counter', 'Store overview'],
    };
  }

  // Attached CSV / text file summary
  if (ctx.attachment?.kind === 'file') {
    const lines = ctx.attachment.text.split(/\r?\n/).filter((l) => l.trim());
    return {
      reply: isFr
        ? `Fichier reçu : « ${ctx.attachment.name} » (${lines.length} lignes non vides). Ajoutez une clé Gemini ou Groq dans le panneau Pool IA pour analyser et importer automatiquement vos lignes dans MAGIDA.`
        : `Received file "${ctx.attachment.name}" (${lines.length} non-empty lines). Add a free Gemini or Groq key in the AI Fallback Pool panel to automatically parse and bulk-import its rows into MAGIDA.`,
      provider: 'Local Agent Engine',
      tier: 7,
      executed_tools: executedTools,
      artifacts,
      citations,
      actions: [{ kind: 'navigate', to: '/admin/products', label: 'Products' }],
      visuals,
      suggestions: isFr ? ['Vérifier le pool IA', 'Voir les produits'] : ['Check AI fallback pool', 'Store overview'],
    };
  }

  // Live currency FX conversion
  const fxMatch = message.match(/(\d+(?:[.,]\d+)?)?\s*\b(USD|EUR|XAF|XOF|NGN|GBP|CAD|GHS|KES|ZAR|CNY|MAD)\b(?:\s*(?:to|in|en|vers|->|=)\s*\b(USD|EUR|XAF|XOF|NGN|GBP|CAD|GHS|KES|ZAR|CNY|MAD)\b)?/i);
  if (fxMatch && /(exchange|rate|convert|fx|change|devise|\bto\b|\ben\b|\bvers\b)/i.test(lower)) {
    const amount = Number(String(fxMatch[1] || '1').replace(',', '.')) || 1;
    const base = fxMatch[2].toUpperCase();
    const target = (fxMatch[3] || ctx.store.currency || 'XAF').toUpperCase();
    const fx = await run('get_exchange_rates', { base, target, amount });
    if (fx?.ok && fx.rate) {
      visuals.push({
        kind: 'kpi_grid',
        title: `Live FX Rate (${fx.base} -> ${fx.target})`,
        items: [
          { label: `${fx.amount} ${fx.base}`, value: `${Number(fx.converted).toLocaleString()} ${fx.target}` },
          { label: 'Unit Rate', value: `1 ${fx.base} = ${fx.rate} ${fx.target}` },
        ],
      });
      return {
        reply: isFr
          ? `Taux en direct : ${fx.amount} ${fx.base} = ${Number(fx.converted).toLocaleString()} ${fx.target} (1 ${fx.base} = ${fx.rate} ${fx.target}).`
          : `Live FX rate: ${fx.amount} ${fx.base} = ${Number(fx.converted).toLocaleString()} ${fx.target} (1 ${fx.base} = ${fx.rate} ${fx.target}).`,
        provider: 'Local Agent + OpenFX',
        tier: 7,
        executed_tools: executedTools,
        artifacts,
        citations,
        actions,
        visuals,
        suggestions: isFr ? ['Rapport exécutif PDF', 'Vérifier les anomalies'] : ['Generate executive pack PDF', 'Audit losses & anomalies'],
      };
    }
  }

  // Executive Pack PDF
  if (/(executive\s*pack|executive\s*report|board\s*report|rapport\s*ex[eé]cutif|bilan\s*complet)/i.test(lower)) {
    await run('generate_executive_pack', { period: 'month', format: 'html' });
    return {
      reply: isFr
        ? 'Votre Rapport Exécutif complet (indicateurs clés, graphique des ventes, top produits, classement ABC et audit des pertes) est prêt à télécharger ou imprimer en PDF.'
        : 'Your Executive Business Review Pack (KPIs, SVG daily revenue chart, top products, ABC tiers & loss audit) is ready to download or print to PDF below.',
      provider: 'Local Agent Engine',
      tier: 7,
      executed_tools: executedTools,
      artifacts,
      citations,
      actions,
      visuals,
      suggestions: isFr ? ['Comparer mes boutiques', 'Auditer les anomalies'] : ['Compare my stores', 'Audit losses & anomalies'],
    };
  }

  // Supplier RFQ PDF
  if (/(rfq|request for quotation|demande de prix|demande de devis)/i.test(lower)) {
    await run('generate_supplier_rfq', {});
    return {
      reply: isFr
        ? 'Votre Demande de Prix fournisseur (RFQ) basée sur vos articles à réapprovisionner est prête ci-dessous.'
        : 'Your Supplier Request for Quotation (RFQ) based on reorder needs is ready to download or print below.',
      provider: 'Local Agent Engine',
      tier: 7,
      executed_tools: executedTools,
      artifacts,
      citations,
      actions,
      visuals,
      suggestions: isFr ? ['Exporter valorisation stock CSV', 'Rapport exécutif PDF'] : ['Export inventory CSV', 'Generate executive pack PDF'],
    };
  }

  // Multi-store comparison
  if (/(compare.*store|compare.*branch|my stores|multi[- ]store|mes boutiques|comparer.*boutique)/i.test(lower)) {
    const comp = await run('compare_my_stores', { days: 30 });
    if (/(pdf|report|rapport|csv|export)/i.test(lower)) {
      await run('generate_multi_store_report', { days: 30, format: /csv/i.test(lower) ? 'csv' : 'html' });
    }
    const summary = (comp.branches || [])
      .map((b) => `• ${b.name} (${b.role}): ${Math.round(b.revenue).toLocaleString()} ${b.currency} rev, ${Math.round(b.net_profit).toLocaleString()} net, ${b.low_stock_count} low stock`)
      .join('\n');
    return {
      reply: isFr
        ? `Comparaison de vos ${comp.branch_count} boutique(s) (30 derniers jours) :\n${summary}`
        : `Comparison across your ${comp.branch_count} store(s) (last 30 days):\n${summary}`,
      provider: 'Local Agent Engine',
      tier: 7,
      executed_tools: executedTools,
      artifacts,
      citations,
      actions,
      visuals,
      suggestions: isFr ? ['Rapport multi-boutiques PDF', 'Auditer les anomalies'] : ['Generate multi-store PDF report', 'Audit losses & anomalies'],
    };
  }

  // Forensic anomaly / loss audit
  if (/(anomal|fraud|shrinkage|loss audit|audit.*perte|below floor|remise.*abus|vol\b|casse)/i.test(lower)) {
    const a = await run('detect_anomalies', { days: 30 });
    return {
      reply: isFr
        ? `Audit des pertes & anomalies (30j) : ${a.below_floor_count} vente(s) sous prix plancher (${a.below_floor_revenue_lost.toLocaleString()} ${a.currency} perdus), ${a.over_limit_discounts_count} remise(s) hors limite, ${a.shrinkage_events} perte/casse (${a.shrinkage_value.toLocaleString()} ${a.currency}), ${a.negative_margin_products.length} article(s) à marge négative, ${a.missing_cost_products_count} produit(s) sans prix d’achat.`
        : `Loss & Anomaly Audit (30d): ${a.below_floor_count} below-floor sale(s) (${a.below_floor_revenue_lost.toLocaleString()} ${a.currency} lost), ${a.over_limit_discounts_count} over-limit discount(s), ${a.shrinkage_events} damage/loss event(s) (${a.shrinkage_value.toLocaleString()} ${a.currency}), ${a.negative_margin_products.length} negative-margin SKU(s), ${a.missing_cost_products_count} product(s) missing cost price.`,
      provider: 'Local Agent Engine',
      tier: 7,
      executed_tools: executedTools,
      artifacts,
      citations,
      actions,
      visuals,
      suggestions: isFr ? ['Score de préparation boutique', 'Rapport exécutif PDF'] : ['Store health checklist', 'Generate executive pack PDF'],
    };
  }

  // Market basket pairs
  if (/(basket|bought together|cross[- ]sell|panier|achet[eé]s ensemble|bundle|combo)/i.test(lower)) {
    const bp = await run('analyze_basket_pairs', { days: 60 });
    return {
      reply: bp.pairs.length > 0
        ? (isFr
          ? `${bp.pairs.length} paires d’articles fréquemment achetés ensemble détectées sur 60 jours. Utilisez-les pour créer des packs promotionnels !`
          : `Found ${bp.pairs.length} top co-purchased product pairs over the last 60 days — great candidates for combo bundles and shelf placement.`)
        : (isFr ? 'Pas encore assez de ventes multi-articles pour analyser les paniers.' : 'Not enough multi-item baskets recorded yet to compute product pairs.'),
      provider: 'Local Agent Engine',
      tier: 7,
      executed_tools: executedTools,
      artifacts,
      citations,
      actions,
      visuals,
      suggestions: isFr ? ['Heures de pointe', 'Analyse ABC stock'] : ['Peak hours heatmap', 'ABC inventory analysis'],
    };
  }

  // Peak hours / weekday heatmap
  if (/(peak hour|busy|heatmap|heures de pointe|meilleur jour|best day|affluence)/i.test(lower)) {
    const hm = await run('analyze_hourly_heatmap', { days: 30 });
    return {
      reply: hm.peak_day
        ? (isFr
          ? `Analyse d’affluence (30j) : jour le plus fort = ${hm.peak_day}, heure de pointe = ${hm.peak_hour || '—'}. Planifiez vos caissiers et réapprovisionnements avant ce pic.`
          : `Traffic & Sales Heatmap (30d): Strongest day is ${hm.peak_day}, peak hour is ${hm.peak_hour || '—'}. Schedule staff and stock shelves ahead of peak hours.`)
        : (isFr ? 'Enregistrez quelques ventes pour voir votre courbe horaire.' : 'Record sales to unlock hourly and weekday peak analysis.'),
      provider: 'Local Agent Engine',
      tier: 7,
      executed_tools: executedTools,
      artifacts,
      citations,
      actions,
      visuals,
      suggestions: isFr ? ['Analyse ABC stock', 'Paires de produits'] : ['ABC inventory analysis', 'Frequently bought together'],
    };
  }

  // ABC inventory classification
  if (/(abc|pareto|class a|classe a|dead stock capital)/i.test(lower)) {
    const abc = await run('analyze_abc_inventory', { days: 60 });
    return {
      reply: isFr
        ? `Classification ABC (60j) : Classe A = ${abc.summary.A.count} articles (80% du CA), Classe B = ${abc.summary.B.count}, Classe C = ${abc.summary.C.count} immobilisant ${Math.round(abc.summary.C.stock_value).toLocaleString()} ${abc.currency}.`
        : `ABC Inventory Classification (60d): Class A = ${abc.summary.A.count} SKUs driving 80% of revenue, Class B = ${abc.summary.B.count} SKUs, Class C = ${abc.summary.C.count} SKUs tying up ${Math.round(abc.summary.C.stock_value).toLocaleString()} ${abc.currency}.`,
      provider: 'Local Agent Engine',
      tier: 7,
      executed_tools: executedTools,
      artifacts,
      citations,
      actions,
      visuals,
      suggestions: isFr ? ['Que dois-je recommander ?', 'Rapport exécutif PDF'] : ['What should I reorder?', 'Generate executive pack PDF'],
    };
  }

  // Store health readiness checklist
  if (/(health check|readiness|checklist|audit boutique|sant[eé] boutique|pr[eê]t)/i.test(lower)) {
    const hc = await run('check_store_health_checklist');
    return {
      reply: isFr
        ? `Score de préparation de la boutique : ${hc.health_score_pct}% (${hc.passed}/${hc.total} contrôles validés).`
        : `Store Readiness Score: ${hc.health_score_pct}% (${hc.passed}/${hc.total} checks passed).`,
      provider: 'Local Agent Engine',
      tier: 7,
      executed_tools: executedTools,
      artifacts,
      citations,
      actions,
      visuals,
      suggestions: isFr ? ['Auditer les anomalies', 'Rapport exécutif PDF'] : ['Audit losses & anomalies', 'Generate executive pack PDF'],
    };
  }

  // Persistent memory read / save
  if (/(memor|souvenir|remember|retiens|rappelle)/i.test(lower)) {
    const saveMatch = message.match(/(?:remember|retiens)(?:\s+that|\s+que)?\s+(.+)/i);
    if (saveMatch && saveMatch[1]?.trim().length >= 4) {
      const val = saveMatch[1].trim();
      const key = `note_${Date.now().toString(36).slice(-4)}`;
      await run('save_memory', { key, value: val });
      return {
        reply: isFr ? `Mémorisé pour cette boutique : « ${val} ».` : `Saved to store memory: "${val}".`,
        provider: 'Local Agent Engine',
        tier: 7,
        executed_tools: executedTools,
        artifacts,
        citations,
        actions,
        visuals,
        suggestions: isFr ? ['Afficher mes mémoires', 'Résumé du jour'] : ['List store memories', 'Daily briefing'],
      };
    }
    const mem = await run('list_memories');
    return {
      reply: mem.count > 0
        ? mem.memories.map((m) => `• ${m.memory_key}: ${m.memory_value}`).join('\n')
        : (isFr ? 'Aucune mémoire enregistrée pour cette boutique. Dites « Retiens que... » pour enregistrer une règle.' : 'No saved store memories yet. Say "Remember that..." to save permanent rules.'),
      provider: 'Local Agent Engine',
      tier: 7,
      executed_tools: executedTools,
      artifacts,
      citations,
      actions,
      visuals,
      suggestions: isFr ? ['Rapport exécutif PDF', 'Vérifier le pool IA'] : ['Generate executive pack PDF', 'Check AI fallback pool'],
    };
  }

  // Deep research
  if (/(deep research|recherche approfondie|market analysis|analyse de march[eé]|analyse du march[eé])/i.test(lower)) {
    const topic = message.replace(/^(deep research|recherche approfondie|market analysis|analyse (?:de|du) march[eé])\s*(on|about|for|sur|:)?\s*/i, '').trim() || message;
    const dr = await run('deep_research', { topic });
    return {
      reply: dr.summary
        ? (isFr ? `Recherche approfondie sur « ${topic} » (${dr.sources_count} sources) :\n\n${dr.summary}` : `Deep research on "${topic}" (${dr.sources_count} sources):\n\n${dr.summary}`)
        : (isFr ? 'Les sources de recherche en ligne sont temporairement inaccessibles.' : 'Online research sources are temporarily unreachable.'),
      provider: `Local Agent + ${dr.source || 'Deep Web'}`,
      tier: 7,
      executed_tools: executedTools,
      artifacts,
      citations,
      actions,
      visuals,
      suggestions: isFr ? ['Rapport exécutif PDF', 'Taux USD vers XAF'] : ['Generate executive pack PDF', 'Convert 100 USD to XAF'],
    };
  }

  // Document generation requests
  if (/(pdf|report|rapport|export|csv|excel|document|bon de commande|purchase order|devis|proforma|price list|liste de prix)/i.test(lower)) {
    const format = /(csv|excel|spreadsheet|tableur)/i.test(lower) ? 'csv' : /(markdown|\.md)/i.test(lower) ? 'markdown' : 'html';
    let docType = 'sales_report';
    if (/(inventory|stock|valuation|inventaire)/i.test(lower)) docType = 'inventory_valuation';
    else if (/(price list|liste de prix|catalogue)/i.test(lower)) docType = 'price_list';
    else if (/(due|dette|credit|crédit|payable|receivable)/i.test(lower)) docType = 'dues_statement';
    else if (/(z-report|z report|rapport z)/i.test(lower)) docType = 'z_report';
    else if (/(expense|dépense|depense)/i.test(lower)) docType = 'expense_report';
    else if (/(purchase order|bon de commande|\bpo\b)/i.test(lower)) docType = 'purchase_order';
    await run('generate_document', { doc_type: docType, format, period: 'month' });
    return {
      reply: isFr
        ? `Votre document (${docType}, format ${format.toUpperCase()}) a été généré à partir des données en direct de la boutique. Vous pouvez le télécharger ou l’imprimer en PDF ci-dessous.`
        : `Your ${docType.replace(/_/g, ' ')} (${format.toUpperCase()}) has been generated from live store data. Download or print it to PDF below.`,
      provider: 'Local Agent Engine',
      tier: 7,
      executed_tools: executedTools,
      artifacts,
      citations,
      actions,
      visuals,
      suggestions: isFr
        ? ['Rapport exécutif PDF', 'Exporter la liste de prix CSV']
        : ['Generate executive pack PDF', 'Export price list CSV'],
    };
  }

  // Online research requests
  if (/(search|research|google|online|web|recherche|cherch|internet|prix du marché|market price)/i.test(lower)) {
    const cleaned = message.replace(/^(search|research|google|recherche|cherche|find)\s+(online\s+|on\s+the\s+web\s+|for\s+|sur\s+internet\s+)?/i, '').trim() || message;
    const web = await run('web_search', { query: cleaned });
    return {
      reply: web.summary
        ? (isFr ? `Résultats de recherche pour « ${cleaned} » :\n\n${web.summary}` : `Web research results for "${cleaned}":\n\n${web.summary}`)
        : (isFr ? 'Les sources de recherche en ligne sont temporairement inaccessibles.' : 'Online search sources are temporarily unreachable.'),
      provider: `Local Agent + ${web.source || 'Web'}`,
      tier: 7,
      executed_tools: executedTools,
      artifacts,
      citations,
      actions,
      visuals,
      suggestions: isFr ? ['Recherche approfondie', 'Rapport exécutif PDF'] : ['Run deep research', 'Generate executive pack PDF'],
    };
  }

  // Quick navigation requests
  const navMap = [
    [/(open|go to|ouvre|aller).*product|produit/i, '/admin/products', 'Products'],
    [/(open|go to|ouvre|aller).*inventor|stock/i, '/admin/inventory', 'Inventory'],
    [/(open|go to|ouvre|aller).*due|dette|credit/i, '/admin/dues', 'Dues'],
    [/(open|go to|ouvre|aller).*purchas|commande|fournisseur/i, '/admin/purchasing', 'Purchasing'],
    [/(open|go to|ouvre|aller).*customer|client/i, '/admin/customers', 'Customers'],
    [/(open|go to|ouvre|aller).*report|rapport/i, '/admin/reports', 'Reports'],
    [/(open|go to|ouvre|aller).*setting|parametre|paramètre/i, '/admin/settings', 'Settings'],
    [/(open|go to|ouvre|aller).*vision|camera|caméra/i, '/admin/vision', 'Visual Counter'],
    [/(open|go to|ouvre|aller).*pos|till|caisse/i, '/pos', 'POS'],
  ];
  for (const [rx, route, label] of navMap) {
    if (rx.test(lower)) {
      await run('navigate_to', { route, label });
      return {
        reply: isFr ? `Navigation prête vers ${label}.` : `Ready to open ${label}.`,
        provider: 'Local Agent Engine',
        tier: 7,
        executed_tools: executedTools,
        artifacts,
        citations,
        actions,
        visuals,
        suggestions: isFr ? ['Rapport exécutif PDF', 'Auditer les anomalies'] : ['Generate executive pack PDF', 'Audit losses & anomalies'],
      };
    }
  }

  // Low stock / reorder
  if (/(low stock|rupture|reorder|restock|stock faible|commander)/i.test(lower)) {
    const reorder = await run('get_reorder_list');
    const top = (reorder.items || []).slice(0, 6).map((i) => `• ${i.name}: stock ${i.stock}, suggested +${i.suggested_quantity} ${i.unit || ''}`).join('\n');
    return {
      reply: reorder.count > 0
        ? (isFr ? `${reorder.count} produit(s) à réapprovisionner :\n${top}` : `${reorder.count} product(s) need restocking:\n${top}`)
        : (isFr ? 'Aucun produit en rupture ou stock critique.' : 'All active products are well stocked right now.'),
      provider: 'Local Agent Engine',
      tier: 7,
      executed_tools: executedTools,
      artifacts,
      citations,
      actions: [{ kind: 'navigate', to: '/admin/purchasing', label: 'Purchasing' }],
      visuals,
      suggestions: isFr ? ['Générer une demande de prix RFQ', 'Générer un bon de commande PDF'] : ['Generate supplier RFQ PDF', 'Generate purchase order PDF'],
    };
  }

  // AI pool status
  if (/(api key|pool|quota|fallback|limit|clé api|statut ia)/i.test(lower)) {
    const status = await run('get_ai_pool_status');
    return {
      reply: `AI Fallback Pool (6 Cloud Tiers + Local): Gemini ${status.gemini.healthyKeys}/${status.gemini.totalKeys}, Groq ${status.groq.healthyKeys}/${status.groq.totalKeys}, OpenRouter ${status.openrouter.totalKeys}, Cerebras ${status.cerebras.totalKeys}, Mistral ${status.mistral?.totalKeys || 0}, GitHub Models ${status.github?.totalKeys || 0}. Rotations: ${status.stats.keyRotations}.`,
      provider: 'Local Agent Engine',
      tier: 7,
      executed_tools: executedTools,
      artifacts,
      citations,
      actions: [],
      visuals,
      suggestions: isFr ? ['Rapport exécutif PDF', 'Auditer les anomalies'] : ['Generate executive pack PDF', 'Audit losses & anomalies'],
    };
  }

  // Default: live store overview grounded in real DB
  const period = /(month|mois|30)/i.test(lower) ? 'month' : /(week|semaine|7)/i.test(lower) ? 'week' : 'today';
  const ov = await run('get_store_overview', { period });
  visuals.push({
    kind: 'kpi_grid',
    title: `${ctx.store.name} — ${ov.period}`,
    items: [
      { label: 'Revenue', value: `${Math.round(ov.revenue).toLocaleString()} ${ov.currency}` },
      { label: 'Gross Profit', value: `${Math.round(ov.gross_profit).toLocaleString()} ${ov.currency}` },
      { label: 'Expenses', value: `${Math.round(ov.expenses).toLocaleString()} ${ov.currency}` },
      { label: 'Net Profit', value: `${Math.round(ov.net_profit).toLocaleString()} ${ov.currency}` },
    ],
  });
  return {
    reply: isFr
      ? `${ov.period} — Chiffre d’affaires : ${ov.revenue.toLocaleString()} ${ov.currency} (${ov.sales_count} ventes), bénéfice brut : ${ov.gross_profit.toLocaleString()} ${ov.currency}, dépenses : ${ov.expenses.toLocaleString()} ${ov.currency}, net : ${ov.net_profit.toLocaleString()} ${ov.currency}. ${ov.inventory?.low_stock_count || 0} produit(s) en stock faible.\n\nAjoutez vos clés Gemini ou Groq directement dans le panneau Pool IA ci-dessus pour débloquer le raisonnement autonome multi-étapes.`
      : `${ov.period} — Revenue: ${ov.revenue.toLocaleString()} ${ov.currency} (${ov.sales_count} sales), Gross profit: ${ov.gross_profit.toLocaleString()} ${ov.currency}, Expenses: ${ov.expenses.toLocaleString()} ${ov.currency}, Net: ${ov.net_profit.toLocaleString()} ${ov.currency}. ${ov.inventory?.low_stock_count || 0} low-stock SKU(s).\n\nTip: Paste free Gemini or Groq keys directly into the AI Fallback Pool panel above for full multi-step autonomous reasoning.`,
    provider: 'Local Agent Engine',
    tier: 7,
    executed_tools: executedTools,
    artifacts,
    citations,
    actions: [{ kind: 'navigate', to: '/admin/reports', label: 'Reports' }],
    visuals,
    suggestions: isFr
      ? ['Rapport exécutif PDF', 'Auditer les anomalies', 'Comparer mes boutiques']
      : ['Generate executive pack PDF', 'Audit losses & anomalies', 'Compare my stores'],
  };
}

// =============================================================================
// Main Agent Entry Point
// =============================================================================

async function runAgentTurn({ message, history = [], currentRoute = '/admin', language = 'en', attachment = null, storeId, userId, role }) {
  const cleanMsg = String(message || '').trim().slice(0, 1500);
  if (!cleanMsg && !attachment) {
    return { error: 'Message is required', status: 400 };
  }
  const effectiveMsg = cleanMsg || (attachment?.kind === 'image' ? 'Analyze this attached image' : 'Analyze this attached file');

  const [store, storeKeys, memories] = await Promise.all([
    getStoreProfile(storeId),
    getStoreAiKeys(storeId),
    listStoreMemories(storeId),
  ]);
  const ctx = { storeId, userId, role, language, currentRoute, store, memories, attachment, ...storeKeys };

  const hasCloudKeys =
    aiPool.geminiState.length > 0 ||
    aiPool.groqState.length > 0 ||
    aiPool.openrouterState.length > 0 ||
    aiPool.cerebrasState.length > 0 ||
    aiPool.mistralState.length > 0 ||
    aiPool.githubState.length > 0 ||
    storeKeys.extraGeminiKeys.length > 0 ||
    storeKeys.extraGroqKeys.length > 0;

  if (!hasCloudKeys) {
    return runOfflineFallbackAgent(effectiveMsg, ctx);
  }

  const systemPrompt = buildAgentSystemPrompt(ctx);
  const safeHistory = (Array.isArray(history) ? history : [])
    .slice(-8)
    .map((m) => `${m.role === 'assistant' ? 'ASSISTANT' : 'USER'}: ${String(m.content || '').slice(0, 500)}`)
    .join('\n');

  const transcript = [safeHistory ? `RECENT CONVERSATION:\n${safeHistory}` : '', `USER REQUEST:\n${effectiveMsg}`]
    .filter(Boolean)
    .join('\n\n');

  const observations = [];
  const executedTools = [];
  const artifacts = [];
  const citations = [];
  const actions = [];
  const visuals = [];
  let pendingConfirmation = null;
  let lastProvider = 'Local Agent Engine';
  let lastTier = 7;

  for (let step = 0; step < MAX_AGENT_STEPS; step++) {
    const prompt = observations.length
      ? `${transcript}\n\nTOOL OBSERVATIONS SO FAR:\n${observations.join('\n\n')}\n\nDecide the next single JSON step ("tool" or "final").`
      : transcript;

    const llm = await aiPool.generateCompletion({
      systemPrompt,
      prompt,
      temperature: 0.2,
      maxTokens: 1200,
      responseJson: true,
      enableModelCascade: true,
      extraGeminiKeys: storeKeys.extraGeminiKeys,
      extraGroqKeys: storeKeys.extraGroqKeys,
    });

    if (!llm.success || !llm.text) {
      if (executedTools.length > 0) break;
      return runOfflineFallbackAgent(effectiveMsg, ctx);
    }

    lastProvider = llm.provider;
    lastTier = llm.tier;

    let decision;
    try {
      decision = aiPool._parseJsonText(llm.text);
    } catch {
      return {
        reply: llm.text.trim(),
        provider: lastProvider,
        tier: lastTier,
        executed_tools: executedTools,
        artifacts,
        citations,
        actions,
        visuals,
        suggestions: [],
      };
    }

    if (decision?.action === 'final' || (!decision?.tool && decision?.reply)) {
      return {
        reply: String(decision.reply || '').trim() || 'Done.',
        provider: lastProvider,
        tier: lastTier,
        executed_tools: executedTools,
        artifacts,
        citations,
        actions,
        visuals,
        pending_confirmation: pendingConfirmation,
        suggestions: Array.isArray(decision.suggestions) ? decision.suggestions.slice(0, 4).map(String) : [],
      };
    }

    if (decision?.action === 'tool' && decision.tool) {
      const toolName = String(decision.tool).trim();
      let toolResult;
      try {
        toolResult = await executeTool(toolName, decision.args || {}, ctx, { confirmed: false });
      } catch (err) {
        toolResult = { error: err?.message || 'Tool execution failed' };
      }

      if (toolResult?.needs_confirmation) {
        const confirmToken = signConfirmToken({
          storeId,
          userId,
          role,
          tool: toolResult.tool,
          args: toolResult.args,
          summary: toolResult.summary,
        });
        pendingConfirmation = {
          token: confirmToken,
          tool: toolResult.tool,
          summary: toolResult.summary,
          preview: toolResult.preview,
        };
        executedTools.push({ tool: toolName, status: 'awaiting_confirmation', summary: toolResult.summary });
        observations.push(`TOOL ${toolName} RESULT (NEEDS CONFIRMATION): ${JSON.stringify({ summary: toolResult.summary, preview: toolResult.preview })}`);
      } else {
        executedTools.push({
          tool: toolName,
          status: toolResult?.error ? 'error' : 'ok',
          summary: toolResult?.status || (toolResult?.error ? toolResult.error : 'done'),
        });
        if (toolResult?.visual) {
          visuals.push(toolResult.visual);
        }
        if (Array.isArray(toolResult?.results)) {
          for (const r of toolResult.results) {
            if (r?.url && !citations.some((c) => c.url === r.url)) citations.push(r);
          }
        }
        if (toolResult?.navigate && VALID_NAV_ROUTES.has(toolResult.navigate)) {
          if (!actions.some((a) => a.to === toolResult.navigate)) {
            actions.push({ kind: 'navigate', to: toolResult.navigate, label: toolResult.label || toolResult.navigate });
          }
        }
        if (toolResult?.artifact) {
          artifacts.push(toolResult.artifact);
          const { artifact: _omit, ...rest } = toolResult;
          observations.push(
            `TOOL ${toolName} RESULT: Generated document "${toolResult.artifact.title}" (${toolResult.artifact.filename}). Ready for download/print. Meta: ${JSON.stringify(rest).slice(0, 1200)}`
          );
        } else {
          observations.push(`TOOL ${toolName} RESULT: ${JSON.stringify(toolResult).slice(0, 3800)}`);
        }
      }
      continue;
    }

    break;
  }

  return {
    reply: pendingConfirmation
      ? `Action ready for approval: ${pendingConfirmation.summary}. Click Approve & Run below to execute it.`
      : artifacts.length > 0
        ? `Generated ${artifacts.map((a) => a.title).join(', ')}. Download or print below.`
        : 'Done. Check the executed actions below.',
    provider: lastProvider,
    tier: lastTier,
    executed_tools: executedTools,
    artifacts,
    citations,
    actions,
    visuals,
    pending_confirmation: pendingConfirmation,
    suggestions: [],
  };
}

async function confirmAgentAction({ token, storeId, userId, role, language = 'en' }) {
  const payload = verifyConfirmToken(token);
  if (!payload) {
    return { status: 401, error: 'Confirmation token expired or invalid. Please ask the agent again.' };
  }
  if (Number(payload.store_id) !== Number(storeId) || Number(payload.user_id) !== Number(userId)) {
    return { status: 403, error: 'Confirmation token does not match the current user or store.' };
  }

  // Enforce strict single-use consumption via revoked_tokens so replaying a
  // confirmation token can never duplicate bulk price updates, PO receives, or imports.
  const confirmJti = payload.jti ? `agent_confirm:${payload.jti}` : `agent_confirm:${crypto.createHash('sha256').update(String(token)).digest('hex')}`;
  const expiresAt = payload.exp ? new Date(payload.exp * 1000) : new Date(Date.now() + 20 * 60 * 1000);
  const claimed = await pool.query(
    `INSERT INTO revoked_tokens (jti, user_id, expires_at)
     VALUES ($1, $2, $3)
     ON CONFLICT (jti) DO NOTHING
     RETURNING jti`,
    [confirmJti, userId || null, expiresAt]
  );
  if (!claimed.rows[0]) {
    return { status: 409, error: 'This action has already been confirmed and executed.' };
  }

  const [store, storeKeys] = await Promise.all([getStoreProfile(storeId), getStoreAiKeys(storeId)]);
  const ctx = { storeId, userId, role, language, store, ...storeKeys };
  const result = await executeTool(payload.tool, payload.args, ctx, { confirmed: true });
  return {
    ok: !result?.error,
    tool: payload.tool,
    summary: payload.summary,
    result,
  };
}

module.exports = {
  runAgentTurn,
  confirmAgentAction,
  executeTool,
  SKILLS_CATALOG,
  VALID_NAV_ROUTES,
  verifyConfirmToken,
};
