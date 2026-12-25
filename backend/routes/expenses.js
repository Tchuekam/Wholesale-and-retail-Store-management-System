const express = require('express');
const crypto = require('crypto');
const pool = require('../db');
const { requireAuth, requireUserSession, requireManager } = require('../middleware/auth');
const { wrapRouter, parsePositiveInt, isValidIsoDate } = require('../middleware/asyncHandler');

const router = express.Router();

const { STORE_TZ: TZ } = require('../lib/storeTime');
const localDate = (col) => `(${col} AT TIME ZONE '${TZ}')::date`;
const today = () => `(now() AT TIME ZONE '${TZ}')::date`;

const text = (v, max) => {
  if (typeof v !== 'string') return null;
  const cleaned = v.replace(/\s+/g, ' ').trim().slice(0, max);
  return cleaned || null;
};
const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

const MAX_MONEY = 999999999.99;

// GET /api/expenses?from=&to=&limit=&offset=
router.get('/', requireAuth, requireManager, async (req, res) => {
  try {
    const limit = Math.max(1, Math.min(Math.floor(num(req.query.limit, 50)), 200));
    const offset = Math.max(0, Math.floor(num(req.query.offset, 0)));

    const filters = ['e.store_id = $1'];
    const params = [req.user.store_id];

    if (req.query.from) {
      if (!isValidIsoDate(String(req.query.from))) return res.status(400).json({ error: 'Invalid from date (expected YYYY-MM-DD)' });
      params.push(String(req.query.from).trim());
      filters.push(`${localDate('e.created_at')} >= $${params.length}`);
    }
    if (req.query.to) {
      if (!isValidIsoDate(String(req.query.to))) return res.status(400).json({ error: 'Invalid to date (expected YYYY-MM-DD)' });
      params.push(String(req.query.to).trim());
      filters.push(`${localDate('e.created_at')} <= $${params.length}`);
    }

    const where = filters.join(' AND ');
    params.push(limit, offset);

    const [list, totals] = await Promise.all([
      pool.query(
        `SELECT e.*, COALESCE(u.name, 'Staff') AS seller_name
         FROM expenses e
         LEFT JOIN users u ON u.id = e.seller_id
         WHERE ${where}
         ORDER BY e.created_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      ),
      pool.query(
        `SELECT COUNT(*) AS total_count, COALESCE(SUM(amount), 0) AS total_amount
         FROM expenses e
         WHERE ${where}`,
        params.slice(0, params.length - 2)
      ),
    ]);

    res.json({
      expenses: list.rows,
      total_count: parseInt(totals.rows[0].total_count, 10),
      total_amount: Number(totals.rows[0].total_amount),
      limit,
      offset,
    });
  } catch (err) {
    console.error('List expenses error:', err);
    res.status(500).json({ error: 'Failed to list expenses' });
  }
});

// POST /api/expenses — Record an operational expense (e.g. generator fuel, bags)
router.post('/', requireAuth, requireUserSession, async (req, res) => {
  try {
    const { local_id, category, amount, description, created_at } = req.body;
    const expenseCategory = text(category, 60) || 'General';
    const rawAmount = num(amount, 0);
    const expenseAmount = Math.max(0, Math.min(Math.round(rawAmount * 100) / 100, MAX_MONEY));
    if (expenseAmount <= 0) {
      return res.status(400).json({ error: 'Expense amount must be greater than 0' });
    }

    const parsedCreatedAt = created_at ? new Date(created_at) : new Date();
    const createdAtIso = Number.isFinite(parsedCreatedAt.getTime())
      ? parsedCreatedAt.toISOString()
      : new Date().toISOString();

    const localId = text(local_id, 128) || text(req.headers['x-idempotency-key'], 128) || crypto.randomUUID();

    // Idempotent insert scoped to this store: never overwrites an existing
    // expense (preventing sellers from tampering with admin expenses via local_id)
    // and never collides across stores.
    const { rows } = await pool.query(
      `INSERT INTO expenses (local_id, store_id, category, amount, description, seller_id, created_at, synced_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now())
       ON CONFLICT (store_id, local_id) WHERE local_id IS NOT NULL DO NOTHING
       RETURNING *`,
      [
        localId,
        req.user.store_id,
        expenseCategory,
        expenseAmount,
        text(description, 300),
        req.user.id,
        createdAtIso,
      ]
    );

    if (rows[0]) {
      return res.status(201).json(rows[0]);
    }

    const existing = await pool.query(
      'SELECT * FROM expenses WHERE store_id = $1 AND local_id = $2 LIMIT 1',
      [req.user.store_id, localId]
    );
    if (existing.rows[0]) {
      return res.status(200).json(existing.rows[0]);
    }
    return res.status(409).json({ error: 'Duplicate expense identifier' });
  } catch (err) {
    console.error('Create expense error:', err);
    res.status(500).json({ error: 'Failed to record expense' });
  }
});

// DELETE /api/expenses/:id
router.delete('/:id', requireAuth, requireManager, async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid expense ID' });
  try {
    const { rows } = await pool.query(
      `DELETE FROM expenses WHERE id = $1 AND store_id = $2 RETURNING id`,
      [id, req.user.store_id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Expense not found' });
    res.json({ ok: true, id: rows[0].id });
  } catch (err) {
    console.error('Delete expense error:', err);
    res.status(500).json({ error: 'Failed to delete expense' });
  }
});

module.exports = wrapRouter(router);
