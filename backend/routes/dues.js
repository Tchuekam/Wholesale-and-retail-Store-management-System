/**
 * MAGIDA DUES & CREDIT LEDGER API
 *
 * Tracks both:
 *   - Supplier Payables (`due_type = 'payable'`): amounts the store owes suppliers / landlords / bills
 *   - Customer Receivables (`due_type = 'receivable'`): amounts credit customers owe the store
 *
 * Routes:
 *   GET    /api/dues                 — List dues with filter (type, status, q) + KPI totals
 *   POST   /api/dues                 — Create a manual due (with optional initial payment)
 *   GET    /api/dues/:id             — Get single due with full settlement payment history
 *   POST   /api/dues/:id/payments    — Record a partial or full settlement payment atomically
 *   DELETE /api/dues/:id             — Cancel or delete a due
 */

const express = require('express');
const crypto = require('crypto');
const pool = require('../db');
const { requireAuth, requireManager } = require('../middleware/auth');
const { wrapRouter, parsePositiveInt, isValidIsoDate } = require('../middleware/asyncHandler');
const { STORE_TZ, sqlStoreToday } = require('../lib/storeTime');

const router = express.Router();

const MAX_MONEY = 999999999.99;

function clampMoney(v, fallback = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(Math.round(n * 100) / 100, MAX_MONEY));
}

function cleanStr(v, max) {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim().slice(0, max);
  return s || null;
}

// GET /api/dues?type=payable|receivable|all&status=open|paid|overdue|all&q=&limit=
router.get('/', requireAuth, requireManager, async (req, res) => {
  const storeId = req.user.store_id;
  const type = String(req.query.type || 'all').toLowerCase();
  const status = String(req.query.status || 'all').toLowerCase();
  const q = cleanStr(String(req.query.q || ''), 80);
  const limit = Math.max(1, Math.min(Math.floor(Number(req.query.limit) || 100), 250));

  const filters = ['d.store_id = $1', `d.status <> 'cancelled'`];
  const params = [storeId];

  if (type === 'payable' || type === 'receivable') {
    params.push(type);
    filters.push(`d.due_type = $${params.length}`);
  }

  if (status === 'open') {
    filters.push(`d.status IN ('unpaid', 'partial')`);
  } else if (status === 'paid') {
    filters.push(`d.status = 'paid'`);
  } else if (status === 'overdue') {
    filters.push(`d.status IN ('unpaid', 'partial') AND d.due_date IS NOT NULL AND d.due_date < ${sqlStoreToday()}`);
  }

  if (q) {
    params.push(`%${q.toLowerCase()}%`);
    filters.push(
      `(lower(d.party_name) LIKE $${params.length} OR lower(COALESCE(d.reference, '')) LIKE $${params.length} OR lower(COALESCE(d.party_phone, '')) LIKE $${params.length})`
    );
  }

  const listParams = [...params, limit];

  try {
    const [listRes, summaryRes] = await Promise.all([
      pool.query(
        `SELECT d.*,
                s.name AS supplier_name,
                c.name AS customer_name,
                u.name AS created_by_name,
                (SELECT COUNT(*) FROM due_payments dp WHERE dp.due_id = d.id) AS payment_count,
                (SELECT MAX(dp.paid_at) FROM due_payments dp WHERE dp.due_id = d.id) AS last_paid_at
         FROM dues d
         LEFT JOIN suppliers s ON s.id = d.supplier_id
         LEFT JOIN customers c ON c.id = d.customer_id
         LEFT JOIN users u ON u.id = d.created_by
         WHERE ${filters.join(' AND ')}
         ORDER BY
           CASE WHEN d.status IN ('unpaid', 'partial') THEN 0 ELSE 1 END ASC,
           CASE WHEN d.due_date IS NOT NULL AND d.due_date < ${sqlStoreToday()} AND d.status IN ('unpaid', 'partial') THEN 0 ELSE 1 END ASC,
           d.due_date ASC NULLS LAST,
           d.created_at DESC
         LIMIT $${listParams.length}`,
        listParams
      ),
      pool.query(
        `SELECT
           COALESCE(SUM(balance_due) FILTER (WHERE due_type = 'payable' AND status IN ('unpaid', 'partial')), 0) AS total_payable_open,
           COUNT(*) FILTER (WHERE due_type = 'payable' AND status IN ('unpaid', 'partial')) AS payable_open_count,
           COALESCE(SUM(balance_due) FILTER (WHERE due_type = 'receivable' AND status IN ('unpaid', 'partial')), 0) AS total_receivable_open,
           COUNT(*) FILTER (WHERE due_type = 'receivable' AND status IN ('unpaid', 'partial')) AS receivable_open_count,
           COALESCE(SUM(balance_due) FILTER (WHERE status IN ('unpaid', 'partial') AND due_date IS NOT NULL AND due_date < ${sqlStoreToday()}), 0) AS overdue_amount,
           COUNT(*) FILTER (WHERE status IN ('unpaid', 'partial') AND due_date IS NOT NULL AND due_date < ${sqlStoreToday()}) AS overdue_count
         FROM dues
         WHERE store_id = $1 AND status <> 'cancelled'`,
        [storeId]
      ),
    ]);

    const paidMonthRes = await pool
      .query(
        `SELECT COALESCE(SUM(dp.amount), 0) AS paid_this_month
         FROM due_payments dp
         JOIN dues d ON d.id = dp.due_id
         WHERE dp.store_id = $1
           AND d.status <> 'cancelled'
           AND (dp.paid_at AT TIME ZONE '${STORE_TZ}') >= date_trunc('month', now() AT TIME ZONE '${STORE_TZ}')`,
        [storeId]
      )
      .catch(() => ({ rows: [{ paid_this_month: 0 }] }));

    const s = summaryRes.rows[0] || {};
    res.json({
      dues: listRes.rows,
      summary: {
        total_payable_open: Number(s.total_payable_open || 0),
        payable_open_count: Number(s.payable_open_count || 0),
        total_receivable_open: Number(s.total_receivable_open || 0),
        receivable_open_count: Number(s.receivable_open_count || 0),
        overdue_amount: Number(s.overdue_amount || 0),
        overdue_count: Number(s.overdue_count || 0),
        paid_this_month: Number(paidMonthRes.rows[0]?.paid_this_month || 0),
      },
    });
  } catch (err) {
    if (err?.code === '42P01') {
      return res.json({
        dues: [],
        summary: {
          total_payable_open: 0,
          payable_open_count: 0,
          total_receivable_open: 0,
          receivable_open_count: 0,
          overdue_amount: 0,
          overdue_count: 0,
          paid_this_month: 0,
        },
      });
    }
    throw err;
  }
});

