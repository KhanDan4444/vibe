/**
 * Platform admin: create sales accounts and see the gyms each one registered.
 */

const express = require('express');
const bcrypt = require('bcrypt');
const router = express.Router();
const db = require('../config/db');
const auth = require('../middleware/auth');
const adminCheck = require('../middleware/adminCheck');
const { validateBody, validateParams } = require('../middleware/validate');
const { createSalesSchema, updateSalesCommissionSchema, updateSalesPayoutSchema, updateSalesAccountSchema, updateSalesPaymentStatusSchema, idParamSchema, salesGymParamsSchema, salesGymPaymentParamsSchema } = require('../validation/schemas');
const { ROLES } = require('../utils/roles');
const { listSalesAccounts, listSalesGyms, listSalesGymPayments } = require('../utils/salesStats');

router.use(auth, adminCheck);

router.get('/', async (req, res, next) => {
  try {
    const sales = await listSalesAccounts();
    res.json({ sales });
  } catch (error) {
    next(error);
  }
});

router.post('/', validateBody(createSalesSchema), async (req, res, next) => {
  const { name, phone, username, password, commission_percent, monthly_commission_percent } = req.body;
  try {
    const hashedPassword = await bcrypt.hash(password, 10);
    const result = await db.query(
      `
      INSERT INTO Users (name, username, password, phone, role, gym_id, commission_percent, monthly_commission_percent)
      VALUES ($1, $2, $3, $4, $5, NULL, $6, $7)
      RETURNING id, name, username, phone, role, commission_percent, monthly_commission_percent
      `,
      [name.trim(), username, hashedPassword, phone, ROLES.SALES, commission_percent, monthly_commission_percent]
    );
    const sales = result.rows[0];
    sales.commission_percent = Number(sales.commission_percent);
    sales.monthly_commission_percent = Number(sales.monthly_commission_percent);
    res.status(201).json({ sales });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(400).json({ error: 'Username is already in use.' });
    }
    next(error);
  }
});

router.get('/:id', validateParams(idParamSchema), async (req, res, next) => {
  try {
    const userResult = await db.query(
      `
      SELECT id, name, username, phone, role, is_active, commission_percent, monthly_commission_percent
      FROM Users
      WHERE id = $1 AND role = $2
      `,
      [req.params.id, ROLES.SALES]
    );
    const sales = userResult.rows[0];
    if (!sales) {
      return res.status(404).json({ error: 'Sales account not found.' });
    }
    sales.is_active = sales.is_active !== false;
    sales.commission_percent = sales.commission_percent == null ? null : Number(sales.commission_percent);
    sales.monthly_commission_percent = sales.monthly_commission_percent == null
      ? null
      : Number(sales.monthly_commission_percent);
    const stats = await listSalesGyms(sales.id);
    res.json({ sales, ...stats });
  } catch (error) {
    next(error);
  }
});

router.patch('/:id/account', validateParams(idParamSchema), validateBody(updateSalesAccountSchema), async (req, res, next) => {
  const { name, phone, username, password: nextPassword, is_active: isActive } = req.body;
  try {
    const current = await db.query(
      'SELECT id FROM Users WHERE id = $1 AND role = $2',
      [req.params.id, ROLES.SALES]
    );
    if (!current.rows[0]) {
      return res.status(404).json({ error: 'Sales account not found.' });
    }
    const hashed = nextPassword ? await bcrypt.hash(nextPassword, 10) : null;
    const result = await db.query(
      `
      UPDATE Users
      SET name = $1,
          phone = $2,
          username = $3,
          is_active = $4,
          password = COALESCE($5, password),
          password_changed_at = CASE WHEN $5 IS NOT NULL THEN CURRENT_TIMESTAMP ELSE password_changed_at END
      WHERE id = $6 AND role = $7
      RETURNING id, name, username, phone, role, is_active, commission_percent, monthly_commission_percent
      `,
      [name, phone, username, isActive, hashed, req.params.id, ROLES.SALES]
    );
    const sales = result.rows[0];
    sales.is_active = sales.is_active !== false;
    sales.commission_percent = sales.commission_percent == null ? null : Number(sales.commission_percent);
    sales.monthly_commission_percent = sales.monthly_commission_percent == null
      ? null
      : Number(sales.monthly_commission_percent);
    res.json({ sales });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(400).json({ error: 'Username is already in use.' });
    }
    next(error);
  }
});

