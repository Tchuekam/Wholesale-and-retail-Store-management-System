/**
 * MAGIDA — Super-Admin Private Command Center API
 *
 * Mounted at /api/command-center.
 * Gives the platform owner full visibility, analytics, store data access,
 * user management, Web/Mobile live session control, remote config, broadcasts,
 * error telemetry, and unified audit logs across every registered store.
 */

const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const pool = require('../db');
const { loginRateLimiter } = require('../middleware/rateLimit');
const { wrapRouter, parsePositiveInt } = require('../middleware/asyncHandler');
const { getAppVersion, getVersionCode, getCommitSha } = require('../lib/version');
const {
  verifySuperAdminCredentials,
  signSuperAdminToken,
  requireSuperAdmin,
  recordPlatformAudit,
} = require('../middleware/superAdmin');

const router = express.Router();

const ALL_ROLES = ['admin', 'manager', 'seller'];
const { pinProblem } = require('../lib/pinPolicy');

const SENSITIVE_STORE_KEYS = [
  'vision_gemini_key',
  'vision_groq_key',
  'mercy_pay_api_key',
  'mercy_pay_webhook_secret',
];

function sanitizeStoreForPlatform(row) {
  if (!row || typeof row !== 'object') return row;
  const clean = { ...row };
  clean.vision_gemini_configured = Boolean(row.vision_gemini_key);
  clean.vision_groq_configured = Boolean(row.vision_groq_key);
  clean.mercy_pay_configured = Boolean(row.mercy_pay_api_key);
  clean.mercy_pay_webhook_configured = Boolean(row.mercy_pay_webhook_secret);
  for (const field of SENSITIVE_STORE_KEYS) {
    delete clean[field];
  }
  return clean;
}

function clampPagination(query, defaultLimit = 50, maxLimit = 200) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.max(1, Math.min(parseInt(query.limit, 10) || defaultLimit, maxLimit));
  const offset = (page - 1) * limit;
  return { page, limit, offset };
}

function clampDays(raw, fallback = 30, max = 365) {
  const parsed = parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.min(parsed, max));
}

// ============================================================================
// 1. AUTHENTICATION & HEALTH
// ============================================================================

router.post('/auth/login', loginRateLimiter, async (req, res) => {
  const { email, password, access_key } = req.body || {};
  const result = await verifySuperAdminCredentials({ email, password, access_key });
  if (!result.ok) {
    return res.status(result.status).json({ error: result.error });
  }

  const token = signSuperAdminToken(result.admin);
  recordPlatformAudit(
    result.admin.email,
    'super_admin_login',
    'session',
    result.admin.email,
    { auth_method: result.admin.auth_method },
    req
  );

  res.json({
    ok: true,
    token,
    admin: result.admin,
  });
});

router.post('/auth/logout', requireSuperAdmin, async (req, res) => {
  if (req.superAdmin?.jti) {
    const expiresAt = req.superAdmin.exp
      ? new Date(req.superAdmin.exp * 1000)
      : new Date(Date.now() + 12 * 3600 * 1000);
    await pool
      .query(
        'INSERT INTO revoked_tokens (jti, user_id, expires_at) VALUES ($1, NULL, $2) ON CONFLICT (jti) DO NOTHING',
        [req.superAdmin.jti, expiresAt]
      )
      .catch(() => {});
  }
  recordPlatformAudit(req.superAdmin.email, 'super_admin_logout', 'session', req.superAdmin.email, null, req);
  res.json({ ok: true });
});

router.get('/auth/me', requireSuperAdmin, async (req, res) => {
  let dbStatus = 'disconnected';
  let latencyMs = 0;
  try {
    const start = Date.now();
    await pool.query('SELECT 1');
    latencyMs = Date.now() - start;
    dbStatus = 'connected';
  } catch {
    dbStatus = 'error';
  }

  const version = getAppVersion();
  res.json({
    admin: {
      email: req.superAdmin.email,
      name: req.superAdmin.name,
    },
    server: {
      version,
      versionCode: getVersionCode(version),
      commit: getCommitSha(),
      environment: process.env.NODE_ENV || 'production',
      uptime_seconds: Math.round(process.uptime()),
      database: { status: dbStatus, latencyMs },
      server_time: new Date().toISOString(),
    },
  });
});

// ============================================================================
// 2. GLOBAL EXECUTIVE OVERVIEW
// ============================================================================