// POST /api/dues — Create a new payable or receivable due
router.post('/', requireAuth, requireManager, async (req, res) => {
  const storeId = req.user.store_id;
  const userId = req.user.id;
  const body = req.body || {};

  const dueType = body.due_type === 'receivable' ? 'receivable' : 'payable';
  const partyName = cleanStr(body.party_name, 120);
  if (!partyName) return res.status(400).json({ error: 'Supplier or customer name is required' });

  const totalAmount = clampMoney(body.total_amount, 0);
  if (totalAmount <= 0) return res.status(400).json({ error: 'Total amount must be greater than 0' });

  const initialPaid = Math.min(clampMoney(body.amount_paid, 0), totalAmount);
  const balanceDue = clampMoney(totalAmount - initialPaid, 0);
  const status = balanceDue <= 0 ? 'paid' : initialPaid > 0 ? 'partial' : 'unpaid';
  const partyPhone = cleanStr(body.party_phone, 40);
  const reference = cleanStr(body.reference, 80);
  const note = cleanStr(body.note, 300);
  const dueDate = isValidIsoDate(body.due_date) ? String(body.due_date).trim() : null;
  const paymentMethod = ['cash', 'momo', 'om', 'card', 'other'].includes(body.payment_method)
    ? body.payment_method
    : 'cash';
  const clientLocalId = cleanStr(body.local_id, 128) || cleanStr(req.headers['x-idempotency-key'], 128) || null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (clientLocalId) {
      const existingDue = await client.query(
        'SELECT * FROM dues WHERE store_id = $1 AND local_id = $2 LIMIT 1',
        [storeId, clientLocalId]
      );
      if (existingDue.rows[0]) {
        await client.query('COMMIT');
        return res.status(200).json(existingDue.rows[0]);
      }
    }

    let supplierId = parsePositiveInt(body.supplier_id);
    let customerId = parsePositiveInt(body.customer_id);
    if (supplierId) {
      const ok = await client.query(`SELECT id FROM suppliers WHERE id = $1 AND store_id = $2`, [supplierId, storeId]);
      if (!ok.rows[0]) supplierId = null;
    }
    if (customerId) {
      const ok = await client.query(`SELECT id FROM customers WHERE id = $1 AND store_id = $2`, [customerId, storeId]);
      if (!ok.rows[0]) customerId = null;
    }

    const ins = await client.query(
      `INSERT INTO dues
         (local_id, store_id, due_type, party_name, party_phone, supplier_id, customer_id,
          reference, total_amount, amount_paid, balance_due, status, due_date, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING *`,
      [
        clientLocalId || crypto.randomUUID(),
        storeId,
        dueType,
        partyName,
        partyPhone,
        supplierId,
        customerId,
        reference,
        totalAmount,
        initialPaid,
        balanceDue,
        status,
        dueDate,
        note,
        userId,
      ]
    );
    const created = ins.rows[0];

    if (initialPaid > 0) {
      await client.query(
        `INSERT INTO due_payments (store_id, due_id, amount, payment_method, reference, note, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [storeId, created.id, initialPaid, paymentMethod, reference, 'Initial payment', userId]
      );
    }

    await client.query('COMMIT');
    res.status(201).json(created);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

// GET /api/dues/:id — Due detail + payment history
router.get('/:id', requireAuth, requireManager, async (req, res) => {
  const dueId = parsePositiveInt(req.params.id);
  if (!dueId) return res.status(400).json({ error: 'Invalid due ID' });

  const dueRes = await pool.query(
    `SELECT d.*, s.name AS supplier_name, c.name AS customer_name, u.name AS created_by_name
     FROM dues d
     LEFT JOIN suppliers s ON s.id = d.supplier_id
     LEFT JOIN customers c ON c.id = d.customer_id
     LEFT JOIN users u ON u.id = d.created_by
     WHERE d.id = $1 AND d.store_id = $2`,
    [dueId, req.user.store_id]
  );
  if (!dueRes.rows[0]) return res.status(404).json({ error: 'Due record not found' });

  const paymentsRes = await pool.query(
    `SELECT dp.*, u.name AS recorded_by_name
     FROM due_payments dp
     LEFT JOIN users u ON u.id = dp.created_by
     WHERE dp.due_id = $1 AND dp.store_id = $2
     ORDER BY dp.paid_at DESC`,
    [dueId, req.user.store_id]
  );

  res.json({
    ...dueRes.rows[0],
    payments: paymentsRes.rows,
  });
});

// POST /api/dues/:id/payments — Record a partial or full payment against a due
router.post('/:id/payments', requireAuth, requireManager, async (req, res) => {
  const dueId = parsePositiveInt(req.params.id);
  if (!dueId) return res.status(400).json({ error: 'Invalid due ID' });

  const storeId = req.user.store_id;
  const userId = req.user.id;
  const rawAmt = clampMoney(req.body?.amount, 0);
  if (rawAmt <= 0) return res.status(400).json({ error: 'Payment amount must be greater than 0' });

  const paymentMethod = ['cash', 'momo', 'om', 'card', 'other'].includes(req.body?.payment_method)
    ? req.body.payment_method
    : 'cash';
  const reference = cleanStr(req.body?.reference, 80);
  const note = cleanStr(req.body?.note, 240);
  const paymentLocalId =
    cleanStr(req.body?.local_id, 128) || cleanStr(req.headers['x-idempotency-key'], 128) || null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const dueRes = await client.query(
      `SELECT * FROM dues WHERE id = $1 AND store_id = $2 FOR UPDATE`,
      [dueId, storeId]
    );
    const due = dueRes.rows[0];
    if (!due) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Due record not found' });
    }

    // Idempotency guard for offline retries / double-clicks on due settlements
    if (paymentLocalId) {
      const existingPay = await client.query(
        'SELECT * FROM due_payments WHERE store_id = $1 AND local_id = $2 LIMIT 1',
        [storeId, paymentLocalId]
      );
      if (existingPay.rows[0]) {
        await client.query('COMMIT');
        return res.status(200).json({ ok: true, due, payment: existingPay.rows[0], idempotent: true });
      }
    }

    if (due.status === 'paid' || due.status === 'cancelled') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'This due is already settled or cancelled' });
    }

    const currentBalance = clampMoney(due.balance_due, 0);
    const appliedAmount = Math.min(rawAmt, currentBalance);
    if (appliedAmount <= 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Balance is already zero' });
    }

    const nextPaid = clampMoney(Number(due.amount_paid || 0) + appliedAmount, 0);
    const nextBalance = clampMoney(Math.max(0, Number(due.total_amount || 0) - nextPaid), 0);
    const nextStatus = nextBalance <= 0.005 ? 'paid' : 'partial';

    const payIns = await client.query(
      `INSERT INTO due_payments (store_id, due_id, local_id, amount, payment_method, reference, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [storeId, dueId, paymentLocalId, appliedAmount, paymentMethod, reference, note, userId]
    );

    const upd = await client.query(
      `UPDATE dues
       SET amount_paid = $1, balance_due = $2, status = $3, updated_at = now()
       WHERE id = $4 AND store_id = $5
       RETURNING *`,
      [nextPaid, nextBalance <= 0.005 ? 0 : nextBalance, nextStatus, dueId, storeId]
    );

    await client.query(
      `INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, $3, $4)`,
      [
        storeId,
        userId,
        'due_payment_recorded',
        JSON.stringify({
          due_id: dueId,
          due_type: due.due_type,
          party_name: due.party_name,
          amount: appliedAmount,
          payment_method: paymentMethod,
          remaining_balance: nextBalance <= 0.005 ? 0 : nextBalance,
          status: nextStatus,
        }),
      ]
    );

    await client.query('COMMIT');
    res.status(201).json({
      ok: true,
      due: upd.rows[0],
      payment: payIns.rows[0],
    });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505' && paymentLocalId) {
      const existingPay = await pool.query(
        'SELECT * FROM due_payments WHERE store_id = $1 AND local_id = $2 LIMIT 1',
        [storeId, paymentLocalId]
      );
      const latestDue = await pool.query('SELECT * FROM dues WHERE id = $1 AND store_id = $2', [dueId, storeId]);
      if (existingPay.rows[0] && latestDue.rows[0]) {
        return res.status(200).json({ ok: true, due: latestDue.rows[0], payment: existingPay.rows[0], idempotent: true });
      }
    }
    throw err;
  } finally {
    client.release();
  }
});

