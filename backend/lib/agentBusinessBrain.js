/**
 * MAGIDA BUSINESS BRAIN, PROACTIVE INTELLIGENCE & AUTONOMOUS EXECUTIVE PLAYBOOKS
 *
 * Transforms the MAGIDA Agent from reactive Q&A into an autonomous digital
 * business operator grounded 100% in authoritative live PostgreSQL data.
 *
 * Core Capabilities:
 *   1. buildBusinessContextSnapshot(storeId) — Cached (60s TTL, invalidated on
 *      writes) ~120-token live business profile injected compactly into complex
 *      reasoning turns so the LLM immediately understands margins, cashflow,
 *      stock risks, and store scale without burning extra discovery tool calls.
 *   2. scanProactiveIntelligence(storeId) — Deep anomaly, risk & opportunity
 *      scanner detecting: negative/shrinking margins, supplier cost hikes,
 *      imminent stockouts, dead stock/capital lockup, overdue customer debt
 *      exposure, abnormal stock shrinkage, expense spikes, below-floor sales,
 *      over-limit discounts, declining revenue, VIP churn risks, and safe
 *      margin-improvement opportunities.
 *   3. Autonomous Multi-Step Executive Tools:
 *      - get_proactive_intelligence
 *      - diagnose_profit_leaks
 *      - build_replenishment_plan
 *      - prioritize_debt_collection
 *      - optimize_product_pricing
 *      - apply_price_optimizations [confirmation-gated transactional write]
 *      - run_executive_playbook (daily_prep | stock_takeover | monthly_rescue |
 *                                profit_recovery | vip_protection)
 *
 * Security & Integrity:
 *   - Every query is strictly scoped to `store_id = $1`.
 *   - Zero fabricated figures: every number is computed directly from live SQL.
 *   - Actuals vs projections/recommendations are strictly distinguished.
 *   - Consequential mutations require explicit server-signed confirmation tokens.
 */

'use strict';

const pool = require('../db');
const { STORE_TZ: TZ } = require('./storeTime');
const { listStoreMemories } = require('./agentAdvancedTools');
const { generateArtifact } = require('./documentGenerator');
const { money, count, num, md } = require('./agentReplies');

const localDate = (col) => `(${col} AT TIME ZONE '${TZ}')::date`;
const todaySql = () => `(now() AT TIME ZONE '${TZ}')::date`;

const SNAPSHOT_TTL_MS = 60_000;
const MAX_SNAPSHOT_CACHE = 200;
const snapshotCache = new Map();

function invalidateStoreBrainCache(storeId) {
  if (storeId !== undefined && storeId !== null) {
    snapshotCache.delete(Number(storeId));
  }
}

function setSnapshotCache(storeId, data) {
  const now = Date.now();
  if (snapshotCache.size >= MAX_SNAPSHOT_CACHE) {
    for (const [k, v] of snapshotCache) {
      if (now - v.at > SNAPSHOT_TTL_MS) snapshotCache.delete(k);
    }
    while (snapshotCache.size >= MAX_SNAPSHOT_CACHE) {
      const oldest = snapshotCache.keys().next().value;
      if (oldest === undefined) break;
      snapshotCache.delete(oldest);
    }
  }
  snapshotCache.set(Number(storeId), { at: now, data });
}

/** A whole amount written the way the reply's language writes it: 47,000 in English, 47 000 in French. */
function fmtNum(n, isFr) {
  return Math.round(Number(n) || 0).toLocaleString(isFr ? 'fr-FR' : 'en-US');
}

