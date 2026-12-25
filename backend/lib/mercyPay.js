/**
 * MERCY PAY GATEWAY CLIENT (https://mercy-pay.com/api/v1)
 *
 * Official REST client & cryptographic webhook verifier for Mercy Pay:
 *   - Account profile, KYC status, wallet balances & fee schedule (GET /account)
 *   - Live mobile money operator availability (GET /provider_status)
 *   - Direct Mobile Money USSD Push collections (POST /payments, GET /payments/{id})
 *   - Hosted Checkout Sessions for Card + Apple/Google Pay + MoMo/OM (POST /checkout_sessions)
 *   - Shareable Payment Links for WhatsApp debt collection & Proformas (POST /payment_links)
 *   - Full & partial refunds within 90-day window (POST /payments/{id}/refunds)
 *   - Merchant wallet payouts/withdrawals to MoMo/OM (POST /payouts)
 *   - HMAC-SHA256 webhook verification with 5-minute replay tolerance (MercyPay-Signature)
 *
 * Security:
 *   - API keys are NEVER logged, returned to frontend clients, or compiled in source.
 *   - All write requests send deterministic Idempotency-Key headers.
 */

'use strict';

const crypto = require('crypto');

const MERCY_PAY_BASE_URL = (process.env.MERCY_PAY_BASE_URL || 'https://mercy-pay.com/api/v1').replace(/\/+$/, '');
const DEFAULT_TIMEOUT_MS = 18_000;

const MAGIDA_TO_MERCY_PROVIDER = {
  momo: 'MTN_MOMO_CMR',
  mtn: 'MTN_MOMO_CMR',
  MTN_MOMO_CMR: 'MTN_MOMO_CMR',
  om: 'ORANGE_CMR',
  orange: 'ORANGE_CMR',
  ORANGE_CMR: 'ORANGE_CMR',
};

function detectKeyMode(apiKey) {
  const clean = String(apiKey || '').trim();
  if (clean.startsWith('mp_live_')) return 'live';
  if (clean.startsWith('mp_sandbox_')) return 'sandbox';
  return null;
}

function maskApiKey(apiKey) {
  const clean = String(apiKey || '').trim();
  if (!clean) return null;
  if (clean.length <= 16) return `${clean.slice(0, 8)}...`;
  return `${clean.slice(0, 15)}...${clean.slice(-4)}`;
}

/**
 * Normalize a customer/merchant phone number into Mercy Pay international digits
 * format (e.g., Cameroon 9-digit "659248952" -> "237659248952").
 */
function normalizeMercyPhone(rawPhone, country = 'CMR') {
  const digits = String(rawPhone || '').replace(/[^\d]/g, '');
  if (!digits) return '';
  if (country === 'CMR') {
    if (digits.length === 9 && digits.startsWith('6')) return `237${digits}`;
    if (digits.startsWith('00237')) return digits.slice(2);
    if (digits.length === 12 && digits.startsWith('237')) return digits;
  }
  if (digits.startsWith('00')) return digits.slice(2);
  return digits;
}

function resolveMercyProvider(input, country = 'CMR') {
  const clean = String(input || '').trim();
  if (!clean) return country === 'CMR' ? 'MTN_MOMO_CMR' : '';
  if (MAGIDA_TO_MERCY_PROVIDER[clean]) return MAGIDA_TO_MERCY_PROVIDER[clean];
  if (MAGIDA_TO_MERCY_PROVIDER[clean.toLowerCase()]) return MAGIDA_TO_MERCY_PROVIDER[clean.toLowerCase()];
  // Allow explicit Mercy Pay operator codes like MTN_MOMO_CIV, ORANGE_SEN, MPESA_KEN, etc.
  if (/^[A-Z0-9_]{4,32}$/.test(clean)) return clean;
  return '';
}

function mapMercyProviderToMagidaMethod(paymentMethod, mobileMoneyProvider) {
  const prov = String(mobileMoneyProvider || '').toUpperCase();
  if (prov.includes('ORANGE')) return 'om';
  if (prov.includes('MTN') || prov.includes('MOMO') || prov.includes('MPESA') || prov.includes('AIRTEL') || prov.includes('MOOV')) {
    return 'momo';
  }
  const pm = String(paymentMethod || '').toLowerCase();
  if (pm === 'card') return 'card';
  if (pm === 'mobile_money') return 'momo';
  return 'other';
}