router.get('/:id/gyms/:gymId/payments', validateParams(salesGymParamsSchema), async (req, res, next) => {
  try {
    const history = await listSalesGymPayments(req.params.id, req.params.gymId);
    if (!history) return res.status(404).json({ error: 'Gym not found.' });
    res.json(history);
  } catch (error) {
    next(error);
  }
});

router.patch(
  '/:id/gyms/:gymId/payments/:paymentId',
  validateParams(salesGymPaymentParamsSchema),
  validateBody(updateSalesPaymentStatusSchema),
  async (req, res, next) => {
    try {
      const history = await listSalesGymPayments(req.params.id, req.params.gymId);
      if (!history) return res.status(404).json({ error: 'Gym not found.' });
      const result = await db.query(
        `
        UPDATE SaaSPayments
        SET sales_payout_status = $1
        WHERE id = $2 AND gym_id = $3
        RETURNING id
        `,
        [req.body.status, req.params.paymentId, req.params.gymId]
      );
      if (result.rowCount === 0) {
        return res.status(404).json({ error: 'Payment not found.' });
      }
      res.json({ id: result.rows[0].id, status: req.body.status });
    } catch (error) {
      next(error);
    }
  }
);

router.patch('/:id/payout', validateParams(idParamSchema), validateBody(updateSalesPayoutSchema), async (req, res, next) => {
  const { gym_id, part, status } = req.body;
  try {
    const owned = await db.query(
      `
      SELECT g.id
      FROM Gyms g
      JOIN Users u ON u.id = g.registered_by_user_id AND u.role = $3
      WHERE g.id = $1
        AND g.registered_by_user_id = $2
        AND g.deleted_at IS NULL
      `,
      [gym_id, req.params.id, ROLES.SALES]
    );
    if (!owned.rows[0]) {
      return res.status(404).json({ error: 'Gym not found.' });
    }
    const result = await db.query(
      `
      UPDATE SaaSPayments
      SET sales_payout_status = $1
      WHERE id IN (
        SELECT id
        FROM (
          SELECT id, ROW_NUMBER() OVER (ORDER BY date ASC, id ASC) AS n
          FROM SaaSPayments
          WHERE gym_id = $2
        ) ranked
        WHERE ($3 = 'signup' AND n = 1)
           OR ($3 = 'renewal' AND n > 1)
      )
      RETURNING id
      `,
      [status, gym_id, part]
    );
    if (result.rowCount === 0) {
      return res.status(400).json({ error: 'No payment to mark.' });
    }
    res.json({ gym_id, part, status, updated: result.rowCount });
  } catch (error) {
    next(error);
  }
});

router.patch('/:id', validateParams(idParamSchema), validateBody(updateSalesCommissionSchema), async (req, res, next) => {
  try {
    const result = await db.query(
      `
      UPDATE Users
      SET commission_percent = $1,
          monthly_commission_percent = $2
      WHERE id = $3 AND role = $4
      RETURNING id, name, username, phone, role, commission_percent, monthly_commission_percent
      `,
      [req.body.commission_percent, req.body.monthly_commission_percent, req.params.id, ROLES.SALES]
    );
    const sales = result.rows[0];
    if (!sales) {
      return res.status(404).json({ error: 'Sales account not found.' });
    }
    sales.commission_percent = Number(sales.commission_percent);
    sales.monthly_commission_percent = Number(sales.monthly_commission_percent);
    res.json({ sales });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
