/**
 * Gyms a sales account registered.
 * The first license payment on a gym uses the first-payment percent.
 * Every later license payment uses the monthly percent, while the gym stays.
 */

const db = require('../config/db');
const { ROLES } = require('./roles');
const { TRIAL_PLAN_LABEL } = require('./saasSubscription');
const { GYM_LICENSE_DUE_SOON_DAYS } = require('./memberStatus');

const PAYMENT_TOTALS = `
  SELECT
    gym_id,
    COALESCE(SUM(amount) FILTER (WHERE n = 1), 0) AS first_amount,
    COALESCE(SUM(amount) FILTER (WHERE n > 1), 0) AS later_amount,
    COALESCE(SUM(amount) FILTER (
      WHERE n = 1
        AND date_trunc('month', date) = date_trunc('month', CURRENT_DATE)
    ), 0) AS first_this_month,
    COALESCE(SUM(amount) FILTER (
      WHERE n > 1
        AND date_trunc('month', date) = date_trunc('month', CURRENT_DATE)
    ), 0) AS later_this_month
  FROM (
    SELECT
      gym_id,
      amount,
      date,
      ROW_NUMBER() OVER (PARTITION BY gym_id ORDER BY date ASC, id ASC) AS n
    FROM SaaSPayments
  ) ranked
  GROUP BY gym_id
`;