router.get('/overview', requireSuperAdmin, async (req, res) => {
  const days = clampDays(req.query.days, 30, 365);

  const [
    storesAgg,
    usersAgg,
    clientsAgg,
    devicesAgg,
    catalogAgg,
    salesAgg,
    expensesAgg,
    downloadsAgg,
    errorsAgg,
    dailySeriesRes,
    platformBreakdownRes,
    versionBreakdownRes,
    topStoresRes,
    recentActivityRes,
  ] = await Promise.all([
    pool.query(`
      SELECT
        COUNT(*)::int AS total_stores,
        COUNT(*) FILTER (WHERE status = 'active')::int AS active_stores,
        COUNT(*) FILTER (WHERE status = 'suspended')::int AS suspended_stores,
        COUNT(*) FILTER (WHERE setup_completed = true)::int AS configured_stores
      FROM stores
    `),
    pool.query(`
      SELECT
        COUNT(*) FILTER (WHERE NOT is_preset)::int AS total_users,
        COUNT(*) FILTER (WHERE NOT is_preset AND active = true)::int AS active_users,
        COUNT(*) FILTER (WHERE NOT is_preset AND active = false)::int AS disabled_users,
        COUNT(*) FILTER (WHERE is_preset)::int AS preset_count
      FROM users
    `),
    pool.query(`
      SELECT
        COUNT(*)::int AS total_clients,
        COUNT(*) FILTER (WHERE last_seen_at > now() - interval '5 minutes')::int AS online_now,
        COUNT(*) FILTER (WHERE last_seen_at > now() - interval '24 hours')::int AS active_24h,
        COUNT(*) FILTER (WHERE blocked = true)::int AS blocked_clients,
        COUNT(*) FILTER (WHERE last_seen_at > now() - interval '5 minutes' AND platform = 'android_native')::int AS online_mobile,
        COUNT(*) FILTER (WHERE last_seen_at > now() - interval '5 minutes' AND platform IN ('desktop_web', 'mobile_web'))::int AS online_web
      FROM client_sessions
    `),
    pool.query(`
      SELECT
        COUNT(*)::int AS total_devices,
        COUNT(*) FILTER (WHERE status = 'active')::int AS active_devices,
        COUNT(*) FILTER (WHERE status = 'revoked')::int AS revoked_devices,
        COUNT(*) FILTER (WHERE status = 'active' AND last_seen_at > now() - interval '5 minutes')::int AS online_devices
      FROM devices
    `),
    pool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM products WHERE active = true) AS active_products,
        (SELECT COUNT(*)::int FROM customers WHERE active = true) AS total_customers
    `),
    pool.query(
      `SELECT
         COALESCE(SUM(total) FILTER (WHERE created_at >= date_trunc('day', now())), 0)::numeric AS revenue_today,
         COUNT(*) FILTER (WHERE created_at >= date_trunc('day', now()))::int AS sales_today,
         COALESCE(SUM(total) FILTER (WHERE created_at >= now() - interval '7 days'), 0)::numeric AS revenue_7d,
         COUNT(*) FILTER (WHERE created_at >= now() - interval '7 days')::int AS sales_7d,
         COALESCE(SUM(total) FILTER (WHERE created_at >= now() - ($1::int * interval '1 day')), 0)::numeric AS revenue_period,
         COUNT(*) FILTER (WHERE created_at >= now() - ($1::int * interval '1 day'))::int AS sales_period,
         COALESCE(SUM(total), 0)::numeric AS revenue_all_time,
         COUNT(*)::int AS sales_all_time
       FROM sales
       WHERE status <> 'voided'`,
      [days]
    ),
    pool.query(
      `SELECT
         COALESCE(SUM(amount) FILTER (WHERE created_at >= now() - ($1::int * interval '1 day')), 0)::numeric AS expenses_period,
         COALESCE(SUM(amount), 0)::numeric AS expenses_all_time
       FROM expenses`,
      [days]
    ),
    pool.query(
      `SELECT COUNT(*)::int AS total_downloads FROM downloads WHERE created_at > now() - ($1::int * interval '1 day')`,
      [days]
    ),
    pool.query(
      `SELECT COUNT(*)::int AS total_errors_7d FROM error_reports WHERE created_at > now() - interval '7 days'`
    ),
    pool.query(
      `WITH days_seq AS (
         SELECT generate_series(
           (current_date - ($1::int - 1) * interval '1 day')::date,
           current_date,
           interval '1 day'
         )::date AS day
       ),
       daily_sales AS (
         SELECT DATE(created_at) AS day,
                COALESCE(SUM(total), 0)::numeric AS revenue,
                COUNT(*)::int AS sales_count
         FROM sales
         WHERE status <> 'voided' AND created_at >= (current_date - ($1::int - 1) * interval '1 day')
         GROUP BY DATE(created_at)
       )
       SELECT to_char(d.day, 'YYYY-MM-DD') AS date,
              COALESCE(s.revenue, 0)::numeric AS revenue,
              COALESCE(s.sales_count, 0)::int AS sales_count
       FROM days_seq d
       LEFT JOIN daily_sales s ON s.day = d.day
       ORDER BY d.day ASC`,
      [Math.min(days, 60)]
    ),
    pool.query(`
      SELECT platform,
             COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE last_seen_at > now() - interval '5 minutes')::int AS online_now,
             COUNT(*) FILTER (WHERE last_seen_at > now() - interval '24 hours')::int AS active_24h
      FROM client_sessions
      GROUP BY platform
      ORDER BY total DESC
    `),
    pool.query(`
      SELECT COALESCE(app_version, 'unknown') AS version,
             COUNT(*)::int AS count
      FROM client_sessions
      GROUP BY COALESCE(app_version, 'unknown')
      ORDER BY count DESC
      LIMIT 10
    `),
    pool.query(
      `SELECT
         s.id, s.name, s.currency, s.status, s.plan, s.created_at,
         COALESCE(sal.revenue_period, 0)::numeric AS revenue_period,
         COALESCE(sal.sales_period, 0)::int AS sales_period,
         COALESCE(sal.revenue_all_time, 0)::numeric AS revenue_all_time,
         COALESCE(usr.users_count, 0)::int AS users_count,
         COALESCE(cli.online_clients, 0)::int AS online_clients
       FROM stores s
       LEFT JOIN (
         SELECT store_id,
                SUM(total) FILTER (WHERE created_at >= now() - ($1::int * interval '1 day')) AS revenue_period,
                COUNT(*) FILTER (WHERE created_at >= now() - ($1::int * interval '1 day')) AS sales_period,
                SUM(total) AS revenue_all_time
         FROM sales
         WHERE status <> 'voided'
         GROUP BY store_id
       ) sal ON sal.store_id = s.id
       LEFT JOIN (
         SELECT store_id, COUNT(*) AS users_count
         FROM users WHERE NOT is_preset AND active = true
         GROUP BY store_id
       ) usr ON usr.store_id = s.id
       LEFT JOIN (
         SELECT store_id, COUNT(*) FILTER (WHERE last_seen_at > now() - interval '5 minutes') AS online_clients
         FROM client_sessions
         GROUP BY store_id
       ) cli ON cli.store_id = s.id
       ORDER BY revenue_period DESC, revenue_all_time DESC, s.id ASC
       LIMIT 10`,
      [days]
    ),
    pool.query(`
      SELECT * FROM (
        SELECT 'platform' AS scope, id, actor_email AS actor, action, target_type, target_id,
               NULL::int AS store_id, NULL::text AS store_name, details, created_at
        FROM platform_audit_logs
        UNION ALL
        SELECT 'store' AS scope, a.id, COALESCE(u.name, 'System') AS actor, a.action, 'store' AS target_type,
               COALESCE(a.device_id, a.store_id::text) AS target_id,
               a.store_id, st.name AS store_name, a.details, a.created_at
        FROM audit_logs a
        LEFT JOIN users u ON u.id = a.user_id
        LEFT JOIN stores st ON st.id = a.store_id
      ) combined
      ORDER BY created_at DESC
      LIMIT 15
    `),
  ]);

  const sRow = salesAgg.rows[0] || {};
  const eRow = expensesAgg.rows[0] || {};
  const revenuePeriod = Number(sRow.revenue_period || 0);
  const salesPeriod = Number(sRow.sales_period || 0);

  res.json({
    period_days: days,
    stores: storesAgg.rows[0],
    users: usersAgg.rows[0],
    clients: clientsAgg.rows[0],
    devices: devicesAgg.rows[0],
    catalog: catalogAgg.rows[0],
    financials: {
      revenue_today: Number(sRow.revenue_today || 0),
      sales_today: Number(sRow.sales_today || 0),
      revenue_7d: Number(sRow.revenue_7d || 0),
      sales_7d: Number(sRow.sales_7d || 0),
      revenue_period: revenuePeriod,
      sales_period: salesPeriod,
      revenue_all_time: Number(sRow.revenue_all_time || 0),
      sales_all_time: Number(sRow.sales_all_time || 0),
      expenses_period: Number(eRow.expenses_period || 0),
      expenses_all_time: Number(eRow.expenses_all_time || 0),
      avg_order_value: salesPeriod > 0 ? Math.round((revenuePeriod / salesPeriod) * 100) / 100 : 0,
    },
    downloads_period: downloadsAgg.rows[0]?.total_downloads ?? 0,
    errors_7d: errorsAgg.rows[0]?.total_errors_7d ?? 0,
    daily_series: dailySeriesRes.rows.map((r) => ({
      date: r.date,
      revenue: Number(r.revenue || 0),
      sales_count: Number(r.sales_count || 0),
    })),
    platform_breakdown: platformBreakdownRes.rows,
    version_breakdown: versionBreakdownRes.rows,
    top_stores: topStoresRes.rows.map((r) => ({
      ...r,
      revenue_period: Number(r.revenue_period || 0),
      revenue_all_time: Number(r.revenue_all_time || 0),
    })),
    recent_activity: recentActivityRes.rows,
    as_of: new Date().toISOString(),
  });
});

// ============================================================================
// 3. REGISTERED STORES & COMPLETE STORE DATA ACCESS
// ============================================================================

router.get('/stores', requireSuperAdmin, async (req, res) => {
  const { page, limit, offset } = clampPagination(req.query, 50, 200);
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  const status = ['active', 'suspended'].includes(req.query.status) ? req.query.status : '';
  const plan = typeof req.query.plan === 'string' && req.query.plan.trim() ? req.query.plan.trim() : '';

  const conditions = [];
  const params = [];
  let idx = 1;

  if (search) {
    conditions.push(`(s.name ILIKE $${idx} OR COALESCE(s.email,'') ILIKE $${idx} OR COALESCE(s.phone,'') ILIKE $${idx} OR COALESCE(s.address,'') ILIKE $${idx})`);
    params.push(`%${search}%`);
    idx++;
  }
  if (status) {
    conditions.push(`s.status = $${idx}`);
    params.push(status);
    idx++;
  }
  if (plan) {
    conditions.push(`s.plan = $${idx}`);
    params.push(plan);
    idx++;
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const [countRes, rowsRes] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS total FROM stores s ${whereClause}`, params),
    pool.query(
      `SELECT
         s.id, s.name, s.address, s.phone, s.email, s.currency, s.status, s.suspended_reason,
         s.plan, s.notes, s.setup_completed, s.allow_open_seller_entry, s.loyalty_enabled,
         s.created_at,
         owner.name AS owner_name,
         owner.email AS owner_email,
         COALESCE(usr.users_count, 0)::int AS users_count,
         COALESCE(dev.devices_count, 0)::int AS devices_count,
         COALESCE(cli.online_clients, 0)::int AS online_clients,
         COALESCE(cli.total_clients, 0)::int AS total_clients,
         COALESCE(prod.products_count, 0)::int AS products_count,
         COALESCE(cust.customers_count, 0)::int AS customers_count,
         COALESCE(sal.sales_30d, 0)::int AS sales_30d,
         COALESCE(sal.revenue_30d, 0)::numeric AS revenue_30d,
         COALESCE(sal.revenue_total, 0)::numeric AS revenue_total,
         sal.last_sale_at,
         cli.last_client_seen
       FROM stores s
       LEFT JOIN LATERAL (
         SELECT name, email FROM users
         WHERE store_id = s.id AND role = 'admin' AND NOT is_preset
         ORDER BY id ASC LIMIT 1
       ) owner ON true
       LEFT JOIN (
         SELECT store_id, COUNT(*) AS users_count FROM users WHERE NOT is_preset GROUP BY store_id
       ) usr ON usr.store_id = s.id
       LEFT JOIN (
         SELECT store_id, COUNT(*) FILTER (WHERE status = 'active') AS devices_count FROM devices GROUP BY store_id
       ) dev ON dev.store_id = s.id
       LEFT JOIN (
         SELECT store_id,
                COUNT(*) AS total_clients,
                COUNT(*) FILTER (WHERE last_seen_at > now() - interval '5 minutes') AS online_clients,
                MAX(last_seen_at) AS last_client_seen
         FROM client_sessions GROUP BY store_id
       ) cli ON cli.store_id = s.id
       LEFT JOIN (
         SELECT store_id, COUNT(*) FILTER (WHERE active = true) AS products_count FROM products GROUP BY store_id
       ) prod ON prod.store_id = s.id
       LEFT JOIN (
         SELECT store_id, COUNT(*) FILTER (WHERE active = true) AS customers_count FROM customers GROUP BY store_id
       ) cust ON cust.store_id = s.id
       LEFT JOIN (
         SELECT store_id,
                COUNT(*) FILTER (WHERE created_at >= now() - interval '30 days') AS sales_30d,
                SUM(total) FILTER (WHERE created_at >= now() - interval '30 days') AS revenue_30d,
                SUM(total) AS revenue_total,
                MAX(created_at) AS last_sale_at
         FROM sales WHERE status <> 'voided'
         GROUP BY store_id
       ) sal ON sal.store_id = s.id
       ${whereClause}
       ORDER BY s.created_at DESC, s.id ASC
       LIMIT $${idx} OFFSET $${idx + 1}`,
      [...params, limit, offset]
    ),
  ]);

  res.json({
    stores: rowsRes.rows.map((r) => ({
      ...r,
      revenue_30d: Number(r.revenue_30d || 0),
      revenue_total: Number(r.revenue_total || 0),
    })),
    total: countRes.rows[0]?.total ?? 0,
    page,
    limit,
  });
});

router.post('/stores', requireSuperAdmin, async (req, res) => {
  const { name, currency, address, phone, email, plan, notes, owner } = req.body || {};
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: 'Store name is required' });
  }
  if (owner?.password && String(owner.password).trim().length < 6) {
    return res.status(400).json({ error: 'Owner password must be at least 6 characters' });
  }
  if (owner?.pin && pinProblem(owner.pin)) {
    return res.status(400).json({ error: `Owner PIN: ${pinProblem(owner.pin)}` });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const storeInsert = await client.query(
      `INSERT INTO stores (name, currency, address, phone, email, plan, notes, status, setup_completed)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', $8)
       RETURNING *`,
      [
        String(name).trim().slice(0, 120),
        currency ? String(currency).trim().slice(0, 10) : 'XAF',
        address ? String(address).trim().slice(0, 240) : null,
        phone ? String(phone).trim().slice(0, 40) : null,
        email ? String(email).trim().slice(0, 120) : null,
        plan ? String(plan).trim().slice(0, 30) : 'free',
        notes ? String(notes).trim().slice(0, 1000) : null,
        Boolean(owner?.name && (owner?.email || owner?.password || owner?.pin)),
      ]
    );
    const store = storeInsert.rows[0];

    let createdOwner = null;
    if (owner?.name && String(owner.name).trim()) {
      const ownerEmail = owner.email
        ? String(owner.email).trim().toLowerCase()
        : `admin.store${store.id}@magida.local`;
      const hasPass = Boolean(owner.password && String(owner.password).trim());
      const passPlain = hasPass ? String(owner.password).trim() : crypto.randomBytes(24).toString('hex');
      const passHash = await bcrypt.hash(passPlain, 10);
      const pinHash = owner.pin ? await bcrypt.hash(String(owner.pin).trim(), 10) : null;

      const userRes = await client.query(
        `INSERT INTO users (store_id, name, email, password_hash, pin_hash, pin_set_at, role, max_discount_percent, active, is_passwordless, is_preset)
         VALUES ($1, $2, $3, $4, $5, CASE WHEN $5::text IS NULL THEN NULL ELSE now() END, 'admin', 100, true, $6, false)
         RETURNING id, store_id, name, email, role, active, created_at`,
        [store.id, String(owner.name).trim().slice(0, 120), ownerEmail, passHash, pinHash, !hasPass]
      );
      createdOwner = userRes.rows[0];
      await client.query(
        `INSERT INTO store_memberships (user_id, store_id, role)
         VALUES ($1, $2, 'admin')
         ON CONFLICT (user_id, store_id) DO UPDATE SET role = 'admin'`,
        [createdOwner.id, store.id]
      );
    }

    await client.query('COMMIT');

    recordPlatformAudit(
      req.superAdmin.email,
      'store_created',
      'store',
      store.id,
      { name: store.name, plan: store.plan, owner_email: createdOwner?.email || null },
      req
    );

    res.status(201).json({ store: sanitizeStoreForPlatform(store), owner: createdOwner });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err?.code === '23505') {
      return res.status(409).json({ error: 'An account with this owner email already exists' });
    }
    console.error('[command-center] Create store error:', err);
    res.status(500).json({ error: 'Could not create store' });
  } finally {
    client.release();
  }
});