async function mercyRequest(apiKey, method, endpoint, { body = null, idempotencyKey = null, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) {
    const err = new Error('Mercy Pay API key is not configured.');
    err.status = 400;
    err.code = 'mercy_pay_not_configured';
    throw err;
  }

  const headers = {
    Authorization: `Bearer ${cleanKey}`,
    Accept: 'application/json',
  };
  if (body !== null) {
    headers['Content-Type'] = 'application/json';
  }
  if (idempotencyKey && method.toUpperCase() === 'POST') {
    headers['Idempotency-Key'] = String(idempotencyKey).slice(0, 128);
  }

  const url = `${MERCY_PAY_BASE_URL}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;
  const res = await fetch(url, {
    method: method.toUpperCase(),
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }

  if (!res.ok) {
    const errObj = json?.error || {};
    const fieldErrors = errObj.errors && typeof errObj.errors === 'object'
      ? Object.values(errObj.errors).flat().join(' ')
      : '';
    const msg = fieldErrors || errObj.message || `Mercy Pay returned HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.code = errObj.code || 'mercy_pay_error';
    err.param = errObj.param || null;
    err.requestId = errObj.request_id || null;
    err.details = errObj.errors || null;
    throw err;
  }

  return json;
}

async function getAccount(apiKey) {
  const res = await mercyRequest(apiKey, 'GET', '/account');
  return res?.data || res;
}

async function getProviderStatus(apiKey) {
  const res = await mercyRequest(apiKey, 'GET', '/provider_status');
  return res?.data || res;
}

async function createDirectPayment(
  apiKey,
  {
    amount,
    currency = 'XAF',
    country = 'CMR',
    provider,
    phone,
    description,
    payer_name,
    payer_email,
    metadata,
    idempotencyKey,
  }
) {
  const payload = {
    amount: Math.round(Number(amount)),
    currency: String(currency || 'XAF').toUpperCase(),
    country: String(country || 'CMR').toUpperCase(),
    provider: resolveMercyProvider(provider, country),
    phone: normalizeMercyPhone(phone, country),
  };
  if (description) payload.description = String(description).slice(0, 255);
  if (payer_name) payload.payer_name = String(payer_name).slice(0, 120);
  if (payer_email) payload.payer_email = String(payer_email).slice(0, 160);
  if (metadata && typeof metadata === 'object') payload.metadata = metadata;

  const res = await mercyRequest(apiKey, 'POST', '/payments', {
    body: payload,
    idempotencyKey: idempotencyKey || crypto.randomUUID(),
  });
  return res?.data || res;
}

async function getPayment(apiKey, paymentId) {
  const res = await mercyRequest(apiKey, 'GET', `/payments/${encodeURIComponent(paymentId)}`);
  return res?.data || res;
}

async function listPayments(apiKey, { limit = 20 } = {}) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
  return mercyRequest(apiKey, 'GET', `/payments?limit=${safeLimit}`);
}

async function createCheckoutSession(
  apiKey,
  {
    amount,
    currency = 'XAF',
    description,
    payer_name,
    payer_email,
    payer_phone,
    payment_method_types,
    preferred_payment_method,
    allowed_countries,
    success_url,
    cancel_url,
    metadata,
    idempotencyKey,
  }
) {
  const payload = {
    amount: Math.round(Number(amount)),
    currency: String(currency || 'XAF').toUpperCase(),
  };
  if (description) payload.description = String(description).slice(0, 255);
  if (payer_name) payload.payer_name = String(payer_name).slice(0, 120);
  if (payer_email) payload.payer_email = String(payer_email).slice(0, 160);
  if (payer_phone) payload.payer_phone = normalizeMercyPhone(payer_phone);
  if (Array.isArray(payment_method_types) && payment_method_types.length > 0) {
    payload.payment_method_types = payment_method_types;
  }
  if (preferred_payment_method) payload.preferred_payment_method = preferred_payment_method;
  if (Array.isArray(allowed_countries) && allowed_countries.length > 0) {
    payload.allowed_countries = allowed_countries;
  }
  if (success_url) payload.success_url = success_url;
  if (cancel_url) payload.cancel_url = cancel_url;
  if (metadata && typeof metadata === 'object') payload.metadata = metadata;

  const res = await mercyRequest(apiKey, 'POST', '/checkout_sessions', {
    body: payload,
    idempotencyKey: idempotencyKey || crypto.randomUUID(),
  });
  return res?.data || res;
}

async function getCheckoutSession(apiKey, sessionId) {
  const res = await mercyRequest(apiKey, 'GET', `/checkout_sessions/${encodeURIComponent(sessionId)}`);
  return res?.data || res;
}