function asPercent(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Percent of a license payment, rounded to cents. A missing rate pays nothing. */
function commissionShare(amount, percent) {
  const rate = asPercent(percent);
  if (rate == null) return 0;
  return Math.round((Number(amount) * rate) / 100 * 100) / 100;
}

function commissionParts(firstAmount, laterAmount, firstPercent, monthlyPercent) {
  const firstCommission = commissionShare(firstAmount, firstPercent);
  const monthlyCommission = commissionShare(laterAmount, monthlyPercent);
  return {
    firstCommission,
    monthlyCommission,
    commission: Math.round((firstCommission + monthlyCommission) * 100) / 100,
  };
}

const SALES_GYM_SELECT = `
  SELECT
    g.id,
    g.name,
    g.city,
    g.owner_name,
    g.phone,
    g.subscription_status,
    g.created_at,
    gs.plan AS plan_name,
    gs.end_date,
    COALESCE(pay.first_amount, 0)::float AS first_payment,
    COALESCE(pay.later_amount, 0)::float AS later_payment,
    COALESCE(pay.first_this_month, 0)::float AS first_this_month,
    COALESCE(pay.later_this_month, 0)::float AS later_this_month,
    CASE
      WHEN LOWER(g.subscription_status) IN ('expired', 'suspended') THEN 'expired'
      WHEN LOWER(g.subscription_status) = 'active'
        AND gs.saas_plan_id IS NULL
        AND gs.plan = '${TRIAL_PLAN_LABEL}' THEN 'trial'
      WHEN LOWER(g.subscription_status) = 'active'
        AND gs.end_date IS NOT NULL
        AND gs.end_date::date BETWEEN CURRENT_DATE
          AND (CURRENT_DATE + INTERVAL '${GYM_LICENSE_DUE_SOON_DAYS} days') THEN 'due_soon'
      WHEN LOWER(g.subscription_status) = 'active' THEN 'active'
      ELSE 'expired'
    END AS license_bucket
  FROM Gyms g
  LEFT JOIN GymSubscriptions gs ON gs.gym_id = g.id
  LEFT JOIN (${PAYMENT_TOTALS}) pay ON pay.gym_id = g.id
  WHERE g.registered_by_user_id = $1
    AND g.deleted_at IS NULL
  ORDER BY g.created_at DESC, g.name ASC
`;

async function listSalesGyms(salesUserId) {
  const [result, rateResult] = await Promise.all([
    db.query(SALES_GYM_SELECT, [salesUserId]),
    db.query(
      'SELECT commission_percent, monthly_commission_percent FROM Users WHERE id = $1',
      [salesUserId]
    ),
  ]);
  const commissionPercent = asPercent(rateResult.rows[0]?.commission_percent);
  const monthlyCommissionPercent = asPercent(rateResult.rows[0]?.monthly_commission_percent);
  const gyms = result.rows;
  const counts = { trial: 0, active: 0, dueSoon: 0, expired: 0 };
  let firstPayment = 0;
  let laterPayment = 0;
  let firstPaymentThisMonth = 0;
  let laterPaymentThisMonth = 0;
  for (const gym of gyms) {
    gym.first_payment = Number(gym.first_payment || 0);
    gym.later_payment = Number(gym.later_payment || 0);
    gym.first_this_month = Number(gym.first_this_month || 0);
    gym.later_this_month = Number(gym.later_this_month || 0);
    const parts = commissionParts(
      gym.first_payment,
      gym.later_payment,
      commissionPercent,
      monthlyCommissionPercent
    );
    const monthParts = commissionParts(
      gym.first_this_month,
      gym.later_this_month,
      commissionPercent,
      monthlyCommissionPercent
    );
    gym.first_commission = parts.firstCommission;
    gym.monthly_commission = parts.monthlyCommission;
    gym.commission = parts.commission;
    gym.commission_this_month = monthParts.commission;
    firstPayment += gym.first_payment;
    laterPayment += gym.later_payment;
    firstPaymentThisMonth += gym.first_this_month;
    laterPaymentThisMonth += gym.later_this_month;
    if (gym.license_bucket === 'trial') counts.trial += 1;
    else if (gym.license_bucket === 'due_soon') counts.dueSoon += 1;
    else if (gym.license_bucket === 'active') counts.active += 1;
    else counts.expired += 1;
  }
  const parts = commissionParts(firstPayment, laterPayment, commissionPercent, monthlyCommissionPercent);
  const monthParts = commissionParts(
    firstPaymentThisMonth,
    laterPaymentThisMonth,
    commissionPercent,
    monthlyCommissionPercent
  );
  return {
    gymCount: gyms.length,
    firstPayment,
    laterPayment,
    firstPaymentThisMonth,
    laterPaymentThisMonth,
    commissionPercent,
    monthlyCommissionPercent,
    firstCommission: parts.firstCommission,
    monthlyCommission: parts.monthlyCommission,
    commission: parts.commission,
    commissionThisMonth: monthParts.commission,
    firstCommissionThisMonth: monthParts.firstCommission,
    monthlyCommissionThisMonth: monthParts.monthlyCommission,
    counts,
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
      u.commission_percent,
      u.monthly_commission_percent,
      COUNT(g.id)::int AS gym_count,
      COALESCE(SUM(pay.first_amount), 0)::float AS first_payment,
      COALESCE(SUM(pay.later_amount), 0)::float AS later_payment
    FROM Users u
    LEFT JOIN Gyms g
      ON g.registered_by_user_id = u.id
     AND g.deleted_at IS NULL
    LEFT JOIN (${PAYMENT_TOTALS}) pay ON pay.gym_id = g.id
    WHERE u.role = $1
    GROUP BY u.id
    ORDER BY u.name ASC
    `,
    [ROLES.SALES]
  );
  return result.rows.map((row) => {
    const commissionPercent = asPercent(row.commission_percent);
    const monthlyCommissionPercent = asPercent(row.monthly_commission_percent);
    const parts = commissionParts(
      row.first_payment,
      row.later_payment,
      commissionPercent,
      monthlyCommissionPercent
    );
    return {
      ...row,
      commission_percent: commissionPercent,
      monthly_commission_percent: monthlyCommissionPercent,
      first_payment: Number(row.first_payment || 0),
      later_payment: Number(row.later_payment || 0),
      ...parts,
    };
  });
}

module.exports = {
  listSalesGyms,
  listSalesAccounts,
  commissionShare,
};