router.get('/stores/:id', requireSuperAdmin, async (req, res) => {
  const storeId = parsePositiveInt(req.params.id);
  if (!storeId) return res.status(400).json({ error: 'Invalid store ID' });

  const storeRes = await pool.query('SELECT * FROM stores WHERE id = $1', [storeId]);
  const store = sanitizeStoreForPlatform(storeRes.rows[0]);
  if (!store) return res.status(404).json({ error: 'Store not found' });

  const [
    salesMetricsRes,
    profitMetricsRes,
    expensesMetricsRes,
    inventoryRes,
    lowStockRes,
    paymentRes,
    dailyTrendRes,
    countsRes,
  ] = await Promise.all([
    pool.query(
      `SELECT
         COALESCE(SUM(total) FILTER (WHERE created_at >= date_trunc('day', now())), 0)::numeric AS revenue_today,
         COUNT(*) FILTER (WHERE created_at >= date_trunc('day', now()))::int AS sales_today,
         COALESCE(SUM(total) FILTER (WHERE created_at >= now() - interval '7 days'), 0)::numeric AS revenue_7d,
         COUNT(*) FILTER (WHERE created_at >= now() - interval '7 days')::int AS sales_7d,
         COALESCE(SUM(total) FILTER (WHERE created_at >= now() - interval '30 days'), 0)::numeric AS revenue_30d,
         COUNT(*) FILTER (WHERE created_at >= now() - interval '30 days')::int AS sales_30d,
         COALESCE(SUM(total), 0)::numeric AS revenue_all_time,
         COUNT(*)::int AS sales_all_time
       FROM sales WHERE store_id = $1 AND status <> 'voided'`,
      [storeId]
    ),
    pool.query(
      `SELECT
         COALESCE(SUM(si.subtotal - (si.cost_price * si.quantity)) FILTER (WHERE s.created_at >= now() - interval '30 days'), 0)::numeric AS gross_profit_30d,
         COALESCE(SUM(si.subtotal - (si.cost_price * si.quantity)), 0)::numeric AS gross_profit_all_time
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       WHERE s.store_id = $1 AND s.status <> 'voided'`,
      [storeId]
    ),
    pool.query(
      `SELECT
         COALESCE(SUM(amount) FILTER (WHERE created_at >= now() - interval '30 days'), 0)::numeric AS expenses_30d,
         COALESCE(SUM(amount), 0)::numeric AS expenses_all_time
       FROM expenses WHERE store_id = $1`,
      [storeId]
    ),
    pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE active = true)::int AS product_count,
         COALESCE(SUM(stock_quantity * cost) FILTER (WHERE active = true), 0)::numeric AS cost_value,
         COALESCE(SUM(stock_quantity * price) FILTER (WHERE active = true), 0)::numeric AS retail_value
       FROM products WHERE store_id = $1`,
      [storeId]
    ),
    pool.query(
      `SELECT id, name, sku, stock_quantity, low_stock_threshold, unit
       FROM products
       WHERE store_id = $1 AND active = true AND stock_quantity <= low_stock_threshold
       ORDER BY stock_quantity ASC
       LIMIT 10`,
      [storeId]
    ),
    pool.query(
      `SELECT payment_method, COUNT(*)::int AS sales_count, COALESCE(SUM(total), 0)::numeric AS revenue
       FROM sales
       WHERE store_id = $1 AND status <> 'voided' AND created_at >= now() - interval '30 days'
       GROUP BY payment_method
       ORDER BY revenue DESC`,
      [storeId]
    ),
    pool.query(
      `WITH days_seq AS (
         SELECT generate_series(current_date - interval '13 days', current_date, interval '1 day')::date AS day
       ),
       ds AS (
         SELECT DATE(created_at) AS day, SUM(total)::numeric AS revenue, COUNT(*)::int AS count
         FROM sales
         WHERE store_id = $1 AND status <> 'voided' AND created_at >= current_date - interval '13 days'
         GROUP BY DATE(created_at)
       )
       SELECT to_char(d.day, 'YYYY-MM-DD') AS date,
              COALESCE(ds.revenue, 0)::numeric AS revenue,
              COALESCE(ds.count, 0)::int AS sales_count
       FROM days_seq d LEFT JOIN ds ON ds.day = d.day
       ORDER BY d.day ASC`,
      [storeId]
    ),
    pool.query(
      `SELECT
         (SELECT COUNT(*)::int FROM users WHERE store_id = $1 AND NOT is_preset) AS users_count,
         (SELECT COUNT(*)::int FROM devices WHERE store_id = $1) AS devices_count,
         (SELECT COUNT(*)::int FROM client_sessions WHERE store_id = $1) AS clients_count,
         (SELECT COUNT(*)::int FROM client_sessions WHERE store_id = $1 AND last_seen_at > now() - interval '5 minutes') AS online_clients_count,
         (SELECT COUNT(*)::int FROM customers WHERE store_id = $1 AND active = true) AS customers_count,
         (SELECT COUNT(*)::int FROM suppliers WHERE store_id = $1 AND active = true) AS suppliers_count,
         (SELECT COUNT(*)::int FROM purchase_orders WHERE store_id = $1) AS purchase_orders_count,
         (SELECT COUNT(*)::int FROM expenses WHERE store_id = $1) AS expenses_count`,
      [storeId]
    ),
  ]);

  const sm = salesMetricsRes.rows[0] || {};
  const pm = profitMetricsRes.rows[0] || {};
  const em = expensesMetricsRes.rows[0] || {};
  const inv = inventoryRes.rows[0] || {};

  res.json({
    store,
    metrics: {
      revenue_today: Number(sm.revenue_today || 0),
      sales_today: Number(sm.sales_today || 0),
      revenue_7d: Number(sm.revenue_7d || 0),
      sales_7d: Number(sm.sales_7d || 0),
      revenue_30d: Number(sm.revenue_30d || 0),
      sales_30d: Number(sm.sales_30d || 0),
      revenue_all_time: Number(sm.revenue_all_time || 0),
      sales_all_time: Number(sm.sales_all_time || 0),
      gross_profit_30d: Number(pm.gross_profit_30d || 0),
      net_profit_30d: Number(pm.gross_profit_30d || 0) - Number(em.expenses_30d || 0),
      expenses_30d: Number(em.expenses_30d || 0),
      expenses_all_time: Number(em.expenses_all_time || 0),
      inventory_cost_value: Number(inv.cost_value || 0),
      inventory_retail_value: Number(inv.retail_value || 0),
      product_count: Number(inv.product_count || 0),
    },
    counts: countsRes.rows[0],
    low_stock: lowStockRes.rows,
    payment_methods_30d: paymentRes.rows.map((r) => ({ ...r, revenue: Number(r.revenue || 0) })),
    daily_trend_14d: dailyTrendRes.rows.map((r) => ({
      date: r.date,
      revenue: Number(r.revenue || 0),
      sales_count: Number(r.sales_count || 0),
    })),
  });
});

router.get('/stores/:id/data', requireSuperAdmin, async (req, res) => {
  const storeId = parsePositiveInt(req.params.id);
  if (!storeId) return res.status(400).json({ error: 'Invalid store ID' });

  const section = String(req.query.section || 'sales').trim();
  const ALLOWED_SECTIONS = [
    'sales',
    'products',
    'customers',
    'users',
    'devices',
    'expenses',
    'suppliers',
    'purchase_orders',
    'audit_logs',
  ];
  if (!ALLOWED_SECTIONS.includes(section)) {
    return res.status(400).json({ error: 'Invalid data section requested' });
  }

  const { page, limit, offset } = clampPagination(req.query, 50, 200);
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

  if (section === 'sales') {
    const cond = search
      ? `AND (COALESCE(s.receipt_number,'') ILIKE $2 OR COALESCE(s.customer_name,'') ILIKE $2 OR COALESCE(s.customer_phone,'') ILIKE $2 OR COALESCE(u.name,'') ILIKE $2)`
      : '';
    const params = search ? [storeId, `%${search}%`] : [storeId];
    const limitIdx = params.length + 1;

    const [cnt, rows] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS total FROM sales s LEFT JOIN users u ON u.id = s.seller_id WHERE s.store_id = $1 ${cond}`,
        params
      ),
      pool.query(
        `SELECT s.id, s.local_id, s.receipt_number, s.subtotal, s.discount, s.total,
                s.payment_method, s.payment_reference, s.payment_verified, s.amount_paid,
                s.status, s.customer_name, s.customer_phone, s.device_id, s.created_at,
                u.name AS seller_name, u.email AS seller_email,
                COALESCE((
                  SELECT json_agg(json_build_object(
                    'id', si.id,
                    'product_id', si.product_id,
                    'product_name', si.product_name,
                    'quantity', si.quantity,
                    'unit_price', si.unit_price,
                    'subtotal', si.subtotal,
                    'cost_price', si.cost_price,
                    'below_min_price', si.below_min_price
                  ) ORDER BY si.id)
                  FROM sale_items si WHERE si.sale_id = s.id
                ), '[]'::json) AS items
         FROM sales s
         LEFT JOIN users u ON u.id = s.seller_id
         WHERE s.store_id = $1 ${cond}
         ORDER BY s.created_at DESC
         LIMIT $${limitIdx} OFFSET $${limitIdx + 1}`,
        [...params, limit, offset]
      ),
    ]);
    return res.json({ section, items: rows.rows, total: cnt.rows[0]?.total ?? 0, page, limit });
  }

  if (section === 'products') {
    const cond = search
      ? `AND (p.name ILIKE $2 OR COALESCE(p.barcode,'') ILIKE $2 OR COALESCE(p.sku,'') ILIKE $2 OR COALESCE(c.name,'') ILIKE $2)`
      : '';
    const params = search ? [storeId, `%${search}%`] : [storeId];
    const limitIdx = params.length + 1;

    const [cnt, rows] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS total FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.store_id = $1 ${cond}`,
        params
      ),
      pool.query(
        `SELECT p.id, p.name, p.barcode, p.sku, c.name AS category_name,
                p.price, p.min_price, p.cost, p.stock_quantity, p.unit,
                p.low_stock_threshold, p.active, p.updated_at, p.created_at
         FROM products p
         LEFT JOIN categories c ON c.id = p.category_id
         WHERE p.store_id = $1 ${cond}
         ORDER BY p.active DESC, p.name ASC
         LIMIT $${limitIdx} OFFSET $${limitIdx + 1}`,
        [...params, limit, offset]
      ),
    ]);
    return res.json({ section, items: rows.rows, total: cnt.rows[0]?.total ?? 0, page, limit });
  }

  if (section === 'customers') {
    const cond = search
      ? `AND (COALESCE(name,'') ILIKE $2 OR COALESCE(phone,'') ILIKE $2 OR COALESCE(email,'') ILIKE $2)`
      : '';
    const params = search ? [storeId, `%${search}%`] : [storeId];
    const limitIdx = params.length + 1;

    const [cnt, rows] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total FROM customers WHERE store_id = $1 ${cond}`, params),
      pool.query(
        `SELECT id, name, phone, email, notes, loyalty_points, total_spent, visit_count,
                first_purchase_at, last_purchase_at, active, created_at
         FROM customers
         WHERE store_id = $1 ${cond}
         ORDER BY total_spent DESC, last_purchase_at DESC NULLS LAST
         LIMIT $${limitIdx} OFFSET $${limitIdx + 1}`,
        [...params, limit, offset]
      ),
    ]);
    return res.json({ section, items: rows.rows, total: cnt.rows[0]?.total ?? 0, page, limit });
  }

  if (section === 'users') {
    const cond = search ? `AND (u.name ILIKE $2 OR u.email ILIKE $2 OR u.role ILIKE $2)` : '';
    const params = search ? [storeId, `%${search}%`] : [storeId];
    const limitIdx = params.length + 1;

    const [cnt, rows] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total FROM users u WHERE u.store_id = $1 ${cond}`, params),
      pool.query(
        `SELECT u.id, u.store_id, u.name, u.email, u.role, u.active, u.max_discount_percent,
                u.last_login_at, u.pin_set_at, u.pin_locked_until, u.is_passwordless, u.is_preset,
                u.created_at,
                (u.pin_hash IS NOT NULL) AS has_pin,
                (u.password_hash IS NOT NULL AND NOT u.is_passwordless) AS has_password,
                COALESCE(perf.sales_count_30d, 0)::int AS sales_count_30d,
                COALESCE(perf.revenue_30d, 0)::numeric AS revenue_30d
         FROM users u
         LEFT JOIN (
           SELECT seller_id, COUNT(*) AS sales_count_30d, SUM(total) AS revenue_30d
           FROM sales WHERE store_id = $1 AND status <> 'voided' AND created_at >= now() - interval '30 days'
           GROUP BY seller_id
         ) perf ON perf.seller_id = u.id
         WHERE u.store_id = $1 ${cond}
         ORDER BY u.is_preset ASC, u.role = 'admin' DESC, u.active DESC, u.created_at DESC
         LIMIT $${limitIdx} OFFSET $${limitIdx + 1}`,
        [...params, limit, offset]
      ),
    ]);
    return res.json({ section, items: rows.rows, total: cnt.rows[0]?.total ?? 0, page, limit });
  }

  if (section === 'devices') {
    const [devicesRes, clientsRes] = await Promise.all([
      pool.query(
        `SELECT id, device_id, store_id, device_name, device_type, status, ip_address,
                app_version, install_id, paired_at, last_seen_at
         FROM devices
         WHERE store_id = $1
         ORDER BY last_seen_at DESC NULLS LAST`,
        [storeId]
      ),
      pool.query(
        `SELECT id, install_id, device_id, session_id, store_id, user_id, user_name, user_role,
                platform, app_version, commit_hash, current_screen, language, timezone,
                screen_resolution, ip_address, online, pending_sync_count, error_count_24h,
                health_score, blocked, blocked_reason, first_seen_at, last_seen_at,
                CASE
                  WHEN blocked = true THEN 'blocked'
                  WHEN last_seen_at > now() - interval '5 minutes' THEN 'online'
                  WHEN last_seen_at > now() - interval '24 hours' THEN 'recent'
                  WHEN last_seen_at > now() - interval '7 days' THEN 'stale'
                  ELSE 'offline'
                END AS live_status
         FROM client_sessions
         WHERE store_id = $1
         ORDER BY last_seen_at DESC`,
        [storeId]
      ),
    ]);
    return res.json({
      section,
      items: clientsRes.rows,
      devices: devicesRes.rows,
      clients: clientsRes.rows,
      total: clientsRes.rows.length + devicesRes.rows.length,
      page: 1,
      limit: 200,
    });
  }

  if (section === 'expenses') {
    const cond = search ? `AND (e.category ILIKE $2 OR COALESCE(e.description,'') ILIKE $2)` : '';
    const params = search ? [storeId, `%${search}%`] : [storeId];
    const limitIdx = params.length + 1;

    const [cnt, rows] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total FROM expenses e WHERE e.store_id = $1 ${cond}`, params),
      pool.query(
        `SELECT e.id, e.category, e.amount, e.description, e.created_at, u.name AS seller_name
         FROM expenses e
         LEFT JOIN users u ON u.id = e.seller_id
         WHERE e.store_id = $1 ${cond}
         ORDER BY e.created_at DESC
         LIMIT $${limitIdx} OFFSET $${limitIdx + 1}`,
        [...params, limit, offset]
      ),
    ]);
    return res.json({ section, items: rows.rows, total: cnt.rows[0]?.total ?? 0, page, limit });
  }

  if (section === 'suppliers') {
    const cond = search ? `AND (s.name ILIKE $2 OR COALESCE(s.phone,'') ILIKE $2 OR COALESCE(s.email,'') ILIKE $2)` : '';
    const params = search ? [storeId, `%${search}%`] : [storeId];
    const limitIdx = params.length + 1;

    const [cnt, rows] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total FROM suppliers s WHERE s.store_id = $1 ${cond}`, params),
      pool.query(
        `SELECT s.id, s.name, s.phone, s.email, s.address, s.notes, s.lead_time_days, s.active, s.created_at,
                (SELECT COUNT(*)::int FROM products p WHERE p.supplier_id = s.id AND p.active = true) AS products_count,
                (SELECT COUNT(*)::int FROM purchase_orders po WHERE po.supplier_id = s.id) AS po_count
         FROM suppliers s
         WHERE s.store_id = $1 ${cond}
         ORDER BY s.name ASC
         LIMIT $${limitIdx} OFFSET $${limitIdx + 1}`,
        [...params, limit, offset]
      ),
    ]);
    return res.json({ section, items: rows.rows, total: cnt.rows[0]?.total ?? 0, page, limit });
  }

  if (section === 'purchase_orders') {
    const cond = search ? `AND (COALESCE(po.reference,'') ILIKE $2 OR COALESCE(sup.name,'') ILIKE $2 OR po.status ILIKE $2)` : '';
    const params = search ? [storeId, `%${search}%`] : [storeId];
    const limitIdx = params.length + 1;

    const [cnt, rows] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS total FROM purchase_orders po LEFT JOIN suppliers sup ON sup.id = po.supplier_id WHERE po.store_id = $1 ${cond}`,
        params
      ),
      pool.query(
        `SELECT po.id, po.reference, po.status, po.note, po.expected_total,
                po.created_at, po.sent_at, po.received_at,
                sup.name AS supplier_name,
                u.name AS created_by_name,
                (SELECT COUNT(*)::int FROM purchase_order_items poi WHERE poi.purchase_order_id = po.id) AS item_count
         FROM purchase_orders po
         LEFT JOIN suppliers sup ON sup.id = po.supplier_id
         LEFT JOIN users u ON u.id = po.created_by
         WHERE po.store_id = $1 ${cond}
         ORDER BY po.created_at DESC
         LIMIT $${limitIdx} OFFSET $${limitIdx + 1}`,
        [...params, limit, offset]
      ),
    ]);
    return res.json({ section, items: rows.rows, total: cnt.rows[0]?.total ?? 0, page, limit });
  }

  // section === 'audit_logs'
  const cond = search ? `AND (a.action ILIKE $2 OR COALESCE(u.name,'') ILIKE $2 OR COALESCE(a.device_id,'') ILIKE $2)` : '';
  const params = search ? [storeId, `%${search}%`] : [storeId];
  const limitIdx = params.length + 1;

  const [cnt, rows] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS total FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id WHERE a.store_id = $1 ${cond}`, params),
    pool.query(
      `SELECT a.id, a.action, a.device_id, a.details, a.created_at, u.name AS user_name, u.email AS user_email
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.user_id
       WHERE a.store_id = $1 ${cond}
       ORDER BY a.created_at DESC
       LIMIT $${limitIdx} OFFSET $${limitIdx + 1}`,
      [...params, limit, offset]
    ),
  ]);
  return res.json({ section, items: rows.rows, total: cnt.rows[0]?.total ?? 0, page, limit });
});

router.get('/stores/:id/export', requireSuperAdmin, async (req, res) => {
  const storeId = parsePositiveInt(req.params.id);
  if (!storeId) return res.status(400).json({ error: 'Invalid store ID' });

  const storeRes = await pool.query('SELECT * FROM stores WHERE id = $1', [storeId]);
  if (!storeRes.rows[0]) return res.status(404).json({ error: 'Store not found' });

  const [users, devices, categories, products, customers, sales, saleItems, expenses, suppliers, purchaseOrders] =
    await Promise.all([
      pool.query(
        `SELECT id, store_id, name, email, role, active, max_discount_percent,
                last_login_at, is_passwordless, is_preset, created_at
         FROM users WHERE store_id = $1 ORDER BY id ASC`,
        [storeId]
      ),
      pool.query(
        `SELECT id, device_id, store_id, device_name, device_type, status, ip_address, app_version, paired_at, last_seen_at
         FROM devices WHERE store_id = $1 ORDER BY id ASC`,
        [storeId]
      ),
      pool.query('SELECT * FROM categories WHERE store_id = $1 ORDER BY id ASC', [storeId]),
      pool.query('SELECT * FROM products WHERE store_id = $1 ORDER BY id ASC', [storeId]),
      pool.query('SELECT * FROM customers WHERE store_id = $1 ORDER BY id ASC', [storeId]),
      pool.query('SELECT * FROM sales WHERE store_id = $1 ORDER BY created_at DESC LIMIT 5000', [storeId]),
      pool.query(
        `SELECT si.* FROM sale_items si JOIN sales s ON s.id = si.sale_id
         WHERE s.store_id = $1 ORDER BY si.id DESC LIMIT 20000`,
        [storeId]
      ),
      pool.query('SELECT * FROM expenses WHERE store_id = $1 ORDER BY created_at DESC LIMIT 5000', [storeId]),
      pool.query('SELECT * FROM suppliers WHERE store_id = $1 ORDER BY id ASC', [storeId]),
      pool.query('SELECT * FROM purchase_orders WHERE store_id = $1 ORDER BY created_at DESC LIMIT 2000', [storeId]),
    ]);

  recordPlatformAudit(req.superAdmin.email, 'store_data_exported', 'store', storeId, { name: storeRes.rows[0].name }, req);

  res.setHeader('Content-Disposition', `attachment; filename="magida-store-${storeId}-export.json"`);
  res.json({
    exported_at: new Date().toISOString(),
    exported_by: req.superAdmin.email,
    store: sanitizeStoreForPlatform(storeRes.rows[0]),
    users: users.rows,
    devices: devices.rows,
    categories: categories.rows,
    products: products.rows,
    customers: customers.rows,
    sales: sales.rows,
    sale_items: saleItems.rows,
    expenses: expenses.rows,
    suppliers: suppliers.rows,
    purchase_orders: purchaseOrders.rows,
  });
});

router.patch('/stores/:id', requireSuperAdmin, async (req, res) => {
  const storeId = parsePositiveInt(req.params.id);
  if (!storeId) return res.status(400).json({ error: 'Invalid store ID' });

  const {
    status,
    suspended_reason,
    plan,
    notes,
    name,
    currency,
    allow_open_seller_entry,
    loyalty_enabled,
  } = req.body || {};

  if (status !== undefined && !['active', 'suspended'].includes(status)) {
    return res.status(400).json({ error: 'status must be active or suspended' });
  }

  const { rows } = await pool.query(
    `UPDATE stores SET
       status = COALESCE($1, status),
       suspended_reason = CASE
         WHEN $1 = 'active' THEN NULL
         WHEN $2::boolean THEN $3
         ELSE suspended_reason
       END,
       plan = COALESCE($4, plan),
       notes = CASE WHEN $5::boolean THEN $6 ELSE notes END,
       name = COALESCE($7, name),
       currency = COALESCE($8, currency),
       allow_open_seller_entry = COALESCE($9, allow_open_seller_entry),
       loyalty_enabled = COALESCE($10, loyalty_enabled)
     WHERE id = $11
     RETURNING *`,
    [
      status ?? null,
      suspended_reason !== undefined,
      suspended_reason ? String(suspended_reason).trim().slice(0, 300) : null,
      plan ? String(plan).trim().slice(0, 30) : null,
      notes !== undefined,
      notes !== null && notes !== undefined ? String(notes).trim().slice(0, 1000) : null,
      name ? String(name).trim().slice(0, 120) : null,
      currency ? String(currency).trim().slice(0, 10) : null,
      typeof allow_open_seller_entry === 'boolean' ? allow_open_seller_entry : null,
      typeof loyalty_enabled === 'boolean' ? loyalty_enabled : null,
      storeId,
    ]
  );

  if (!rows[0]) return res.status(404).json({ error: 'Store not found' });

  recordPlatformAudit(
    req.superAdmin.email,
    status === 'suspended' ? 'store_suspended' : status === 'active' ? 'store_activated' : 'store_updated',
    'store',
    storeId,
    { status, plan, suspended_reason },
    req
  );

  res.json({ store: sanitizeStoreForPlatform(rows[0]) });
});

// ============================================================================
// 4. GLOBAL USERS MANAGEMENT (EVERYONE ACROSS ALL STORES)
// ============================================================================

router.get('/users', requireSuperAdmin, async (req, res) => {
  const { page, limit, offset } = clampPagination(req.query, 50, 200);
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  const role = ALL_ROLES.includes(req.query.role) ? req.query.role : '';
  const storeId = parsePositiveInt(req.query.store_id);
  const activeParam = req.query.active;
  const includePresets = String(req.query.include_presets || '').toLowerCase() === 'true';

  const conditions = [];
  const params = [];
  let idx = 1;

  if (!includePresets) {
    conditions.push('NOT u.is_preset');
  }
  if (search) {
    conditions.push(`(u.name ILIKE $${idx} OR u.email ILIKE $${idx} OR COALESCE(s.name,'') ILIKE $${idx})`);
    params.push(`%${search}%`);
    idx++;
  }
  if (role) {
    conditions.push(`u.role = $${idx}`);
    params.push(role);
    idx++;
  }
  if (storeId) {
    conditions.push(`u.store_id = $${idx}`);
    params.push(storeId);
    idx++;
  }
  if (activeParam === 'true' || activeParam === 'false') {
    conditions.push(`u.active = $${idx}`);
    params.push(activeParam === 'true');
    idx++;
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const [countRes, rowsRes] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS total FROM users u LEFT JOIN stores s ON s.id = u.store_id ${whereClause}`, params),
    pool.query(
      `SELECT
         u.id, u.store_id, s.name AS store_name, s.currency AS store_currency, s.status AS store_status,
         u.name, u.email, u.role, u.active, u.max_discount_percent, u.last_login_at,
         u.pin_set_at, u.pin_locked_until, u.is_passwordless, u.is_preset, u.created_at,
         (u.pin_hash IS NOT NULL) AS has_pin,
         (u.password_hash IS NOT NULL AND NOT u.is_passwordless) AS has_password,
         COALESCE(perf.sales_count_30d, 0)::int AS sales_count_30d,
         COALESCE(perf.revenue_30d, 0)::numeric AS revenue_30d,
         cli.online_platform,
         cli.last_client_seen
       FROM users u
       LEFT JOIN stores s ON s.id = u.store_id
       LEFT JOIN (
         SELECT seller_id, COUNT(*) AS sales_count_30d, SUM(total) AS revenue_30d
         FROM sales
         WHERE status <> 'voided' AND created_at >= now() - interval '30 days'
         GROUP BY seller_id
       ) perf ON perf.seller_id = u.id
       LEFT JOIN LATERAL (
         SELECT platform AS online_platform, last_seen_at AS last_client_seen
         FROM client_sessions
         WHERE user_id = u.id AND last_seen_at > now() - interval '5 minutes'
         ORDER BY last_seen_at DESC
         LIMIT 1
       ) cli ON true
       ${whereClause}
       ORDER BY u.active DESC, cli.last_client_seen DESC NULLS LAST, u.last_login_at DESC NULLS LAST, u.id DESC
       LIMIT $${idx} OFFSET $${idx + 1}`,
      [...params, limit, offset]
    ),
  ]);

  res.json({
    users: rowsRes.rows.map((r) => ({
      ...r,
      max_discount_percent: Number(r.max_discount_percent ?? 0),
      revenue_30d: Number(r.revenue_30d || 0),
      is_online: Boolean(r.online_platform),
    })),
    total: countRes.rows[0]?.total ?? 0,
    page,
    limit,
  });
});

