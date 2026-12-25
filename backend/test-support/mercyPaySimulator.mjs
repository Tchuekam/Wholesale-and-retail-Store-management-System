/**
 * A local stand-in for the Mercy Pay REST API, for tests only.
 *
 * It answers the endpoints lib/mercyPay.js calls, with the response shapes the
 * routes read, keeps every payment in memory, and records each request (path,
 * method, which API key, Idempotency-Key, body) so a test can check what the
 * hub actually sent. Tests move payments along with complete() and fail(),
 * the way a customer approving or declining on their phone would.
 *
 * It does not prove the real gateway behaves like this: run test-mercy-pay.mjs
 * with MERCY_PAY_API_KEY set to a sandbox key for that.
 */

import http from 'node:http';
import crypto from 'node:crypto';

export async function startMercyPaySimulator({ keys = [] } = {}) {
  const validKeys = new Set(keys);
  const payments = new Map();
  const sessions = new Map();
  const idempotent = new Map();
  const requests = [];
  let down = false;

  const id = (prefix) => `${prefix}_sim_${crypto.randomBytes(6).toString('hex')}`;
  const fees = (amount) => {
    const fee = Math.round(amount * 0.035);
    return { fee_amount: fee, net_amount: amount - fee };
  };

  function send(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  }
  function fail(res, status, code, message, errors) {
    send(res, status, { error: { code, message, ...(errors ? { errors } : {}), request_id: id('req') } });
  }

  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    const url = new URL(req.url, 'http://sim');
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const apiKey = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    requests.push({ method: req.method, path, apiKey, idempotencyKey: req.headers['idempotency-key'] || null, body });

    if (down) return fail(res, 503, 'service_unavailable', 'Mercy Pay is temporarily unavailable.');
    if (!validKeys.has(apiKey)) return fail(res, 401, 'invalid_api_key', 'Invalid API key provided.');

    const idemKey = req.method === 'POST' && req.headers['idempotency-key'] ? `${apiKey}:${path}:${req.headers['idempotency-key']}` : null;
    if (idemKey && idempotent.has(idemKey)) return send(res, 200, { data: idempotent.get(idemKey) });
    const created = (obj) => {
      if (idemKey) idempotent.set(idemKey, obj);
      return send(res, 201, { data: obj });
    };

    if (req.method === 'GET' && path === '/account') {
      return send(res, 200, {
        data: {
          merchant: { id: 'mer_sim', name: 'Simulated Merchant', status: 'active', kyc_status: 'verified', country: 'CMR' },
          wallets: [{ currency: 'XAF', available_balance: 125000, pending_balance: 5000 }],
          fees: { collection_percent: 3.5 },
        },
      });
    }
    if (req.method === 'GET' && path === '/provider_status') {
      return send(res, 200, {
        data: {
          overall: 'operational',
          countries: [
            {
              code: 'CMR',
              operators: [
                { code: 'MTN_MOMO_CMR', label: 'MTN Mobile Money', status: 'operational', status_label: 'Operational' },
                { code: 'ORANGE_CMR', label: 'Orange Money', status: 'operational', status_label: 'Operational' },
              ],
            },
          ],
        },
      });
    }
    if (req.method === 'POST' && path === '/payments') {
      const errors = {};
      if (!Number.isInteger(body?.amount) || body.amount < 100) errors.amount = ['The amount must be at least 100.'];
      if (!/^237[0-9]{9}$/.test(String(body?.phone || ''))) errors.phone = ['The phone must be a Cameroon number.'];
      if (!['MTN_MOMO_CMR', 'ORANGE_CMR'].includes(body?.provider)) errors.provider = ['Unsupported provider.'];
      if (Object.keys(errors).length) return fail(res, 422, 'validation_error', 'The given data was invalid.', errors);
      const p = {
        id: id('pay'),
        object: 'payment',
        status: 'pending',
        amount: body.amount,
        currency: body.currency,
        ...fees(body.amount),
        payment_method: 'mobile_money',
        mobile_money_provider: body.provider,
        mobile_money_country: body.country,
        livemode: apiKey.startsWith('mp_live_'),
        metadata: body.metadata || {},
      };
      payments.set(p.id, p);
      return created(p);
    }
    let m = path.match(/^\/payments\/([^/]+)$/);
    if (req.method === 'GET' && m) {
      const p = payments.get(decodeURIComponent(m[1]));
      return p ? send(res, 200, { data: p }) : fail(res, 404, 'not_found', 'No such payment.');
    }
    m = path.match(/^\/payments\/([^/]+)\/refunds$/);
    if (req.method === 'POST' && m) {
      const p = payments.get(decodeURIComponent(m[1]));
      if (!p) return fail(res, 404, 'not_found', 'No such payment.');
      if (p.status !== 'succeeded') return fail(res, 400, 'payment_not_refundable', 'Only succeeded payments can be refunded.');
      const amount = body?.amount ?? p.amount;
      return created({ id: id('re'), object: 'refund', status: 'succeeded', amount, payment: p.id });
    }
    if (req.method === 'POST' && path === '/checkout_sessions') {
      const s = {
        id: id('cs'),
        object: 'checkout_session',
        status: 'open',
        amount: body.amount,
        currency: body.currency,
        checkout_url: '',
        payment: null,
        livemode: apiKey.startsWith('mp_live_'),
        metadata: body.metadata || {},
      };
      s.checkout_url = `https://mercy-pay.com/checkout/${s.id}`;
      sessions.set(s.id, s);
      return created(s);
    }
    m = path.match(/^\/checkout_sessions\/([^/]+)$/);
    if (req.method === 'GET' && m) {
      const s = sessions.get(decodeURIComponent(m[1]));
      return s ? send(res, 200, { data: s }) : fail(res, 404, 'not_found', 'No such checkout session.');
    }
    if (req.method === 'POST' && path === '/payment_links') {
      const l = { id: id('plink'), object: 'payment_link', active: true, amount: body.amount, currency: body.currency };
      l.url = `https://mercy-pay.com/pay/${l.id}`;
      return created(l);
    }
    if (req.method === 'POST' && path === '/payouts') {
      const d = body?.destination || {};
      if (!/^237[0-9]{9}$/.test(String(d.phone || ''))) {
        return fail(res, 422, 'validation_error', 'The given data was invalid.', { 'destination.phone': ['Invalid phone.'] });
      }
      return created({ id: id('po'), object: 'payout', status: 'pending', amount: body.amount, currency: body.currency, destination: d });
    }
    return fail(res, 404, 'not_found', `No route ${req.method} ${path}`);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  return {
    baseUrl,
    requests,
    payments,
    sessions,
    addKey: (k) => validKeys.add(k),
    setDown: (v) => {
      down = Boolean(v);
    },
    /** Customer approves: a payment succeeds, or a checkout session is paid. */
    complete(gatewayId, { amount } = {}) {
      if (payments.has(gatewayId)) {
        const p = payments.get(gatewayId);
        Object.assign(p, { status: 'succeeded' }, amount ? { amount, ...fees(amount) } : {});
        return p;
      }
      const s = sessions.get(gatewayId);
      if (!s) throw new Error(`simulator: unknown id ${gatewayId}`);
      const paid = amount ?? s.amount;
      const p = {
        id: id('pay'),
        object: 'payment',
        status: 'succeeded',
        amount: paid,
        currency: s.currency,
        ...fees(paid),
        payment_method: 'mobile_money',
        mobile_money_provider: 'MTN_MOMO_CMR',
        checkout_session: s.id,
        metadata: s.metadata,
      };
      payments.set(p.id, p);
      Object.assign(s, { status: 'complete', payment: p });
      return p;
    },
    /** Customer declines or the operator rejects it. */
    fail(gatewayId, reason = 'insufficient_funds') {
      const p = payments.get(gatewayId);
      if (!p) throw new Error(`simulator: unknown payment ${gatewayId}`);
      Object.assign(p, { status: 'failed', failure_reason: reason });
      return p;
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