// DELETE /api/dues/:id — Soft-cancel an unpaid/partial due (settled dues cannot be cancelled)
router.delete('/:id', requireAuth, requireManager, async (req, res) => {
  const dueId = parsePositiveInt(req.params.id);
  if (!dueId) return res.status(400).json({ error: 'Invalid due ID' });
  const cur = await pool.query('SELECT id, status, party_name, total_amount FROM dues WHERE id = $1 AND store_id = $2', [
    dueId,
    req.user.store_id,
  ]);
  if (!cur.rows[0]) return res.status(404).json({ error: 'Due record not found' });
  if (cur.rows[0].status === 'paid') {
    return res.status(409).json({ error: 'Settled dues cannot be cancelled.' });
  }
  const { rows } = await pool.query(
    `UPDATE dues SET status = 'cancelled', updated_at = now() WHERE id = $1 AND store_id = $2 AND status <> 'paid' RETURNING id`,
    [dueId, req.user.store_id]
  );
  if (!rows[0]) {
    return res.status(409).json({ error: 'Settled dues cannot be cancelled.' });
  }
  pool
    .query(
      `INSERT INTO audit_logs (store_id, user_id, action, details) VALUES ($1, $2, 'due_cancelled', $3)`,
      [req.user.store_id, req.user.id, JSON.stringify({ due_id: dueId, party_name: cur.rows[0].party_name, total_amount: cur.rows[0].total_amount })]
    )
    .catch(() => {});
  res.json({ ok: true, id: rows[0].id });
});

module.exports = wrapRouter(router);
