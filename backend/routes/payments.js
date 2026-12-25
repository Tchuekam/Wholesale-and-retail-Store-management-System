/**
 * MERCY PAY PAYMENT GATEWAY ROUTES (/api/payments/*)
 *
 * Security & Reliability:
 *   - Every authenticated route enforces `req.user.store_id` tenant isolation.
 *   - Sellers (POS cashiers) can check gateway status, initiate POS charges /
 *     checkout sessions, and poll payment completion — they can NEVER see API
 *     keys, merchant wallet balances, refunds, payouts, or config endpoints.
 *   - Admins exclusively control API key / webhook configuration, refunds, and
 *     payout withdrawals, with every financial action logged in `audit_logs`.
 *   - Webhooks verify cryptographic HMAC-SHA256 signatures (`MercyPay-Signature`)
 *     against raw request bytes with a 5-minute replay window and strict event
 *     ID deduplication (`payment_webhook_events`).
 *   - Automatic due settlements from succeeded payments/webhooks are atomic and
 *     idempotent (`due_payments.local_id = 'mercypay:' + paymentId`).
 */

'use strict';

const express = require('express');
const crypto = require('crypto');
const pool = require('../db');
const { requireAuth, requireUserSession, requireAdmin, requireManager } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');
const { wrapRouter, parsePositiveInt } = require('../middleware/asyncHandler');
const { encryptSecret, decryptSecret } = require('../lib/cryptoSecrets');
const mercy = require('../lib/mercyPay');

const router = express.Router();

const paymentWriteLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 60,
  message: 'Too many payment requests. Please wait a moment and try again.',
});

const webhookLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 120,
  message: 'Too many webhook deliveries.',
});

// Lightweight 60s cache for public operator availability keyed by mode so sandbox never pollutes live
const providerStatusCache = new Map();

function sanitizeTxForClient(row) {
  if (!row) return null;
  const copy = { ...row };
  delete copy.raw_response;
  return copy;
}

function isSafeHttpUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function cleanStr(val, max = 160) {
  if (typeof val !== 'string') return null;
  const s = val.trim();
  return s ? s.slice(0, max) : null;
}

function clampMoney(val, fallback = 0) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(Math.round(n * 100) / 100, 999_999_999.99);
}

function normalizeGatewayStatus(rawStatus, paymentObj = null) {
  const s = String(paymentObj?.status || rawStatus || 'pending').toLowerCase();
  if (['succeeded', 'completed', 'paid', 'success'].includes(s)) return 'succeeded';
  if (['failed', 'declined', 'rejected', 'error'].includes(s)) return 'failed';
  if (['expired'].includes(s)) return 'expired';
  if (['cancelled', 'canceled'].includes(s)) return 'cancelled';
  if (['refunded', 'partially_refunded'].includes(s)) return 'refunded';
  if (['processing', 'requires_action', 'open'].includes(s)) return 'processing';
  return 'pending';
}

async function resolveStoreMercyConfig(storeId) {
  let row = {};
  try {
    const r = await pool.query(
      'SELECT id, name, currency, mercy_pay_api_key, mercy_pay_webhook_secret, mercy_pay_enabled FROM stores WHERE id = $1',
      [storeId]
    );
    row = r.rows[0] || {};
  } catch (err) {
    if (err?.code !== '42703') throw err;
    const r = await pool.query('SELECT id, name, currency FROM stores WHERE id = $1', [storeId]);
    row = r.rows[0] || {};
  }
  let storeKey = null;
  let keyUndecryptable = false;
  if (typeof row.mercy_pay_api_key === 'string' && row.mercy_pay_api_key.trim()) {
    try {
      storeKey = decryptSecret(row.mercy_pay_api_key, {
        purpose: 'payment_credentials',
        aad: `store:${storeId}:mercy_api_key`,
      });
    } catch (err) {
      storeKey = null;
      keyUndecryptable = true;
      console.error(`[payments] Store ${storeId}: stored Mercy Pay API key cannot be decrypted. ${err.message}`);
    }
  }
  const envKey = typeof process.env.MERCY_PAY_API_KEY === 'string' && process.env.MERCY_PAY_API_KEY.trim() ? process.env.MERCY_PAY_API_KEY.trim() : null;
  // In multi-tenant deployments, only fall back to the shared env key for single-store
  // setups (or when MERCY_PAY_ALLOW_SHARED_ENV_KEY=true is explicitly set), preventing
  // arbitrary stores from inheriting another merchant's shared wallet.
  let allowEnvFallback = String(process.env.MERCY_PAY_ALLOW_SHARED_ENV_KEY || '').toLowerCase() === 'true';
  if (!allowEnvFallback && envKey && !storeKey) {
    try {
      const cnt = await pool.query('SELECT COUNT(*)::int AS c FROM stores');
      if (Number(cnt.rows[0]?.c || 0) <= 1) allowEnvFallback = true;
    } catch {
      allowEnvFallback = false;
    }
  }
  const apiKey = storeKey || (allowEnvFallback ? envKey : null);

  let storeSecret = null;
  if (typeof row.mercy_pay_webhook_secret === 'string' && row.mercy_pay_webhook_secret.trim()) {
    try {
      storeSecret = decryptSecret(row.mercy_pay_webhook_secret, {
        purpose: 'payment_credentials',
        aad: `store:${storeId}:mercy_webhook_secret`,
      });
    } catch (err) {
      storeSecret = null;
      keyUndecryptable = true;
      console.error(`[payments] Store ${storeId}: stored Mercy Pay webhook secret cannot be decrypted. ${err.message}`);
    }
  }
  const envSecret =
    typeof process.env.MERCY_PAY_WEBHOOK_SECRET === 'string' && process.env.MERCY_PAY_WEBHOOK_SECRET.trim()
      ? process.env.MERCY_PAY_WEBHOOK_SECRET.trim()
      : null;
  const webhookSecret = storeSecret || (allowEnvFallback ? envSecret : null);

  const enabled = row.mercy_pay_enabled !== false;
  return {
    storeId: Number(storeId),
    storeName: row.name || 'MAGIDA Store',
    currency: row.currency || 'XAF',
    apiKey,
    keySource: storeKey ? 'store' : envKey ? 'env' : null,
    mode: mercy.detectKeyMode(apiKey),
    maskedKey: mercy.maskApiKey(apiKey),
    webhookSecret,
    webhookSecretConfigured: Boolean(webhookSecret),
    // A key was saved but no configured encryption key opens it: the admin must
    // restore the old key (CREDENTIALS_ENCRYPTION_KEY_PREVIOUS) or re-enter it.
    keyUndecryptable,
    enabled,
    configured: Boolean(apiKey),
    active: Boolean(apiKey && enabled),
  };
}

