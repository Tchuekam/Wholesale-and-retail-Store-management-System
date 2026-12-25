const express = require('express');
const pool = require('../db');
const { requireAuth, requireManager } = require('../middleware/auth');
const { parseQuestion, SUGGESTIONS, PERIODS } = require('../lib/copilot');
const forecast = require('../lib/forecast');
const { buildBriefing } = require('../lib/briefing');
const { aiPool } = require('../lib/aiFallbackPool');
const { resolveExecutionPlan } = require('../lib/ai/credentialStore');
const { wrapRouter } = require('../middleware/asyncHandler');
const { createRateLimiter } = require('../middleware/rateLimit');

const router = express.Router();

const copilotAskLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 60,
  message: 'Too many copilot questions in a short period. Please wait a moment.',
});

// Same timezone discipline as reports.js: "today" means today in the shop.
const { STORE_TZ: TZ } = require('../lib/storeTime');
const localDate = (col) => `(${col} AT TIME ZONE '${TZ}')::date`;
const today = () => `(now() AT TIME ZONE '${TZ}')::date`;

/**
 * SQL date predicate for a parsed period, as a fragment plus its parameters.
 * Everything is parameterised or drawn from a validated constant — no part of
 * the user's question ever reaches a query string.
 */
function periodClause(period, col = 's.created_at') {
  if (period.today) return { sql: `${localDate(col)} = ${today()}`, params: [] };
  if (period.offset) {
    // A single day in the past, e.g. yesterday.
    return { sql: `${localDate(col)} = ${today()} - $OFFSET::int`, params: [period.offset], single: true };
  }
  const days = Math.max(1, Math.min(Number(period.days) || 7, 3650));
  return { sql: `${localDate(col)} > ${today()} - ${days}::int`, params: [] };
}

/** Build "WHERE store = $1 AND <period>" with correct placeholder numbering. */
function scoped(period, storeId, col = 's.created_at') {
  const clause = periodClause(period, col);
  const params = [storeId];
  let sql = clause.sql;
  if (clause.single) {
    params.push(clause.params[0]);
    sql = sql.replace('$OFFSET', `$${params.length}`);
  }
  return { where: `s.store_id = $1 AND s.status <> 'voided' AND ${sql}`, params };
}

