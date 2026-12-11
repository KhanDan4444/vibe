/**
 * Sales portal: own gyms, license revenue, and gym enrollment.
 */

const express = require('express');
const router = express.Router();
const db = require('../config/db');
const auth = require('../middleware/auth');
const salesCheck = require('../middleware/salesCheck');
const { validateBody, validateParams, validateQuery } = require('../middleware/validate');
const { adminEnrollGymSchema, gymIdParamSchema } = require('../validation/schemas');
const { salesSummaryQuerySchema } = require('../validation/querySchemas');
const { enrollPlatformGym } = require('../utils/enrollPlatformGym');
const { listSalesGyms, listSalesGymPayments } = require('../utils/salesStats');
const { parsePeriodQuery } = require('../utils/paymentPeriodSql');

router.use(auth, salesCheck);

router.get('/summary', validateQuery(salesSummaryQuerySchema), async (req, res, next) => {
  try {
    let period = null;
    if (req.query.from || req.query.to) {
      const parsed = parsePeriodQuery({ from: req.query.from, to: req.query.to });
      if (!parsed.start || !parsed.end) {
        return res.status(400).json({ error: 'Choose a start and an end.' });
      }
      period = parsed;
    } else if (req.query.preset && req.query.preset !== 'all_time') {
      period = parsePeriodQuery(req.query);
    }
    const stats = await listSalesGyms(req.user.id, period);
    res.json(stats);
  } catch (error) {
    next(error);
  }
});

router.get('/saas-plans', async (req, res, next) => {
  try {
    const result = await db.query(
      `
      SELECT id, name, duration, price, description
      FROM SaaSPlans
      WHERE is_active IS DISTINCT FROM false
      ORDER BY price ASC
      `
    );
    res.json({ plans: result.rows });
  } catch (error) {
    next(error);
  }
});

router.get('/gyms/:gymId/payments', validateParams(gymIdParamSchema), async (req, res, next) => {
  try {
    const history = await listSalesGymPayments(req.user.id, req.params.gymId);
    if (!history) return res.status(404).json({ error: 'Gym not found.' });
    res.json(history);
  } catch (error) {
    next(error);
  }
});

router.post('/gyms/enroll', validateBody(adminEnrollGymSchema), async (req, res, next) => {
  try {
    const result = await enrollPlatformGym(req.body, { registeredByUserId: req.user.id });
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    res.status(result.status).json(result.payload);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
