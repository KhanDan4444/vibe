/**
 * Gyms a sales account registered, and the license money those gyms paid.
 */

const db = require('../config/db');
const { ROLES } = require('./roles');

const SALES_GYM_SELECT = `
  SELECT
    g.id,
    g.name,
    g.city,
    g.subscription_status,
    g.created_at,
    gs.plan AS plan_name,
    gs.end_date,
    COALESCE(pay.total, 0)::float AS revenue
  FROM Gyms g
  LEFT JOIN GymSubscriptions gs ON gs.gym_id = g.id
  LEFT JOIN (
    SELECT gym_id, SUM(amount) AS total
    FROM SaaSPayments
    GROUP BY gym_id
  ) pay ON pay.gym_id = g.id
  WHERE g.registered_by_user_id = $1
    AND g.deleted_at IS NULL
  ORDER BY g.created_at DESC, g.name ASC
`;

async function listSalesGyms(salesUserId) {
  const result = await db.query(SALES_GYM_SELECT, [salesUserId]);
  const gyms = result.rows;
  const revenue = gyms.reduce((sum, gym) => sum + Number(gym.revenue || 0), 0);
  return {
    gymCount: gyms.length,
    revenue,
    gyms,
  };
}

async function listSalesAccounts() {
  const result = await db.query(
    `
    SELECT
      u.id,
      u.name,
      u.username,
      u.phone,
      COUNT(g.id)::int AS gym_count,
      COALESCE(SUM(pay.total), 0)::float AS revenue
    FROM Users u
    LEFT JOIN Gyms g
      ON g.registered_by_user_id = u.id
     AND g.deleted_at IS NULL
    LEFT JOIN (
      SELECT gym_id, SUM(amount) AS total
      FROM SaaSPayments
      GROUP BY gym_id
    ) pay ON pay.gym_id = g.id
    WHERE u.role = $1
    GROUP BY u.id
    ORDER BY u.name ASC
    `,
    [ROLES.SALES]
  );
  return result.rows;
}

module.exports = {
  listSalesGyms,
  listSalesAccounts,
};
