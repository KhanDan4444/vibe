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
const { createSalesSchema, updateSalesCommissionSchema, idParamSchema } = require('../validation/schemas');
const { ROLES } = require('../utils/roles');
const { listSalesAccounts, listSalesGyms } = require('../utils/salesStats');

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
      SELECT id, name, username, phone, role, commission_percent, monthly_commission_percent
      FROM Users
      WHERE id = $1 AND role = $2
      `,
      [req.params.id, ROLES.SALES]
    );
    const sales = userResult.rows[0];
    if (!sales) {
      return res.status(404).json({ error: 'Sales account not found.' });
    }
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
