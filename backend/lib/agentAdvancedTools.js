/**
 * MAGIDA SUPER-AGENT — Advanced Skill Pack
 *
 * Modular advanced tools for forensic auditing, retail analytics, multi-store
 * intelligence, autonomous procurement, WhatsApp campaigns, multimodal image/file
 * analysis, deep web research, live FX rates, and persistent store memory.
 *
 * Every database query is strictly parameterized and scoped to `ctx.storeId`
 * (or verified `store_memberships` for cross-store tools).
 */

const crypto = require('crypto');
const pool = require('../db');
const { aiPool } = require('./aiFallbackPool');
const { applyStockMovement } = require('./stock');
const forecast = require('./forecast');
const { fetchWebPage, deepResearch, getExchangeRates } = require('./webResearch');
const { generateArtifact } = require('./documentGenerator');
const { STORE_TZ: TZ } = require('./storeTime');

/**
 * The vision plan for this turn: the same credential mode as the chat (so a
 * BYOK-only user's photo is never sent through the platform's keys), with the
 * steps filtered to vision-capable models. Null only when there is no chat plan
 * (legacy callers), which keeps the old store-keys-then-platform behaviour.
 */
async function resolveTurnVisionPlan(ctx) {
  if (!ctx.executionPlan) return null;
  const { resolveExecutionPlan } = require('./ai/credentialStore');
  try {
    return await resolveExecutionPlan({
      storeId: ctx.storeId,
      userId: ctx.userId,
      requestedMode: ctx.executionPlan.mode,
      purpose: 'vision',
      aiPool,
    });
  } catch (err) {
    console.warn('[agent] vision plan unavailable:', err?.message || err);
    return { mode: ctx.executionPlan.mode, storeId: ctx.storeId, steps: [], error: null };
  }
}

// Shown to the shop owner, so it names what they can do in the app, not the
// hub's settings.
function noVisionMessage(plan, what) {
  if (plan?.mode === 'byok') {
    return `None of your own AI keys can read photos, so I can't ${what}. Add a Gemini, OpenAI or Claude key in AI settings, or switch to Magida Managed.`;
  }
  return `No AI that can read photos is connected right now, so I can't ${what}. Add a Gemini, OpenAI or Claude key in AI settings, then try again.`;
}

const localDate = (col) => `(${col} AT TIME ZONE '${TZ}')::date`;
const todaySql = () => `(now() AT TIME ZONE '${TZ}')::date`;

async function resolveCategoryId(client, storeId, categoryName) {
  const clean = String(categoryName || '').trim().slice(0, 80);
  if (!clean) return null;
  const existing = await client.query(
    'SELECT id FROM categories WHERE store_id = $1 AND lower(name) = lower($2) LIMIT 1',
    [storeId, clean]
  );
  if (existing.rows[0]) return existing.rows[0].id;
  const ins = await client.query('INSERT INTO categories (store_id, name) VALUES ($1, $2) RETURNING id', [storeId, clean]);
  return ins.rows[0].id;
}

function logAudit(storeId, userId, tool, details) {
  pool
    .query(
      "INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, 'ai_agent_action', $3)",
      [storeId, userId || null, JSON.stringify({ tool, ...details })]
    )
    .catch(() => {});
}

async function listStoreMemories(storeId) {
  try {
    const { rows } = await pool.query(
      'SELECT memory_key, memory_value, updated_at FROM agent_memories WHERE store_id = $1 ORDER BY updated_at DESC LIMIT 30',
      [storeId]
    );
    return rows;
  } catch (err) {
    if (err?.code === '42P01') return [];
    throw err;
  }
}