function roundMoney(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function cleanPhoneForWa(phone) {
  const digits = String(phone || '').replace(/[^\d]/g, '');
  if (!digits || digits.length < 7) return null;
  // Normalize 9-digit Cameroon mobile numbers (6xxxxxxxx) -> 2376xxxxxxxx
  if (digits.length === 9 && digits.startsWith('6')) return `237${digits}`;
  return digits;
}

function buildWaLink(phone, message) {
  const clean = cleanPhoneForWa(phone);
  if (!clean) return null;
  return `https://wa.me/${clean}?text=${encodeURIComponent(message)}`;
}

// =============================================================================
// 1. COMPACT STRUCTURED BUSINESS CONTEXT SNAPSHOT (CACHED PER STORE)
// =============================================================================

async function buildBusinessContextSnapshot(storeId, { forceRefresh = false } = {}) {
  const sid = Number(storeId);
  const cached = snapshotCache.get(sid);
  if (!forceRefresh && cached && Date.now() - cached.at < SNAPSHOT_TTL_MS) {
    return { ...cached.data, cache_hit: true };
  }

  const [storeR, salesR, expR, invR, duesR, supR, custR] = await Promise.all([
    pool.query('SELECT id, name, currency FROM stores WHERE id = $1', [sid]),
    pool.query(
      `SELECT
         COALESCE(SUM(CASE WHEN ${localDate('s.created_at')} > ${todaySql()} - 7 THEN s.total ELSE 0 END), 0) AS rev_7d,
         COALESCE(SUM(CASE WHEN ${localDate('s.created_at')} BETWEEN ${todaySql()} - 13 AND ${todaySql()} - 7 THEN s.total ELSE 0 END), 0) AS rev_prev_7d,
         COALESCE(SUM(CASE WHEN ${localDate('s.created_at')} > ${todaySql()} - 30 THEN s.total ELSE 0 END), 0) AS rev_30d,
         COUNT(*) FILTER (WHERE ${localDate('s.created_at')} > ${todaySql()} - 30) AS sales_30d,
         COALESCE(SUM(CASE WHEN ${localDate('s.created_at')} > ${todaySql()} - 30 THEN s.discount ELSE 0 END), 0) AS discounts_30d
       FROM sales s
       WHERE s.store_id = $1 AND s.status = 'completed' AND ${localDate('s.created_at')} > ${todaySql()} - 30`,
      [sid]
    ),
    pool.query(
      `SELECT
         COALESCE(SUM(CASE WHEN ${localDate('created_at')} > ${todaySql()} - 7 THEN amount ELSE 0 END), 0) AS exp_7d,
         COALESCE(SUM(CASE WHEN ${localDate('created_at')} > ${todaySql()} - 30 THEN amount ELSE 0 END), 0) AS exp_30d
       FROM expenses
       WHERE store_id = $1 AND ${localDate('created_at')} > ${todaySql()} - 30`,
      [sid]
    ),
    pool.query(
      `SELECT
         COUNT(*)::int AS active_skus,
         COUNT(*) FILTER (WHERE stock_quantity <= 0)::int AS out_of_stock,
         COUNT(*) FILTER (WHERE stock_quantity > 0 AND stock_quantity <= low_stock_threshold)::int AS low_stock,
         COUNT(*) FILTER (WHERE cost > 0 AND price <= cost)::int AS negative_margin_skus,
         COALESCE(SUM(GREATEST(stock_quantity, 0) * COALESCE(NULLIF(cost, 0), price)), 0) AS stock_value
       FROM products
       WHERE store_id = $1 AND active = true`,
      [sid]
    ),
    pool.query(
      `SELECT
         COALESCE(SUM(balance_due) FILTER (WHERE due_type = 'receivable' AND status IN ('unpaid', 'partial')), 0) AS receivables_open,
         COUNT(*) FILTER (WHERE due_type = 'receivable' AND status IN ('unpaid', 'partial') AND due_date < ${todaySql()})::int AS receivables_overdue_count,
         COALESCE(SUM(balance_due) FILTER (WHERE due_type = 'payable' AND status IN ('unpaid', 'partial')), 0) AS payables_open,
         COALESCE(SUM(balance_due) FILTER (WHERE due_type = 'payable' AND status IN ('unpaid', 'partial') AND (due_date IS NULL OR due_date <= ${todaySql()} + 7)), 0) AS payables_due_7d
       FROM dues
       WHERE store_id = $1`,
      [sid]
    ),
    pool.query('SELECT COUNT(*)::int AS supplier_count FROM suppliers WHERE store_id = $1 AND active = true', [sid]),
    pool.query('SELECT COUNT(*)::int AS customer_count FROM customers WHERE store_id = $1 AND active = true', [sid]),
  ]);

  const cogsR = await pool.query(
    `SELECT COALESCE(SUM(si.quantity * si.cost_price), 0) AS cogs_30d
     FROM sale_items si
     JOIN sales s ON s.id = si.sale_id
     WHERE s.store_id = $1 AND s.status = 'completed' AND ${localDate('s.created_at')} > ${todaySql()} - 30`,
    [sid]
  );

  const store = storeR.rows[0] || { id: sid, name: 'MAGIDA Store', currency: 'XAF' };
  const s = salesR.rows[0] || {};
  const e = expR.rows[0] || {};
  const inv = invR.rows[0] || {};
  const d = duesR.rows[0] || {};

  const rev7d = roundMoney(s.rev_7d);
  const revPrev7d = roundMoney(s.rev_prev_7d);
  const rev30d = roundMoney(s.rev_30d);
  const cogs30d = roundMoney(cogsR.rows[0]?.cogs_30d);
  const grossProfit30d = roundMoney(rev30d - cogs30d);
  const exp7d = roundMoney(e.exp_7d);
  const exp30d = roundMoney(e.exp_30d);
  const netProfit30d = roundMoney(grossProfit30d - exp30d);
  const marginPct30d = rev30d > 0 ? roundMoney((grossProfit30d / rev30d) * 100) : 0;
  const weekTrendPct = revPrev7d > 0 ? roundMoney(((rev7d - revPrev7d) / revPrev7d) * 100) : null;

  const data = {
    store_id: sid,
    store_name: store.name,
    currency: store.currency || 'XAF',
    active_skus: Number(inv.active_skus || 0),
    out_of_stock: Number(inv.out_of_stock || 0),
    low_stock: Number(inv.low_stock || 0),
    negative_margin_skus: Number(inv.negative_margin_skus || 0),
    stock_value: roundMoney(inv.stock_value),
    revenue_7d: rev7d,
    revenue_prev_7d: revPrev7d,
    week_trend_pct: weekTrendPct,
    revenue_30d: rev30d,
    sales_30d: Number(s.sales_30d || 0),
    gross_profit_30d: grossProfit30d,
    gross_margin_pct_30d: marginPct30d,
    expenses_7d: exp7d,
    expenses_30d: exp30d,
    net_profit_30d: netProfit30d,
    discounts_30d: roundMoney(s.discounts_30d),
    receivables_open: roundMoney(d.receivables_open),
    receivables_overdue_count: Number(d.receivables_overdue_count || 0),
    payables_open: roundMoney(d.payables_open),
    payables_due_7d: roundMoney(d.payables_due_7d),
    estimated_cash_headroom: roundMoney(Math.max(0, netProfit30d - Number(d.payables_due_7d || 0))),
    supplier_count: Number(supR.rows[0]?.supplier_count || 0),
    customer_count: Number(custR.rows[0]?.customer_count || 0),
    computed_at: new Date().toISOString(),
  };

  setSnapshotCache(sid, data);
  return { ...data, cache_hit: false };
}

function formatCompactSnapshotForPrompt(snap) {
  if (!snap) return '';
  const trend = snap.week_trend_pct !== null ? `${snap.week_trend_pct >= 0 ? '+' : ''}${snap.week_trend_pct}% WoW` : 'n/a WoW';
  return `LIVE STORE SNAPSHOT (actuals, ${snap.currency}): 30d rev=${snap.revenue_30d} (${snap.sales_30d} sales, ${trend}), gross_margin=${snap.gross_margin_pct_30d}%, exp=${snap.expenses_30d}, net=${snap.net_profit_30d} | SKUs=${snap.active_skus} (OOS=${snap.out_of_stock}, low=${snap.low_stock}, neg_margin=${snap.negative_margin_skus}) | Receivables=${snap.receivables_open} (${snap.receivables_overdue_count} overdue), Payables=${snap.payables_open}.`;
}

// =============================================================================
// 2. PROACTIVE INTELLIGENCE ENGINE (DEEP ANOMALY, RISK & OPPORTUNITY SCAN)
// =============================================================================

async function scanProactiveIntelligence(storeId, { language = 'en' } = {}) {
  const sid = Number(storeId);
  const isFr = language === 'fr';
  const snap = await buildBusinessContextSnapshot(sid);
  const cur = snap.currency;

  const [
    negMarginR,
    marginCompressionR,
    supplierCostHikesR,
    stockoutRisksR,
    deadStockR,
    overdueDebtR,
    shrinkageR,
    discountFlagsR,
    vipChurnR,
    marginOppsR,
  ] = await Promise.all([
    // A. Negative or zero margin SKUs (strictly window-scoped completed sales only)
    pool.query(
      `SELECT p.id, p.name, p.price, p.cost, p.stock_quantity,
              COALESCE(sa.qty_30d, 0) AS qty_30d,
              COALESCE(sa.realized_profit_30d, 0) AS realized_profit_30d
       FROM products p
       LEFT JOIN (
         SELECT si.product_id,
                SUM(si.quantity) AS qty_30d,
                SUM(si.subtotal - (si.quantity * si.cost_price)) AS realized_profit_30d
         FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         WHERE s.store_id = $1 AND s.status = 'completed' AND ${localDate('s.created_at')} > ${todaySql()} - 30
           AND si.product_id IS NOT NULL
         GROUP BY si.product_id
       ) sa ON sa.product_id = p.id
       WHERE p.store_id = $1 AND p.active = true AND p.cost > 0 AND p.price <= p.cost
       ORDER BY qty_30d DESC, (p.cost - p.price) DESC
       LIMIT 10`,
      [sid]
    ),
    // B. Shrinking margins (last 14d margin % vs prior 16-45d margin % on fast movers)
    pool.query(
      `WITH recent AS (
         SELECT si.product_id, MAX(si.product_name) AS name,
                SUM(si.subtotal) AS rev, SUM(si.quantity * si.cost_price) AS cogs, SUM(si.quantity) AS qty
         FROM sale_items si JOIN sales s ON s.id = si.sale_id
         WHERE s.store_id = $1 AND s.status = 'completed' AND ${localDate('s.created_at')} > ${todaySql()} - 14 AND si.product_id IS NOT NULL
         GROUP BY si.product_id
       ),
       prior AS (
         SELECT si.product_id,
                SUM(si.subtotal) AS rev, SUM(si.quantity * si.cost_price) AS cogs
         FROM sale_items si JOIN sales s ON s.id = si.sale_id
         WHERE s.store_id = $1 AND s.status = 'completed'
           AND ${localDate('s.created_at')} BETWEEN ${todaySql()} - 45 AND ${todaySql()} - 14
           AND si.product_id IS NOT NULL
         GROUP BY si.product_id
       )
       SELECT r.product_id AS id, r.name, r.rev AS recent_rev, r.qty AS recent_qty,
              ROUND(((r.rev - r.cogs) / NULLIF(r.rev, 0)) * 100, 1) AS recent_margin_pct,
              ROUND(((p.rev - p.cogs) / NULLIF(p.rev, 0)) * 100, 1) AS prior_margin_pct
       FROM recent r
       JOIN prior p ON p.product_id = r.product_id
       WHERE r.rev > 0 AND p.rev > 0
         AND (((p.rev - p.cogs) / p.rev) - ((r.rev - r.cogs) / r.rev)) * 100 >= 5
       ORDER BY ((((p.rev - p.cogs) / p.rev) - ((r.rev - r.cogs) / r.rev)) * r.rev) DESC
       LIMIT 8`,
      [sid]
    ),
    // C. Supplier purchase cost hikes (latest PO unit_cost vs prior PO or catalog cost)
    pool.query(
      `WITH ranked_po AS (
         SELECT poi.product_id, poi.product_name, poi.unit_cost, po.created_at,
                COALESCE(sup.name, 'Supplier') AS supplier_name,
                ROW_NUMBER() OVER (PARTITION BY poi.product_id ORDER BY po.created_at DESC, poi.id DESC) AS rn
         FROM purchase_order_items poi
         JOIN purchase_orders po ON po.id = poi.purchase_order_id
         LEFT JOIN suppliers sup ON sup.id = po.supplier_id
         WHERE po.store_id = $1 AND po.status <> 'cancelled' AND poi.product_id IS NOT NULL AND poi.unit_cost > 0
       )
       SELECT latest.product_id AS id, latest.product_name AS name, latest.supplier_name,
              latest.unit_cost AS new_cost,
              COALESCE(prev.unit_cost, p.cost) AS old_cost,
              p.price AS selling_price
       FROM ranked_po latest
       LEFT JOIN ranked_po prev ON prev.product_id = latest.product_id AND prev.rn = 2
       LEFT JOIN products p ON p.id = latest.product_id AND p.store_id = $1
       WHERE latest.rn = 1
         AND COALESCE(prev.unit_cost, p.cost, 0) > 0
         AND latest.unit_cost > COALESCE(prev.unit_cost, p.cost) * 1.05
       ORDER BY (latest.unit_cost - COALESCE(prev.unit_cost, p.cost)) / NULLIF(COALESCE(prev.unit_cost, p.cost), 0) DESC
       LIMIT 8`,
      [sid]
    ),
    // D. Imminent stockouts (velocity * lead_time)
    pool.query(
      `WITH vel AS (
         SELECT si.product_id, COALESCE(SUM(si.quantity), 0) / 30.0 AS daily_qty
         FROM sale_items si JOIN sales s ON s.id = si.sale_id
         WHERE s.store_id = $1 AND s.status = 'completed' AND ${localDate('s.created_at')} > ${todaySql()} - 30 AND si.product_id IS NOT NULL
         GROUP BY si.product_id
       )
       SELECT p.id, p.name, p.stock_quantity, p.low_stock_threshold, p.price, p.cost,
              COALESCE(sup.name, 'Unassigned') AS supplier_name,
              COALESCE(sup.lead_time_days, 3) AS lead_time_days,
              ROUND(COALESCE(v.daily_qty, 0)::numeric, 2) AS daily_velocity,
              CASE WHEN COALESCE(v.daily_qty, 0) > 0 THEN ROUND((p.stock_quantity / v.daily_qty)::numeric, 1) ELSE NULL END AS days_left
       FROM products p
       LEFT JOIN vel v ON v.product_id = p.id
       LEFT JOIN suppliers sup ON sup.id = p.supplier_id
       WHERE p.store_id = $1 AND p.active = true
         AND (
           p.stock_quantity <= 0
           OR (COALESCE(v.daily_qty, 0) > 0 AND (p.stock_quantity / v.daily_qty) <= GREATEST(COALESCE(sup.lead_time_days, 3) + 2, 7))
           OR p.stock_quantity <= p.low_stock_threshold
         )
       ORDER BY COALESCE(CASE WHEN COALESCE(v.daily_qty, 0) > 0 THEN p.stock_quantity / v.daily_qty ELSE 999 END, 999) ASC,
                COALESCE(v.daily_qty, 0) * p.price DESC
       LIMIT 12`,
      [sid]
    ),
    // E. Dead stock / capital lockup (high stock value, zero sales in 30d, created >= 30d ago)
    pool.query(
      `SELECT p.id, p.name, p.stock_quantity, p.cost, p.price,
              ROUND((p.stock_quantity * COALESCE(NULLIF(p.cost, 0), p.price))::numeric, 2) AS locked_capital
       FROM products p
       WHERE p.store_id = $1 AND p.active = true AND p.stock_quantity > 0
         AND p.created_at < now() - interval '30 days'
         AND NOT EXISTS (
           SELECT 1 FROM sale_items si JOIN sales s ON s.id = si.sale_id
           WHERE si.product_id = p.id AND s.store_id = $1 AND s.status = 'completed' AND ${localDate('s.created_at')} > ${todaySql()} - 30
         )
       ORDER BY locked_capital DESC
       LIMIT 8`,
      [sid]
    ),
    // F. Overdue & high-exposure customer receivables
    pool.query(
      `SELECT id, party_name, party_phone, total_amount, amount_paid, balance_due, due_date, status,
              CASE WHEN due_date IS NOT NULL AND due_date < ${todaySql()} THEN (${todaySql()} - due_date) ELSE 0 END AS overdue_days
       FROM dues
       WHERE store_id = $1 AND due_type = 'receivable' AND status IN ('unpaid', 'partial') AND balance_due > 0
       ORDER BY overdue_days DESC, balance_due DESC
       LIMIT 10`,
      [sid]
    ),
    // G. Abnormal stock shrinkage (damage / loss / large negative adjustments in last 30d)
    pool.query(
      `SELECT sm.type, COUNT(*)::int AS events,
              COALESCE(SUM(ABS(sm.quantity)), 0) AS units_lost,
              COALESCE(SUM(ABS(sm.quantity) * COALESCE(NULLIF(p.cost, 0), p.price)), 0) AS estimated_value
       FROM stock_movements sm
       JOIN products p ON p.id = sm.product_id
       WHERE sm.store_id = $1
         AND ${localDate('sm.created_at')} > ${todaySql()} - 30
         AND (sm.type IN ('damage', 'loss') OR (sm.type = 'adjustment' AND sm.quantity < 0))
       GROUP BY sm.type`,
      [sid]
    ),
    // H. Below-floor & over-limit discount sales in last 30d
    pool.query(
      `SELECT
         (SELECT COUNT(*)::int FROM sale_items si JOIN sales s ON s.id = si.sale_id
          WHERE s.store_id = $1 AND s.status = 'completed' AND si.below_min_price = true AND ${localDate('s.created_at')} > ${todaySql()} - 30) AS below_floor_lines,
         (SELECT COUNT(*)::int FROM sales s
          WHERE s.store_id = $1 AND s.status = 'completed' AND s.discount_over_limit = true AND ${localDate('s.created_at')} > ${todaySql()} - 30) AS over_limit_sales`,
      [sid]
    ),
    // I. VIP customers buying less frequently (high historical spend, no visit in 21+ days)
    pool.query(
      `SELECT id, name, phone, total_spent, visit_count, last_purchase_at,
              EXTRACT(DAY FROM (now() - last_purchase_at))::int AS days_since_visit
       FROM customers
       WHERE store_id = $1 AND active = true AND visit_count >= 2 AND total_spent > 0
         AND last_purchase_at < now() - interval '21 days'
       ORDER BY total_spent DESC
       LIMIT 6`,
      [sid]
    ),
    // J. Profitability improvement opportunities (high-velocity low-margin SKUs < 15% margin)
    pool.query(
      `SELECT p.id, p.name, p.price, p.cost,
              ROUND(((p.price - p.cost) / NULLIF(p.price, 0)) * 100, 1) AS margin_pct,
              SUM(si.quantity) AS qty_30d, SUM(si.subtotal) AS rev_30d
       FROM products p
       JOIN sale_items si ON si.product_id = p.id
       JOIN sales s ON s.id = si.sale_id
       WHERE p.store_id = $1 AND p.active = true AND p.cost > 0 AND p.price > p.cost
         AND s.status = 'completed' AND ${localDate('s.created_at')} > ${todaySql()} - 30
         AND ((p.price - p.cost) / p.price) < 0.15
       GROUP BY p.id
       ORDER BY rev_30d DESC
       LIMIT 6`,
      [sid]
    ),
  ]);

  const alerts = [];

  // 1. Negative margin products (Critical)
  if (negMarginR.rows.length > 0) {
    const names = negMarginR.rows.slice(0, 3).map((r) => r.name).join(', ');
    const estMonthlyLeak = roundMoney(
      negMarginR.rows.reduce((s, r) => s + Math.max(0, (Number(r.cost) - Number(r.price)) * Math.max(1, Number(r.qty_30d || 1))), 0)
    );
    alerts.push({
      id: 'negative_margins',
      category: 'profitability',
      severity: 'critical',
      title: isFr ? `${negMarginR.rows.length} produit(s) vendus à perte` : `${negMarginR.rows.length} SKU(s) priced at or below cost`,
      what_detected: `${names}${negMarginR.rows.length > 3 ? ` (+${negMarginR.rows.length - 3})` : ''}`,
      why_it_matters: isFr ? 'Chaque vente détruit de la trésorerie au lieu de générer de la marge.' : 'Every unit sold actively erodes cash instead of generating gross profit.',
      financial_impact: `${fmtNum(estMonthlyLeak, isFr)} ${cur}`,
      recommended_action: isFr ? 'Diagnostiquer les pertes et préparer une optimisation sécurisée des prix.' : 'Diagnose profit leaks and preview safe price adjustments.',
      executable_prompt: isFr ? 'Trouve les produits qui nous font perdre de l’argent, analyse pourquoi et recommande quoi faire.' : 'Find the products that are losing us money, analyze why, and recommend what to do.',
      auto_fixable: false,
      count: negMarginR.rows.length,
    });
  }

  // 2. Supplier cost inflation (High)
  if (supplierCostHikesR.rows.length > 0) {
    const top = supplierCostHikesR.rows[0];
    const pct = Math.round(((Number(top.new_cost) - Number(top.old_cost)) / Math.max(1, Number(top.old_cost))) * 100);
    alerts.push({
      id: 'supplier_cost_hikes',
      category: 'procurement',
      severity: 'high',
      title: isFr ? `Hausse prix fournisseur sur ${supplierCostHikesR.rows.length} produit(s)` : `Supplier price hikes on ${supplierCostHikesR.rows.length} product(s)`,
      what_detected: `${top.name} (${top.supplier_name}): +${pct}% (${Math.round(top.old_cost)} → ${Math.round(top.new_cost)} ${cur})`,
      why_it_matters: isFr ? 'Vos marges fondent silencieusement si le prix de vente n’est pas recalibré.' : 'Margins shrink silently unless selling prices or supplier terms are updated.',
      financial_impact: `+${pct}% unit cost`,
      recommended_action: isFr ? 'Optimiser les prix ou comparer les fournisseurs.' : 'Optimize selling prices or renegotiate supplier quotes.',
      executable_prompt: isFr ? 'Optimise mes prix produits pour améliorer la rentabilité sans perdre en compétitivité.' : 'Optimize my product prices to improve profitability without making us uncompetitive.',
      auto_fixable: false,
      count: supplierCostHikesR.rows.length,
    });
  }

  // 3. Imminent stockouts (Critical/High)
  if (stockoutRisksR.rows.length > 0) {
    const urgent = stockoutRisksR.rows.filter((r) => Number(r.stock_quantity) <= 0 || (r.days_left !== null && Number(r.days_left) <= 5));
    const names = stockoutRisksR.rows.slice(0, 3).map((r) => r.name).join(', ');
    alerts.push({
      id: 'imminent_stockouts',
      category: 'inventory',
      severity: urgent.length > 0 ? 'critical' : 'high',
      title: isFr ? `${stockoutRisksR.rows.length} produit(s) risquent une rupture` : `${stockoutRisksR.rows.length} product(s) at stockout risk`,
      what_detected: names,
      why_it_matters: isFr ? 'Les ruptures sur articles rapides font perdre des ventes et des clients.' : 'Running out of fast-moving SKUs directly costs daily revenue and customer trust.',
      financial_impact: `${urgent.length} urgent (<5d)`,
      recommended_action: isFr ? 'Construire un plan de réapprovisionnement basé sur la trésorerie et les fournisseurs.' : 'Build a cash-aware replenishment plan matched to suppliers.',
      executable_prompt: isFr ? 'Identifie les produits qui risquent la rupture cette semaine, vérifie nos fournisseurs et prépare le meilleur plan de réapprovisionnement.' : 'Identify the products most likely to run out this week, check our suppliers, and prepare the best replenishment plan.',
      auto_fixable: false,
      count: stockoutRisksR.rows.length,
    });
  }

  // 4. Overdue customer receivables (High)
  const totalDebt = roundMoney(overdueDebtR.rows.reduce((s, r) => s + Number(r.balance_due || 0), 0));
  const overdueCount = overdueDebtR.rows.filter((r) => Number(r.overdue_days) > 0).length;
  if (overdueDebtR.rows.length > 0 && totalDebt > 0) {
    alerts.push({
      id: 'customer_debt_risk',
      category: 'finance',
      severity: overdueCount > 0 ? 'high' : 'medium',
      title: isFr ? `${fmtNum(totalDebt, isFr)} ${cur} de créances clients ouvertes` : `${fmtNum(totalDebt, isFr)} ${cur} in open customer receivables`,
      what_detected: isFr ? `${overdueDebtR.rows.length} compte(s), dont ${overdueCount} en retard.` : `${overdueDebtR.rows.length} open account(s), ${overdueCount} past due date.`,
      why_it_matters: isFr ? 'Les créances non recouvrées bloquent la trésorerie d’achat.' : 'Uncollected credit ties up working capital needed for restocking.',
      financial_impact: `${fmtNum(totalDebt, isFr)} ${cur}`,
      recommended_action: isFr ? 'Prioriser par risque et générer des relances WhatsApp personnalisées.' : 'Rank debtors by risk and generate personalized WhatsApp reminders.',
      executable_prompt: isFr ? 'Trouve les clients qui nous doivent de l’argent, priorise-les par risque et prépare des relances WhatsApp personnalisées.' : 'Find customers who owe us money, prioritize them by risk, and prepare personalized WhatsApp reminders.',
      auto_fixable: true,
      count: overdueDebtR.rows.length,
    });
  }

  // 5. Unusual expense spike (7d expenses vs trailing 30d weekly baseline)
  const weeklyBaselineExp = snap.expenses_30d > 0 ? (snap.expenses_30d / 30) * 7 : 0;
  if (snap.expenses_7d > 0 && weeklyBaselineExp > 0 && snap.expenses_7d > weeklyBaselineExp * 1.4) {
    const pct = Math.round(((snap.expenses_7d - weeklyBaselineExp) / weeklyBaselineExp) * 100);
    alerts.push({
      id: 'expense_spike',
      category: 'finance',
      severity: 'high',
      title: isFr ? `Pic de dépenses (+${pct}% sur 7 jours)` : `Unusual expense spike (+${pct}% vs weekly norm)`,
      what_detected: `${fmtNum(snap.expenses_7d, isFr)} ${cur} in 7d vs ~${fmtNum(weeklyBaselineExp, isFr)} ${cur}/wk average.`,
      why_it_matters: isFr ? 'Des dépenses anormales compriment directement le bénéfice net.' : 'Unexpected operating outflows directly compress net profit.',
      financial_impact: `+${fmtNum(snap.expenses_7d - weeklyBaselineExp, isFr)} ${cur}`,
      recommended_action: isFr ? 'Vérifier les dépenses récentes et les fuites de profit.' : 'Inspect recent expenses and audit profit leaks.',
      executable_prompt: isFr ? 'Analyse pourquoi nos bénéfices baissent et vérifie les dépenses anormales.' : 'Find out why profits dropped and check unusual expenses.',
      auto_fixable: false,
      count: 1,
    });
  }

  // 6. Shrinkage & abnormal stock movements
  const shrinkVal = roundMoney(shrinkageR.rows.reduce((s, r) => s + Number(r.estimated_value || 0), 0));
  const shrinkEvents = shrinkageR.rows.reduce((s, r) => s + Number(r.events || 0), 0);
  if (shrinkEvents > 0 && shrinkVal > 0) {
    alerts.push({
      id: 'abnormal_shrinkage',
      category: 'forensics',
      severity: shrinkEvents >= 3 ? 'high' : 'medium',
      title: isFr ? `${shrinkEvents} mouvement(s) de perte/casse (${fmtNum(shrinkVal, isFr)} ${cur})` : `${shrinkEvents} stock loss/damage movement(s) (${fmtNum(shrinkVal, isFr)} ${cur})`,
      what_detected: shrinkageR.rows.map((r) => `${r.type}: ${r.events}x (${Number(r.units_lost)} u)`).join(', '),
      why_it_matters: isFr ? 'La démarque inconnue réduit la marge sans apparaître dans les dépenses.' : 'Unexplained stock losses erode real profit outside normal expense reports.',
      financial_impact: `${fmtNum(shrinkVal, isFr)} ${cur}`,
      recommended_action: isFr ? 'Auditer l’historique de stock et les journaux d’anomalies.' : 'Audit stock ledger history and loss prevention logs.',
      executable_prompt: isFr ? 'Audite les pertes, casses et mouvements de stock anormaux sur 30 jours.' : 'Audit losses, shrinkage, and abnormal stock movements over the last 30 days.',
      auto_fixable: false,
      count: shrinkEvents,
    });
  }

  // 7. Below-floor or over-limit discounts
  const bf = Number(discountFlagsR.rows[0]?.below_floor_lines || 0);
  const ol = Number(discountFlagsR.rows[0]?.over_limit_sales || 0);
  if (bf > 0 || ol > 0) {
    alerts.push({
      id: 'discount_policy_violations',
      category: 'forensics',
      severity: 'high',
      title: isFr ? `${bf + ol} vente(s) sous le prix plancher ou hors limite de remise` : `${bf + ol} below-floor or over-limit discount event(s)`,
      what_detected: `${bf} below min_price line(s), ${ol} over-limit discount sale(s) in 30d.`,
      why_it_matters: isFr ? 'Des remises non autorisées fuient directement votre marge nette.' : 'Unauthorized discounting leaks margin directly at the register.',
      financial_impact: `${bf + ol} flagged`,
      recommended_action: isFr ? 'Examiner les ventes signalées et revoir les limites caissiers.' : 'Review flagged sales and verify cashier discount limits.',
      executable_prompt: isFr ? 'Audite les remises excessives et ventes sous le prix plancher.' : 'Audit excessive discounts and below-floor sales over the last 30 days.',
      auto_fixable: false,
      count: bf + ol,
    });
  }

  // 8. Shrinking margins on fast movers
  if (marginCompressionR.rows.length > 0) {
    const top = marginCompressionR.rows[0];
    alerts.push({
      id: 'shrinking_margins',
      category: 'profitability',
      severity: 'medium',
      title: isFr ? `Compression de marge sur ${marginCompressionR.rows.length} produit(s)` : `Shrinking margins on ${marginCompressionR.rows.length} active SKU(s)`,
      what_detected: `${top.name}: ${top.prior_margin_pct}% → ${top.recent_margin_pct}% margin`,
      why_it_matters: isFr ? 'Le chiffre d’affaires peut grimper alors que la rentabilité chute.' : 'Revenue can grow while real profit declines when top-SKU margins compress.',
      financial_impact: `-${roundMoney(Number(top.prior_margin_pct) - Number(top.recent_margin_pct))} pts`,
      recommended_action: isFr ? 'Analyser les causes de fuite de marge.' : 'Diagnose margin compression causes and re-optimize pricing.',
      executable_prompt: isFr ? 'Trouve les produits dont la marge baisse et explique pourquoi.' : 'Find the products that are losing us money or shrinking in margin, and explain why.',
      auto_fixable: false,
      count: marginCompressionR.rows.length,
    });
  }

  // 9. Dead stock & immobilized capital
  const lockedCap = roundMoney(deadStockR.rows.reduce((s, r) => s + Number(r.locked_capital || 0), 0));
  if (deadStockR.rows.length > 0 && lockedCap > 0) {
    alerts.push({
      id: 'dead_stock_capital',
      category: 'merchandising',
      severity: 'medium',
      title: isFr ? `${fmtNum(lockedCap, isFr)} ${cur} immobilisés en stock dormant` : `${fmtNum(lockedCap, isFr)} ${cur} tied up in dead stock`,
      what_detected: `${deadStockR.rows.length} SKU(s) with zero sales in 30d (${deadStockR.rows.slice(0, 2).map((r) => r.name).join(', ')})`,
      why_it_matters: isFr ? 'Ce capital bloqué pourrait financer vos articles les plus rapides.' : 'Immobilized inventory capital could fund faster-turning stock.',
      financial_impact: `${fmtNum(lockedCap, isFr)} ${cur}`,
      recommended_action: isFr ? 'Créer un lot promo pour libérer la trésorerie.' : 'Bundle slow movers into a promotional offer to recover cash.',
      executable_prompt: isFr ? 'Propose des lots promotionnels pour liquider le stock dormant.' : 'Identify dead stock and propose promotional bundles to free up cash.',
      auto_fixable: false,
      count: deadStockR.rows.length,
    });
  }

  // 10. Declining sales trend
  if (snap.week_trend_pct !== null && snap.week_trend_pct <= -15) {
    alerts.push({
      id: 'declining_sales_trend',
      category: 'growth',
      severity: 'high',
      title: isFr ? `Baisse des ventes (${snap.week_trend_pct}% vs semaine préc.)` : `Declining weekly sales (${snap.week_trend_pct}% WoW)`,
      what_detected: `${fmtNum(snap.revenue_7d, isFr)} ${cur} vs ${fmtNum(snap.revenue_prev_7d, isFr)} ${cur}`,
      why_it_matters: isFr ? 'Détecter tôt un ralentissement permet d’agir sur les ruptures et clients VIP.' : 'Early detection lets you fix stockouts or re-engage VIP clients quickly.',
      financial_impact: `${snap.week_trend_pct}%`,
      recommended_action: isFr ? 'Lancer un diagnostic mensuel complet.' : 'Run a full business diagnostic to isolate causes.',
      executable_prompt: isFr ? 'Analyse mon business ce mois-ci, identifie les plus gros problèmes et corrige ce qui est sûr.' : 'Analyze my business this month, identify the biggest problems, and fix whatever you can safely fix.',
      auto_fixable: false,
      count: 1,
    });
  }

  // 11. VIP customer churn risk
  if (vipChurnR.rows.length > 0) {
    alerts.push({
      id: 'vip_churn_risk',
      category: 'customers',
      severity: 'medium',
      title: isFr ? `${vipChurnR.rows.length} meilleur(s) client(s) achètent moins souvent` : `${vipChurnR.rows.length} strong customer(s) buying less frequently`,
      what_detected: vipChurnR.rows.slice(0, 3).map((c) => `${c.name} (${c.days_since_visit}d)`).join(', '),
      why_it_matters: isFr ? 'Retenir un client fidèle coûte beaucoup moins cher qu’en acquérir un nouveau.' : 'Re-engaging top customers protects core recurring revenue.',
      financial_impact: `${fmtNum(vipChurnR.rows.reduce((s, c) => s + Number(c.total_spent || 0), 0), isFr)} ${cur} LTV`,
      recommended_action: isFr ? 'Préparer une campagne WhatsApp de réactivation.' : 'Prepare personalized WhatsApp re-engagement outreach.',
      executable_prompt: isFr ? 'Assure-toi que nos meilleurs clients ne manquent pas de leurs produits habituels et prépare une relance.' : 'Make sure our most important customers do not run out of the products they buy regularly.',
      auto_fixable: true,
      count: vipChurnR.rows.length,
    });
  }

  // 12. Margin improvement opportunities
  if (marginOppsR.rows.length > 0) {
    alerts.push({
      id: 'margin_opportunities',
      category: 'opportunity',
      severity: 'info',
      title: isFr ? `${marginOppsR.rows.length} opportunité(s) d’optimisation de marge` : `${marginOppsR.rows.length} margin-improvement opportunity(s)`,
      what_detected: marginOppsR.rows.slice(0, 3).map((r) => `${r.name} (${r.margin_pct}%)`).join(', '),
      why_it_matters: isFr ? 'De petits ajustements sur des articles rapides augmentent fortement le profit net.' : 'Small, competitive price refinements on fast movers compound monthly profit.',
      financial_impact: `${marginOppsR.rows.length} SKUs <15% margin`,
      recommended_action: isFr ? 'Simuler une optimisation sécurisée des prix.' : 'Simulate competitive price optimization.',
      executable_prompt: isFr ? 'Optimise mes prix produits pour améliorer la rentabilité sans perdre en compétitivité.' : 'Optimize my product prices to improve profitability without making us uncompetitive.',
      auto_fixable: false,
      count: marginOppsR.rows.length,
    });
  }

  const severityOrder = { critical: 0, high: 1, medium: 2, info: 3 };
  alerts.sort((a, b) => (severityOrder[a.severity] ?? 9) - (severityOrder[b.severity] ?? 9));

  return {
    snapshot: snap,
    alert_count: alerts.length,
    critical_count: alerts.filter((a) => a.severity === 'critical').length,
    high_count: alerts.filter((a) => a.severity === 'high').length,
    alerts,
    raw_signals: {
      negative_margin_skus: negMarginR.rows,
      margin_compression: marginCompressionR.rows,
      supplier_cost_hikes: supplierCostHikesR.rows,
      stockout_risks: stockoutRisksR.rows,
      dead_stock: deadStockR.rows,
      overdue_receivables: overdueDebtR.rows,
      shrinkage: shrinkageR.rows,
      vip_churn: vipChurnR.rows,
      margin_opportunities: marginOppsR.rows,
    },
  };
}

// =============================================================================
// 3. AUTONOMOUS EXECUTIVE EXECUTION TOOLS
// =============================================================================

async function diagnoseProfitLeaks(args, ctx) {
  const days = Math.max(7, Math.min(180, Number(args?.days) || 30));
  const sid = ctx.storeId;
  const cur = ctx.store.currency || 'XAF';
  const isFr = ctx.language === 'fr';

  const [moneyLosersR, belowFloorR, costHikesR, shrinkageR, expenseSpikesR] = await Promise.all([
    // Products priced <= cost OR sold at a realized net loss in period (strictly window-scoped completed sales)
    pool.query(
      `SELECT p.id AS product_id, p.name AS product_name, p.price, p.cost, p.min_price, p.stock_quantity,
              COALESCE(sa.qty_sold, 0) AS qty_sold,
              COALESCE(sa.revenue, 0) AS revenue,
              COALESCE(sa.cogs, 0) AS cogs,
              COALESCE(sa.realized_profit, 0) AS realized_profit
       FROM products p
       LEFT JOIN (
         SELECT si.product_id,
                SUM(si.quantity) AS qty_sold,
                SUM(si.subtotal) AS revenue,
                SUM(si.quantity * si.cost_price) AS cogs,
                SUM(si.subtotal - (si.quantity * si.cost_price)) AS realized_profit
         FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         WHERE s.store_id = $1 AND s.status = 'completed' AND ${localDate('s.created_at')} > ${todaySql()} - $2::int
           AND si.product_id IS NOT NULL
         GROUP BY si.product_id
       ) sa ON sa.product_id = p.id
       WHERE p.store_id = $1 AND p.active = true AND p.cost > 0
         AND (p.price <= p.cost OR COALESCE(sa.realized_profit, 0) < 0)
       ORDER BY COALESCE(sa.realized_profit, 0) ASC, (p.price - p.cost) ASC
       LIMIT 20`,
      [sid, days]
    ),
    pool.query(
      `SELECT si.product_id, si.product_name, COUNT(*)::int AS occurrences,
              ROUND(SUM(GREATEST(0, COALESCE(si.min_price, si.unit_price) - si.unit_price) * si.quantity)::numeric, 2) AS margin_lost
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE s.store_id = $1 AND s.status = 'completed' AND si.below_min_price = true AND ${localDate('s.created_at')} > ${todaySql()} - $2::int
       GROUP BY si.product_id, si.product_name
       ORDER BY margin_lost DESC LIMIT 10`,
      [sid, days]
    ),
    pool.query(
      `WITH ranked_po AS (
         SELECT poi.product_id, poi.product_name, poi.unit_cost, po.created_at,
                COALESCE(sup.name, 'Supplier') AS supplier_name,
                ROW_NUMBER() OVER (PARTITION BY poi.product_id ORDER BY po.created_at DESC, poi.id DESC) AS rn
         FROM purchase_order_items poi
         JOIN purchase_orders po ON po.id = poi.purchase_order_id
         LEFT JOIN suppliers sup ON sup.id = po.supplier_id
         WHERE po.store_id = $1 AND po.status <> 'cancelled' AND poi.product_id IS NOT NULL AND poi.unit_cost > 0
       )
       SELECT latest.product_id, latest.product_name, latest.supplier_name,
              latest.unit_cost AS latest_cost, COALESCE(prev.unit_cost, p.cost) AS prior_cost, p.price
       FROM ranked_po latest
       LEFT JOIN ranked_po prev ON prev.product_id = latest.product_id AND prev.rn = 2
       LEFT JOIN products p ON p.id = latest.product_id AND p.store_id = $1
       WHERE latest.rn = 1 AND COALESCE(prev.unit_cost, p.cost, 0) > 0
         AND latest.unit_cost > COALESCE(prev.unit_cost, p.cost) * 1.05
       LIMIT 10`,
      [sid]
    ),
    pool.query(
      `SELECT p.id AS product_id, p.name AS product_name, sm.type,
              SUM(ABS(sm.quantity)) AS units_lost,
              ROUND(SUM(ABS(sm.quantity) * COALESCE(NULLIF(p.cost, 0), p.price))::numeric, 2) AS loss_value
       FROM stock_movements sm JOIN products p ON p.id = sm.product_id
       WHERE sm.store_id = $1 AND ${localDate('sm.created_at')} > ${todaySql()} - $2::int
         AND (sm.type IN ('damage', 'loss') OR (sm.type = 'adjustment' AND sm.quantity < 0))
       GROUP BY p.id, p.name, sm.type
       ORDER BY loss_value DESC LIMIT 10`,
      [sid, days]
    ),
    pool.query(
      `SELECT category, COUNT(*)::int AS count, ROUND(SUM(amount)::numeric, 2) AS total
       FROM expenses
       WHERE store_id = $1 AND ${localDate('created_at')} > ${todaySql()} - $2::int
       GROUP BY category ORDER BY total DESC LIMIT 8`,
      [sid, days]
    ),
  ]);

  const moneyLosers = moneyLosersR.rows.map((r) => {
    const unitGap = roundMoney(Number(r.price) - Number(r.cost));
    const realizedLoss = roundMoney(Math.min(0, Number(r.realized_profit)));
    const rootCause =
      Number(r.price) < Number(r.cost)
        ? 'Selling price is below purchase cost'
        : Number(r.price) === Number(r.cost)
          ? 'Zero-margin pricing (price equals cost)'
          : 'Discounted below cost during checkout';
    const recommendedPrice = Math.ceil((Number(r.cost) * 1.2) / 5) * 5;
    return {
      product_id: r.product_id,
      product_name: r.product_name,
      cost: roundMoney(r.cost),
      price: roundMoney(r.price),
      unit_margin: unitGap,
      qty_sold: Number(r.qty_sold),
      realized_profit: roundMoney(r.realized_profit),
      estimated_loss: Math.abs(realizedLoss) || Math.abs(Math.min(0, unitGap) * Math.max(1, Number(r.stock_quantity || 1))),
      root_cause: rootCause,
      suggested_price: recommendedPrice,
    };
  });

  const directLossTotal = roundMoney(moneyLosers.reduce((s, r) => s + Number(r.estimated_loss || 0), 0));
  const belowFloorTotal = roundMoney(belowFloorR.rows.reduce((s, r) => s + Number(r.margin_lost || 0), 0));
  const shrinkageTotal = roundMoney(shrinkageR.rows.reduce((s, r) => s + Number(r.loss_value || 0), 0));
  const totalLeak = roundMoney(directLossTotal + belowFloorTotal + shrinkageTotal);

  const recommendations = [];
  if (moneyLosers.length > 0) {
    recommendations.push(
      isFr
        ? `Rehausser immédiatement le prix de ${moneyLosers.length} produit(s) vendus à perte (ex: ${moneyLosers[0].product_name} → ${moneyLosers[0].suggested_price} ${cur}).`
        : `Reprice ${moneyLosers.length} money-losing SKU(s) immediately (e.g. ${moneyLosers[0].product_name} → ${moneyLosers[0].suggested_price} ${cur}).`
    );
  }
  if (costHikesR.rows.length > 0) {
    recommendations.push(
      isFr
        ? `Renégocier ou ajuster les prix suite à ${costHikesR.rows.length} hausse(s) fournisseur.`
        : `Renegotiate supplier terms or recalibrate shelf prices after ${costHikesR.rows.length} supplier cost hike(s).`
    );
  }
  if (belowFloorTotal > 0) {
    recommendations.push(
      isFr
        ? `Renforcer les prix planchers et plafonds de remise (${fmtNum(belowFloorTotal, isFr)} ${cur} perdus).`
        : `Enforce min_price floors & seller discount caps (${fmtNum(belowFloorTotal, isFr)} ${cur} lost below floor).`
    );
  }
  if (shrinkageTotal > 0) {
    recommendations.push(
      isFr
        ? `Contrôler les pertes/casses de stock (${fmtNum(shrinkageTotal, isFr)} ${cur} sur ${days}j).`
        : `Audit recurring stock damage/loss (${fmtNum(shrinkageTotal, isFr)} ${cur} in ${days}d).`
    );
  }

  const visual = moneyLosers.length > 0
    ? {
        kind: 'table',
        title: isFr ? `Fuites de profit (${days}j)` : `Profit Leaks & Money-Losing SKUs (${days}d)`,
        columns: ['Product', 'Cost', 'Price', 'Qty', 'Cause', 'Suggested'],
        rows: moneyLosers.slice(0, 8).map((r) => [
          r.product_name,
          `${r.cost} ${cur}`,
          `${r.price} ${cur}`,
          String(r.qty_sold),
          r.root_cause,
          `${r.suggested_price} ${cur}`,
        ]),
      }
    : {
        kind: 'kpi_grid',
        title: isFr ? `Audit des fuites de profit (${days}j)` : `Profit Leak Audit (${days}d)`,
        items: [
          { label: 'Money-Losing SKUs', value: '0' },
          { label: 'Below-Floor Loss', value: `${fmtNum(belowFloorTotal, isFr)} ${cur}` },
          { label: 'Shrinkage Loss', value: `${fmtNum(shrinkageTotal, isFr)} ${cur}` },
          { label: 'Supplier Hikes', value: String(costHikesR.rows.length) },
        ],
      };

  return {
    period_days: days,
    currency: cur,
    total_identified_leak: totalLeak,
    money_losers_count: moneyLosers.length,
    money_losers: moneyLosers,
    below_floor_loss: belowFloorTotal,
    below_floor_items: belowFloorR.rows,
    supplier_cost_hikes: costHikesR.rows,
    shrinkage_loss: shrinkageTotal,
    shrinkage_items: shrinkageR.rows,
    top_expenses: expenseSpikesR.rows,
    recommendations,
    visual,
  };
}

async function buildReplenishmentPlan(args, ctx) {
  const sid = ctx.storeId;
  const cur = ctx.store.currency || 'XAF';
  const isFr = ctx.language === 'fr';
  const horizonDays = Math.max(7, Math.min(60, Number(args?.horizon_days) || 14));
  const snap = await buildBusinessContextSnapshot(sid);
  const budgetLimit = args?.budget_limit !== undefined && Number(args.budget_limit) > 0
    ? Number(args.budget_limit)
    : snap.estimated_cash_headroom > 0
      ? snap.estimated_cash_headroom
      : null;

  const [candidatesR, openPoR] = await Promise.all([
    pool.query(
      `WITH vel AS (
         SELECT si.product_id,
                COALESCE(SUM(si.quantity), 0) / 30.0 AS daily_qty,
                COALESCE(SUM(si.subtotal), 0) / 30.0 AS daily_rev
         FROM sale_items si JOIN sales s ON s.id = si.sale_id
         WHERE s.store_id = $1 AND s.status = 'completed' AND ${localDate('s.created_at')} > ${todaySql()} - 30 AND si.product_id IS NOT NULL
         GROUP BY si.product_id
       ),
       last_po_cost AS (
         SELECT DISTINCT ON (poi.product_id) poi.product_id, poi.unit_cost
         FROM purchase_order_items poi JOIN purchase_orders po ON po.id = poi.purchase_order_id
         WHERE po.store_id = $1 AND po.status <> 'cancelled' AND poi.unit_cost > 0 AND poi.product_id IS NOT NULL
         ORDER BY poi.product_id, po.created_at DESC, poi.id DESC
       )
       SELECT p.id AS product_id, p.name AS product_name, p.stock_quantity, p.low_stock_threshold,
              p.reorder_point, p.reorder_quantity, p.price, p.cost, p.unit,
              p.supplier_id, COALESCE(sup.name, 'Unassigned Supplier') AS supplier_name,
              sup.phone AS supplier_phone, COALESCE(sup.lead_time_days, 3) AS lead_time_days,
              COALESCE(v.daily_qty, 0) AS daily_velocity,
              COALESCE(v.daily_rev, 0) AS daily_revenue,
              COALESCE(lpc.unit_cost, NULLIF(p.cost, 0), ROUND(p.price * 0.7, 2)) AS est_unit_cost
       FROM products p
       LEFT JOIN vel v ON v.product_id = p.id
       LEFT JOIN suppliers sup ON sup.id = p.supplier_id
       LEFT JOIN last_po_cost lpc ON lpc.product_id = p.id
       WHERE p.store_id = $1 AND p.active = true
       ORDER BY
         CASE
           WHEN COALESCE(v.daily_qty, 0) > 0 THEN p.stock_quantity / v.daily_qty
           WHEN p.stock_quantity <= COALESCE(p.reorder_point, p.low_stock_threshold, 5) THEN 5
           ELSE 9999
         END ASC,
         COALESCE(v.daily_rev, 0) DESC
       LIMIT 400`,
      [sid]
    ),
    pool.query(
      `SELECT poi.product_id, COALESCE(SUM(GREATEST(0, poi.quantity_ordered - poi.quantity_received)), 0) AS on_order_qty
       FROM purchase_order_items poi JOIN purchase_orders po ON po.id = poi.purchase_order_id
       WHERE po.store_id = $1 AND po.status IN ('draft', 'sent', 'partial') AND poi.product_id IS NOT NULL
       GROUP BY poi.product_id`,
      [sid]
    ),
  ]);

  const onOrderMap = new Map(openPoR.rows.map((r) => [Number(r.product_id), Number(r.on_order_qty || 0)]));
  const items = [];

  for (const r of candidatesR.rows) {
    const stock = Number(r.stock_quantity || 0);
    const onOrder = onOrderMap.get(Number(r.product_id)) || 0;
    const effectiveStock = stock + onOrder;
    const vel = Number(r.daily_velocity || 0);
    const lead = Math.max(1, Number(r.lead_time_days || 3));
    const rawThreshold = r.reorder_point ?? r.low_stock_threshold ?? 5;
    const threshold = Math.max(0, Number(rawThreshold));
    const daysLeft = vel > 0 ? roundMoney(effectiveStock / vel) : null;

    const needsReorder =
      effectiveStock <= threshold ||
      (daysLeft !== null && daysLeft <= lead + 5);
    if (!needsReorder) continue;

    const targetStock = Math.max(
      Number(r.reorder_quantity || 0),
      Math.ceil(vel * (lead + horizonDays)),
      Math.ceil(threshold * 2)
    );
    const orderQty = Math.max(1, Math.ceil(targetStock - effectiveStock));
    const unitCost = roundMoney(r.est_unit_cost);
    const lineCost = roundMoney(orderQty * unitCost);
    const urgencyScore =
      (stock <= 0 ? 100 : daysLeft !== null ? Math.max(0, 60 - daysLeft * 4) : 25) +
      Math.min(40, Math.round(Number(r.daily_revenue || 0) / 1000));

    items.push({
      product_id: r.product_id,
      product_name: r.product_name,
      supplier_id: r.supplier_id,
      supplier_name: r.supplier_name,
      supplier_phone: r.supplier_phone,
      lead_time_days: lead,
      stock_quantity: stock,
      on_order_qty: onOrder,
      daily_velocity: roundMoney(vel),
      days_left: daysLeft,
      suggested_qty: orderQty,
      unit: r.unit || 'pcs',
      unit_cost: unitCost,
      estimated_cost: lineCost,
      urgency_score: urgencyScore,
      priority: stock <= 0 || (daysLeft !== null && daysLeft <= lead) ? 'P1-Critical' : 'P2-Soon',
    });
  }

  items.sort((a, b) => b.urgency_score - a.urgency_score);

  // Cash-aware allocation: mark items within available budget vs deferred
  let runningCost = 0;
  const allocated = [];
  const deferred = [];
  for (const it of items.slice(0, 30)) {
    if (budgetLimit === null || runningCost + it.estimated_cost <= budgetLimit || allocated.length === 0) {
      allocated.push({ ...it, funded: true });
      runningCost = roundMoney(runningCost + it.estimated_cost);
    } else {
      deferred.push({ ...it, funded: false });
    }
  }

  // Group allocated items by supplier
  const bySupMap = new Map();
  for (const it of allocated) {
    const key = `${it.supplier_id || 0}:${it.supplier_name}`;
    if (!bySupMap.has(key)) {
      bySupMap.set(key, {
        supplier_id: it.supplier_id,
        supplier_name: it.supplier_name,
        supplier_phone: it.supplier_phone,
        lead_time_days: it.lead_time_days,
        line_count: 0,
        total_cost: 0,
        items: [],
      });
    }
    const g = bySupMap.get(key);
    g.line_count += 1;
    g.total_cost = roundMoney(g.total_cost + it.estimated_cost);
    g.items.push(it);
  }

  const bySupplier = [...bySupMap.values()].sort((a, b) => b.total_cost - a.total_cost);
  const totalRequiredCost = roundMoney(items.slice(0, 30).reduce((s, i) => s + i.estimated_cost, 0));

  const visual = {
    kind: 'table',
    title: isFr ? `Plan de réapprovisionnement (${horizonDays}j)` : `Cash-Aware Replenishment Plan (${horizonDays}d)`,
    columns: ['Priority', 'Product', 'Stock', 'Days Left', 'Order Qty', 'Supplier', 'Est. Cost'],
    rows: allocated.slice(0, 10).map((it) => [
      it.priority,
      it.product_name,
      String(it.stock_quantity),
      it.days_left !== null ? `${it.days_left}d` : 'Low',
      `${it.suggested_qty} ${it.unit}`,
      it.supplier_name,
      `${fmtNum(it.estimated_cost, isFr)} ${cur}`,
    ]),
  };

  return {
    horizon_days: horizonDays,
    currency: cur,
    estimated_cash_headroom: snap.estimated_cash_headroom,
    budget_limit_applied: budgetLimit,
    total_skus_needed: items.length,
    allocated_count: allocated.length,
    deferred_count: deferred.length,
    allocated_cost: runningCost,
    total_required_cost: totalRequiredCost,
    by_supplier: bySupplier,
    items: allocated,
    deferred_items: deferred.slice(0, 10),
    is_projection: true,
    note: 'Quantities & days-left are projections based on trailing 30-day sales velocity and supplier lead times.',
    visual,
  };
}

async function prioritizeDebtCollection(args, ctx) {
  const sid = ctx.storeId;
  const cur = ctx.store.currency || 'XAF';
  const isFr = ctx.language === 'fr';
  const minOverdueDays = Math.max(0, Number(args?.min_overdue_days) || 0);

  const r = await pool.query(
    `SELECT d.id, d.party_name, d.party_phone, d.total_amount, d.amount_paid, d.balance_due,
            d.due_date, d.status, d.reference, d.created_at,
            CASE WHEN d.due_date IS NOT NULL AND d.due_date < ${todaySql()} THEN (${todaySql()} - d.due_date) ELSE 0 END AS overdue_days,
            EXTRACT(DAY FROM (now() - d.created_at))::int AS age_days,
            c.visit_count, c.total_spent
     FROM dues d
     LEFT JOIN customers c ON c.id = d.customer_id AND c.store_id = $1
     WHERE d.store_id = $1 AND d.due_type = 'receivable' AND d.status IN ('unpaid', 'partial') AND d.balance_due > 0
     ORDER BY overdue_days DESC, d.balance_due DESC
     LIMIT 30`,
    [sid]
  );

  const prioritized = r.rows
    .filter((row) => Number(row.overdue_days || 0) >= minOverdueDays)
    .map((row) => {
      const balance = roundMoney(row.balance_due);
      const total = Math.max(1, roundMoney(row.total_amount));
      const overdue = Number(row.overdue_days || 0);
      const unpaidRatio = balance / total;
      const riskScore = Math.min(
        100,
        Math.round(overdue * 2.5 + unpaidRatio * 30 + Math.min(35, Math.log10(Math.max(10, balance)) * 7))
      );
      const riskTier = riskScore >= 70 || overdue >= 14 ? 'High' : riskScore >= 40 || overdue >= 1 ? 'Medium' : 'Normal';
      const dueDay = row.due_date ? String(row.due_date).slice(0, 10) : null;
      const dueWords = /^\d{4}-\d{2}-\d{2}$/.test(dueDay || '')
        ? new Date(`${dueDay}T00:00:00Z`).toLocaleDateString(isFr ? 'fr-FR' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
        : null;
      const ref = row.reference ? (isFr ? ` (réf. ${row.reference})` : ` (ref. ${row.reference})`) : '';
      const when = !dueWords
        ? ''
        : overdue > 0
          ? isFr
            ? `, arrivé à échéance le ${dueWords}`
            : `, which was due on ${dueWords}`
          : isFr
            ? `, à régler d’ici le ${dueWords}`
            : `, due on ${dueWords}`;
      const waText = isFr
        ? `Bonjour ${row.party_name}, ici ${ctx.store.name}. Petit rappel concernant votre solde de ${fmtNum(balance, true)} ${cur}${ref}${when}. Merci de nous dire quand vous pourrez le régler, en espèces, par MTN MoMo ou par Orange Money.`
        : `Hello ${row.party_name}, this is ${ctx.store.name}. A friendly reminder about your balance of ${fmtNum(balance, false)} ${cur}${ref}${when}. Please let us know when you can settle it, in cash, by MTN MoMo or by Orange Money. Thank you!`;

      return {
        id: row.id,
        party_name: row.party_name,
        party_phone: row.party_phone || null,
        balance_due: balance,
        total_amount: roundMoney(row.total_amount),
        due_date: row.due_date ? String(row.due_date).slice(0, 10) : null,
        overdue_days: overdue,
        risk_score: riskScore,
        risk_tier: riskTier,
        reminder_message: waText,
        whatsapp_url: buildWaLink(row.party_phone, waText),
      };
    })
    .sort((a, b) => b.risk_score - a.risk_score);

  const totalExposure = roundMoney(prioritized.reduce((s, d) => s + d.balance_due, 0));
  const highRiskCount = prioritized.filter((d) => d.risk_tier === 'High').length;
  const whatsappReadyCount = prioritized.filter((d) => Boolean(d.whatsapp_url)).length;

  const visual = {
    kind: 'table',
    title: isFr ? 'Recouvrement créances clients (priorisé par risque)' : 'Customer Debt Collection Priority',
    columns: ['Risk', 'Customer', 'Balance Due', 'Overdue', 'WhatsApp'],
    rows: prioritized.slice(0, 10).map((d) => [
      `${d.risk_tier} (${d.risk_score})`,
      d.party_name,
      `${fmtNum(d.balance_due, isFr)} ${cur}`,
      d.overdue_days > 0 ? `${d.overdue_days}d` : 'Current',
      d.whatsapp_url ? 'Ready' : 'No phone',
    ]),
  };

  return {
    currency: cur,
    total_receivables_exposure: totalExposure,
    account_count: prioritized.length,
    high_risk_count: highRiskCount,
    whatsapp_ready_count: whatsappReadyCount,
    prioritized_dues: prioritized,
    visual,
  };
}

async function optimizeProductPricing(args, ctx) {
  const sid = ctx.storeId;
  const cur = ctx.store.currency || 'XAF';
  const isFr = ctx.language === 'fr';
  const memories = Array.isArray(ctx.memories) ? ctx.memories : await listStoreMemories(sid);

  // Respect store memory margin_floor if configured
  let memMarginFloor = null;
  for (const m of memories) {
    if (/margin|marge/i.test(m.memory_key)) {
      const match = String(m.memory_value || '').match(/(\d+(?:\.\d+)?)\s*%/);
      if (match) memMarginFloor = Number(match[1]);
    }
  }

  const targetMarginPct = Math.max(10, Math.min(60, Number(args?.target_margin_pct) || memMarginFloor || 22));
  const maxIncreasePct = Math.max(2, Math.min(25, Number(args?.max_increase_pct) || 10));
  const categoryFilter = typeof args?.category_name === 'string' && args.category_name.trim() ? args.category_name.trim() : null;

  const params = [sid];
  let catWhere = '';
  if (categoryFilter) {
    params.push(`%${categoryFilter}%`);
    catWhere = `AND lower(COALESCE(c.name, '')) LIKE lower($${params.length})`;
  }

  const r = await pool.query(
    `WITH vel AS (
       SELECT si.product_id, COALESCE(SUM(si.quantity), 0) AS qty_30d, COALESCE(SUM(si.subtotal), 0) AS rev_30d
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE s.store_id = $1 AND s.status = 'completed' AND ${localDate('s.created_at')} > ${todaySql()} - 30 AND si.product_id IS NOT NULL
       GROUP BY si.product_id
     )
     SELECT p.id AS product_id, p.name AS product_name, p.price, p.cost, p.min_price,
            COALESCE(c.name, 'Uncategorized') AS category_name,
            COALESCE(v.qty_30d, 0) AS qty_30d, COALESCE(v.rev_30d, 0) AS rev_30d
     FROM products p
     LEFT JOIN categories c ON c.id = p.category_id
     LEFT JOIN vel v ON v.product_id = p.id
     WHERE p.store_id = $1 AND p.active = true AND p.cost > 0 ${catWhere}
     ORDER BY COALESCE(v.rev_30d, 0) DESC, p.price ASC
     LIMIT 120`,
    params
  );

  const candidates = [];
  let projectedMonthlyProfitLift = 0;

  for (const row of r.rows) {
    const cost = Number(row.cost);
    const price = Number(row.price);
    const currentMarginPct = price > 0 ? ((price - cost) / price) * 100 : -100;
    if (currentMarginPct >= targetMarginPct - 1) continue;

    // Target price for desired margin, capped to keep pricing competitive (unless currently selling at a loss)
    const idealPrice = cost / (1 - targetMarginPct / 100);
    const competitiveCap = price > cost ? price * (1 + maxIncreasePct / 100) : Math.max(idealPrice, cost * 1.15);
    const rawSuggested = price <= cost ? Math.max(cost * 1.15, Math.min(idealPrice, cost * 1.35)) : Math.min(idealPrice, competitiveCap);
    // Clean commercial rounding (nearest 5 for XAF/large currencies, or 2 decimals for small)
    const suggestedPrice = cur === 'XAF' || rawSuggested >= 100
      ? Math.ceil(rawSuggested / 5) * 5
      : roundMoney(rawSuggested);

    if (suggestedPrice <= price) continue;
    const newMarginPct = roundMoney(((suggestedPrice - cost) / suggestedPrice) * 100);
    const suggestedMinPrice = Math.max(
      roundMoney(row.min_price || 0),
      cur === 'XAF' || cost >= 100 ? Math.ceil((cost * 1.08) / 5) * 5 : roundMoney(cost * 1.08)
    );
    const qty30d = Number(row.qty_30d || 0);
    // Conservative 5% elasticity haircut for projection honesty
    const estMonthlyLift = roundMoney((suggestedPrice - price) * qty30d * 0.95);

    candidates.push({
      product_id: row.product_id,
      product_name: row.product_name,
      category_name: row.category_name,
      cost: roundMoney(cost),
      current_price: roundMoney(price),
      current_margin_pct: roundMoney(currentMarginPct),
      suggested_price: suggestedPrice,
      suggested_min_price: Math.min(suggestedPrice, suggestedMinPrice),
      new_margin_pct: newMarginPct,
      change_pct: price > 0 ? roundMoney(((suggestedPrice - price) / price) * 100) : 100,
      qty_30d: qty30d,
      projected_monthly_lift: estMonthlyLift,
      reason: price <= cost ? 'Fix negative/zero margin' : `Lift thin ${roundMoney(currentMarginPct)}% margin safely`,
    });
  }

  candidates.sort((a, b) => (a.current_price <= a.cost ? -1 : 0) - (b.current_price <= b.cost ? -1 : 0) || b.projected_monthly_lift - a.projected_monthly_lift);
  const topCandidates = candidates.slice(0, 15);
  projectedMonthlyProfitLift = roundMoney(topCandidates.reduce((s, c) => s + Number(c.projected_monthly_lift || 0), 0));

  const visual = {
    kind: 'table',
    title: isFr ? `Simulation d’optimisation des prix (cible ${targetMarginPct}%)` : `Safe Price Optimization Plan (Target ${targetMarginPct}% Margin)`,
    columns: ['Product', 'Cost', 'Now', 'Suggested', 'Margin', 'Est. Lift/mo'],
    rows: topCandidates.slice(0, 8).map((c) => [
      c.product_name,
      `${c.cost} ${cur}`,
      `${c.current_price} ${cur}`,
      `${c.suggested_price} ${cur}`,
      `${c.current_margin_pct}% → ${c.new_margin_pct}%`,
      `+${fmtNum(c.projected_monthly_lift, isFr)} ${cur}`,
    ]),
  };

  return {
    currency: cur,
    target_margin_pct: targetMarginPct,
    max_increase_pct: maxIncreasePct,
    candidates_count: topCandidates.length,
    projected_monthly_profit_lift: projectedMonthlyProfitLift,
    is_projection: true,
    note: 'Projected monthly lift assumes 95% volume retention; no prices have been modified yet.',
    candidates: topCandidates,
    ready_updates: topCandidates.map((c) => ({
      product_id: c.product_id,
      new_price: c.suggested_price,
      new_min_price: c.suggested_min_price,
    })),
    visual,
  };
}

async function applyPriceOptimizations(args, ctx, { confirmed = false } = {}) {
  const updates = Array.isArray(args?.updates) ? args.updates.slice(0, 50) : [];
  if (updates.length === 0) {
    return { error: 'Provide a non-empty array of updates: [{ product_id, new_price, new_min_price? }]' };
  }

  const sanitized = [];
  for (const u of updates) {
    const pid = Number(u?.product_id);
    const newPrice = Number(u?.new_price);
    const newMin = u?.new_min_price !== undefined && u?.new_min_price !== null ? Number(u.new_min_price) : null;
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isFinite(newPrice) || newPrice <= 0) {
      return { error: `Invalid price update entry for product_id=${u?.product_id}` };
    }
    sanitized.push({
      product_id: pid,
      new_price: roundMoney(newPrice),
      new_min_price: newMin !== null && Number.isFinite(newMin) && newMin > 0 ? Math.min(roundMoney(newPrice), roundMoney(newMin)) : null,
    });
  }

  // Verify every product belongs to this store before previewing or executing
  const ids = sanitized.map((u) => u.product_id);
  const existingR = await pool.query(
    'SELECT id, name, price, cost, min_price FROM products WHERE store_id = $1 AND id = ANY($2::int[])',
    [ctx.storeId, ids]
  );
  const byId = new Map(existingR.rows.map((r) => [Number(r.id), r]));
  const preview = [];
  for (const u of sanitized) {
    const curRow = byId.get(u.product_id);
    if (!curRow) {
      return { error: `Product #${u.product_id} was not found in this store.` };
    }
    preview.push({
      product_id: curRow.id,
      name: curRow.name,
      old_price: roundMoney(curRow.price),
      new_price: u.new_price,
      old_min_price: roundMoney(curRow.min_price ?? curRow.price),
      new_min_price: u.new_min_price ?? Math.min(u.new_price, roundMoney(curRow.min_price ?? curRow.price)),
    });
  }

  if (!confirmed) {
    return {
      needs_confirmation: true,
      tool: 'apply_price_optimizations',
      args: { updates: sanitized, reason: String(args?.reason || 'AI price optimization').slice(0, 160) },
      summary: `Update shelf prices on ${preview.length} product(s) in ${ctx.store.name}`,
      preview: {
        count: preview.length,
        currency: ctx.store.currency,
        changes: preview.slice(0, 10),
      },
    };
  }

  const client = await pool.connect();
  const applied = [];
  try {
    await client.query('BEGIN');
    const sortedSanitized = [...sanitized].sort((a, b) => a.product_id - b.product_id);
    const lockedRes = await client.query(
      'SELECT id, name, price, cost, min_price FROM products WHERE store_id = $1 AND id = ANY($2::int[]) ORDER BY id ASC FOR UPDATE',
      [ctx.storeId, sortedSanitized.map((u) => u.product_id)]
    );
    const lockedById = new Map(lockedRes.rows.map((r) => [Number(r.id), r]));
    for (const u of sortedSanitized) {
      const curRow = lockedById.get(u.product_id);
      if (!curRow) continue;
      const nextMin = u.new_min_price ?? Math.min(u.new_price, roundMoney(curRow.min_price ?? curRow.price));
      const upd = await client.query(
        `UPDATE products
         SET price = $1, min_price = $2, updated_at = now()
         WHERE id = $3 AND store_id = $4
         RETURNING id, name, price, min_price`,
        [u.new_price, nextMin, u.product_id, ctx.storeId]
      );
      if (upd.rows[0]) applied.push(upd.rows[0]);
    }
    await client.query(
      `INSERT INTO audit_logs (store_id, user_id, action, details)
       VALUES ($1, $2, 'ai_agent_action', $3)`,
      [
        ctx.storeId,
        ctx.userId || null,
        JSON.stringify({
          tool: 'apply_price_optimizations',
          reason: args?.reason || 'AI price optimization',
          updated_count: applied.length,
          changes: preview,
        }),
      ]
    );
    await client.query('COMMIT');
    invalidateStoreBrainCache(ctx.storeId);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  return {
    status: 'updated',
    verified: true,
    updated_count: applied.length,
    products: applied,
  };
}

// ---------------------------------------------------------------------------
// What the playbooks say. These run without an AI model, so their summary is
// the answer the user reads: plain words, the main point first, Markdown.
// ---------------------------------------------------------------------------

function briefingSummary({ mode, storeName, proactive, plan, debt, pricing, cur, isFr }) {
  const alerts = Number(proactive.alert_count) || 0;
  const urgent = Number(proactive.critical_count) || 0;
  const restock = Number(plan.allocated_count) || 0;
  const owed = Number(debt.total_receivables_exposure) || 0;
  const reminders = Number(debt.whatsapp_ready_count) || 0;
  const prices = Number(pricing.candidates_count) || 0;
  const head = isFr
    ? mode === 'monthly_rescue'
      ? `Voici le bilan du mois pour ${md(storeName)} :`
      : `Voici ce qu’il faut préparer pour demain à ${md(storeName)} :`
    : mode === 'monthly_rescue'
      ? `Here’s this month’s review for ${md(storeName)}:`
      : `Here’s what to get ready for tomorrow at ${md(storeName)}:`;
  const lines = isFr
    ? [
        alerts > 0
          ? `- **${count(alerts, 'alerte', 'alertes', isFr)}** à regarder${urgent > 0 ? ` (dont ${num(urgent, isFr)} ${urgent > 1 ? 'urgentes' : 'urgente'})` : ''}`
          : '- Aucune alerte urgente',
        restock > 0 ? `- **${count(restock, 'produit', 'produits', isFr)}** à réapprovisionner, pour ${money(plan.allocated_cost, cur, isFr)}` : '- Rien à réapprovisionner pour l’instant',
        owed > 0
          ? `- **${money(owed, cur, isFr)}** dus par vos clients${reminders > 0 ? ` (${count(reminders, 'rappel WhatsApp prêt', 'rappels WhatsApp prêts', isFr)})` : ''}`
          : '- Aucun client ne vous doit d’argent',
        prices > 0 ? `- **${count(prices, 'changement de prix proposé', 'changements de prix proposés', isFr)}** pour protéger vos marges` : null,
      ]
    : [
        alerts > 0 ? `- **${count(alerts, 'alert', 'alerts', isFr)}** to look at${urgent > 0 ? ` (${num(urgent, isFr)} urgent)` : ''}` : '- No urgent alerts',
        restock > 0 ? `- **${count(restock, 'product', 'products', isFr)}** to restock, for ${money(plan.allocated_cost, cur, isFr)}` : '- Nothing to restock right now',
        owed > 0
          ? `- **${money(owed, cur, isFr)}** owed by customers${reminders > 0 ? ` (${count(reminders, 'WhatsApp reminder', 'WhatsApp reminders', isFr)} ready)` : ''}`
          : '- No customer owes you money',
        prices > 0 ? `- **${count(prices, 'price change', 'price changes', isFr)}** suggested to protect your margins` : null,
      ];
  const top = (Array.isArray(proactive.alerts) ? proactive.alerts : []).slice(0, 4).map((a, i) => {
    const flag = a.severity === 'critical' ? (isFr ? ' (urgent)' : ' (urgent)') : '';
    return `${i + 1}. **${md(a.title)}**${flag}${isFr ? ' :' : ':'} ${md(a.recommended_action)}`;
  });
  const parts = [head, '', lines.filter(Boolean).join('\n')];
  if (top.length > 0) parts.push('', isFr ? '**Le plus important d’abord :**' : '**Most important first:**', '', top.join('\n'));
  return parts.join('\n');
}

function profitRecoverySummary({ leaks, pricing, staged, cur, isFr }) {
  const total = Number(leaks.total_identified_leak) || 0;
  const losers = Number(leaks.money_losers_count) || 0;
  const shrink = Number(leaks.shrinkage_loss) || 0;
  const prices = Number(pricing.candidates_count) || 0;
  const lift = money(pricing.projected_monthly_profit_lift, cur, isFr);
  const found = isFr
    ? total > 0
      ? `J’ai repéré environ **${money(total, cur, isFr)}** de profit perdu sur les 30 derniers jours${losers > 0 ? ` : ${count(losers, 'produit est vendu', 'produits sont vendus', isFr)} à perte` : ''}${shrink > 0 ? `${losers > 0 ? ', et' : ', dont'} ${money(shrink, cur, isFr)} de marchandise abîmée ou perdue` : ''}.`
      : 'Bonne nouvelle : je n’ai trouvé aucune perte de profit sur les 30 derniers jours.'
    : total > 0
      ? `I found about **${money(total, cur, isFr)}** in lost profit in the last 30 days${losers > 0 ? `: ${losers === 1 ? '1 product sells' : `${num(losers, isFr)} products sell`} at a loss` : ''}${shrink > 0 ? `${losers > 0 ? ', and' : ', including'} ${money(shrink, cur, isFr)} in damaged or lost stock` : ''}.`
      : 'Good news: I found no lost profit in the last 30 days.';
  let fix = '';
  if (prices > 0) {
    fix = isFr
      ? `\n\nJe propose ${count(prices, 'changement de prix sûr', 'changements de prix sûrs', isFr)}, qui pourraient rapporter environ **${lift}** de plus par mois. ${staged ? 'Vérifiez-les ci-dessous, puis appuyez sur **Approuver et exécuter** pour les appliquer.' : 'Ce ne sont que des suggestions : aucun prix n’a changé.'}`
      : `\n\nI suggest ${count(prices, 'safe price change', 'safe price changes', isFr)} that could add about **${lift}** a month. ${staged ? 'Check them below, then press **Approve & Run** to apply them.' : 'These are suggestions only: no prices have changed.'}`;
  }
  return `${found}${fix}`;
}

function stockTakeoverSummary({ plan, deadStock, hasDocument, cur, isFr }) {
  const need = Number(plan.total_skus_needed) || 0;
  const fit = Number(plan.allocated_count) || 0;
  const suppliers = Array.isArray(plan.by_supplier) ? plan.by_supplier.length : 0;
  const dead = Number(deadStock) || 0;
  if (need === 0) {
    const base = isFr ? 'Votre stock est en bon état : rien à commander pour le moment.' : 'Your stock is in good shape: nothing needs ordering right now.';
    if (dead === 0) return base;
    return isFr
      ? `${base} ${count(dead, 'produit ne se vend', 'produits ne se vendent', isFr)} plus depuis longtemps : pensez à une promotion.`
      : `${base} ${count(dead, 'product hasn’t', 'products haven’t', isFr)} sold for a long time: consider a promotion.`;
  }
  const parts = [];
  if (isFr) {
    parts.push(`**${count(need, 'produit est', 'produits sont', isFr)} à réapprovisionner.** ${fit > 0 ? `${num(fit, isFr)} ${fit > 1 ? 'rentrent' : 'rentre'} dans votre budget, pour **${money(plan.allocated_cost, cur, isFr)}**, chez ${count(suppliers, 'fournisseur', 'fournisseurs', isFr)}.` : 'Votre budget actuel ne permet pas encore de les commander.'}`);
    if (hasDocument) parts.push('Votre liste de commande est prête ci-dessous.');
    if (dead > 0) parts.push(`${count(dead, 'produit ne se vend', 'produits ne se vendent', isFr)} plus depuis longtemps : pensez à une promotion pour libérer de la trésorerie.`);
  } else {
    parts.push(`**${count(need, 'product needs', 'products need', isFr)} restocking.** ${fit > 0 ? `${num(fit, isFr)} ${fit === 1 ? 'fits' : 'fit'} your budget, for **${money(plan.allocated_cost, cur, isFr)}**, from ${count(suppliers, 'supplier', 'suppliers', isFr)}.` : 'Your current budget doesn’t cover any of them yet.'}`);
    if (hasDocument) parts.push('Your order list is ready below.');
    if (dead > 0) parts.push(`${count(dead, 'product hasn’t', 'products haven’t', isFr)} sold for a long time: a promotion could free up some cash.`);
  }
  return parts.join(' ');
}

function vipSummary({ customers, atRisk, isFr }) {
  const n = Number(customers) || 0;
  const risky = Array.isArray(atRisk) ? atRisk : [];
  if (n === 0) {
    return isFr
      ? 'Je n’ai pas encore assez d’historique d’achats pour repérer vos meilleurs clients.'
      : 'There isn’t enough purchase history yet to spot your best customers.';
  }
  const products = [...new Set(risky.map((r) => r.product_name))];
  if (products.length === 0) {
    return isFr
      ? `J’ai vérifié vos ${count(n, 'meilleur client', 'meilleurs clients', isFr)} : tout ce qu’ils achètent d’habitude est en stock.`
      : `I checked your ${count(n, 'best customer', 'best customers', isFr)}: everything they usually buy is in stock.`;
  }
  const names = products.slice(0, 5).map((x) => `- ${md(x)}`).join('\n');
  return isFr
    ? `J’ai vérifié vos ${count(n, 'meilleur client', 'meilleurs clients', isFr)}. **${count(products.length, 'produit qu’ils achètent souvent est', 'produits qu’ils achètent souvent sont', isFr)} en stock faible ou en rupture** : réapprovisionnez vite pour ne pas les perdre.\n\n${names}`
    : `I checked your ${count(n, 'best customer', 'best customers', isFr)}. **${count(products.length, 'product they often buy is', 'products they often buy are', isFr)} low or out of stock**: restock soon so they don’t go elsewhere.\n\n${names}`;
}

/**
 * Autonomous Multi-Step Executive Playbook Orchestrator.
 * Executes independent read diagnostics in parallel, synthesizes verified
 * operational actions, generates ready artifacts where helpful, and stages
 * consequential writes behind explicit approval tokens.
 */
async function runExecutivePlaybook(args, ctx) {
  const mode = String(args?.mode || 'daily_prep').trim().toLowerCase();
  const isFr = ctx.language === 'fr';
  const cur = ctx.store.currency || 'XAF';
  const steps = [];
  const t0 = Date.now();

  if (mode === 'profit_recovery') {
    const [leaks, pricing, proactive] = await Promise.all([
      diagnoseProfitLeaks({ days: 30 }, ctx),
      optimizeProductPricing({}, ctx),
      scanProactiveIntelligence(ctx.storeId, { language: ctx.language }),
    ]);
    steps.push(
      { step: 'diagnose_profit_leaks', status: 'ok', summary: `${leaks.money_losers_count} money-losers, ${Math.round(leaks.total_identified_leak)} ${cur} leak` },
      { step: 'optimize_product_pricing', status: 'ok', summary: `${pricing.candidates_count} safe price upgrades (+${Math.round(pricing.projected_monthly_profit_lift)} ${cur}/mo est.)` },
      { step: 'scan_proactive_intelligence', status: 'ok', summary: `${proactive.alert_count} active signals` }
    );
    const pendingPreview = pricing.ready_updates.length > 0
      ? await applyPriceOptimizations({ updates: pricing.ready_updates.slice(0, 10), reason: 'Autonomous profit recovery optimization' }, ctx, { confirmed: false })
      : null;

    return {
      mode,
      verified_execution_ms: Date.now() - t0,
      steps,
      snapshot: proactive.snapshot,
      profit_leaks: leaks,
      pricing_plan: pricing,
      staged_confirmation: pendingPreview?.needs_confirmation ? pendingPreview : null,
      visual: pricing.candidates_count > 0 ? pricing.visual : leaks.visual,
      summary: profitRecoverySummary({ leaks, pricing, staged: Boolean(pendingPreview?.needs_confirmation), cur, isFr }),
    };
  }

  if (mode === 'stock_takeover') {
    const [plan, proactive] = await Promise.all([
      buildReplenishmentPlan({ horizon_days: 14 }, ctx),
      scanProactiveIntelligence(ctx.storeId, { language: ctx.language }),
    ]);
    steps.push(
      { step: 'build_replenishment_plan', status: 'ok', summary: `${plan.allocated_count} SKUs funded (${Math.round(plan.allocated_cost)} ${cur})` },
      { step: 'scan_proactive_intelligence', status: 'ok', summary: `${proactive.raw_signals.dead_stock.length} dead-stock SKUs checked` }
    );

    let artifact = null;
    if (plan.items.length > 0) {
      artifact = generateArtifact({
        format: 'html',
        title: isFr ? 'Plan de Réapprovisionnement Autonome' : 'Autonomous Replenishment Plan & RFQ',
        subtitle: `${ctx.store.name} · ${plan.by_supplier.length} Supplier(s)`,
        store: ctx.store,
        summaryCards: [
          { label: 'SKUs to Order', value: plan.allocated_count },
          { label: 'Est. Purchase Cost', value: plan.allocated_cost, money: true },
          { label: 'Cash Headroom', value: plan.estimated_cash_headroom, money: true },
        ],
        columns: [
          { key: 'priority', label: 'Priority' },
          { key: 'product_name', label: 'Product' },
          { key: 'supplier_name', label: 'Supplier' },
          { key: 'stock_quantity', label: 'Stock', align: 'right' },
          { key: 'suggested_qty', label: 'Order Qty', align: 'right' },
          { key: 'estimated_cost', label: 'Est. Cost', align: 'right', money: true },
        ],
        rows: plan.items.slice(0, 20),
        notes: [plan.note],
      });
      steps.push({ step: 'generate_replenishment_document', status: 'ok', summary: artifact.filename });
    }

    return {
      mode,
      verified_execution_ms: Date.now() - t0,
      steps,
      replenishment: plan,
      dead_stock_count: proactive.raw_signals.dead_stock.length,
      artifact,
      visual: plan.visual,
      summary: stockTakeoverSummary({ plan, deadStock: proactive.raw_signals.dead_stock.length, hasDocument: Boolean(artifact), cur, isFr }),
    };
  }

  if (mode === 'vip_protection') {
    const vipR = await pool.query(
      `WITH top_vip AS (
         SELECT id, name, phone, total_spent, visit_count, last_purchase_at
         FROM customers
         WHERE store_id = $1 AND active = true AND total_spent > 0
         ORDER BY total_spent DESC LIMIT 10
       )
       SELECT v.id AS customer_id, v.name AS customer_name, v.phone, v.total_spent,
              p.id AS product_id, p.name AS product_name, p.stock_quantity, p.low_stock_threshold,
              SUM(si.quantity) AS vip_qty_bought
       FROM top_vip v
       JOIN sales s ON s.customer_id = v.id AND s.store_id = $1 AND s.status = 'completed'
       JOIN sale_items si ON si.sale_id = s.id AND si.product_id IS NOT NULL
       JOIN products p ON p.id = si.product_id AND p.store_id = $1 AND p.active = true
       GROUP BY v.id, v.name, v.phone, v.total_spent, p.id, p.name, p.stock_quantity, p.low_stock_threshold
       ORDER BY p.stock_quantity ASC, vip_qty_bought DESC
       LIMIT 25`,
      [ctx.storeId]
    );

    const atRiskVipProducts = vipR.rows.filter((r) => Number(r.stock_quantity) <= Number(r.low_stock_threshold || 5));
    const uniqueVips = [...new Map(vipR.rows.map((r) => [r.customer_id, r])).values()];
    steps.push({ step: 'cross_check_vip_purchases_vs_stock', status: 'ok', summary: `${uniqueVips.length} VIPs, ${atRiskVipProducts.length} favorite SKU(s) low` });

    const visual = {
      kind: 'table',
      title: isFr ? 'Protection stock clients VIP' : 'VIP Favorite Stock Protection',
      columns: ['VIP Customer', 'Favorite Product', 'Bought', 'Live Stock', 'Status'],
      rows: (atRiskVipProducts.length > 0 ? atRiskVipProducts : vipR.rows).slice(0, 8).map((r) => [
        r.customer_name,
        r.product_name,
        String(Number(r.vip_qty_bought)),
        String(Number(r.stock_quantity)),
        Number(r.stock_quantity) <= Number(r.low_stock_threshold || 5) ? 'Reorder Now' : 'Healthy',
      ]),
    };

    return {
      mode,
      verified_execution_ms: Date.now() - t0,
      steps,
      vip_count_analyzed: uniqueVips.length,
      at_risk_favorite_skus: atRiskVipProducts,
      all_vip_favorites: vipR.rows.slice(0, 15),
      visual,
      summary: vipSummary({ customers: uniqueVips.length, atRisk: atRiskVipProducts, isFr }),
    };
  }

  // Default: 'daily_prep' or 'monthly_rescue' — full parallel executive sweep!
  const [proactive, leaks, plan, debt, pricing] = await Promise.all([
    scanProactiveIntelligence(ctx.storeId, { language: ctx.language }),
    diagnoseProfitLeaks({ days: 30 }, ctx),
    buildReplenishmentPlan({ horizon_days: mode === 'daily_prep' ? 7 : 14 }, ctx),
    prioritizeDebtCollection({}, ctx),
    optimizeProductPricing({}, ctx),
  ]);

  steps.push(
    { step: 'scan_proactive_intelligence', status: 'ok', summary: `${proactive.alert_count} alerts (${proactive.critical_count} critical)` },
    { step: 'diagnose_profit_leaks', status: 'ok', summary: `${Math.round(leaks.total_identified_leak)} ${cur} identified` },
    { step: 'build_replenishment_plan', status: 'ok', summary: `${plan.allocated_count} SKUs (${Math.round(plan.allocated_cost)} ${cur})` },
    { step: 'prioritize_debt_collection', status: 'ok', summary: `${debt.account_count} accounts (${Math.round(debt.total_receivables_exposure)} ${cur})` },
    { step: 'optimize_product_pricing', status: 'ok', summary: `${pricing.candidates_count} safe pricing upgrades` }
  );

  // Stage safe approval if negative-margin or thin-margin fixes exist
  const stagedConfirmation = pricing.ready_updates.length > 0
    ? await applyPriceOptimizations({ updates: pricing.ready_updates.slice(0, 10), reason: `${mode} autonomous pricing fix` }, ctx, { confirmed: false })
    : null;

  const snap = proactive.snapshot;
  const visual = {
    kind: 'kpi_grid',
    title: isFr ? `${ctx.store.name} en un coup d’œil` : `${ctx.store.name} at a glance`,
    items: [
      { label: isFr ? 'Bénéfice net (30 jours)' : 'Net profit (30 days)', value: money(snap.net_profit_30d, cur, isFr) },
      { label: isFr ? 'Alertes urgentes' : 'Urgent alerts', value: `${num(proactive.critical_count, isFr)} / ${num(proactive.alert_count, isFr)}` },
      { label: isFr ? 'À réapprovisionner' : 'To restock', value: `${count(plan.allocated_count, isFr ? 'produit' : 'product', isFr ? 'produits' : 'products', isFr)} (${money(plan.allocated_cost, cur, isFr)})` },
      { label: isFr ? 'Dû par les clients' : 'Owed by customers', value: money(debt.total_receivables_exposure, cur, isFr) },
    ],
  };

  return {
    mode,
    verified_execution_ms: Date.now() - t0,
    steps,
    snapshot: snap,
    proactive_alerts: proactive.alerts.slice(0, 6),
    profit_leaks_total: leaks.total_identified_leak,
    replenishment_summary: {
      allocated_count: plan.allocated_count,
      allocated_cost: plan.allocated_cost,
      supplier_count: plan.by_supplier.length,
    },
    debt_summary: {
      account_count: debt.account_count,
      total_exposure: debt.total_receivables_exposure,
      whatsapp_ready_count: debt.whatsapp_ready_count,
      top_debtors: debt.prioritized_dues.slice(0, 5),
    },
    pricing_summary: {
      candidates_count: pricing.candidates_count,
      projected_monthly_lift: pricing.projected_monthly_profit_lift,
    },
    staged_confirmation: stagedConfirmation?.needs_confirmation ? stagedConfirmation : null,
    visual,
    summary: briefingSummary({ mode, storeName: ctx.store.name, proactive, plan, debt, pricing, cur, isFr }),
  };
}

module.exports = {
  buildBusinessContextSnapshot,
  formatCompactSnapshotForPrompt,
  invalidateStoreBrainCache,
  scanProactiveIntelligence,
  diagnoseProfitLeaks,
  buildReplenishmentPlan,
  prioritizeDebtCollection,
  optimizeProductPricing,
  applyPriceOptimizations,
  runExecutivePlaybook,
  // What the playbooks say, exported for the reply tests.
  playbookSummaries: { briefingSummary, profitRecoverySummary, stockTakeoverSummary, vipSummary },
};