/** Product velocity rows joined to supplier, the shape lib/forecast expects. */
async function loadProductAnalytics(storeId, windowDays = forecast.DEFAULTS.windowDays) {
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
       WHERE s.store_id = $1 AND s.status <> 'voided' AND ${localDate('s.created_at')} > ${today()} - $2::int
       GROUP BY si.product_id
     ) w ON w.product_id = p.id
     LEFT JOIN (
       SELECT si.product_id, MAX(s.created_at) AS last_sold_at
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE s.store_id = $1 AND s.status <> 'voided'
       GROUP BY si.product_id
     ) last ON last.product_id = p.id
     WHERE p.store_id = $1 AND p.active = true`,
    [storeId, windowDays]
  );
  return rows;
}

/** Customers with rollups, segmented. */
async function loadCustomerAnalytics(storeId) {
  const { rows } = await pool.query(
    `SELECT c.id, c.name, c.phone, c.total_spent, c.visit_count, c.loyalty_points,
            c.last_purchase_at,
            EXTRACT(DAY FROM (now() - c.last_purchase_at)) AS days_since_last_purchase
     FROM customers c
     WHERE c.store_id = $1 AND c.active = true`,
    [storeId]
  );
  const threshold = forecast.vipThresholdFor(rows.map((r) => r.total_spent));
  return rows.map((r) => forecast.segmentCustomer(r, threshold));
}

// ---------------------------------------------------------------------------
// Intent handlers. Each returns { headline: {code, vars}, rows, format, actions }
// `headline` is a translation key + variables, never a finished sentence — the
// server must not pick a language for a five-language app.
// ---------------------------------------------------------------------------

const HANDLERS = {
  async revenue(storeId, q) {
    const { where, params } = scoped(q.period, storeId);
    const [totals, cogs] = await Promise.all([
      pool.query(
        `SELECT COALESCE(SUM(s.total),0) AS revenue, COUNT(*) AS sales_count,
                COALESCE(SUM(s.discount),0) AS discount
         FROM sales s WHERE ${where}`,
        params
      ),
      pool.query(
        `SELECT COALESCE(SUM(si.cost_price*si.quantity),0) AS cogs
         FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE ${where}`,
        params
      ),
    ]);
    const revenue = Number(totals.rows[0].revenue);
    const count = Number(totals.rows[0].sales_count);
    const profit = revenue - Number(cogs.rows[0].cogs);
    return {
      headline: {
        code: 'copilot.aRevenue',
        vars: {
          revenue,
          count,
          profit,
          average: count ? Number((revenue / count).toFixed(2)) : 0,
        },
      },
      stats: [
        { label: 'copilot.statRevenue', value: revenue, money: true },
        { label: 'copilot.statProfit', value: profit, money: true },
        { label: 'copilot.statTransactions', value: count },
        { label: 'copilot.statAverage', value: count ? revenue / count : 0, money: true },
      ],
      actions: [{ kind: 'view_reports', to: '/admin/reports' }],
    };
  },

  async top_products(storeId, q) {
    const { where, params } = scoped(q.period, storeId);
    const { rows } = await pool.query(
      `SELECT si.product_name AS label,
              SUM(si.quantity) AS units,
              SUM(si.subtotal) AS revenue,
              SUM(si.subtotal - si.cost_price*si.quantity) AS profit
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE ${where}
       GROUP BY si.product_name ORDER BY revenue DESC LIMIT 10`,
      params
    );
    return {
      headline: rows.length
        ? { code: 'copilot.aTopProducts', vars: { name: rows[0].label, units: Number(rows[0].units), revenue: Number(rows[0].revenue) } }
        : { code: 'copilot.aNoSales', vars: {} },
      rows: rows.map((r) => ({
        label: r.label,
        value: Number(r.revenue),
        sub: Number(r.units),
        extra: Number(r.profit),
      })),
      format: 'product_revenue',
      actions: [{ kind: 'view_reports', to: '/admin/reports' }],
    };
  },

  async margin(storeId, q) {
    const { where, params } = scoped(q.period, storeId);
    const { rows } = await pool.query(
      `SELECT si.product_name AS label,
              SUM(si.subtotal) AS revenue,
              SUM(si.subtotal - si.cost_price*si.quantity) AS profit,
              CASE WHEN SUM(si.subtotal) > 0
                   THEN (SUM(si.subtotal - si.cost_price*si.quantity) / SUM(si.subtotal)) * 100
                   ELSE 0 END AS margin_pct
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE ${where}
       GROUP BY si.product_name HAVING SUM(si.subtotal) > 0
       ORDER BY profit DESC LIMIT 10`,
      params
    );
    return {
      headline: rows.length
        ? {
            code: 'copilot.aMargin',
            vars: { name: rows[0].label, profit: Number(rows[0].profit), percent: Number(rows[0].margin_pct).toFixed(1) },
          }
        : { code: 'copilot.aNoSales', vars: {} },
      rows: rows.map((r) => ({
        label: r.label,
        value: Number(r.profit),
        sub: Number(r.margin_pct),
        extra: Number(r.revenue),
      })),
      format: 'product_margin',
      actions: [{ kind: 'view_reports', to: '/admin/reports' }],
    };
  },

  async reorder(storeId) {
    const products = await loadProductAnalytics(storeId);
    const lines = forecast.reorderList(products);
    const groups = forecast.groupBySupplier(lines);
    const totalCost = lines.reduce((sum, l) => sum + l.estimated_cost, 0);
    return {
      headline: lines.length
        ? { code: 'copilot.aReorder', vars: { count: lines.length, value: Number(totalCost.toFixed(2)), suppliers: groups.length } }
        : { code: 'copilot.aReorderNone', vars: {} },
      rows: lines.slice(0, 12).map((l) => ({
        label: l.name,
        value: l.suggested_quantity,
        sub: l.days_to_stockout,
        extra: l.estimated_cost,
        meta: l.supplier_name,
        status: l.status,
        unit: l.unit,
      })),
      format: 'reorder',
      actions: lines.length ? [{ kind: 'create_po', to: '/admin/purchasing' }] : [],
    };
  },

  async low_stock(storeId) {
    const products = await loadProductAnalytics(storeId);
    const lines = forecast
      .reorderList(products)
      .filter((l) => l.status === 'critical' || l.status === 'out_of_stock');
    return {
      headline: lines.length
        ? { code: 'copilot.aLowStock', vars: { count: lines.length, name: lines[0].name } }
        : { code: 'copilot.aLowStockNone', vars: {} },
      rows: lines.slice(0, 12).map((l) => ({
        label: l.name,
        value: l.stock,
        sub: l.days_to_stockout,
        extra: l.suggested_quantity,
        status: l.status,
        unit: l.unit,
      })),
      format: 'low_stock',
      actions: lines.length ? [{ kind: 'create_po', to: '/admin/purchasing' }] : [],
    };
  },

  async slow_moving(storeId) {
    const products = await loadProductAnalytics(storeId);
    const lines = forecast.deadStockList(products);
    const idle = lines.reduce((sum, l) => sum + l.idle_value, 0);
    return {
      headline: lines.length
        ? { code: 'copilot.aSlowMoving', vars: { count: lines.length, value: Number(idle.toFixed(2)) } }
        : { code: 'copilot.aSlowMovingNone', vars: {} },
      rows: lines.slice(0, 12).map((l) => ({
        label: l.name,
        value: l.idle_value,
        sub: l.days_since_last_sale,
        extra: l.stock,
        status: l.status,
        unit: l.unit,
      })),
      format: 'slow_moving',
      actions: lines.length ? [{ kind: 'review_stock', to: '/admin/inventory' }] : [],
    };
  },

  async inactive_customers(storeId) {
    const customers = await loadCustomerAnalytics(storeId);
    const atRisk = customers
      .filter((c) => c.segment === 'at_risk' || c.segment === 'lost')
      .sort((a, b) => b.total_spent - a.total_spent);
    const vip = atRisk.filter((c) => c.is_vip).length;
    return {
      headline: atRisk.length
        ? { code: 'copilot.aInactive', vars: { count: atRisk.length, vip, value: Number(atRisk.reduce((s, c) => s + c.total_spent, 0).toFixed(2)) } }
        : { code: 'copilot.aInactiveNone', vars: {} },
      rows: atRisk.slice(0, 12).map((c) => ({
        label: c.name || c.phone || '—',
        value: c.total_spent,
        sub: c.days_since_last_purchase,
        extra: c.visit_count,
        meta: c.phone,
        status: c.is_vip ? 'vip' : c.segment,
      })),
      format: 'customers',
      actions: atRisk.length ? [{ kind: 'review_customers', to: '/admin/customers?segment=at_risk' }] : [],
    };
  },

  async top_customers(storeId) {
    const customers = await loadCustomerAnalytics(storeId);
    const top = customers.filter((c) => c.visit_count > 0).sort((a, b) => b.total_spent - a.total_spent);
    return {
      headline: top.length
        ? { code: 'copilot.aTopCustomers', vars: { name: top[0].name || top[0].phone || '—', value: top[0].total_spent, count: top[0].visit_count } }
        : { code: 'copilot.aNoCustomers', vars: {} },
      rows: top.slice(0, 12).map((c) => ({
        label: c.name || c.phone || '—',
        value: c.total_spent,
        sub: c.visit_count,
        extra: c.average_basket,
        meta: c.phone,
        status: c.is_vip ? 'vip' : c.segment,
      })),
      format: 'customers',
      actions: [{ kind: 'review_customers', to: '/admin/customers' }],
    };
  },

  async seller_performance(storeId, q) {
    const { where, params } = scoped(q.period, storeId);
    const { rows } = await pool.query(
      `SELECT COALESCE(u.name, 'Unknown') AS label, COUNT(*) AS sales_count,
              COALESCE(SUM(s.total),0) AS revenue, COALESCE(SUM(s.discount),0) AS discount
       FROM sales s LEFT JOIN users u ON u.id = s.seller_id
       WHERE ${where}
       GROUP BY COALESCE(u.name, 'Unknown') ORDER BY revenue DESC`,
      params
    );
    // If the question named somebody, answer about them specifically.
    const subjectNeedle = q.subject ? String(q.subject).toLowerCase().trim() : '';
    const subject = subjectNeedle ? rows.find((r) => String(r.label).toLowerCase().includes(subjectNeedle)) : null;
    const lead = subject || rows[0];
    return {
      headline: lead
        ? {
            code: subject ? 'copilot.aSellerNamed' : 'copilot.aSellerTop',
            vars: { name: lead.label, revenue: Number(lead.revenue), count: Number(lead.sales_count) },
          }
        : { code: 'copilot.aNoSales', vars: {} },
      rows: rows.map((r) => ({
        label: r.label,
        value: Number(r.revenue),
        sub: Number(r.sales_count),
        extra: Number(r.discount),
      })),
      format: 'sellers',
      actions: [{ kind: 'view_reports', to: '/admin/reports' }],
    };
  },

  /**
   * "Why did sales fall?" — compares the asked-about window with the window
   * immediately before it and attributes the change to the products that moved
   * most. An explanation, not just a number.
   */
  async sales_drop(storeId, q) {
    const isSingleOffset = Boolean(q.period?.offset);
    const offset = isSingleOffset ? Math.max(1, Math.floor(Number(q.period.offset) || 1)) : 0;
    const days = isSingleOffset ? 1 : q.period.today ? 7 : Math.max(1, Math.min(Number(q.period.days) || 7, 365));
    const currentCond = isSingleOffset
      ? `${localDate('s.created_at')} = ${today()} - $2::int`
      : `${localDate('s.created_at')} > ${today()} - $2::int`;
    const prevCond = isSingleOffset
      ? `${localDate('s.created_at')} = ${today()} - ($2::int + 1)`
      : `${localDate('s.created_at')} > ${today()} - ($2::int * 2) AND ${localDate('s.created_at')} <= ${today()} - $2::int`;
    const rangeCond = isSingleOffset
      ? `${localDate('s.created_at')} >= ${today()} - ($2::int + 1) AND ${localDate('s.created_at')} <= ${today()} - $2::int`
      : `${localDate('s.created_at')} > ${today()} - ($2::int * 2)`;
    const paramVal = isSingleOffset ? offset : days;

    const [totals, movers] = await Promise.all([
      pool.query(
        `SELECT
           COALESCE(SUM(s.total) FILTER (WHERE ${currentCond}), 0) AS current,
           COALESCE(SUM(s.total) FILTER (WHERE ${prevCond}), 0) AS previous
         FROM sales s WHERE s.store_id = $1 AND s.status <> 'voided'
           AND ${rangeCond}`,
        [storeId, paramVal]
      ),
      pool.query(
        `SELECT si.product_name AS label,
                COALESCE(SUM(si.subtotal) FILTER (WHERE ${currentCond}), 0) AS current,
                COALESCE(SUM(si.subtotal) FILTER (WHERE ${prevCond}), 0) AS previous
         FROM sale_items si JOIN sales s ON s.id = si.sale_id
         WHERE s.store_id = $1 AND s.status <> 'voided' AND ${rangeCond}
         GROUP BY si.product_name`,
        [storeId, paramVal]
      ),
    ]);

    const current = Number(totals.rows[0].current);
    const previous = Number(totals.rows[0].previous);
    const delta = current - previous;
    const pct = previous > 0 ? (delta / previous) * 100 : 0;

    const ranked = movers.rows
      .map((r) => ({ label: r.label, change: Number(r.current) - Number(r.previous), current: Number(r.current) }))
      .filter((r) => Math.abs(r.change) > 0.5)
      .sort((a, b) => (delta < 0 ? a.change - b.change : b.change - a.change))
      .slice(0, 8);

    return {
      headline:
        previous <= 0
          ? { code: 'copilot.aTrendNoBaseline', vars: { revenue: current, days } }
          : {
              code: delta < 0 ? 'copilot.aTrendDown' : 'copilot.aTrendUp',
              vars: {
                percent: Math.abs(pct).toFixed(1),
                days,
                current,
                previous,
                driver: ranked[0]?.label || '',
              },
            },
      stats: [
        { label: 'copilot.statThisPeriod', value: current, money: true },
        { label: 'copilot.statPrevPeriod', value: previous, money: true },
        { label: 'copilot.statChange', value: delta, money: true, signed: true },
      ],
      rows: ranked.map((r) => ({ label: r.label, value: r.change, sub: r.current, signed: true })),
      format: 'movers',
      actions: [{ kind: 'view_reports', to: '/admin/reports' }],
    };
  },

  /** "What should I do today?" — the same briefing the dashboard shows. */
  async daily_briefing(storeId) {
    const insights = await buildBriefing(storeId);
    return {
      headline: { code: 'copilot.aBriefing', vars: { count: insights.filter((i) => i.type !== 'all_clear').length } },
      insights,
      format: 'briefing',
      actions: [],
    };
  },
};

// ---------------------------------------------------------------------------
// POST /api/copilot/ask  { question }
// ---------------------------------------------------------------------------
router.post('/ask', requireAuth, requireManager, copilotAskLimiter, async (req, res) => {
  const question = typeof req.body?.question === 'string' ? req.body.question.slice(0, 300) : '';
  if (!question.trim()) return res.status(400).json({ error: 'A question is required' });

  // If the plan cannot be built, answer from the local rule engine rather than
  // falling back to the platform's keys behind a BYOK-only user's back.
  const executionPlan = await resolveExecutionPlan({
    storeId: req.user.store_id,
    userId: req.user.id,
    purpose: 'chat',
    routingTier: 'fast',
    aiPool,
  }).catch(() => ({ mode: 'auto', storeId: req.user.store_id, steps: [], error: null }));

  let parsed = parseQuestion(question);
  let resolvedIntent = parsed.intent;
  let resolvedPeriod = parsed.period;
  let providerUsed = 'Local Rule Engine';

  // If local confidence is moderate/low, attempt AI understanding
  if (parsed.confidence < 0.6 && (!executionPlan || !executionPlan.error)) {
    try {
      const aiParsed = await aiPool.aiUnderstandQuestion(question, { plan: executionPlan });
      if (aiParsed && HANDLERS[aiParsed.intent]) {
        resolvedIntent = aiParsed.intent;
        providerUsed = aiParsed.provider || 'AI Pool';
        if (aiParsed.period) {
          const found = PERIODS.find((p) => p.id === aiParsed.period);
          if (found) resolvedPeriod = found;
        }
        parsed = {
          ...parsed,
          intent: resolvedIntent,
          period: resolvedPeriod,
          subject: aiParsed.subject || parsed.subject,
          confidence: Math.max(parsed.confidence, aiParsed.confidence || 0.85),
        };
      }
    } catch (e) {
      console.warn('[copilot] AI classification error, keeping local parse:', e.message || e);
    }
  }

  // A weak match falls back to briefing
  const finalIntent = parsed.confidence < 0.25 ? 'daily_briefing' : resolvedIntent;
  const handler = HANDLERS[finalIntent] || HANDLERS.daily_briefing;

  try {
    const result = await handler(req.user.store_id, parsed, req);

    // Concurrently or fast-try AI grounded narrative summary
    let aiSummary = null;
    let aiActionTip = null;
    if (!executionPlan || !executionPlan.error) {
      try {
        const aiGen = await aiPool.aiGenerateSummary({
          question,
          intent: finalIntent,
          plan: executionPlan,
          resultData: {
            headline: result.headline,
            stats: result.stats,
            rows: result.rows?.slice(0, 5),
            insights: result.insights?.slice(0, 5),
          },
        });
        if (aiGen) {
          aiSummary = aiGen.summary;
          aiActionTip = aiGen.action_tip;
          providerUsed = aiGen.provider || providerUsed;
        }
      } catch (summaryErr) {
        console.warn('[copilot] AI summary error:', summaryErr.message || summaryErr);
      }
    }

    res.json({
      question,
      intent: finalIntent,
      confidence: parsed.confidence,
      period: parsed.period.id,
      ai_summary: aiSummary,
      ai_action_tip: aiActionTip,
      ai_provider: providerUsed,
      ...result,
    });
  } catch (err) {
    console.error('[copilot] intent', finalIntent, 'failed:', err);
    res.status(500).json({ error: 'Could not answer that question right now' });
  }
});

/** GET /api/copilot/suggestions — starter questions for the UI. */
router.get('/suggestions', requireAuth, requireManager, (req, res) => {
  res.json({ suggestions: SUGGESTIONS });
});

/** GET /api/copilot/status — diagnostic health and fallback telemetry for AI provider pool. */
router.get('/status', requireAuth, requireManager, (req, res) => {
  res.json(typeof aiPool.getSafeStatusForTenant === 'function' ? aiPool.getSafeStatusForTenant() : aiPool.getPoolStatus());
});

module.exports = wrapRouter(router);