async function executeAdvancedTool(toolName, args, ctx, { confirmed = false, executeCoreTool }) {
  const { storeId, userId, role, language } = ctx;

  switch (toolName) {
    // =========================================================================
    // 1. FORENSIC AUDITING & LOSS PREVENTION
    // =========================================================================
    case 'detect_anomalies': {
      const days = Math.max(1, Math.min(365, Number(args.days) || 30));
      const [belowFloor, belowFloorAgg, overDiscount, overDiscountAgg, shrinkage, shrinkageAgg, negMargin, missingCost, cashierDiscounts] = await Promise.all([
        pool.query(
          `SELECT s.receipt_number, si.product_name, si.quantity, si.unit_price, si.min_price,
                  ((COALESCE(si.min_price, si.unit_price) - si.unit_price) * si.quantity) AS revenue_lost,
                  COALESCE(u.name, 'Unknown') AS seller_name, s.created_at
           FROM sale_items si
           JOIN sales s ON s.id = si.sale_id
           LEFT JOIN users u ON u.id = s.seller_id
           WHERE s.store_id = $1 AND s.status <> 'voided' AND si.below_min_price = true AND s.created_at >= now() - ($2 || ' days')::interval
           ORDER BY s.created_at DESC LIMIT 20`,
          [storeId, days]
        ),
        pool.query(
          `SELECT COUNT(*)::int AS cnt,
                  COALESCE(SUM((COALESCE(si.min_price, si.unit_price) - si.unit_price) * si.quantity), 0) AS total_lost
           FROM sale_items si JOIN sales s ON s.id = si.sale_id
           WHERE s.store_id = $1 AND s.status <> 'voided' AND si.below_min_price = true AND s.created_at >= now() - ($2 || ' days')::interval`,
          [storeId, days]
        ),
        pool.query(
          `SELECT s.receipt_number, s.total, s.discount, COALESCE(u.name, 'Unknown') AS seller_name, s.created_at
           FROM sales s LEFT JOIN users u ON u.id = s.seller_id
           WHERE s.store_id = $1 AND s.status <> 'voided' AND s.discount_over_limit = true AND s.created_at >= now() - ($2 || ' days')::interval
           ORDER BY s.created_at DESC LIMIT 20`,
          [storeId, days]
        ),
        pool.query(
          `SELECT COUNT(*)::int AS cnt
           FROM sales s
           WHERE s.store_id = $1 AND s.status <> 'voided' AND s.discount_over_limit = true AND s.created_at >= now() - ($2 || ' days')::interval`,
          [storeId, days]
        ),
        pool.query(
          `SELECT p.name AS product_name, m.type, ABS(m.quantity) AS units,
                  (ABS(m.quantity) * COALESCE(p.cost, p.price)) AS est_value, m.note, m.created_at
           FROM stock_movements m JOIN products p ON p.id = m.product_id
           WHERE m.store_id = $1 AND m.type IN ('damage', 'loss') AND m.created_at >= now() - ($2 || ' days')::interval
           ORDER BY est_value DESC LIMIT 20`,
          [storeId, days]
        ),
        pool.query(
          `SELECT COUNT(*)::int AS cnt,
                  COALESCE(SUM(ABS(m.quantity) * COALESCE(p.cost, p.price)), 0) AS total_val
           FROM stock_movements m JOIN products p ON p.id = m.product_id
           WHERE m.store_id = $1 AND m.type IN ('damage', 'loss') AND m.created_at >= now() - ($2 || ' days')::interval`,
          [storeId, days]
        ),
        pool.query(
          `SELECT id, name, price, cost, stock_quantity FROM products
           WHERE store_id = $1 AND active = true AND cost > 0 AND price < cost ORDER BY (cost - price) DESC LIMIT 15`,
          [storeId]
        ),
        pool.query(
          `SELECT COUNT(*) AS count FROM products WHERE store_id = $1 AND active = true AND COALESCE(cost, 0) <= 0`,
          [storeId]
        ),
        pool.query(
          `SELECT COALESCE(u.name, 'Unknown') AS seller_name, COUNT(*) AS sales_count,
                  COALESCE(SUM(s.discount), 0) AS total_discount, COALESCE(SUM(s.total), 0) AS total_sales
           FROM sales s LEFT JOIN users u ON u.id = s.seller_id
           WHERE s.store_id = $1 AND s.status <> 'voided' AND s.created_at >= now() - ($2 || ' days')::interval
           GROUP BY COALESCE(u.name, 'Unknown') ORDER BY total_discount DESC LIMIT 10`,
          [storeId, days]
        ),
      ]);

      const shrinkageCount = Number(shrinkageAgg.rows[0]?.cnt || shrinkage.rows.length);
      const shrinkageValue = Number(shrinkageAgg.rows[0]?.total_val || 0);
      const belowFloorCount = Number(belowFloorAgg.rows[0]?.cnt || belowFloor.rows.length);
      const floorLoss = Number(belowFloorAgg.rows[0]?.total_lost || 0);
      const overLimitCount = Number(overDiscountAgg.rows[0]?.cnt || overDiscount.rows.length);

      return {
        window_days: days,
        currency: ctx.store.currency,
        below_floor_count: belowFloorCount,
        below_floor_revenue_lost: Number(floorLoss.toFixed(2)),
        below_floor_sales: belowFloor.rows.slice(0, 10),
        over_limit_discounts_count: overLimitCount,
        over_limit_discounts: overDiscount.rows.slice(0, 10),
        shrinkage_events: shrinkageCount,
        shrinkage_value: Number(shrinkageValue.toFixed(2)),
        shrinkage_items: shrinkage.rows.slice(0, 10),
        negative_margin_products: negMargin.rows,
        missing_cost_products_count: Number(missingCost.rows[0]?.count || 0),
        cashier_discount_breakdown: cashierDiscounts.rows,
        visual: {
          kind: 'kpi_grid',
          title: `Loss & Anomaly Audit (${days}d)`,
          items: [
            { label: 'Below-Floor Sales', value: String(belowFloorCount) },
            { label: 'Over-Limit Discounts', value: String(overLimitCount) },
            { label: 'Damage/Loss Value', value: `${Math.round(shrinkageValue).toLocaleString()} ${ctx.store.currency}` },
            { label: 'Negative-Margin SKUs', value: String(negMargin.rows.length) },
          ],
        },
        navigate: '/admin/sales',
      };
    }

    case 'get_audit_logs': {
      const limit = Math.min(40, Math.max(5, Number(args.limit) || 20));
      const action = String(args.action || '').trim();
      const { rows } = await pool.query(
        `SELECT a.id, a.action, a.details, a.created_at, COALESCE(u.name, 'System') AS actor
         FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
         WHERE a.store_id = $1 AND ($2 = '' OR a.action ILIKE '%' || $2 || '%')
         ORDER BY a.created_at DESC LIMIT $3`,
        [storeId, action, limit]
      );
      return { count: rows.length, logs: rows };
    }

    case 'get_stock_history': {
      const limit = Math.min(40, Math.max(5, Number(args.limit) || 20));
      let productId = Number(args.product_id) || null;
      if (!productId && args.product_name) {
        const pr = await pool.query(
          "SELECT id FROM products WHERE store_id = $1 AND name ILIKE '%' || $2 || '%' ORDER BY active DESC LIMIT 1",
          [storeId, String(args.product_name).trim()]
        );
        productId = pr.rows[0]?.id || null;
      }
      const { rows } = await pool.query(
        `SELECT m.id, p.name AS product_name, m.type, m.quantity, m.balance_after, m.note, m.created_at,
                COALESCE(u.name, 'System') AS actor
         FROM stock_movements m
         JOIN products p ON p.id = m.product_id
         LEFT JOIN users u ON u.id = m.created_by
         WHERE m.store_id = $1 AND ($2::int IS NULL OR m.product_id = $2)
         ORDER BY m.created_at DESC LIMIT $3`,
        [storeId, productId, limit]
      );
      return { count: rows.length, movements: rows, navigate: '/admin/inventory' };
    }

    // =========================================================================
    // 2. DEEP RETAIL INTELLIGENCE & MERCHANDISING
    // =========================================================================
    case 'analyze_basket_pairs': {
      const days = Math.max(7, Math.min(365, Number(args.days) || 60));
      const { rows } = await pool.query(
        `SELECT a.product_name AS item_a, b.product_name AS item_b, COUNT(*) AS pair_count,
                ROUND(AVG(a.subtotal + b.subtotal), 2) AS avg_combined_value
         FROM sale_items a
         JOIN sale_items b ON a.sale_id = b.sale_id AND a.product_name < b.product_name
         JOIN sales s ON s.id = a.sale_id
         WHERE s.store_id = $1 AND s.status <> 'voided' AND s.created_at >= now() - ($2 || ' days')::interval
         GROUP BY a.product_name, b.product_name
         ORDER BY pair_count DESC LIMIT 15`,
        [storeId, days]
      );
      return {
        window_days: days,
        pairs: rows,
        visual: rows.length > 0 ? {
          kind: 'table',
          title: `Frequently Bought Together (${days}d)`,
          columns: [
            { key: 'item_a', label: 'Product A' },
            { key: 'item_b', label: 'Product B' },
            { key: 'pair_count', label: 'Baskets' },
          ],
          rows: rows.slice(0, 8),
        } : undefined,
      };
    }

    case 'analyze_hourly_heatmap': {
      const days = Math.max(7, Math.min(365, Number(args.days) || 30));
      const [byHour, byDow] = await Promise.all([
        pool.query(
          `SELECT EXTRACT(HOUR FROM (created_at AT TIME ZONE '${TZ}'))::int AS hour,
                  COUNT(*) AS sales_count, COALESCE(SUM(total), 0) AS revenue
           FROM sales WHERE store_id = $1 AND status <> 'voided' AND created_at >= now() - ($2 || ' days')::interval
           GROUP BY hour ORDER BY hour ASC`,
          [storeId, days]
        ),
        pool.query(
          `SELECT EXTRACT(DOW FROM (created_at AT TIME ZONE '${TZ}'))::int AS dow,
                  COUNT(*) AS sales_count, COALESCE(SUM(total), 0) AS revenue
           FROM sales WHERE store_id = $1 AND status <> 'voided' AND created_at >= now() - ($2 || ' days')::interval
           GROUP BY dow ORDER BY dow ASC`,
          [storeId, days]
        ),
      ]);
      const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const weekdaySeries = byDow.rows.map((r) => ({
        day: dayNames[Number(r.dow)] || String(r.dow),
        sales_count: Number(r.sales_count),
        revenue: Number(r.revenue),
      }));
      const peakHour = [...byHour.rows].sort((a, b) => Number(b.revenue) - Number(a.revenue))[0] || null;
      const peakDay = [...weekdaySeries].sort((a, b) => b.revenue - a.revenue)[0] || null;
      return {
        window_days: days,
        currency: ctx.store.currency,
        peak_hour: peakHour ? `${String(peakHour.hour).padStart(2, '0')}:00` : null,
        peak_day: peakDay?.day || null,
        by_hour: byHour.rows,
        by_weekday: weekdaySeries,
        visual: weekdaySeries.length > 0 ? {
          kind: 'bar_chart',
          title: `Sales by Day of Week (${days}d · ${ctx.store.currency})`,
          data: weekdaySeries.map((d) => ({ label: d.day, value: Math.round(d.revenue) })),
        } : undefined,
      };
    }

    case 'analyze_abc_inventory': {
      const days = Math.max(7, Math.min(365, Number(args.days) || 60));
      const { rows } = await pool.query(
        `SELECT p.id, p.name, p.stock_quantity, COALESCE(p.cost, 0) AS cost,
                (p.stock_quantity * COALESCE(p.cost, 0)) AS stock_value,
                COALESCE(s.rev, 0) AS revenue, COALESCE(s.units, 0) AS units
         FROM products p
         LEFT JOIN (
           SELECT si.product_id, SUM(si.subtotal) AS rev, SUM(si.quantity) AS units
           FROM sale_items si JOIN sales sa ON sa.id = si.sale_id
           WHERE sa.store_id = $1 AND sa.status <> 'voided' AND sa.created_at >= now() - ($2 || ' days')::interval AND si.product_id IS NOT NULL
           GROUP BY si.product_id
         ) s ON s.product_id = p.id
         WHERE p.store_id = $1 AND p.active = true
         ORDER BY revenue DESC, stock_value DESC`,
        [storeId, days]
      );
      const totalRev = rows.reduce((s, r) => s + Number(r.revenue), 0);
      let cumulative = 0;
      const buckets = { A: { count: 0, revenue: 0, stock_value: 0 }, B: { count: 0, revenue: 0, stock_value: 0 }, C: { count: 0, revenue: 0, stock_value: 0 } };
      const classified = rows.map((r) => {
        const rev = Number(r.revenue);
        const share = totalRev > 0 ? (cumulative / totalRev) * 100 : 100;
        const tier = rev <= 0 ? 'C' : share < 80 ? 'A' : share < 95 ? 'B' : 'C';
        cumulative += rev;
        buckets[tier].count += 1;
        buckets[tier].revenue += rev;
        buckets[tier].stock_value += Number(r.stock_value);
        return { name: r.name, tier, revenue: rev, units: Number(r.units), stock_value: Number(r.stock_value) };
      });
      return {
        window_days: days,
        currency: ctx.store.currency,
        summary: buckets,
        top_a_items: classified.filter((c) => c.tier === 'A').slice(0, 10),
        heaviest_c_capital: classified.filter((c) => c.tier === 'C').sort((a, b) => b.stock_value - a.stock_value).slice(0, 8),
        visual: {
          kind: 'kpi_grid',
          title: `ABC Inventory Classification (${days}d)`,
          items: [
            { label: 'Class A (80% rev)', value: `${buckets.A.count} SKUs` },
            { label: 'Class B (15% rev)', value: `${buckets.B.count} SKUs` },
            { label: 'Class C (5% / idle)', value: `${buckets.C.count} SKUs` },
            { label: 'Cash in Class C', value: `${Math.round(buckets.C.stock_value).toLocaleString()} ${ctx.store.currency}` },
          ],
        },
      };
    }

    case 'analyze_category_performance': {
      const days = Math.max(1, Math.min(365, Number(args.days) || 30));
      const { rows } = await pool.query(
        `SELECT COALESCE(si.category_name, c.name, 'Uncategorized') AS category,
                SUM(si.quantity) AS units,
                SUM(si.subtotal) AS revenue,
                SUM(si.subtotal - si.cost_price * si.quantity) AS profit
         FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         LEFT JOIN products p ON p.id = si.product_id
         LEFT JOIN categories c ON c.id = p.category_id
         WHERE s.store_id = $1 AND s.status <> 'voided' AND s.created_at >= now() - ($2 || ' days')::interval
         GROUP BY 1 ORDER BY revenue DESC LIMIT 15`,
        [storeId, days]
      );
      const enriched = rows.map((r) => {
        const rev = Number(r.revenue);
        const prof = Number(r.profit);
        return {
          category: r.category,
          units: Number(r.units),
          revenue: rev,
          profit: prof,
          margin_pct: rev > 0 ? Number(((prof / rev) * 100).toFixed(1)) : 0,
        };
      });
      return {
        window_days: days,
        currency: ctx.store.currency,
        categories: enriched,
        visual: enriched.length > 0 ? {
          kind: 'bar_chart',
          title: `Revenue by Category (${days}d · ${ctx.store.currency})`,
          data: enriched.slice(0, 8).map((c) => ({ label: c.category.slice(0, 12), value: Math.round(c.revenue) })),
        } : undefined,
      };
    }

    case 'compare_periods': {
      const days = Math.max(1, Math.min(180, Number(args.days) || 30));
      const res = await pool.query(
        `SELECT
           COALESCE(SUM(s.total) FILTER (WHERE ${localDate('s.created_at')} > ${todaySql()} - $2::int), 0) AS cur_rev,
           COUNT(*) FILTER (WHERE ${localDate('s.created_at')} > ${todaySql()} - $2::int) AS cur_cnt,
           COALESCE(SUM(s.total) FILTER (WHERE ${localDate('s.created_at')} > ${todaySql()} - ($2::int * 2)
                                          AND ${localDate('s.created_at')} <= ${todaySql()} - $2::int), 0) AS prev_rev,
           COUNT(*) FILTER (WHERE ${localDate('s.created_at')} > ${todaySql()} - ($2::int * 2)
                              AND ${localDate('s.created_at')} <= ${todaySql()} - $2::int) AS prev_cnt
         FROM sales s WHERE s.store_id = $1 AND s.status <> 'voided' AND ${localDate('s.created_at')} > ${todaySql()} - ($2::int * 2)`,
        [storeId, days]
      );
      const r = res.rows[0];
      const curRev = Number(r.cur_rev);
      const prevRev = Number(r.prev_rev);
      const deltaPct = prevRev > 0 ? Number((((curRev - prevRev) / prevRev) * 100).toFixed(1)) : null;
      return {
        window_days: days,
        currency: ctx.store.currency,
        current_revenue: curRev,
        previous_revenue: prevRev,
        revenue_delta: curRev - prevRev,
        revenue_delta_pct: deltaPct,
        current_sales: Number(r.cur_cnt),
        previous_sales: Number(r.prev_cnt),
        visual: {
          kind: 'kpi_grid',
          title: `Period Comparison (${days}d vs prior ${days}d)`,
          items: [
            { label: `Last ${days}d`, value: `${Math.round(curRev).toLocaleString()} ${ctx.store.currency}` },
            { label: `Prior ${days}d`, value: `${Math.round(prevRev).toLocaleString()} ${ctx.store.currency}` },
            { label: 'Growth', value: deltaPct === null ? 'N/A' : `${deltaPct > 0 ? '+' : ''}${deltaPct}%` },
            { label: 'Sales Count', value: `${r.cur_cnt} vs ${r.prev_cnt}` },
          ],
        },
      };
    }

    case 'run_what_if_simulation': {
      const pricePct = Number(args.price_change_pct) || 0;
      const costPct = Number(args.cost_change_pct) || 0;
      const expPct = Number(args.expense_change_pct) || 0;
      const volPct = Number(args.volume_change_pct) || 0;
      const ov = await executeCoreTool('get_store_overview', { period: 'month' }, ctx);
      const baseRev = Number(ov.revenue) || 0;
      const baseCogs = Math.max(0, baseRev - (Number(ov.gross_profit) || 0));
      const baseExp = Number(ov.expenses) || 0;
      const baseNet = baseRev - baseCogs - baseExp;

      const simRev = baseRev * (1 + pricePct / 100) * (1 + volPct / 100);
      const simCogs = baseCogs * (1 + costPct / 100) * (1 + volPct / 100);
      const simExp = baseExp * (1 + expPct / 100);
      const simNet = simRev - simCogs - simExp;
      const monthlyDelta = simNet - baseNet;

      return {
        currency: ctx.store.currency,
        assumptions: { price_change_pct: pricePct, cost_change_pct: costPct, expense_change_pct: expPct, volume_change_pct: volPct },
        baseline_30d: { revenue: Math.round(baseRev), cogs: Math.round(baseCogs), expenses: Math.round(baseExp), net_profit: Math.round(baseNet) },
        projected_30d: { revenue: Math.round(simRev), cogs: Math.round(simCogs), expenses: Math.round(simExp), net_profit: Math.round(simNet) },
        monthly_profit_delta: Math.round(monthlyDelta),
        annual_profit_delta: Math.round(monthlyDelta * 12),
        visual: {
          kind: 'kpi_grid',
          title: 'What-If 30-Day Simulation',
          items: [
            { label: 'Current Net (30d)', value: `${Math.round(baseNet).toLocaleString()} ${ctx.store.currency}` },
            { label: 'Projected Net (30d)', value: `${Math.round(simNet).toLocaleString()} ${ctx.store.currency}` },
            { label: 'Monthly Impact', value: `${monthlyDelta >= 0 ? '+' : ''}${Math.round(monthlyDelta).toLocaleString()} ${ctx.store.currency}` },
            { label: 'Annual Impact', value: `${monthlyDelta >= 0 ? '+' : ''}${Math.round(monthlyDelta * 12).toLocaleString()} ${ctx.store.currency}` },
          ],
        },
      };
    }

    // =========================================================================
    // 3. MULTI-STORE EMPIRE INTELLIGENCE
    // =========================================================================
    case 'list_my_stores': {
      const { rows } = await pool.query(
        `SELECT s.id, s.name, s.currency, s.status, s.plan, m.role
         FROM store_memberships m JOIN stores s ON s.id = m.store_id
         WHERE m.user_id = $1 ORDER BY (s.id = $2) DESC, lower(s.name) ASC`,
        [userId, storeId]
      );
      return { count: rows.length, current_store_id: storeId, stores: rows };
    }

    case 'compare_my_stores': {
      const days = Math.max(1, Math.min(365, Number(args.days) || 30));
      const { rows } = await pool.query(
        `SELECT s.id, s.name, s.currency, m.role,
                COALESCE(sa.rev, 0) AS revenue,
                COALESCE(sa.cnt, 0) AS sales_count,
                COALESCE(cg.cogs, 0) AS cogs,
                COALESCE(ex.exp, 0) AS expenses,
                COALESCE(st.low_stock, 0) AS low_stock_count
         FROM store_memberships m
         JOIN stores s ON s.id = m.store_id
         LEFT JOIN (
           SELECT store_id, SUM(total) AS rev, COUNT(*) AS cnt
           FROM sales WHERE status <> 'voided' AND created_at >= now() - ($2 || ' days')::interval GROUP BY store_id
         ) sa ON sa.store_id = s.id
         LEFT JOIN (
           SELECT sa2.store_id, SUM(si.cost_price * si.quantity) AS cogs
           FROM sale_items si JOIN sales sa2 ON sa2.id = si.sale_id
           WHERE sa2.status <> 'voided' AND sa2.created_at >= now() - ($2 || ' days')::interval GROUP BY sa2.store_id
         ) cg ON cg.store_id = s.id
         LEFT JOIN (
           SELECT store_id, SUM(amount) AS exp
           FROM expenses WHERE created_at >= now() - ($2 || ' days')::interval GROUP BY store_id
         ) ex ON ex.store_id = s.id
         LEFT JOIN (
           SELECT store_id, COUNT(*) FILTER (WHERE stock_quantity <= low_stock_threshold) AS low_stock
           FROM products WHERE active = true GROUP BY store_id
         ) st ON st.store_id = s.id
         WHERE m.user_id = $1
         ORDER BY revenue DESC`,
        [userId, days]
      );
      const branches = rows.map((r) => {
        const rev = Number(r.revenue);
        const net = rev - Number(r.cogs) - Number(r.expenses);
        return {
          store_id: r.id,
          name: r.name,
          currency: r.currency,
          role: r.role,
          revenue: rev,
          sales_count: Number(r.sales_count),
          expenses: Number(r.expenses),
          net_profit: Number(net.toFixed(2)),
          low_stock_count: Number(r.low_stock_count),
        };
      });
      return {
        window_days: days,
        branch_count: branches.length,
        branches,
        visual: branches.length > 0 ? {
          kind: 'bar_chart',
          title: `Branch Revenue Comparison (${days}d)`,
          data: branches.slice(0, 10).map((b) => ({ label: b.name.slice(0, 12), value: Math.round(b.revenue) })),
        } : undefined,
      };
    }

    case 'check_store_health_checklist': {
      const [prodStats, staffStats, supCount, overdueDues, userRow] = await Promise.all([
        pool.query(
          `SELECT COUNT(*) AS total,
                  COUNT(*) FILTER (WHERE COALESCE(cost,0) > 0) AS with_cost,
                  COUNT(*) FILTER (WHERE stock_quantity <= 0) AS out_of_stock
           FROM products WHERE store_id = $1 AND active = true`,
          [storeId]
        ),
        pool.query("SELECT COUNT(*) AS active_staff FROM users WHERE store_id = $1 AND active = true AND role <> 'admin'", [storeId]),
        pool.query('SELECT COUNT(*) AS count FROM suppliers WHERE store_id = $1 AND active = true', [storeId]),
        pool.query(
          `SELECT COUNT(*) AS count FROM dues WHERE store_id = $1 AND status IN ('unpaid','partial') AND due_date < ${todaySql()}`,
          [storeId]
        ).catch(() => ({ rows: [{ count: 0 }] })),
        pool.query('SELECT pin_hash, google_sub FROM users WHERE id = $1', [userId]),
      ]);
      const p = prodStats.rows[0];
      const u = userRow.rows[0] || {};
      const checks = [
        { item: 'Store phone & address configured', ok: Boolean(ctx.store.phone && ctx.store.address) },
        { item: 'Catalog populated (>0 active products)', ok: Number(p.total) > 0 },
        { item: 'Product cost prices entered (accurate profit)', ok: Number(p.total) > 0 && Number(p.with_cost) === Number(p.total) },
        { item: 'Zero out-of-stock active products', ok: Number(p.out_of_stock) === 0 },
        { item: 'Suppliers registered for restocking', ok: Number(supCount.rows[0].count) > 0 },
        { item: 'Cashier / manager staff configured', ok: Number(staffStats.rows[0].active_staff) > 0 },
        { item: 'No overdue unpaid dues', ok: Number(overdueDues.rows[0].count) === 0 },
        { item: 'Admin PIN set for offline/settings security', ok: Boolean(u.pin_hash) },
        { item: 'Google account linked for multi-store sign-in', ok: Boolean(u.google_sub) },
      ];
      const score = Math.round((checks.filter((c) => c.ok).length / checks.length) * 100);
      return {
        health_score_pct: score,
        passed: checks.filter((c) => c.ok).length,
        total: checks.length,
        checks,
        visual: {
          kind: 'table',
          title: `Store Readiness Score: ${score}%`,
          columns: [
            { key: 'item', label: 'Check' },
            { key: 'status', label: 'Status' },
          ],
          rows: checks.map((c) => ({ item: c.item, status: c.ok ? 'PASS' : 'ACTION NEEDED' })),
        },
      };
    }

    // =========================================================================
    // 4. AUTONOMOUS OPERATIONS (BULK IMPORT, AUTO POs, CAMPAIGNS, DEVICES, BUNDLES)
    // =========================================================================
    case 'bulk_import_products': {
      const items = Array.isArray(args.products) ? args.products.slice(0, 200) : [];
      if (items.length === 0) return { error: 'Provide a non-empty products array ([{ name, price, cost?, stock_quantity?, category_name?, unit? }]).' };

      if (!confirmed && items.length > 5) {
        return {
          needs_confirmation: true,
          summary: `Import ${items.length} products into "${ctx.store.name}"`,
          tool: toolName,
          args: { products: items },
          preview: items.slice(0, 8).map((p) => ({ name: p.name, price: p.price, stock: p.stock_quantity || 0 })),
        };
      }

      const client = await pool.connect();
      let created = 0;
      let skipped = 0;
      try {
        await client.query('BEGIN');
        for (const raw of items) {
          const name = String(raw?.name || '').trim().slice(0, 160);
          const price = Number(raw?.price);
          if (!name || !Number.isFinite(price) || price < 0) { skipped++; continue; }
          const cost = Math.max(0, Number(raw?.cost) || 0);
          const stockQty = Math.max(0, Number(raw?.stock_quantity) || 0);
          const unit = String(raw?.unit || 'pcs').trim().slice(0, 24) || 'pcs';
          const catId = raw?.category_name ? await resolveCategoryId(client, storeId, raw.category_name) : null;
          const ins = await client.query(
            `INSERT INTO products (local_id, store_id, name, barcode, sku, category_id, price, min_price, cost, stock_quantity, unit, low_stock_threshold, active)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,0,$10,$11,true) RETURNING id`,
            [
              crypto.randomUUID(),
              storeId,
              name,
              raw?.barcode ? String(raw.barcode).trim().slice(0, 80) : null,
              raw?.sku ? String(raw.sku).trim().slice(0, 80) : null,
              catId,
              price,
              raw?.min_price !== undefined ? Math.max(0, Number(raw.min_price) || 0) : price,
              cost,
              unit,
              Math.max(0, Number(raw?.low_stock_threshold) || 5),
            ]
          );
          if (stockQty > 0) {
            await applyStockMovement(client, {
              productId: ins.rows[0].id,
              storeId,
              type: 'initial',
              quantity: stockQty,
              note: 'Bulk import via AI Agent',
              userId,
            });
          }
          created++;
        }
        await client.query('COMMIT');
        logAudit(storeId, userId, toolName, { created, skipped });
        return { status: 'imported', created_count: created, skipped_count: skipped, navigate: '/admin/products' };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    case 'auto_draft_reorder_pos': {
      const reorder = await executeCoreTool('get_reorder_list', { limit: 200 }, ctx);
      const lines = reorder.items || [];
      if (lines.length === 0) return { status: 'nothing_to_reorder', message: 'All active products are above reorder point.' };

      const groups = forecast.groupBySupplier(lines);
      if (!confirmed) {
        return {
          needs_confirmation: true,
          summary: `Auto-draft ${groups.length} supplier Purchase Order(s) covering ${lines.length} low-stock SKU(s)`,
          tool: toolName,
          args: {},
          preview: groups.slice(0, 6).map((g) => ({
            supplier: g.supplier_name || 'Unassigned Supplier',
            items: (g.lines || []).length,
            estimated_cost: Math.round(g.estimated_total || 0),
          })),
        };
      }

      const createdPos = [];
      for (const g of groups) {
        const res = await executeCoreTool(
          'create_purchase_order',
          {
            supplier_id: g.supplier_id || undefined,
            supplier_name: g.supplier_name || 'General Restock',
            note: 'Auto-drafted by MAGIDA AI Agent from reorder forecast',
            items: (g.lines || []).map((it) => ({
              product_id: it.product_id,
              product_name: it.name,
              quantity: it.suggested_quantity,
              unit_cost: it.unit_cost != null
                ? Number(it.unit_cost)
                : it.suggested_quantity
                  ? Number(((it.estimated_cost || 0) / it.suggested_quantity).toFixed(2))
                  : 0,
            })),
          },
          ctx
        );
        if (res.purchase_order) createdPos.push(res.purchase_order);
      }
      return { status: 'created', po_count: createdPos.length, purchase_orders: createdPos, navigate: '/admin/purchasing' };
    }

    case 'update_purchase_order_status': {
      const poId = Number(args.po_id);
      const nextStatus = ['sent', 'cancelled'].includes(args.status) ? args.status : null;
      if (!Number.isInteger(poId) || !nextStatus) return { error: 'Provide valid po_id and status ("sent" or "cancelled").' };
      const upd = await pool.query(
        `UPDATE purchase_orders SET status = $1, sent_at = CASE WHEN $1 = 'sent' THEN COALESCE(sent_at, now()) ELSE sent_at END
         WHERE id = $2 AND store_id = $3 AND status IN ('draft','sent') RETURNING id, reference, status`,
        [nextStatus, poId, storeId]
      );
      if (!upd.rows[0]) return { error: 'Purchase order not found or cannot change status.' };
      logAudit(storeId, userId, toolName, { po_id: poId, status: nextStatus });
      return { status: 'updated', purchase_order: upd.rows[0], navigate: '/admin/purchasing' };
    }

    case 'receive_purchase_order': {
      const poId = Number(args.po_id);
      if (!Number.isInteger(poId) || poId <= 0) return { error: 'Valid po_id is required.' };
      const poRes = await pool.query('SELECT * FROM purchase_orders WHERE id = $1 AND store_id = $2', [poId, storeId]);
      const po = poRes.rows[0];
      if (!po) return { error: 'Purchase order not found.' };
      if (po.status === 'received' || po.status === 'cancelled') return { error: `Purchase order is already ${po.status}.` };

      const itemsRes = await pool.query('SELECT * FROM purchase_order_items WHERE purchase_order_id = $1', [poId]);
      if (!confirmed) {
        return {
          needs_confirmation: true,
          summary: `Receive Purchase Order ${po.reference || `#${po.id}`} into stock (${itemsRes.rows.length} line items)`,
          tool: toolName,
          args: { po_id: poId },
          preview: itemsRes.rows.slice(0, 8).map((i) => ({ product: i.product_name, remaining: Number(i.quantity_ordered) - Number(i.quantity_received) })),
        };
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Re-read & lock the PO row inside the transaction to prevent concurrent
        // double-receiving against stale pre-confirmation reads.
        const lockedPoRes = await client.query(
          'SELECT * FROM purchase_orders WHERE id = $1 AND store_id = $2 FOR UPDATE',
          [poId, storeId]
        );
        const lockedPo = lockedPoRes.rows[0];
        if (!lockedPo) {
          await client.query('ROLLBACK');
          return { error: 'Purchase order not found.' };
        }
        if (lockedPo.status === 'received' || lockedPo.status === 'cancelled') {
          await client.query('ROLLBACK');
          return { error: `Purchase order is already ${lockedPo.status}.` };
        }

        const freshItemsRes = await client.query(
          'SELECT * FROM purchase_order_items WHERE purchase_order_id = $1 ORDER BY product_id ASC NULLS LAST, id ASC',
          [poId]
        );

        let restockedLines = 0;
        for (const item of freshItemsRes.rows) {
          const remaining = Math.round(Math.max(0, Number(item.quantity_ordered) - Number(item.quantity_received)) * 100) / 100;
          if (remaining <= 0) continue;
          if (item.product_id) {
            await applyStockMovement(client, {
              productId: item.product_id,
              storeId,
              type: 'restock',
              quantity: remaining,
              note: `Received PO ${lockedPo.reference || `#${lockedPo.id}`} via AI Agent`,
              userId,
            });
          }
          await client.query('UPDATE purchase_order_items SET quantity_received = quantity_ordered WHERE id = $1', [item.id]);
          restockedLines++;
        }
        await client.query("UPDATE purchase_orders SET status = 'received', received_at = now() WHERE id = $1", [poId]);
        await client.query('COMMIT');
        logAudit(storeId, userId, toolName, { po_id: poId, restocked_lines: restockedLines });
        return { status: 'received', po_id: poId, restocked_lines: restockedLines, navigate: '/admin/purchasing' };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    case 'create_customer_campaign': {
      const name = String(args.name || 'Customer Outreach').trim().slice(0, 120);
      const segment = ['vip', 'at_risk', 'lost', 'all'].includes(args.segment) ? args.segment : 'at_risk';
      const message = String(args.message || '').trim().slice(0, 600);
      if (!message) return { error: 'Campaign message text is required.' };

      const custRes = await executeCoreTool('search_customers', { segment: segment === 'all' ? '' : segment, limit: 500 }, ctx);
      const targets = (custRes.customers || []).filter((c) => c.phone && String(c.phone).replace(/\D/g, '').length >= 8);

      const ins = await pool.query(
        `INSERT INTO customer_campaigns (store_id, name, segment, message, customer_count, created_by)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, name, segment, customer_count`,
        [storeId, name, segment, message, targets.length, userId]
      );
      logAudit(storeId, userId, toolName, { campaign_id: ins.rows[0].id, segment, count: targets.length });

      const links = targets.slice(0, 25).map((c) => {
        let digits = String(c.phone).replace(/\D/g, '');
        if (digits.length === 9 && digits.startsWith('6')) digits = `237${digits}`;
        const personalized = message.replace(/\{name\}/gi, c.name || '');
        return {
          customer: c.name || c.phone,
          phone: c.phone,
          whatsapp_url: `https://wa.me/${digits}?text=${encodeURIComponent(personalized)}`,
        };
      });

      const artifact = generateArtifact({
        format: 'txt',
        title: `WhatsApp Campaign - ${name}`,
        store: ctx.store,
        bodyText: `Segment: ${segment.toUpperCase()} (${targets.length} reachable)\n\nMessage Template:\n${message}\n\nRecipients:\n${links
          .map((l) => `- ${l.customer} (${l.phone}): ${l.whatsapp_url}`)
          .join('\n')}`,
      });

      return {
        status: 'created',
        campaign: ins.rows[0],
        reachable_customers: targets.length,
        whatsapp_links: links.slice(0, 8),
        artifact,
        navigate: '/admin/customers',
      };
    }

    case 'create_promo_bundle': {
      const names = Array.isArray(args.product_names) ? args.product_names.slice(0, 6) : [];
      const discountPct = Math.max(0, Math.min(50, Number(args.discount_pct) || 10));
      if (names.length < 2) return { error: 'Provide at least 2 product_names to build a bundle.' };

      const matched = [];
      const seenProdIds = new Set();
      for (const n of names) {
        const r = await pool.query(
          "SELECT id, name, price, cost, unit FROM products WHERE store_id = $1 AND active = true AND name ILIKE '%' || $2 || '%' LIMIT 1",
          [storeId, String(n).trim()]
        );
        if (r.rows[0] && !seenProdIds.has(Number(r.rows[0].id))) {
          seenProdIds.add(Number(r.rows[0].id));
          matched.push(r.rows[0]);
        }
      }
      if (matched.length < 2) return { error: 'Could not match at least 2 active products from your catalog.' };

      const regularPrice = matched.reduce((s, p) => s + Number(p.price), 0);
      const totalCost = matched.reduce((s, p) => s + Number(p.cost || 0), 0);
      const bundlePrice = Math.round(regularPrice * (1 - discountPct / 100));
      const profit = bundlePrice - totalCost;
      const marginPct = bundlePrice > 0 ? Number(((profit / bundlePrice) * 100).toFixed(1)) : 0;
      const bundleTitle = String(args.title || `Special Combo Pack (-${discountPct}%)`).slice(0, 100);

      const artifact = generateArtifact({
        format: 'html',
        posterMode: true,
        title: bundleTitle,
        subtitle: `Save ${Math.round(regularPrice - bundlePrice).toLocaleString()} ${ctx.store.currency}!`,
        store: ctx.store,
        summaryCards: [
          { label: 'Regular Price', value: regularPrice, money: true },
          { label: 'Combo Price', value: bundlePrice, money: true },
          { label: 'You Save', value: `${discountPct}%` },
        ],
        columns: [
          { key: 'name', label: 'Included Item' },
          { key: 'price', label: 'Regular Price', align: 'right', money: true },
        ],
        rows: matched,
        notes: [
          ctx.store.momo_number ? `MTN Mobile Money: ${ctx.store.momo_number}` : null,
          ctx.store.om_number ? `Orange Money: ${ctx.store.om_number}` : null,
          'Limited time store offer while stocks last.',
        ].filter(Boolean),
      });

      return {
        bundle_title: bundleTitle,
        items: matched,
        regular_price: regularPrice,
        bundle_price: bundlePrice,
        total_cost: totalCost,
        projected_profit: profit,
        margin_percent: marginPct,
        artifact,
      };
    }

    case 'list_devices': {
      if (role !== 'admin') return { error: 'Admin access required to view paired devices.' };
      const { rows } = await pool.query(
        'SELECT device_id, device_name, device_type, status, ip_address, app_version, last_seen_at FROM devices WHERE store_id = $1 ORDER BY last_seen_at DESC NULLS LAST LIMIT 30',
        [storeId]
      );
      return { count: rows.length, devices: rows, navigate: '/admin/connection' };
    }

    case 'revoke_device': {
      if (role !== 'admin') return { error: 'Admin access required to revoke devices.' };
      const devId = String(args.device_id || '').trim();
      if (!devId) return { error: 'device_id is required.' };
      const dr = await pool.query('SELECT device_id, device_name, status FROM devices WHERE device_id = $1 AND store_id = $2', [devId, storeId]);
      if (!dr.rows[0]) return { error: 'Device not found in this store.' };
      if (!confirmed) {
        return {
          needs_confirmation: true,
          summary: `Revoke paired device "${dr.rows[0].device_name}" (${devId})`,
          tool: toolName,
          args: { device_id: devId },
          preview: dr.rows[0],
        };
      }
      await pool.query("UPDATE devices SET status = 'revoked' WHERE device_id = $1 AND store_id = $2", [devId, storeId]);
      logAudit(storeId, userId, toolName, { device_id: devId });
      return { status: 'revoked', device_id: devId, navigate: '/admin/connection' };
    }

    case 'export_store_backup_summary': {
      const [p, s, c, d, e] = await Promise.all([
        pool.query('SELECT COUNT(*) AS c FROM products WHERE store_id = $1', [storeId]),
        pool.query('SELECT COUNT(*) AS c FROM sales WHERE store_id = $1', [storeId]),
        pool.query('SELECT COUNT(*) AS c FROM customers WHERE store_id = $1', [storeId]),
        pool.query('SELECT COUNT(*) AS c FROM dues WHERE store_id = $1', [storeId]).catch(() => ({ rows: [{ c: 0 }] })),
        pool.query('SELECT COUNT(*) AS c FROM expenses WHERE store_id = $1', [storeId]),
      ]);
      return {
        products: Number(p.rows[0].c),
        sales: Number(s.rows[0].c),
        customers: Number(c.rows[0].c),
        dues: Number(d.rows[0].c),
        expenses: Number(e.rows[0].c),
        navigate: '/admin/backup',
      };
    }

    // =========================================================================
    // 5. MULTIMODAL ATTACHMENTS (IMAGES, RECEIPTS, FILES)
    // =========================================================================
    case 'analyze_attached_image': {
      const att = ctx.attachment;
      if (!att || att.kind !== 'image' || !att.data) {
        return { error: 'No image is attached to this message. Attach a photo of a receipt, invoice, product, or shelf.' };
      }
      const mode = ['receipt', 'product', 'shelf'].includes(args.mode) ? args.mode : 'product';
      const [cats, prods, sups, custs] = await Promise.all([
        pool.query('SELECT name FROM categories WHERE store_id = $1 ORDER BY name ASC LIMIT 60', [storeId]),
        pool.query(
          `SELECT p.id, p.name, c.name AS category, p.unit, p.barcode, p.cost, p.price
           FROM products p LEFT JOIN categories c ON c.id = p.category_id
           WHERE p.store_id = $1 AND p.active = true LIMIT 180`,
          [storeId]
        ),
        pool.query('SELECT id, name, phone FROM suppliers WHERE store_id = $1 LIMIT 60', [storeId]),
        pool.query('SELECT id, name, phone FROM customers WHERE store_id = $1 LIMIT 60', [storeId]),
      ]);
      const base64 = String(att.data).replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
      const mimeType = att.mimeType || 'image/jpeg';
      const visionPlan = await resolveTurnVisionPlan(ctx);
      const visionCommon = { plan: visionPlan, signal: ctx.signal || null };

      if (mode === 'receipt') {
        const res = await aiPool.aiScanReceiptImage({
          imageBase64: base64,
          mimeType,
          catalog: prods.rows,
          categories: cats.rows.map((r) => r.name),
          suppliers: sups.rows,
          customers: custs.rows,
          currency: ctx.store.currency,
          language,
          extraGeminiKeys: ctx.extraGeminiKeys,
          extraGroqKeys: ctx.extraGroqKeys,
          ...visionCommon,
        });
        if (!res) return { error: noVisionMessage(visionPlan, 'read this receipt') };
        return { mode, provider: res.provider, receipt: res.receipt, navigate: '/admin/vision' };
      }
      if (mode === 'shelf') {
        const res = await aiPool.aiAnalyzeProductImage({
          imageBase64: base64,
          mimeType,
          catalog: prods.rows,
          categories: cats.rows.map((r) => r.name),
          language,
          extraGeminiKeys: ctx.extraGeminiKeys,
          extraGroqKeys: ctx.extraGroqKeys,
          ...visionCommon,
        });
        if (!res) return { error: noVisionMessage(visionPlan, 'audit this shelf photo') };
        return { mode, provider: res.provider, scene_summary: res.scene_summary, items: res.items, navigate: '/admin/vision' };
      }
      const res = await aiPool.aiDigitizeProductImage({
        imageBase64: base64,
        mimeType,
        catalog: prods.rows,
        categories: cats.rows.map((r) => r.name),
        currency: ctx.store.currency,
        language,
        extraGeminiKeys: ctx.extraGeminiKeys,
        extraGroqKeys: ctx.extraGroqKeys,
        ...visionCommon,
      });
      if (!res) return { error: noVisionMessage(visionPlan, 'digitize this product photo') };
      return { mode, provider: res.provider, product: res.product, navigate: '/admin/products' };
    }

    // =========================================================================
    // 6. DEEP ONLINE RESEARCH, SAFE PAGE READER & LIVE FX RATES
    // =========================================================================
    case 'fetch_web_page': {
      return fetchWebPage(args.url, { signal: ctx.signal || null });
    }

    case 'deep_research': {
      return deepResearch(args.topic || args.query, {
        language,
        extraGeminiKeys: ctx.extraGeminiKeys,
        plan: ctx.executionPlan || null,
        signal: ctx.signal || null,
      });
    }

    case 'get_exchange_rates': {
      try {
        return await getExchangeRates(args.base || 'USD', args.target || ctx.store.currency || 'XAF', args.amount || 1);
      } catch (err) {
        return { ok: false, error: err?.message || 'Exchange rate lookup unavailable' };
      }
    }

    // =========================================================================
    // 7. PERSISTENT STORE MEMORY
    // =========================================================================
    case 'save_memory': {
      const key = String(args.key || '').trim().toLowerCase().replace(/[^a-z0-9_ -]/g, '').slice(0, 64);
      const value = String(args.value || '').trim().slice(0, 400);
      if (!key || !value) return { error: 'Both memory key and value are required.' };
      await pool.query(
        `INSERT INTO agent_memories (store_id, memory_key, memory_value, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT (store_id, memory_key) DO UPDATE SET memory_value = EXCLUDED.memory_value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [storeId, key, value, userId]
      );
      logAudit(storeId, userId, toolName, { memory_key: key });
      return { status: 'saved', key, value };
    }

    case 'list_memories': {
      const rows = await listStoreMemories(storeId);
      return { count: rows.length, memories: rows };
    }

    case 'delete_memory': {
      const key = String(args.key || '').trim().toLowerCase();
      if (!key) return { error: 'Memory key is required.' };
      const del = await pool.query('DELETE FROM agent_memories WHERE store_id = $1 AND memory_key = $2 RETURNING memory_key', [storeId, key]);
      return { status: del.rowCount ? 'deleted' : 'not_found', key };
    }

    // =========================================================================
    // 8. EXTRA EXECUTIVE DOCUMENT TEMPLATES
    // =========================================================================
    case 'generate_executive_pack': {
      const period = args.period || 'month';
      const [ov, rep, anomalies, abc, preds] = await Promise.all([
        executeCoreTool('get_store_overview', { period }, ctx),
        executeCoreTool('get_sales_report', { period }, ctx),
        executeAdvancedTool('detect_anomalies', { days: 30 }, ctx, { executeCoreTool }),
        executeAdvancedTool('analyze_abc_inventory', { days: 60 }, ctx, { executeCoreTool }),
        executeCoreTool('get_predictions', { horizon: 30 }, ctx),
      ]);
      const chartData = (rep.daily_trend || []).slice(0, 10).reverse().map((d) => ({
        label: String(d.day).slice(5),
        value: Math.round(Number(d.revenue) || 0),
      }));
      const artifact = generateArtifact({
        format: args.format === 'markdown' ? 'markdown' : 'html',
        title: args.title || `Executive Business Review (${ov.period})`,
        subtitle: ctx.store.name,
        store: ctx.store,
        summaryCards: [
          { label: 'Revenue', value: ov.revenue, money: true },
          { label: 'Gross Profit', value: ov.gross_profit, money: true },
          { label: 'Net Profit', value: ov.net_profit, money: true },
          { label: 'Health Score', value: `${preds.health_score ?? '—'}/100` },
        ],
        chart: chartData.length > 0 ? { title: 'Daily Revenue Trend', data: chartData, money: true } : null,
        sections: [
          {
            title: 'Top Performing Products',
            columns: [
              { key: 'product_name', label: 'Product' },
              { key: 'units', label: 'Units', align: 'right' },
              { key: 'revenue', label: 'Revenue', align: 'right', money: true },
              { key: 'profit', label: 'Profit', align: 'right', money: true },
            ],
            rows: (rep.top_products || []).slice(0, 10),
          },
          {
            title: 'ABC Inventory & Loss Prevention Audit',
            body: `Class A: ${abc.summary.A.count} SKUs (80% of revenue) | Class B: ${abc.summary.B.count} SKUs | Class C: ${abc.summary.C.count} SKUs holding ${Math.round(abc.summary.C.stock_value).toLocaleString()} ${ctx.store.currency} in inventory.\nAnomalies (30d): ${anomalies.below_floor_count} below-floor sale(s), ${anomalies.over_limit_discounts_count} over-limit discount(s), ${anomalies.shrinkage_events} damage/loss event(s) totaling ${anomalies.shrinkage_value.toLocaleString()} ${ctx.store.currency}, ${anomalies.negative_margin_products.length} negative-margin SKU(s).`,
          },
        ],
        notes: [
          `Active catalog: ${ov.inventory?.active_products || 0} SKUs (${ov.inventory?.low_stock_count || 0} low stock, ${ov.inventory?.out_of_stock_count || 0} out of stock).`,
          `Missing cost price on ${anomalies.missing_cost_products_count} active product(s).`,
        ],
        signatureLabels: ['Store Owner', 'Operations Manager'],
      });
      return { artifact };
    }

    case 'generate_multi_store_report': {
      const days = Math.max(1, Math.min(365, Number(args.days) || 30));
      const comp = await executeAdvancedTool('compare_my_stores', { days }, ctx, { executeCoreTool });
      const totalRev = comp.branches.reduce((s, b) => s + b.revenue, 0);
      const totalNet = comp.branches.reduce((s, b) => s + b.net_profit, 0);
      const artifact = generateArtifact({
        format: args.format === 'csv' ? 'csv' : 'html',
        title: args.title || `Multi-Store Executive Report (${days}d)`,
        subtitle: `${comp.branch_count} Store(s)`,
        store: ctx.store,
        summaryCards: [
          { label: 'Branches', value: comp.branch_count },
          { label: 'Combined Revenue', value: totalRev, money: true },
          { label: 'Combined Net Profit', value: totalNet, money: true },
        ],
        chart: comp.branches.length > 0 ? {
          title: 'Revenue by Branch',
          data: comp.branches.map((b) => ({ label: b.name.slice(0, 12), value: Math.round(b.revenue) })),
          money: true,
        } : null,
        columns: [
          { key: 'name', label: 'Store' },
          { key: 'role', label: 'Role' },
          { key: 'sales_count', label: 'Sales', align: 'right' },
          { key: 'revenue', label: 'Revenue', align: 'right', money: true },
          { key: 'expenses', label: 'Expenses', align: 'right', money: true },
          { key: 'net_profit', label: 'Net Profit', align: 'right', money: true },
          { key: 'low_stock_count', label: 'Low Stock', align: 'right' },
        ],
        rows: comp.branches,
      });
      return { artifact };
    }

    case 'generate_supplier_rfq': {
      const supplier = String(args.supplier_name || 'Supplier').trim();
      const rows = Array.isArray(args.items) && args.items.length > 0
        ? args.items.map((it) => ({ item: it.name || it.product_name || 'Item', qty: Number(it.quantity || it.qty || 1), unit: it.unit || 'pcs', notes: it.notes || '' }))
        : (await executeCoreTool('get_reorder_list', {}, ctx)).items.slice(0, 15).map((it) => ({
            item: it.name,
            qty: it.suggested_quantity,
            unit: it.unit || 'pcs',
            notes: 'Please quote best wholesale unit price & delivery lead time',
          }));
      const artifact = generateArtifact({
        format: args.format === 'markdown' ? 'markdown' : 'html',
        title: args.title || 'Request for Quotation (RFQ) / Demande de Prix',
        subtitle: `To: ${supplier}`,
        reference: `RFQ-${Date.now().toString().slice(-6)}`,
        store: ctx.store,
        bodyText: `Dear ${supplier},\n\nPlease provide your best wholesale pricing, volume discounts, payment terms, and earliest delivery date for the items listed below.`,
        columns: [
          { key: 'item', label: 'Product / Specification' },
          { key: 'qty', label: 'Est. Quantity', align: 'right' },
          { key: 'unit', label: 'Unit' },
          { key: 'notes', label: 'Notes' },
        ],
        rows,
        signatureLabels: ['Procurement Contact', 'Supplier Quote Sign-Off'],
      });
      return { artifact };
    }

    default:
      return null;
  }
}

module.exports = {
  executeAdvancedTool,
  listStoreMemories,
};