async function createPaymentLink(
  apiKey,
  {
    title,
    amount,
    currency = 'XAF',
    description,
    collect_phone = true,
    after_payment_message,
    metadata,
    idempotencyKey,
  }
) {
  const payload = {
    title: String(title || 'MAGIDA Payment').slice(0, 120),
    currency: String(currency || 'XAF').toUpperCase(),
    collect_phone: Boolean(collect_phone),
  };
  if (amount !== undefined && amount !== null && Number(amount) > 0) {
    payload.amount = Math.round(Number(amount));
    payload.pricing_mode = 'fixed';
  } else {
    payload.pricing_mode = 'flexible';
  }
  if (description) payload.description = String(description).slice(0, 255);
  if (after_payment_message) payload.after_payment_message = String(after_payment_message).slice(0, 255);
  if (metadata && typeof metadata === 'object') payload.metadata = metadata;

  const res = await mercyRequest(apiKey, 'POST', '/payment_links', {
    body: payload,
    idempotencyKey: idempotencyKey || crypto.randomUUID(),
  });
  return res?.data || res;
}

async function createRefund(apiKey, paymentId, { amount = null, reason = '', idempotencyKey } = {}) {
  const payload = {};
  if (amount !== null && amount !== undefined && Number(amount) > 0) {
    payload.amount = Math.round(Number(amount));
  }
  if (reason) payload.reason = String(reason).slice(0, 240);

  const res = await mercyRequest(apiKey, 'POST', `/payments/${encodeURIComponent(paymentId)}/refunds`, {
    body: payload,
    idempotencyKey: idempotencyKey || crypto.randomUUID(),
  });
  return res?.data || res;
}

async function createPayout(
  apiKey,
  {
    amount,
    currency = 'XAF',
    country = 'CMR',
    provider,
    phone,
    purpose,
    client_reference,
    metadata,
    idempotencyKey,
  }
) {
  const payload = {
    amount: Math.round(Number(amount)),
    currency: String(currency || 'XAF').toUpperCase(),
    destination: {
      type: 'mobile_money',
      country: String(country || 'CMR').toUpperCase(),
      provider: resolveMercyProvider(provider, country),
      phone: normalizeMercyPhone(phone, country),
    },
  };
  if (purpose) payload.purpose = String(purpose).slice(0, 200);
  if (client_reference) payload.client_reference = String(client_reference).slice(0, 120);
  if (metadata && typeof metadata === 'object') payload.metadata = metadata;

  const res = await mercyRequest(apiKey, 'POST', '/payouts', {
    body: payload,
    idempotencyKey: idempotencyKey || crypto.randomUUID(),
  });
  return res?.data || res;
}

async function listPayouts(apiKey, { limit = 20 } = {}) {
  return mercyRequest(apiKey, 'GET', `/payouts?limit=${Math.max(1, Math.min(100, Number(limit) || 20))}`);
}

async function listEvents(apiKey, { limit = 20 } = {}) {
  return mercyRequest(apiKey, 'GET', `/events?limit=${Math.max(1, Math.min(100, Number(limit) || 20))}`);
}

/**
 * Cryptographically verify Mercy Pay's `MercyPay-Signature` header (`t=...,v1=...`).
 * Supports multiple `v1` values during secret rotation and enforces a 5-minute replay window.
 */
function verifyWebhookSignature(rawBody, signatureHeader, webhookSecret, toleranceSec = 300) {
  const secret = String(webhookSecret || '').trim();
  const header = String(signatureHeader || '').trim();
  if (!secret || !header || typeof rawBody !== 'string') {
    return { ok: false, reason: 'missing_signature_or_secret' };
  }

  let timestamp = null;
  const signatures = [];
  for (const part of header.split(',')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === 't') timestamp = Number(v);
    else if (k === 'v1' && v) signatures.push(v);
  }

  if (!Number.isFinite(timestamp) || signatures.length === 0) {
    return { ok: false, reason: 'malformed_signature_header' };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - timestamp) > toleranceSec) {
    return { ok: false, reason: 'timestamp_out_of_tolerance' };
  }

  const signedPayload = `${timestamp}.${rawBody}`;
  const expected = crypto.createHmac('sha256', secret).update(signedPayload, 'utf8').digest('hex');
  const expectedBuf = Buffer.from(expected, 'hex');

  for (const sig of signatures) {
    if (!/^[a-fA-F0-9]+$/.test(sig) || sig.length !== expected.length) continue;
    const sigBuf = Buffer.from(sig, 'hex');
    if (sigBuf.length === expectedBuf.length && crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return { ok: true, timestamp };
    }
  }

  return { ok: false, reason: 'signature_mismatch' };
}

module.exports = {
  MERCY_PAY_BASE_URL,
  detectKeyMode,
  maskApiKey,
  normalizeMercyPhone,
  resolveMercyProvider,
  mapMercyProviderToMagidaMethod,
  mercyRequest,
  getAccount,
  getProviderStatus,
  createDirectPayment,
  getPayment,
  listPayments,
  createCheckoutSession,
  getCheckoutSession,
  createPaymentLink,
  createRefund,
  createPayout,
  listPayouts,
  listEvents,
  verifyWebhookSignature,
};