router.patch('/users/:id', requireSuperAdmin, async (req, res) => {
  const userId = parsePositiveInt(req.params.id);
  if (!userId) return res.status(400).json({ error: 'Invalid user ID' });

  const { active, role, max_discount_percent, name, unlock_pin } = req.body || {};
  if (role !== undefined && !ALL_ROLES.includes(role)) {
    return res.status(400).json({ error: 'Role must be admin, manager, or seller' });
  }
  const discount =
    max_discount_percent === undefined
      ? null
      : Math.min(100, Math.max(0, Number(max_discount_percent) || 0));

  const shouldRotate = active === false || role !== undefined;

  const { rows } = await pool.query(
    `UPDATE users SET
       active = COALESCE($1, active),
       role = COALESCE($2, role),
       max_discount_percent = COALESCE($3, max_discount_percent),
       name = COALESCE($4, name),
       failed_pin_attempts = CASE WHEN $5::boolean THEN 0 ELSE failed_pin_attempts END,
       pin_locked_until = CASE WHEN $5::boolean THEN NULL ELSE pin_locked_until END,
       token_version = CASE WHEN $6::boolean THEN COALESCE(token_version, 1) + 1 ELSE token_version END
     WHERE id = $7
     RETURNING id, store_id, name, email, role, active, max_discount_percent, pin_locked_until`,
    [
      typeof active === 'boolean' ? active : null,
      role ?? null,
      discount,
      name ? String(name).trim().slice(0, 120) : null,
      Boolean(unlock_pin),
      shouldRotate,
      userId,
    ]
  );

  if (!rows[0]) return res.status(404).json({ error: 'User not found' });

  // Keep store_memberships synchronized when super-admin deactivates or changes role
  const updatedUser = rows[0];
  try {
    if (!updatedUser.active || updatedUser.role === 'seller') {
      await pool.query('DELETE FROM store_memberships WHERE user_id = $1', [updatedUser.id]);
    } else if (updatedUser.store_id && (updatedUser.role === 'admin' || updatedUser.role === 'manager')) {
      await pool.query(
        `INSERT INTO store_memberships (user_id, store_id, role)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id, store_id) DO UPDATE SET role = EXCLUDED.role`,
        [updatedUser.id, updatedUser.store_id, updatedUser.role]
      );
    }
  } catch (memErr) {
    if (memErr?.code !== '42P01') throw memErr;
  }

  recordPlatformAudit(
    req.superAdmin.email,
    'user_updated',
    'user',
    userId,
    { active, role, max_discount_percent, unlock_pin: Boolean(unlock_pin) },
    req
  );

  res.json({ user: rows[0] });
});

