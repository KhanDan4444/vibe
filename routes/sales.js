/**
 * Sales portal: own gyms, license revenue, and gym enrollment.
 */

const express = require('express');
const router = express.Router();
const db = require('../config/db');
const auth = require('../middleware/auth');
const salesCheck = require('../middleware/salesCheck');
const { validateBody } = require('../middleware/validate');
const { adminEnrollGymSchema } = require('../validation/schemas');
const { enrollPlatformGym } = require('../utils/enrollPlatformGym');
const { listSalesGyms } = require('../utils/salesStats');

router.use(auth, salesCheck);

router.get('/summary', async (req, res, next) => {
  try {
    const stats = await listSalesGyms(req.user.id);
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