function buildPublicOrigin(req) {
  const configured = cleanStr(process.env.PUBLIC_URL, 240);
  if (configured && /^https?:\/\//i.test(configured)) return configured.replace(/\/+$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

async function getCachedProviderStatus(apiKey) {
  const modeKey = mercy.detectKeyMode(apiKey) || 'default';
  const entry = providerStatusCache.get(modeKey);
  if (entry?.data && Date.now() - entry.at < 60_000) {
    return entry.data;
  }
  try {
    const data = await mercy.getProviderStatus(apiKey);
    providerStatusCache.set(modeKey, { at: Date.now(), data });
    return data;
  } catch {
    return entry?.data || null;
  }
}

/**
 * Idempotently reconcile a newly succeeded Mercy Pay transaction against any
 * linked MAGIDA due or sale inside PostgreSQL.
 * Accepts an optional active `client` so webhooks commit deduplication +
 * transaction update + due settlement atomically in one transaction.
 */
async function reconcileSucceededPayment({ storeId, txRow, paymentId, amount, paymentMethod, provider, userId = null, client = null }) {
  const settled = { due_settled: false, sale_verified: false };
  const refCode = String(paymentId || txRow?.gateway_id || '').slice(0, 80);

  if (txRow?.due_id) {
    // Canonical local_id bound to the local transaction row prevents double-crediting
    // if polling uses pay_... while webhook uses cs_... (or vice versa).
    const localId = txRow.id ? `mercypay:tx:${txRow.id}` : `mercypay:${refCode}`;
    const magidaMethod = mercy.mapMercyProviderToMagidaMethod(paymentMethod, provider);
    const ownsClient = !client;
    const dbClient = client || (await pool.connect());
    try {
      if (ownsClient) await dbClient.query('BEGIN');
      const dueRes = await dbClient.query(
        'SELECT * FROM dues WHERE id = $1 AND store_id = $2 FOR UPDATE',
        [txRow.due_id, storeId]
      );
      const due = dueRes.rows[0];
      if (due && due.status !== 'paid' && due.status !== 'cancelled') {
        const dupCheck = await dbClient.query(
          'SELECT id FROM due_payments WHERE store_id = $1 AND (local_id = $2 OR local_id = $3) LIMIT 1',
          [storeId, localId, `mercypay:${refCode}`]
        );
        if (!dupCheck.rows[0]) {
          const applied = Math.min(clampMoney(amount, 0), clampMoney(due.balance_due, 0));
          if (applied > 0) {
            const nextPaid = clampMoney(Number(due.amount_paid || 0) + applied, 0);
            const nextBalance = clampMoney(Math.max(0, Number(due.total_amount || 0) - nextPaid), 0);
            const nextStatus = nextBalance <= 0.005 ? 'paid' : 'partial';

            await dbClient.query(
              `INSERT INTO due_payments (store_id, due_id, local_id, amount, payment_method, reference, note, created_by)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
              [storeId, due.id, localId, applied, magidaMethod, refCode, 'Auto-settled via Mercy Pay', userId]
            );
            await dbClient.query(
              'UPDATE dues SET amount_paid = $1, balance_due = $2, status = $3, updated_at = now() WHERE id = $4 AND store_id = $5',
              [nextPaid, nextBalance <= 0.005 ? 0 : nextBalance, nextStatus, due.id, storeId]
            );
            await dbClient.query(
              `INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, 'mercy_pay_due_settled', $3)`,
              [storeId, userId, JSON.stringify({ due_id: due.id, payment_id: refCode, amount: applied, status: nextStatus })]
            );
            settled.due_settled = true;
          }
        }
      }
      if (ownsClient) await dbClient.query('COMMIT');
    } catch (err) {
      if (ownsClient) await dbClient.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      if (ownsClient) dbClient.release();
    }
  }

  if (txRow?.sale_id) {
    // A sale is verified only when what the gateway confirmed covers its total.
    // Otherwise a 100 XAF charge linked to a 50,000 XAF sale would mark the whole
    // sale as paid by Mobile Money in the owner's reports.
    const targetDb = client || pool;
    const saleRes = await targetDb.query('SELECT total FROM sales WHERE id = $1 AND store_id = $2', [
      txRow.sale_id,
      storeId,
    ]);
    const sale = saleRes.rows[0];
    if (sale) {
      const others = await targetDb.query(
        `SELECT COALESCE(SUM(amount), 0) AS paid FROM payment_transactions
         WHERE store_id = $1 AND sale_id = $2 AND status = 'succeeded' AND id <> $3`,
        [storeId, txRow.sale_id, txRow.id || 0]
      );
      const confirmed = clampMoney(Number(others.rows[0]?.paid || 0) + clampMoney(amount, 0), 0);
      const total = clampMoney(sale.total, 0);
      if (confirmed + 0.5 >= total) {
        await targetDb.query(
          `UPDATE sales
           SET payment_verified = true, payment_reference = COALESCE(NULLIF(payment_reference, ''), $1)
           WHERE id = $2 AND store_id = $3`,
          [refCode, txRow.sale_id, storeId]
        );
        settled.sale_verified = true;
      } else {
        settled.sale_amount_short = clampMoney(total - confirmed, 0);
      }
    }
  }

  return settled;
}

// =============================================================================
// 1. STATUS, ACCOUNT & CONFIGURATION
// =============================================================================

// GET /api/payments/status — Lightweight POS-safe status (accessible to cashiers too; zero secrets/balances)
router.get('/status', requireAuth, async (req, res) => {
  const cfg = await resolveStoreMercyConfig(req.user.store_id);
  let cmrOperators = [];
  let overall = null;
  if (cfg.active) {
    const ps = await getCachedProviderStatus(cfg.apiKey);
    overall = ps?.overall || null;
    const cmr = Array.isArray(ps?.countries) ? ps.countries.find((c) => c.code === 'CMR') : null;
    cmrOperators = Array.isArray(cmr?.operators)
      ? cmr.operators.map((op) => ({
          code: op.code,
          label: op.label,
          status: op.status,
          status_label: op.status_label,
        }))
      : [];
  }
  res.json({
    gateway: 'mercy_pay',
    configured: cfg.configured,
    enabled: cfg.enabled,
    active: cfg.active,
    key_undecryptable: cfg.keyUndecryptable,
    mode: cfg.mode,
    currency: cfg.currency,
    overall_status: overall,
    operators: cmrOperators,
  });
});

// GET /api/payments/account — Full Mercy Pay merchant profile, wallets, fees & recent tx (Manager/Admin)
router.get('/account', requireAuth, requireManager, async (req, res) => {
  const cfg = await resolveStoreMercyConfig(req.user.store_id);
  const webhookUrl = `${buildPublicOrigin(req)}/api/payments/webhook/${req.user.store_id}`;

  const localTxR = await pool.query(
    `SELECT id, gateway_id, kind, livemode, amount, fee_amount, net_amount, currency,
            payment_method, provider, country, payer_phone, payer_name, status,
            checkout_url, reference, sale_id, due_id, proforma_id, created_at, updated_at
     FROM payment_transactions
     WHERE store_id = $1
     ORDER BY created_at DESC
     LIMIT 30`,
    [req.user.store_id]
  );

  if (!cfg.configured) {
    return res.json({
      configured: false,
      enabled: cfg.enabled,
      active: false,
      mode: null,
      masked_key: null,
      key_source: null,
      webhook_secret_configured: cfg.webhookSecretConfigured,
      webhook_url: webhookUrl,
      account: null,
      provider_status: null,
      recent_gateway_payments: [],
      transactions: localTxR.rows,
    });
  }

  try {
    const [account, providerStatus, gwPayments] = await Promise.all([
      mercy.getAccount(cfg.apiKey),
      getCachedProviderStatus(cfg.apiKey),
      mercy.listPayments(cfg.apiKey, { limit: 15 }).catch(() => ({ data: [] })),
    ]);

    res.json({
      configured: true,
      enabled: cfg.enabled,
      active: cfg.active,
      mode: cfg.mode,
      masked_key: cfg.maskedKey,
      key_source: cfg.keySource,
      webhook_secret_configured: cfg.webhookSecretConfigured,
      webhook_url: webhookUrl,
      account,
      provider_status: providerStatus,
      recent_gateway_payments: Array.isArray(gwPayments?.data) ? gwPayments.data : [],
      transactions: localTxR.rows,
    });
  } catch (err) {
    res.status(err?.status && err.status >= 400 && err.status < 500 ? err.status : 502).json({
      error: err?.message || 'Unable to connect to Mercy Pay.',
      configured: true,
      enabled: cfg.enabled,
      mode: cfg.mode,
      masked_key: cfg.maskedKey,
      webhook_url: webhookUrl,
      transactions: localTxR.rows,
    });
  }
});

// PUT /api/payments/config — Admin saves/validates Mercy Pay API key & webhook secret for this store
router.put('/config', requireAuth, requireAdmin, paymentWriteLimiter, async (req, res) => {
  const { api_key, webhook_secret, enabled, clear_key } = req.body || {};
  const updates = [];
  const params = [];
  let verifiedAccount = null;

  if (clear_key === true) {
    updates.push('mercy_pay_api_key = NULL');
  } else if (typeof api_key === 'string' && api_key.trim()) {
    const cleanKey = api_key.trim();
    if (!mercy.detectKeyMode(cleanKey)) {
      return res.status(400).json({ error: 'Invalid Mercy Pay API key format (must start with mp_sandbox_ or mp_live_).' });
    }
    try {
      verifiedAccount = await mercy.getAccount(cleanKey);
    } catch (err) {
      return res.status(400).json({ error: `API key validation failed: ${err?.message || 'Unauthorized'}` });
    }
    params.push(
      encryptSecret(cleanKey.slice(0, 255), {
        purpose: 'payment_credentials',
        aad: `store:${req.user.store_id}:mercy_api_key`,
      })
    );
    updates.push(`mercy_pay_api_key = $${params.length}`);
  }

  if (webhook_secret !== undefined) {
    const cleanSec = typeof webhook_secret === 'string' && webhook_secret.trim() ? webhook_secret.trim().slice(0, 255) : null;
    params.push(
      cleanSec
        ? encryptSecret(cleanSec, {
            purpose: 'payment_credentials',
            aad: `store:${req.user.store_id}:mercy_webhook_secret`,
          })
        : null
    );
    updates.push(`mercy_pay_webhook_secret = $${params.length}`);
  }

  if (typeof enabled === 'boolean') {
    params.push(enabled);
    updates.push(`mercy_pay_enabled = $${params.length}`);
  }

  if (updates.length === 0) {
    return res.status(400).json({ error: 'Provide api_key, webhook_secret, enabled, or clear_key.' });
  }

  params.push(req.user.store_id);
  await pool.query(`UPDATE stores SET ${updates.join(', ')} WHERE id = $${params.length}`, params);

  await pool
    .query(
      `INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, 'mercy_pay_config_updated', $3)`,
      [
        req.user.store_id,
        req.user.id,
        JSON.stringify({
          key_changed: Boolean(clear_key || (typeof api_key === 'string' && api_key.trim())),
          webhook_secret_changed: webhook_secret !== undefined,
          enabled: typeof enabled === 'boolean' ? enabled : undefined,
          merchant: verifiedAccount?.merchant?.name || undefined,
        }),
      ]
    )
    .catch(() => {});

  const nextCfg = await resolveStoreMercyConfig(req.user.store_id);
  res.json({
    ok: true,
    configured: nextCfg.configured,
    enabled: nextCfg.enabled,
    active: nextCfg.active,
    mode: nextCfg.mode,
    masked_key: nextCfg.maskedKey,
    webhook_secret_configured: nextCfg.webhookSecretConfigured,
    merchant: verifiedAccount?.merchant || null,
  });
});

// =============================================================================
// 2. DIRECT MOBILE MONEY USSD PUSH CHARGE (POS & DUES)
// =============================================================================

// POST /api/payments/charge — Initiate a direct Mobile Money USSD push on customer's phone
router.post('/charge', requireAuth, requireUserSession, paymentWriteLimiter, async (req, res) => {
  const cfg = await resolveStoreMercyConfig(req.user.store_id);
  if (!cfg.active) {
    return res.status(400).json({ error: 'Mercy Pay is not enabled or configured for this store.' });
  }

  const amount = Math.round(clampMoney(req.body?.amount, 0));
  if (amount < 100) {
    return res.status(400).json({ error: 'Amount must be at least 100 in store currency.' });
  }

  const country = cleanStr(req.body?.country, 4)?.toUpperCase() || 'CMR';
  const provider = mercy.resolveMercyProvider(req.body?.provider, country);
  if (!provider) {
    return res.status(400).json({ error: 'Select a valid Mobile Money provider (MTN Mobile Money or Orange Money).' });
  }

  const phone = mercy.normalizeMercyPhone(req.body?.phone, country);
  if (!phone || phone.length < 9) {
    return res.status(400).json({ error: 'Enter a valid customer Mobile Money phone number.' });
  }

  const dueId = req.body?.due_id ? parsePositiveInt(req.body.due_id) : null;
  const saleId = req.body?.sale_id ? parsePositiveInt(req.body.sale_id) : null;
  const proformaId = req.body?.proforma_id ? parsePositiveInt(req.body.proforma_id) : null;
  if (dueId) {
    const check = await pool.query('SELECT id, status FROM dues WHERE id = $1 AND store_id = $2', [dueId, req.user.store_id]);
    if (!check.rows[0]) return res.status(404).json({ error: 'Due record not found in this store.' });
    if (check.rows[0].status === 'paid' || check.rows[0].status === 'cancelled') {
      return res.status(409).json({ error: `This due is already ${check.rows[0].status}.` });
    }
  }
  if (saleId) {
    const check = await pool.query('SELECT id FROM sales WHERE id = $1 AND store_id = $2', [saleId, req.user.store_id]);
    if (!check.rows[0]) return res.status(404).json({ error: 'Sale record not found in this store.' });
  }
  if (proformaId) {
    const check = await pool.query('SELECT id FROM proformas WHERE id = $1 AND store_id = $2', [proformaId, req.user.store_id]);
    if (!check.rows[0]) return res.status(404).json({ error: 'Proforma record not found in this store.' });
  }

  const currency = (cleanStr(req.body?.currency, 4) || cfg.currency || 'XAF').toUpperCase();
  const description = cleanStr(req.body?.description, 220) || `${cfg.storeName} — POS Payment`;
  const payerName = cleanStr(req.body?.payer_name, 120);
  const payerEmail = cleanStr(req.body?.payer_email, 160);
  const reference = cleanStr(req.body?.reference, 80);
  const idempotencyKey = cleanStr(req.headers['x-idempotency-key'], 128) || cleanStr(req.body?.idempotency_key, 128) || crypto.randomUUID();

  // Check local idempotency first
  const existing = await pool.query(
    'SELECT * FROM payment_transactions WHERE store_id = $1 AND idempotency_key = $2 LIMIT 1',
    [req.user.store_id, idempotencyKey]
  );
  if (existing.rows[0]) {
    return res.status(200).json({ ok: true, idempotent: true, transaction: sanitizeTxForClient(existing.rows[0]) });
  }

  const metadata = {
    magida_store_id: String(req.user.store_id),
    ...(dueId ? { magida_due_id: String(dueId) } : {}),
    ...(saleId ? { magida_sale_id: String(saleId) } : {}),
    ...(proformaId ? { magida_proforma_id: String(proformaId) } : {}),
    ...(reference ? { magida_ref: reference } : {}),
  };

  try {
    const gw = await mercy.createDirectPayment(cfg.apiKey, {
      amount,
      currency,
      country,
      provider,
      phone,
      description,
      payer_name: payerName,
      payer_email: payerEmail,
      metadata,
      idempotencyKey,
    });

    const gatewayId = String(gw.id || `pay_${Date.now()}`);
    const status = normalizeGatewayStatus(gw.status);
    const magidaMethod = mercy.mapMercyProviderToMagidaMethod(gw.payment_method || 'mobile_money', gw.mobile_money_provider || provider);

    const ins = await pool.query(
      `INSERT INTO payment_transactions (
         store_id, gateway, gateway_id, kind, livemode, amount, fee_amount, net_amount, currency,
         payment_method, provider, country, payer_phone, payer_name, payer_email, status,
         reference, sale_id, due_id, proforma_id, idempotency_key, metadata, raw_response, created_by
       )
       VALUES ($1,'mercy_pay',$2,'direct_charge',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
       ON CONFLICT (store_id, gateway, gateway_id) DO UPDATE
       SET status = EXCLUDED.status, fee_amount = EXCLUDED.fee_amount, net_amount = EXCLUDED.net_amount,
           raw_response = EXCLUDED.raw_response, updated_at = now()
       RETURNING *`,
      [
        req.user.store_id,
        gatewayId,
        Boolean(gw.livemode),
        clampMoney(gw.amount ?? amount, amount),
        clampMoney(gw.fee_amount, 0),
        clampMoney(gw.net_amount, 0),
        gw.currency || currency,
        magidaMethod,
        gw.mobile_money_provider || provider,
        gw.mobile_money_country || country,
        phone,
        payerName,
        payerEmail,
        status,
        reference,
        saleId,
        dueId,
        proformaId,
        idempotencyKey,
        JSON.stringify(metadata),
        JSON.stringify(gw),
        req.user.id,
      ]
    );

    let reconciled = null;
    if (status === 'succeeded') {
      reconciled = await reconcileSucceededPayment({
        storeId: req.user.store_id,
        txRow: ins.rows[0],
        paymentId: gatewayId,
        amount: gw.amount ?? amount,
        paymentMethod: gw.payment_method,
        provider: gw.mobile_money_provider || provider,
        userId: req.user.id,
      });
    }

    res.status(201).json({
      ok: true,
      transaction: sanitizeTxForClient(ins.rows[0]),
      gateway_payment: gw,
      reconciled,
    });
  } catch (err) {
    res.status(err?.status && err.status >= 400 && err.status < 500 ? err.status : 502).json({
      error: err?.message || 'Mercy Pay charge failed.',
      code: err?.code || 'mercy_pay_charge_failed',
    });
  }
});

// =============================================================================
// 3. HOSTED CHECKOUT SESSION (CARD / APPLE PAY / GOOGLE PAY / MOMO / OM)
// =============================================================================

router.post('/checkout-session', requireAuth, requireUserSession, paymentWriteLimiter, async (req, res) => {
  const cfg = await resolveStoreMercyConfig(req.user.store_id);
  if (!cfg.active) {
    return res.status(400).json({ error: 'Mercy Pay is not enabled or configured for this store.' });
  }

  const amount = Math.round(clampMoney(req.body?.amount, 0));
  if (amount < 100) {
    return res.status(400).json({ error: 'Amount must be at least 100 in store currency.' });
  }

  const dueId = req.body?.due_id ? parsePositiveInt(req.body.due_id) : null;
  const saleId = req.body?.sale_id ? parsePositiveInt(req.body.sale_id) : null;
  const proformaId = req.body?.proforma_id ? parsePositiveInt(req.body.proforma_id) : null;
  if (dueId) {
    const check = await pool.query('SELECT id, status FROM dues WHERE id = $1 AND store_id = $2', [dueId, req.user.store_id]);
    if (!check.rows[0]) return res.status(404).json({ error: 'Due record not found in this store.' });
    if (check.rows[0].status === 'paid' || check.rows[0].status === 'cancelled') {
      return res.status(409).json({ error: `This due is already ${check.rows[0].status}.` });
    }
  }
  if (saleId) {
    const check = await pool.query('SELECT id FROM sales WHERE id = $1 AND store_id = $2', [saleId, req.user.store_id]);
    if (!check.rows[0]) return res.status(404).json({ error: 'Sale record not found in this store.' });
  }
  if (proformaId) {
    const check = await pool.query('SELECT id FROM proformas WHERE id = $1 AND store_id = $2', [proformaId, req.user.store_id]);
    if (!check.rows[0]) return res.status(404).json({ error: 'Proforma record not found in this store.' });
  }

  const currency = (cleanStr(req.body?.currency, 4) || cfg.currency || 'XAF').toUpperCase();
  const description = cleanStr(req.body?.description, 220) || `${cfg.storeName} — Checkout`;
  const preferredMethod = ['card', 'mobile_money'].includes(req.body?.preferred_payment_method)
    ? req.body.preferred_payment_method
    : undefined;
  const payerName = cleanStr(req.body?.payer_name, 120);
  const payerEmail = cleanStr(req.body?.payer_email, 160);
  const payerPhone = cleanStr(req.body?.payer_phone, 32);
  const reference = cleanStr(req.body?.reference, 80);
  const idempotencyKey = cleanStr(req.headers['x-idempotency-key'], 128) || cleanStr(req.body?.idempotency_key, 128) || crypto.randomUUID();
  const origin = buildPublicOrigin(req);

  const rawSuccessUrl = cleanStr(req.body?.success_url, 300);
  const rawCancelUrl = cleanStr(req.body?.cancel_url, 300);
  if (rawSuccessUrl && !isSafeHttpUrl(rawSuccessUrl)) {
    return res.status(400).json({ error: 'success_url must be a valid http(s) URL.' });
  }
  if (rawCancelUrl && !isSafeHttpUrl(rawCancelUrl)) {
    return res.status(400).json({ error: 'cancel_url must be a valid http(s) URL.' });
  }

  const existing = await pool.query(
    'SELECT * FROM payment_transactions WHERE store_id = $1 AND idempotency_key = $2 LIMIT 1',
    [req.user.store_id, idempotencyKey]
  );
  if (existing.rows[0]) {
    return res.status(200).json({
      ok: true,
      idempotent: true,
      transaction: sanitizeTxForClient(existing.rows[0]),
      checkout_url: existing.rows[0].checkout_url,
    });
  }

  const metadata = {
    magida_store_id: String(req.user.store_id),
    ...(dueId ? { magida_due_id: String(dueId) } : {}),
    ...(saleId ? { magida_sale_id: String(saleId) } : {}),
    ...(proformaId ? { magida_proforma_id: String(proformaId) } : {}),
    ...(reference ? { magida_ref: reference } : {}),
  };

  try {
    const cs = await mercy.createCheckoutSession(cfg.apiKey, {
      amount,
      currency,
      description,
      payer_name: payerName,
      payer_email: payerEmail,
      payer_phone: payerPhone,
      preferred_payment_method: preferredMethod,
      success_url: rawSuccessUrl || `${origin}/pos?mercy_status=success`,
      cancel_url: rawCancelUrl || `${origin}/pos?mercy_status=cancelled`,
      metadata,
      idempotencyKey,
    });

    const gatewayId = String(cs.id);
    const status = normalizeGatewayStatus(cs.status, cs.payment);
    const ins = await pool.query(
      `INSERT INTO payment_transactions (
         store_id, gateway, gateway_id, kind, livemode, amount, currency,
         payment_method, payer_phone, payer_name, payer_email, status,
         checkout_url, reference, sale_id, due_id, proforma_id, idempotency_key, metadata, raw_response, created_by
       )
       VALUES ($1,'mercy_pay',$2,'checkout_session',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
       ON CONFLICT (store_id, gateway, gateway_id) DO UPDATE
       SET status = EXCLUDED.status, checkout_url = EXCLUDED.checkout_url, raw_response = EXCLUDED.raw_response, updated_at = now()
       RETURNING *`,
      [
        req.user.store_id,
        gatewayId,
        Boolean(cs.livemode),
        clampMoney(cs.amount ?? amount, amount),
        cs.currency || currency,
        preferredMethod === 'card' ? 'card' : 'mobile_money',
        payerPhone ? mercy.normalizeMercyPhone(payerPhone) : null,
        payerName,
        payerEmail,
        status,
        cs.checkout_url || null,
        reference,
        saleId,
        dueId,
        proformaId,
        idempotencyKey,
        JSON.stringify(metadata),
        JSON.stringify(cs),
        req.user.id,
      ]
    );

    res.status(201).json({
      ok: true,
      transaction: sanitizeTxForClient(ins.rows[0]),
      checkout_url: cs.checkout_url,
      expires_at: cs.expires_at || null,
    });
  } catch (err) {
    res.status(err?.status && err.status >= 400 && err.status < 500 ? err.status : 502).json({
      error: err?.message || 'Unable to create Mercy Pay checkout session.',
      code: err?.code || 'mercy_pay_checkout_failed',
    });
  }
});

// =============================================================================
// 4. SHAREABLE PAYMENT LINKS (WHATSAPP DEBT COLLECTION & PROFORMAS)
// =============================================================================

router.post('/payment-link', requireAuth, requireManager, paymentWriteLimiter, async (req, res) => {
  const cfg = await resolveStoreMercyConfig(req.user.store_id);
  if (!cfg.active) {
    return res.status(400).json({ error: 'Mercy Pay is not enabled or configured for this store.' });
  }

  const dueId = req.body?.due_id ? parsePositiveInt(req.body.due_id) : null;
  const proformaId = req.body?.proforma_id ? parsePositiveInt(req.body.proforma_id) : null;

  let amount = Math.round(clampMoney(req.body?.amount, 0));
  let title = cleanStr(req.body?.title, 120);
  let partyName = cleanStr(req.body?.party_name, 120);
  let partyPhone = cleanStr(req.body?.party_phone, 32);
  let reference = cleanStr(req.body?.reference, 80);

  if (dueId) {
    const dueR = await pool.query('SELECT * FROM dues WHERE id = $1 AND store_id = $2', [dueId, req.user.store_id]);
    const due = dueR.rows[0];
    if (!due) return res.status(404).json({ error: 'Due record not found in this store.' });
    if (due.status === 'paid' || due.status === 'cancelled') {
      return res.status(400).json({ error: 'This due is already settled or cancelled.' });
    }
    if (!amount) amount = Math.round(Number(due.balance_due || 0));
    if (!partyName) partyName = due.party_name;
    if (!partyPhone) partyPhone = due.party_phone;
    if (!reference) reference = due.reference || `DUE-${due.id}`;
    if (!title) title = `${cfg.storeName} — ${due.party_name}`;
  }

  if (proformaId) {
    const pfR = await pool.query('SELECT * FROM proformas WHERE id = $1 AND store_id = $2', [proformaId, req.user.store_id]);
    const pf = pfR.rows[0];
    if (!pf) return res.status(404).json({ error: 'Proforma not found in this store.' });
    if (!amount) amount = Math.round(Number(pf.total || 0));
    if (!partyName) partyName = pf.customer_name;
    if (!partyPhone) partyPhone = pf.customer_phone;
    if (!reference) reference = pf.proforma_number;
    if (!title) title = `${cfg.storeName} — ${pf.proforma_number}`;
  }

  if (amount < 100) {
    return res.status(400).json({ error: 'Payment link amount must be at least 100.' });
  }

  const currency = (cleanStr(req.body?.currency, 4) || cfg.currency || 'XAF').toUpperCase();
  const idempotencyKey = cleanStr(req.headers['x-idempotency-key'], 128) || crypto.randomUUID();
  const metadata = {
    magida_store_id: String(req.user.store_id),
    ...(dueId ? { magida_due_id: String(dueId) } : {}),
    ...(proformaId ? { magida_proforma_id: String(proformaId) } : {}),
    ...(reference ? { magida_ref: reference } : {}),
  };

  try {
    // Use a Checkout Session when linked to a specific due/proforma so status polling &
    // one-time exact settlement work seamlessly (and supports Payment Links when generic)
    let url = null;
    let gatewayId = null;
    let kind = 'payment_link';
    let raw = null;

    if (dueId || proformaId) {
      const cs = await mercy.createCheckoutSession(cfg.apiKey, {
        amount,
        currency,
        description: title || `${cfg.storeName} — Payment`,
        payer_name: partyName,
        payer_phone: partyPhone,
        metadata,
        idempotencyKey,
      });
      url = cs.checkout_url;
      gatewayId = String(cs.id);
      kind = 'checkout_session';
      raw = cs;
    } else {
      const pl = await mercy.createPaymentLink(cfg.apiKey, {
        title: title || `${cfg.storeName} — Payment`,
        amount,
        currency,
        description: cleanStr(req.body?.description, 220) || undefined,
        collect_phone: true,
        after_payment_message: `Thank you for paying ${cfg.storeName}.`,
        metadata,
        idempotencyKey,
      });
      url = pl.url || pl.checkout_url || pl.payment_url || null;
      gatewayId = String(pl.id);
      kind = 'payment_link';
      raw = pl;
    }

    const ins = await pool.query(
      `INSERT INTO payment_transactions (
         store_id, gateway, gateway_id, kind, livemode, amount, currency,
         payer_phone, payer_name, status, checkout_url, reference, due_id, proforma_id,
         idempotency_key, metadata, raw_response, created_by
       )
       VALUES ($1,'mercy_pay',$2,$3,$4,$5,$6,$7,$8,'pending',$9,$10,$11,$12,$13,$14,$15,$16)
       ON CONFLICT (store_id, gateway, gateway_id) DO UPDATE
       SET checkout_url = EXCLUDED.checkout_url, raw_response = EXCLUDED.raw_response, updated_at = now()
       RETURNING *`,
      [
        req.user.store_id,
        gatewayId,
        kind,
        Boolean(raw?.livemode),
        amount,
        currency,
        partyPhone ? mercy.normalizeMercyPhone(partyPhone) : null,
        partyName,
        url,
        reference,
        dueId,
        proformaId,
        idempotencyKey,
        JSON.stringify(metadata),
        JSON.stringify(raw),
        req.user.id,
      ]
    );

    const waPhone = mercy.normalizeMercyPhone(partyPhone);
    const waMessage = `Hello${partyName ? ` ${partyName}` : ''}, here is your secure Mercy Pay link from ${cfg.storeName} for ${amount.toLocaleString()} ${currency}${reference ? ` (${reference})` : ''}: ${url}`;
    const whatsappUrl = waPhone ? `https://wa.me/${waPhone}?text=${encodeURIComponent(waMessage)}` : null;

    res.status(201).json({
      ok: true,
      url,
      whatsapp_url: whatsappUrl,
      transaction: sanitizeTxForClient(ins.rows[0]),
    });
  } catch (err) {
    res.status(err?.status && err.status >= 400 && err.status < 500 ? err.status : 502).json({
      error: err?.message || 'Unable to generate Mercy Pay link.',
    });
  }
});

// =============================================================================
// 5. LIVE STATUS POLLING, TRANSACTIONS, REFUNDS & PAYOUTS
// =============================================================================

// GET /api/payments/transactions — List store payment gateway history
router.get('/transactions', requireAuth, requireManager, async (req, res) => {
  const limit = Math.max(1, Math.min(100, Math.floor(Number(req.query.limit) || 40)));
  const r = await pool.query(
    `SELECT id, gateway_id, kind, livemode, amount, fee_amount, net_amount, currency,
            payment_method, provider, country, payer_phone, payer_name, status,
            checkout_url, reference, sale_id, due_id, proforma_id, created_at, updated_at
     FROM payment_transactions
     WHERE store_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [req.user.store_id, limit]
  );
  res.json({ transactions: r.rows });
});

// GET /api/payments/transactions/:gatewayId/status — Poll live status from Mercy Pay & auto-reconcile
router.get('/transactions/:gatewayId/status', requireAuth, async (req, res) => {
  const gatewayId = cleanStr(req.params.gatewayId, 120);
  if (!gatewayId) return res.status(400).json({ error: 'Invalid gateway transaction ID.' });

  const cfg = await resolveStoreMercyConfig(req.user.store_id);
  if (!cfg.configured) return res.status(400).json({ error: 'Mercy Pay is not configured.' });

  const txR = await pool.query(
    'SELECT * FROM payment_transactions WHERE store_id = $1 AND gateway_id = $2 LIMIT 1',
    [req.user.store_id, gatewayId]
  );
  const txRow = txR.rows[0];
  if (!txRow) return res.status(404).json({ error: 'Payment transaction not found in this store.' });

  try {
    let gw;
    let paymentObj = null;
    if (gatewayId.startsWith('cs_') || txRow.kind === 'checkout_session') {
      gw = await mercy.getCheckoutSession(cfg.apiKey, gatewayId);
      paymentObj = gw?.payment || null;
    } else {
      gw = await mercy.getPayment(cfg.apiKey, gatewayId);
      paymentObj = gw;
    }

    const nextStatus = normalizeGatewayStatus(gw?.status, paymentObj);
    const feeAmt = clampMoney(paymentObj?.fee_amount ?? txRow.fee_amount, 0);
    const netAmt = clampMoney(paymentObj?.net_amount ?? txRow.net_amount, 0);
    const resolvedProvider = paymentObj?.mobile_money_provider || txRow.provider || null;
    const resolvedMethod = paymentObj?.payment_method
      ? mercy.mapMercyProviderToMagidaMethod(paymentObj.payment_method, resolvedProvider)
      : txRow.payment_method;

    const upd = await pool.query(
      `UPDATE payment_transactions
       SET status = $1, fee_amount = $2, net_amount = $3, provider = $4, payment_method = $5,
           raw_response = $6, updated_at = now()
       WHERE id = $7 AND store_id = $8
       RETURNING *`,
      [nextStatus, feeAmt, netAmt, resolvedProvider, resolvedMethod, JSON.stringify(gw), txRow.id, req.user.store_id]
    );

    let reconciled = null;
    if (nextStatus === 'succeeded') {
      reconciled = await reconcileSucceededPayment({
        storeId: req.user.store_id,
        txRow: upd.rows[0],
        paymentId: paymentObj?.id || gatewayId,
        amount: paymentObj?.amount ?? txRow.amount,
        paymentMethod: paymentObj?.payment_method,
        provider: resolvedProvider,
        userId: req.user.id,
      });
    }

    res.json({
      ok: true,
      status: nextStatus,
      payment_id: paymentObj?.id || gatewayId,
      failure_reason: paymentObj?.failure_reason || null,
      transaction: sanitizeTxForClient(upd.rows[0]),
      reconciled,
    });
  } catch (err) {
    res.status(err?.status && err.status >= 400 && err.status < 500 ? err.status : 502).json({
      error: err?.message || 'Unable to verify payment status.',
    });
  }
});

// POST /api/payments/transactions/:gatewayId/refund — Admin triggers full or partial refund (90d window)
router.post('/transactions/:gatewayId/refund', requireAuth, requireAdmin, paymentWriteLimiter, async (req, res) => {
  const gatewayId = cleanStr(req.params.gatewayId, 120);
  if (!gatewayId) return res.status(400).json({ error: 'Invalid payment ID.' });

  const cfg = await resolveStoreMercyConfig(req.user.store_id);
  if (!cfg.configured) return res.status(400).json({ error: 'Mercy Pay is not configured.' });

  const amount = req.body?.amount !== undefined && req.body?.amount !== null && req.body?.amount !== ''
    ? Math.round(clampMoney(req.body.amount, 0))
    : null;
  if (amount !== null && amount <= 0) {
    return res.status(400).json({ error: 'Refund amount must be positive.' });
  }
  const reason = cleanStr(req.body?.reason, 220) || 'Store refund via MAGIDA';
  const idempotencyKey = cleanStr(req.headers['x-idempotency-key'], 128) || crypto.randomUUID();

  // Enforce strict store ownership: fail closed 404 if this store does not own the transaction
  const txR = await pool.query(
    'SELECT * FROM payment_transactions WHERE store_id = $1 AND gateway_id = $2 LIMIT 1',
    [req.user.store_id, gatewayId]
  );
  const txRow = txR.rows[0];
  if (!txRow) {
    return res.status(404).json({ error: 'Payment transaction not found in this store.' });
  }
  const targetPaymentId = txRow.raw_response?.payment?.id || gatewayId;

  try {
    const refund = await mercy.createRefund(cfg.apiKey, targetPaymentId, { amount, reason, idempotencyKey });
    const nextTxStatus =
      amount !== null && amount < Number(txRow.amount || 0) ? 'partially_refunded' : 'refunded';
    await pool.query(
      `UPDATE payment_transactions SET status = $1, updated_at = now() WHERE id = $2 AND store_id = $3`,
      [nextTxStatus, txRow.id, req.user.store_id]
    );
    await pool
      .query(
        `INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, 'mercy_pay_refund', $3)`,
        [req.user.store_id, req.user.id, JSON.stringify({ payment_id: targetPaymentId, amount, reason, refund_id: refund?.id })]
      )
      .catch(() => {});

    res.status(201).json({ ok: true, refund });
  } catch (err) {
    res.status(err?.status && err.status >= 400 && err.status < 500 ? err.status : 502).json({
      error: err?.message || 'Mercy Pay refund failed.',
    });
  }
});

// POST /api/payments/payouts — Admin withdraws Mercy Pay balance to Mobile Money
router.post('/payouts', requireAuth, requireAdmin, paymentWriteLimiter, async (req, res) => {
  const cfg = await resolveStoreMercyConfig(req.user.store_id);
  if (!cfg.active) return res.status(400).json({ error: 'Mercy Pay is not enabled or configured.' });

  const amount = Math.round(clampMoney(req.body?.amount, 0));
  if (amount < 500) {
    return res.status(400).json({ error: 'Minimum payout amount is 500.' });
  }
  const country = cleanStr(req.body?.country, 4)?.toUpperCase() || 'CMR';
  const provider = mercy.resolveMercyProvider(req.body?.provider, country);
  const phone = mercy.normalizeMercyPhone(req.body?.phone, country);
  if (!provider || !phone || phone.length < 9) {
    return res.status(400).json({ error: 'Provide a valid payout Mobile Money provider and phone number.' });
  }

  const currency = (cleanStr(req.body?.currency, 4) || cfg.currency || 'XAF').toUpperCase();
  const purpose = cleanStr(req.body?.purpose, 180) || `${cfg.storeName} payout`;
  const idempotencyKey = cleanStr(req.headers['x-idempotency-key'], 128) || crypto.randomUUID();

  try {
    const payout = await mercy.createPayout(cfg.apiKey, {
      amount,
      currency,
      country,
      provider,
      phone,
      purpose,
      client_reference: `magida-po-${req.user.store_id}-${Date.now()}`,
      metadata: { magida_store_id: String(req.user.store_id) },
      idempotencyKey,
    });

    const gatewayId = String(payout?.id || `po_${Date.now()}`);
    await pool.query(
      `INSERT INTO payment_transactions (
         store_id, gateway, gateway_id, kind, livemode, amount, fee_amount, net_amount, currency,
         payment_method, provider, country, payer_phone, status, idempotency_key, raw_response, created_by
       )
       VALUES ($1,'mercy_pay',$2,'payout',$3,$4,$5,$6,$7,'mobile_money',$8,$9,$10,$11,$12,$13,$14)
       ON CONFLICT (store_id, gateway, gateway_id) DO NOTHING`,
      [
        req.user.store_id,
        gatewayId,
        Boolean(payout?.livemode),
        amount,
        clampMoney(payout?.fee_amount, 0),
        clampMoney(payout?.net_amount, 0),
        currency,
        provider,
        country,
        phone,
        normalizeGatewayStatus(payout?.status),
        idempotencyKey,
        JSON.stringify(payout),
        req.user.id,
      ]
    );

    await pool
      .query(
        `INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, 'mercy_pay_payout', $3)`,
        [req.user.store_id, req.user.id, JSON.stringify({ payout_id: gatewayId, amount, currency, provider, phone })]
      )
      .catch(() => {});

    res.status(201).json({ ok: true, payout });
  } catch (err) {
    res.status(err?.status && err.status >= 400 && err.status < 500 ? err.status : 502).json({
      error: err?.message || 'Mercy Pay payout request failed.',
    });
  }
});

// =============================================================================
// 6. SIGNED MERCY PAY WEBHOOK RECEIVER
// =============================================================================

async function handleMercyWebhook(req, res) {
  const sigHeader = req.get('MercyPay-Signature') || req.get('mercypay-signature') || '';
  const rawBody = typeof req.rawBody === 'string' ? req.rawBody : JSON.stringify(req.body || {});
  const explicitStoreId = req.params.storeId ? parsePositiveInt(req.params.storeId) : null;
  const metaStoreId = req.body?.data?.metadata?.magida_store_id
    ? parsePositiveInt(req.body.data.metadata.magida_store_id)
    : null;
  const targetStoreId = explicitStoreId || metaStoreId || null;

  // Resolve webhook signing secret (per-store encrypted secret first, else env fallback)
  let secret = cleanStr(process.env.MERCY_PAY_WEBHOOK_SECRET, 255);
  let usedStoreSecret = false;
  if (targetStoreId) {
    let rawStored = null;
    try {
      const r = await pool.query('SELECT mercy_pay_webhook_secret FROM stores WHERE id = $1', [targetStoreId]);
      rawStored = r.rows[0]?.mercy_pay_webhook_secret;
    } catch (err) {
      if (err?.code !== '42703') throw err;
    }
    if (typeof rawStored === 'string' && rawStored.trim()) {
      let decrypted = null;
      try {
        decrypted = decryptSecret(rawStored, {
          purpose: 'payment_credentials',
          aad: `store:${targetStoreId}:mercy_webhook_secret`,
        });
      } catch (err) {
        // The store has its own secret but we cannot read it. Checking the
        // signature against the platform secret instead would only answer 401,
        // which tells the gateway to give up; 503 makes it retry once the key
        // problem is fixed, so no settled payment is lost.
        console.error(`[payments] Store ${targetStoreId}: webhook secret cannot be decrypted. ${err.message}`);
        return res.status(503).json({ error: 'Webhook secret for this store cannot be read. Retry later.' });
      }
      if (decrypted) {
        secret = decrypted;
        usedStoreSecret = true;
      }
    }
  }

  if (!secret) {
    return res.status(503).json({ error: 'Mercy Pay webhook secret is not configured.' });
  }

  const check = mercy.verifyWebhookSignature(rawBody, sigHeader, secret, 300);
  if (!check.ok) {
    return res.status(401).json({ error: `Invalid webhook signature (${check.reason}).` });
  }

  const event = req.body || {};
  const eventId = cleanStr(req.get('MercyPay-Event-Id') || event.id, 128);
  const eventType = (cleanStr(req.get('MercyPay-Event-Type') || event.type, 100) || 'unknown').toLowerCase();
  if (!eventId) {
    return res.status(400).json({ error: 'Missing webhook event ID.' });
  }

  const data = event.data || {};
  const resourceId = cleanStr(data.id, 128);
  const sessionId = cleanStr(data.checkout_session, 128);
  const paymentObj = data.object === 'payment' ? data : data.payment || null;

  // Evaluate refund, payout, unpaid, failed, cancelled, and expired events BEFORE
  // positive payment settlement terms so `refund.succeeded` or `*.unpaid` can never
  // be misclassified as a succeeded customer collection.
  const isRefundEvent = eventType.includes('refund');
  const isPayoutEvent = eventType.includes('payout');
  const isUnpaidEvent = eventType.includes('unpaid');
  let nextStatus;
  if (isRefundEvent) {
    nextStatus = eventType.includes('partial') ? 'partially_refunded' : 'refunded';
  } else if (isUnpaidEvent) {
    nextStatus = 'pending';
  } else if (eventType.includes('failed') || eventType.includes('declined') || eventType.includes('rejected')) {
    nextStatus = 'failed';
  } else if (eventType.includes('cancelled') || eventType.includes('canceled')) {
    nextStatus = 'cancelled';
  } else if (eventType.includes('expired')) {
    nextStatus = 'expired';
  } else if (eventType.includes('succeeded') || eventType.includes('completed') || eventType.endsWith('.paid')) {
    nextStatus = 'succeeded';
  } else {
    nextStatus = normalizeGatewayStatus(data.status, paymentObj);
  }

  // Wrap event deduplication, transaction status update, and due reconciliation in a
  // single atomic DB transaction so any DB failure rolls back cleanly and returns 500
  // for safe webhook retry (never silently losing a settled due).
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const claimed = await client.query(
      `INSERT INTO payment_webhook_events (event_id, store_id, event_type, livemode, payload)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING event_id`,
      [eventId, targetStoreId, eventType, Boolean(event.livemode), JSON.stringify(event)]
    );
    if (!claimed.rows[0]) {
      await client.query('COMMIT');
      return res.status(200).json({ received: true, duplicate: true });
    }

    let txRow = null;
    if (resourceId || sessionId) {
      const lookupIds = [resourceId, sessionId].filter(Boolean);
      const txRes = targetStoreId
        ? await client.query(
            'SELECT * FROM payment_transactions WHERE store_id = $1 AND gateway_id = ANY($2::text[]) LIMIT 1 FOR UPDATE',
            [targetStoreId, lookupIds]
          )
        : !usedStoreSecret
          ? await client.query(
              'SELECT * FROM payment_transactions WHERE gateway_id = ANY($1::text[]) LIMIT 1 FOR UPDATE',
              [lookupIds]
            )
          : { rows: [] };
      txRow = txRes.rows[0] || null;
    }

    const resolvedStoreId = txRow?.store_id || targetStoreId;

    if (txRow) {
      await client.query(
        `UPDATE payment_transactions
         SET status = $1,
             fee_amount = COALESCE($2, fee_amount),
             net_amount = COALESCE($3, net_amount),
             provider = COALESCE($4, provider),
             raw_response = $5,
             updated_at = now()
         WHERE id = $6`,
        [
          nextStatus,
          paymentObj?.fee_amount !== undefined ? clampMoney(paymentObj.fee_amount, 0) : null,
          paymentObj?.net_amount !== undefined ? clampMoney(paymentObj.net_amount, 0) : null,
          paymentObj?.mobile_money_provider || null,
          JSON.stringify(data),
          txRow.id,
        ]
      );
    }

    let reconciled = null;
    if (nextStatus === 'succeeded' && !isRefundEvent && !isPayoutEvent && resolvedStoreId && txRow) {
      reconciled = await reconcileSucceededPayment({
        storeId: resolvedStoreId,
        txRow,
        paymentId: paymentObj?.id || resourceId || txRow.gateway_id,
        amount: paymentObj?.amount ?? data.amount ?? txRow.amount,
        paymentMethod: paymentObj?.payment_method || txRow.payment_method,
        provider: paymentObj?.mobile_money_provider || txRow.provider,
        userId: null,
        client,
      });
    }

    await client.query('COMMIT');
    res.status(200).json({ received: true, event_type: eventType, status: nextStatus, reconciled });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

router.post('/webhook', webhookLimiter, handleMercyWebhook);
router.post('/webhook/:storeId', webhookLimiter, handleMercyWebhook);

module.exports = wrapRouter(router);