router.post('/users/:id/force-logout', requireSuperAdmin, async (req, res) => {
  const userId = parsePositiveInt(req.params.id);
  if (!userId) return res.status(400).json({ error: 'Invalid user ID' });

  const { rows } = await pool.query(
    `UPDATE users SET token_version = COALESCE(token_version, 1) + 1
     WHERE id = $1
     RETURNING id, store_id, name, email, token_version`,
    [userId]
  );
  if (!rows[0]) return res.status(404).json({ error: 'User not found' });

  recordPlatformAudit(
    req.superAdmin.email,
    'user_force_logout',
    'user',
    userId,
    { email: rows[0].email, store_id: rows[0].store_id },
    req
  );

  res.json({ ok: true, user: rows[0] });
});

router.post('/users/:id/reset-credentials', requireSuperAdmin, async (req, res) => {
  const userId = parsePositiveInt(req.params.id);
  if (!userId) return res.status(400).json({ error: 'Invalid user ID' });

  const { password, pin } = req.body || {};
  const updatingPassword = password !== undefined && password !== null && String(password).trim() !== '';
  const updatingPin = pin !== undefined;

  if (!updatingPassword && !updatingPin) {
    return res.status(400).json({ error: 'Provide a new password and/or PIN' });
  }

  let passwordHash = null;
  if (updatingPassword) {
    const passStr = String(password).trim();
    if (passStr.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }
    passwordHash = await bcrypt.hash(passStr, 10);
  }

  let pinHash = null;
  if (updatingPin && pin !== null && String(pin).trim() !== '') {
    const pinStr = String(pin).trim();
    const pinIssue = pinProblem(pinStr);
    if (pinIssue) {
      return res.status(400).json({ error: pinIssue });
    }
    pinHash = await bcrypt.hash(pinStr, 10);
  }

  const { rows } = await pool.query(
    `UPDATE users SET
       password_hash = CASE WHEN $1::boolean THEN $2 ELSE password_hash END,
       is_passwordless = CASE WHEN $1::boolean THEN false ELSE is_passwordless END,
       pin_hash = CASE WHEN $3::boolean THEN $4 ELSE pin_hash END,
       pin_set_at = CASE WHEN $3::boolean THEN (CASE WHEN $4::text IS NULL THEN NULL ELSE now() END) ELSE pin_set_at END,
       failed_pin_attempts = CASE WHEN $3::boolean THEN 0 ELSE failed_pin_attempts END,
       pin_locked_until = CASE WHEN $3::boolean THEN NULL ELSE pin_locked_until END,
       token_version = COALESCE(token_version, 1) + 1
     WHERE id = $5
     RETURNING id, store_id, name, email, (pin_hash IS NOT NULL) AS has_pin, (NOT is_passwordless) AS has_password`,
    [updatingPassword, passwordHash, updatingPin, pinHash, userId]
  );

  if (!rows[0]) return res.status(404).json({ error: 'User not found' });

  recordPlatformAudit(
    req.superAdmin.email,
    'user_credentials_reset',
    'user',
    userId,
    { password_changed: updatingPassword, pin_changed: updatingPin },
    req
  );

  res.json({ ok: true, user: rows[0] });
});

// ============================================================================
// 5. LIVE WEB & MOBILE SESSIONS & FLEET DEVICES CONTROL
// ============================================================================

router.get('/clients', requireSuperAdmin, async (req, res) => {
  const platform = ['desktop_web', 'mobile_web', 'android_native'].includes(req.query.platform)
    ? req.query.platform
    : '';
  const status = ['online', 'recent', 'stale', 'offline', 'blocked'].includes(req.query.status)
    ? req.query.status
    : '';
  const storeId = parsePositiveInt(req.query.store_id);
  const blockedParam = req.query.blocked;
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

  const conditions = [];
  const params = [];
  let idx = 1;

  if (platform) {
    conditions.push(`c.platform = $${idx}`);
    params.push(platform);
    idx++;
  }
  if (storeId) {
    conditions.push(`c.store_id = $${idx}`);
    params.push(storeId);
    idx++;
  }
  if (blockedParam === 'true' || blockedParam === 'false') {
    conditions.push(`c.blocked = $${idx}`);
    params.push(blockedParam === 'true');
    idx++;
  }
  if (search) {
    conditions.push(
      `(c.install_id ILIKE $${idx} OR COALESCE(c.user_name,'') ILIKE $${idx} OR COALESCE(s.name,'') ILIKE $${idx} OR COALESCE(c.ip_address,'') ILIKE $${idx} OR COALESCE(c.current_screen,'') ILIKE $${idx})`
    );
    params.push(`%${search}%`);
    idx++;
  }
  if (status === 'blocked') {
    conditions.push('c.blocked = true');
  } else if (status === 'online') {
    conditions.push("c.blocked = false AND c.last_seen_at > now() - interval '5 minutes'");
  } else if (status === 'recent') {
    conditions.push(
      "c.blocked = false AND c.last_seen_at <= now() - interval '5 minutes' AND c.last_seen_at > now() - interval '24 hours'"
    );
  } else if (status === 'stale') {
    conditions.push(
      "c.blocked = false AND c.last_seen_at <= now() - interval '24 hours' AND c.last_seen_at > now() - interval '7 days'"
    );
  } else if (status === 'offline') {
    conditions.push("c.blocked = false AND c.last_seen_at <= now() - interval '7 days'");
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const devConditions = [];
  const devParams = [];
  let dIdx = 1;
  if (storeId) {
    devConditions.push(`d.store_id = $${dIdx}`);
    devParams.push(storeId);
    dIdx++;
  }
  if (search) {
    devConditions.push(
      `(d.device_id ILIKE $${dIdx} OR d.device_name ILIKE $${dIdx} OR COALESCE(s.name,'') ILIKE $${dIdx} OR COALESCE(d.ip_address,'') ILIKE $${dIdx})`
    );
    devParams.push(`%${search}%`);
    dIdx++;
  }
  const devWhere = devConditions.length > 0 ? `WHERE ${devConditions.join(' AND ')}` : '';

  const [clientsRes, devicesRes] = await Promise.all([
    pool.query(
      `SELECT
         c.id, c.install_id, c.device_id, c.session_id, c.store_id,
         s.name AS store_name, s.status AS store_status,
         c.user_id, c.user_name, c.user_role, c.platform, c.app_version, c.commit_hash,
         c.current_screen, c.language, c.timezone, c.screen_resolution, c.user_agent,
         c.ip_address, c.online, c.pending_sync_count, c.error_count_24h, c.health_score,
         c.blocked, c.blocked_reason, c.first_seen_at, c.last_seen_at,
         CASE
           WHEN c.blocked = true THEN 'blocked'
           WHEN c.last_seen_at > now() - interval '5 minutes' THEN 'online'
           WHEN c.last_seen_at > now() - interval '24 hours' THEN 'recent'
           WHEN c.last_seen_at > now() - interval '7 days' THEN 'stale'
           ELSE 'offline'
         END AS live_status
       FROM client_sessions c
       LEFT JOIN stores s ON s.id = c.store_id
       ${whereClause}
       ORDER BY c.last_seen_at DESC
       LIMIT 500`,
      params
    ),
    pool.query(
      `SELECT
         d.id, d.device_id, d.store_id, s.name AS store_name,
         d.device_name, d.device_type, d.status, d.ip_address,
         d.app_version, d.install_id, d.paired_at, d.last_seen_at,
         CASE
           WHEN d.status = 'revoked' THEN 'revoked'
           WHEN d.last_seen_at > now() - interval '5 minutes' THEN 'online'
           WHEN d.last_seen_at > now() - interval '24 hours' THEN 'recent'
           WHEN d.last_seen_at > now() - interval '7 days' THEN 'stale'
           ELSE 'offline'
         END AS live_status
       FROM devices d
       LEFT JOIN stores s ON s.id = d.store_id
       ${devWhere}
       ORDER BY d.last_seen_at DESC NULLS LAST
       LIMIT 500`,
      devParams
    ),
  ]);

  res.json({
    clients: clientsRes.rows,
    devices: devicesRes.rows,
    as_of: new Date().toISOString(),
  });
});

router.patch('/clients/:installId', requireSuperAdmin, async (req, res) => {
  const installId = String(req.params.installId || '').trim().slice(0, 128);
  if (!installId) return res.status(400).json({ error: 'installId is required' });

  const { blocked, blocked_reason } = req.body || {};
  if (typeof blocked !== 'boolean') {
    return res.status(400).json({ error: 'blocked boolean is required' });
  }

  const { rows } = await pool.query(
    `UPDATE client_sessions SET
       blocked = $1,
       blocked_reason = CASE WHEN $1 = true THEN $2 ELSE NULL END
     WHERE install_id = $3
     RETURNING *`,
    [blocked, blocked_reason ? String(blocked_reason).trim().slice(0, 300) : null, installId]
  );

  if (!rows[0]) return res.status(404).json({ error: 'Client session not found' });

  recordPlatformAudit(
    req.superAdmin.email,
    'client_block_updated',
    'client',
    installId,
    { blocked, blocked_reason: rows[0].blocked_reason, store_id: rows[0].store_id },
    req
  );

  res.json({ client: rows[0] });
});

router.delete('/clients/:installId', requireSuperAdmin, async (req, res) => {
  const installId = String(req.params.installId || '').trim().slice(0, 128);
  if (!installId) return res.status(400).json({ error: 'installId is required' });

  const { rows } = await pool.query('DELETE FROM client_sessions WHERE install_id = $1 RETURNING install_id', [
    installId,
  ]);
  if (!rows[0]) return res.status(404).json({ error: 'Client session not found' });

  recordPlatformAudit(req.superAdmin.email, 'client_session_deleted', 'client', installId, null, req);
  res.json({ ok: true });
});

router.patch('/devices/:id', requireSuperAdmin, async (req, res) => {
  const deviceDbId = parsePositiveInt(req.params.id);
  if (!deviceDbId) return res.status(400).json({ error: 'Invalid device ID' });

  const { status, device_name } = req.body || {};
  if (status !== undefined && !['active', 'revoked'].includes(status)) {
    return res.status(400).json({ error: 'status must be active or revoked' });
  }

  const { rows } = await pool.query(
    `UPDATE devices SET
       status = COALESCE($1, status),
       device_name = COALESCE($2, device_name)
     WHERE id = $3
     RETURNING id, device_id, store_id, device_name, device_type, status, ip_address, app_version, paired_at, last_seen_at`,
    [status ?? null, device_name ? String(device_name).trim().slice(0, 80) : null, deviceDbId]
  );

  if (!rows[0]) return res.status(404).json({ error: 'Device not found' });

  recordPlatformAudit(
    req.superAdmin.email,
    'device_updated',
    'device',
    rows[0].device_id,
    { status: rows[0].status, device_name: rows[0].device_name, store_id: rows[0].store_id },
    req
  );

  res.json({ device: rows[0] });
});

// ============================================================================
// 6. REMOTE CONTROL & FEATURE FLAGS
// ============================================================================

router.get('/config', requireSuperAdmin, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT key, value, updated_at, updated_by FROM platform_config WHERE key IN ('remote_config', 'app_control')`
  );
  const map = new Map(rows.map((r) => [r.key, r]));
  const remoteRow = map.get('remote_config');
  const appRow = map.get('app_control');

  res.json({
    remote_config: remoteRow?.value || {},
    app_control: appRow?.value || {},
    updated_at: remoteRow?.updated_at || appRow?.updated_at || null,
    updated_by: remoteRow?.updated_by || appRow?.updated_by || null,
  });
});

router.put('/config', requireSuperAdmin, async (req, res) => {
  const { remote_config, app_control } = req.body || {};

  const existingRes = await pool.query(
    `SELECT key, value FROM platform_config WHERE key IN ('remote_config', 'app_control')`
  );
  const existingMap = new Map(existingRes.rows.map((r) => [r.key, r.value]));

  let nextRemote = existingMap.get('remote_config') || {};
  let nextApp = existingMap.get('app_control') || {};

  if (remote_config && typeof remote_config === 'object') {
    const syncMs = Number(remote_config.sync_interval_ms ?? nextRemote.sync_interval_ms ?? 30000);
    const timeoutMs = Number(remote_config.api_timeout_ms ?? nextRemote.api_timeout_ms ?? 15000);
    const offlineDays = Number(remote_config.max_offline_days ?? nextRemote.max_offline_days ?? 30);
    const hbMs = Number(remote_config.heartbeat_interval_ms ?? nextRemote.heartbeat_interval_ms ?? 60000);

    nextRemote = {
      ...nextRemote,
      maintenance_mode:
        typeof remote_config.maintenance_mode === 'boolean'
          ? remote_config.maintenance_mode
          : Boolean(nextRemote.maintenance_mode),
      maintenance_message:
        typeof remote_config.maintenance_message === 'string'
          ? remote_config.maintenance_message.slice(0, 500)
          : nextRemote.maintenance_message || '',
      maintenance_start:
        remote_config.maintenance_start !== undefined ? remote_config.maintenance_start : nextRemote.maintenance_start,
      maintenance_end:
        remote_config.maintenance_end !== undefined ? remote_config.maintenance_end : nextRemote.maintenance_end,
      maintenance_allowed_roles: Array.isArray(remote_config.maintenance_allowed_roles)
        ? remote_config.maintenance_allowed_roles.filter((r) => ALL_ROLES.includes(r))
        : nextRemote.maintenance_allowed_roles || ['admin'],
      force_update_min_version:
        remote_config.force_update_min_version === null || remote_config.force_update_min_version === ''
          ? null
          : typeof remote_config.force_update_min_version === 'string'
            ? remote_config.force_update_min_version.trim().slice(0, 20)
            : nextRemote.force_update_min_version,
      web_bundle_channel: ['production', 'beta', 'staging'].includes(remote_config.web_bundle_channel)
        ? remote_config.web_bundle_channel
        : nextRemote.web_bundle_channel || 'production',
      disable_copilot:
        typeof remote_config.disable_copilot === 'boolean'
          ? remote_config.disable_copilot
          : Boolean(nextRemote.disable_copilot),
      disable_loyalty:
        typeof remote_config.disable_loyalty === 'boolean'
          ? remote_config.disable_loyalty
          : Boolean(nextRemote.disable_loyalty),
      allow_new_registrations:
        typeof remote_config.allow_new_registrations === 'boolean'
          ? remote_config.allow_new_registrations
          : nextRemote.allow_new_registrations ?? true,
      sync_interval_ms: Math.max(5000, Math.min(300000, Number.isFinite(syncMs) ? syncMs : 30000)),
      api_timeout_ms: Math.max(3000, Math.min(60000, Number.isFinite(timeoutMs) ? timeoutMs : 15000)),
      max_offline_days: Math.max(1, Math.min(365, Number.isFinite(offlineDays) ? offlineDays : 30)),
      heartbeat_interval_ms: Math.max(15000, Math.min(3600000, Number.isFinite(hbMs) ? hbMs : 60000)),
    };

    await pool.query(
      `INSERT INTO platform_config (key, value, updated_at, updated_by)
       VALUES ('remote_config', $1::jsonb, now(), $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [JSON.stringify(nextRemote), req.superAdmin.email]
    );
  }

  if (app_control && typeof app_control === 'object') {
    const allowDays = Number(app_control.allow_offline_days ?? nextApp.allow_offline_days ?? 30);
    const prevFeatures = nextApp.features || {};
    const inFeatures = app_control.features && typeof app_control.features === 'object' ? app_control.features : {};

    nextApp = {
      ...nextApp,
      mode: ['free', 'freemium', 'paid_enforced'].includes(app_control.mode)
        ? app_control.mode
        : nextApp.mode || 'free',
      allow_offline_days: Math.max(1, Math.min(365, Number.isFinite(allowDays) ? allowDays : 30)),
      paywall_title:
        typeof app_control.paywall_title === 'string'
          ? app_control.paywall_title.slice(0, 120)
          : nextApp.paywall_title || 'Upgrade to Magida Pro',
      paywall_message:
        typeof app_control.paywall_message === 'string'
          ? app_control.paywall_message.slice(0, 400)
          : nextApp.paywall_message || '',
      paywall_url:
        typeof app_control.paywall_url === 'string' &&
        /^https?:\/\//i.test(app_control.paywall_url.trim())
          ? app_control.paywall_url.trim().slice(0, 300)
          : nextApp.paywall_url || 'https://tchuekam.com',
      features: {
        ai_copilot: typeof inFeatures.ai_copilot === 'boolean' ? inFeatures.ai_copilot : prevFeatures.ai_copilot ?? true,
        multi_till_sync:
          typeof inFeatures.multi_till_sync === 'boolean'
            ? inFeatures.multi_till_sync
            : prevFeatures.multi_till_sync ?? true,
        cloud_backup:
          typeof inFeatures.cloud_backup === 'boolean' ? inFeatures.cloud_backup : prevFeatures.cloud_backup ?? true,
        unlimited_products:
          typeof inFeatures.unlimited_products === 'boolean'
            ? inFeatures.unlimited_products
            : prevFeatures.unlimited_products ?? true,
        unlimited_sales:
          typeof inFeatures.unlimited_sales === 'boolean'
            ? inFeatures.unlimited_sales
            : prevFeatures.unlimited_sales ?? true,
        visual_counter:
          typeof inFeatures.visual_counter === 'boolean'
            ? inFeatures.visual_counter
            : prevFeatures.visual_counter ?? true,
        loyalty: typeof inFeatures.loyalty === 'boolean' ? inFeatures.loyalty : prevFeatures.loyalty ?? true,
      },
    };

    await pool.query(
      `INSERT INTO platform_config (key, value, updated_at, updated_by)
       VALUES ('app_control', $1::jsonb, now(), $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [JSON.stringify(nextApp), req.superAdmin.email]
    );
  }

  recordPlatformAudit(
    req.superAdmin.email,
    'platform_config_updated',
    'config',
    'global',
    {
      maintenance_mode: nextRemote.maintenance_mode,
      mode: nextApp.mode,
      disable_copilot: nextRemote.disable_copilot,
      disable_loyalty: nextRemote.disable_loyalty,
    },
    req
  );

  res.json({
    ok: true,
    remote_config: nextRemote,
    app_control: nextApp,
    updated_at: new Date().toISOString(),
    updated_by: req.superAdmin.email,
  });
});

// ============================================================================
// 7. BROADCASTS & IN-APP ANNOUNCEMENTS
// ============================================================================

router.get('/broadcasts', requireSuperAdmin, async (req, res) => {
  const { rows } = await pool.query(`
    SELECT b.*, s.name AS target_store_name
    FROM platform_broadcasts b
    LEFT JOIN stores s ON s.id = b.target_store_id
    ORDER BY b.created_at DESC
    LIMIT 100
  `);
  res.json({ broadcasts: rows });
});

// A broadcast button opens either a web page (http/https) or a screen of the
// app ("/admin/settings"). Anything else — javascript:, data:, protocol-relative
// "//host" — would run or load in every store's dashboard, so it is refused.
function cleanBroadcastLink(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return { ok: true, value: null };
  const value = String(raw).trim();
  if (value.length > 300) return { ok: false };
  if (value.startsWith('/') && !value.startsWith('//') && !value.includes('\\')) return { ok: true, value };
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') return { ok: true, value: url.href };
  } catch {
    /* not an absolute URL */
  }
  return { ok: false };
}

router.post('/broadcasts', requireSuperAdmin, async (req, res) => {
  const { title, message, badge, type, target_platform, target_store_id, cta_label, cta_url, is_active, expires_at } =
    req.body || {};

  if (!title || !String(title).trim() || !message || !String(message).trim()) {
    return res.status(400).json({ error: 'Title and message are required' });
  }
  const link = cleanBroadcastLink(cta_url);
  if (!link.ok) {
    return res.status(400).json({ error: 'The button link must be an http(s) address or an app path starting with /' });
  }

  const cleanType = ['banner', 'modal', 'ticker'].includes(type) ? type : 'banner';
  const cleanPlatform = ['all', 'web', 'mobile'].includes(target_platform) ? target_platform : 'all';
  let cleanStoreId = null;
  if (target_store_id !== undefined && target_store_id !== null && String(target_store_id).trim() !== '') {
    cleanStoreId = parsePositiveInt(target_store_id);
    if (!cleanStoreId) {
      return res.status(400).json({ error: 'Invalid target_store_id' });
    }
    const storeCheck = await pool.query('SELECT id FROM stores WHERE id = $1', [cleanStoreId]);
    if (!storeCheck.rows[0]) {
      return res.status(404).json({ error: 'Target store not found' });
    }
  }
  const expDate = expires_at ? new Date(expires_at) : new Date(Date.now() + 30 * 86400 * 1000);
  if (Number.isNaN(expDate.getTime())) {
    return res.status(400).json({ error: 'Invalid expires_at date' });
  }

  const { rows } = await pool.query(
    `INSERT INTO platform_broadcasts
       (title, message, badge, type, target_platform, target_store_id, cta_label, cta_url, is_active, expires_at, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING *`,
    [
      String(title).trim().slice(0, 140),
      String(message).trim().slice(0, 1000),
      badge ? String(badge).trim().slice(0, 40) : 'Announcement',
      cleanType,
      cleanPlatform,
      cleanStoreId,
      cta_label ? String(cta_label).trim().slice(0, 60) : null,
      link.value,
      typeof is_active === 'boolean' ? is_active : true,
      expDate,
      req.superAdmin.email,
    ]
  );

  recordPlatformAudit(
    req.superAdmin.email,
    'broadcast_created',
    'broadcast',
    rows[0].id,
    { title: rows[0].title, target_platform: cleanPlatform, target_store_id: cleanStoreId },
    req
  );

  res.status(201).json({ broadcast: rows[0] });
});

router.patch('/broadcasts/:id', requireSuperAdmin, async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid broadcast ID' });

  const { is_active, title, message, badge, target_platform } = req.body || {};
  if (target_platform !== undefined && !['all', 'web', 'mobile'].includes(target_platform)) {
    return res.status(400).json({ error: 'target_platform must be all, web, or mobile' });
  }

  const { rows } = await pool.query(
    `UPDATE platform_broadcasts SET
       is_active = COALESCE($1, is_active),
       title = COALESCE($2, title),
       message = COALESCE($3, message),
       badge = COALESCE($4, badge),
       target_platform = COALESCE($5, target_platform)
     WHERE id = $6
     RETURNING *`,
    [
      typeof is_active === 'boolean' ? is_active : null,
      title ? String(title).trim().slice(0, 140) : null,
      message ? String(message).trim().slice(0, 1000) : null,
      badge ? String(badge).trim().slice(0, 40) : null,
      target_platform ?? null,
      id,
    ]
  );

  if (!rows[0]) return res.status(404).json({ error: 'Broadcast not found' });

  recordPlatformAudit(
    req.superAdmin.email,
    'broadcast_updated',
    'broadcast',
    id,
    { is_active: rows[0].is_active, title: rows[0].title },
    req
  );

  res.json({ broadcast: rows[0] });
});

router.delete('/broadcasts/:id', requireSuperAdmin, async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid broadcast ID' });

  const { rows } = await pool.query('DELETE FROM platform_broadcasts WHERE id = $1 RETURNING id, title', [id]);
  if (!rows[0]) return res.status(404).json({ error: 'Broadcast not found' });

  recordPlatformAudit(req.superAdmin.email, 'broadcast_deleted', 'broadcast', id, { title: rows[0].title }, req);
  res.json({ ok: true });
});

// ============================================================================
// 8. ERRORS, DOWNLOADS & UNIFIED AUDIT TRAIL
// ============================================================================

router.get('/errors', requireSuperAdmin, async (req, res) => {
  const days = clampDays(req.query.days, 7, 90);
  const storeId = parsePositiveInt(req.query.store_id);
  const platform = typeof req.query.platform === 'string' && req.query.platform.trim() ? req.query.platform.trim() : '';
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

  const conditions = [`e.created_at > now() - ($1::int * interval '1 day')`];
  const params = [days];
  let idx = 2;

  if (storeId) {
    conditions.push(`e.store_id = $${idx}`);
    params.push(storeId);
    idx++;
  }
  if (platform) {
    conditions.push(`e.platform = $${idx}`);
    params.push(platform);
    idx++;
  }
  if (search) {
    conditions.push(`(e.error_type ILIKE $${idx} OR COALESCE(e.error_message,'') ILIKE $${idx} OR COALESCE(e.screen,'') ILIKE $${idx})`);
    params.push(`%${search}%`);
    idx++;
  }

  const whereClause = `WHERE ${conditions.join(' AND ')}`;

  const [total, byType, byPlatform, byVersion, byStore, topErrors, recentErrors] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS count FROM error_reports e ${whereClause}`, params),
    pool.query(
      `SELECT e.error_type, COUNT(*)::int AS count FROM error_reports e ${whereClause} GROUP BY e.error_type ORDER BY count DESC`,
      params
    ),
    pool.query(
      `SELECT COALESCE(e.platform, 'unknown') AS platform, COUNT(*)::int AS count
       FROM error_reports e ${whereClause}
       GROUP BY COALESCE(e.platform, 'unknown') ORDER BY count DESC`,
      params
    ),
    pool.query(
      `SELECT COALESCE(e.app_version, 'unknown') AS app_version, COUNT(*)::int AS count
       FROM error_reports e ${whereClause}
       GROUP BY COALESCE(e.app_version, 'unknown') ORDER BY count DESC LIMIT 10`,
      params
    ),
    pool.query(
      `SELECT e.store_id, COALESCE(s.name, 'Unassigned') AS store_name, COUNT(*)::int AS count
       FROM error_reports e
       LEFT JOIN stores s ON s.id = e.store_id
       ${whereClause}
       GROUP BY e.store_id, s.name
       ORDER BY count DESC
       LIMIT 10`,
      params
    ),
    pool.query(
      `SELECT e.fingerprint, e.error_type, e.error_message,
              COUNT(*)::int AS occurrences,
              MAX(e.created_at) AS last_seen,
              COUNT(DISTINCT e.store_id)::int AS affected_stores
       FROM error_reports e
       ${whereClause}
       GROUP BY e.fingerprint, e.error_type, e.error_message
       ORDER BY occurrences DESC
       LIMIT 25`,
      params
    ),
    pool.query(
      `SELECT e.id, e.error_id, e.install_id, e.device_id, e.store_id, s.name AS store_name,
              e.app_version, e.platform, e.screen, e.error_type, e.error_message, e.created_at
       FROM error_reports e
       LEFT JOIN stores s ON s.id = e.store_id
       ${whereClause}
       ORDER BY e.created_at DESC
       LIMIT 50`,
      params
    ),
  ]);

  res.json({
    period_days: days,
    total_errors: total.rows[0]?.count ?? 0,
    by_type: byType.rows,
    by_platform: byPlatform.rows,
    by_version: byVersion.rows,
    by_store: byStore.rows,
    top_errors: topErrors.rows,
    recent_errors: recentErrors.rows,
  });
});

router.get('/downloads', requireSuperAdmin, async (req, res) => {
  const days = clampDays(req.query.days, 30, 365);

  const [total, byVersion, bySource, byPlatform, byChannel, byDay] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS count FROM downloads WHERE created_at > now() - ($1::int * interval '1 day')`, [
      days,
    ]),
    pool.query(
      `SELECT version, COUNT(*)::int AS count
       FROM downloads WHERE created_at > now() - ($1::int * interval '1 day')
       GROUP BY version ORDER BY count DESC LIMIT 20`,
      [days]
    ),
    pool.query(
      `SELECT source, COUNT(*)::int AS count
       FROM downloads WHERE created_at > now() - ($1::int * interval '1 day')
       GROUP BY source ORDER BY count DESC`,
      [days]
    ),
    pool.query(
      `SELECT COALESCE(platform, 'unknown') AS platform, COUNT(*)::int AS count
       FROM downloads WHERE created_at > now() - ($1::int * interval '1 day')
       GROUP BY COALESCE(platform, 'unknown') ORDER BY count DESC`,
      [days]
    ),
    pool.query(
      `SELECT channel, COUNT(*)::int AS count
       FROM downloads WHERE created_at > now() - ($1::int * interval '1 day')
       GROUP BY channel ORDER BY count DESC`,
      [days]
    ),
    pool.query(
      `SELECT to_char(DATE(created_at), 'YYYY-MM-DD') AS date, COUNT(*)::int AS count
       FROM downloads WHERE created_at > now() - ($1::int * interval '1 day')
       GROUP BY DATE(created_at) ORDER BY DATE(created_at) ASC`,
      [days]
    ),
  ]);

  res.json({
    period_days: days,
    total_downloads: total.rows[0]?.count ?? 0,
    by_version: byVersion.rows,
    by_source: bySource.rows,
    by_platform: byPlatform.rows,
    by_channel: byChannel.rows,
    by_day: byDay.rows,
  });
});

router.get('/audit-logs', requireSuperAdmin, async (req, res) => {
  const { page, limit, offset } = clampPagination(req.query, 100, 200);
  const scope = ['all', 'platform', 'stores'].includes(req.query.scope) ? req.query.scope : 'all';
  const storeId = parsePositiveInt(req.query.store_id);
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

  const conditions = [];
  const params = [];
  let idx = 1;

  if (scope === 'platform') {
    conditions.push(`scope = 'platform'`);
  } else if (scope === 'stores') {
    conditions.push(`scope = 'store'`);
  }
  if (storeId) {
    conditions.push(`store_id = $${idx}`);
    params.push(storeId);
    idx++;
  }
  if (search) {
    conditions.push(
      `(action ILIKE $${idx} OR COALESCE(actor,'') ILIKE $${idx} OR COALESCE(store_name,'') ILIKE $${idx} OR COALESCE(target_id,'') ILIKE $${idx})`
    );
    params.push(`%${search}%`);
    idx++;
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const unionSql = `
    SELECT * FROM (
      SELECT 'platform' AS scope, id, actor_email AS actor, action, target_type, target_id,
             NULL::int AS store_id, NULL::text AS store_name, details, ip_address, created_at
      FROM platform_audit_logs
      UNION ALL
      SELECT 'store' AS scope, a.id, COALESCE(u.name, 'System') AS actor, a.action, 'store' AS target_type,
             COALESCE(a.device_id, a.store_id::text) AS target_id,
             a.store_id, s.name AS store_name, a.details, NULL::text AS ip_address, a.created_at
      FROM audit_logs a
      LEFT JOIN users u ON u.id = a.user_id
      LEFT JOIN stores s ON s.id = a.store_id
    ) combined
  `;

  const [countRes, rowsRes] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS total FROM (${unionSql}) u ${whereClause}`, params),
    pool.query(
      `${unionSql} ${whereClause} ORDER BY created_at DESC LIMIT $${idx} OFFSET $${idx + 1}`,
      [...params, limit, offset]
    ),
  ]);

  res.json({
    logs: rowsRes.rows,
    total: countRes.rows[0]?.total ?? 0,
    page,
    limit,
  });
});

module.exports = wrapRouter(router);
