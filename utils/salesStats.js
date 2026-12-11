/**
 * Gyms a sales account registered.
 * The first license payment on a gym uses the first-payment percent.
 * Every later license payment uses the monthly percent, while the gym stays.
 */

const db = require('../config/db');
const { ROLES } = require('./roles');
const { TRIAL_PLAN_LABEL } = require('./saasSubscription');
const { GYM_LICENSE_DUE_SOON_DAYS } = require('./memberStatus');

function paymentTotalsSql(hasPeriod) {
  const periodCols = hasPeriod
    ? `,
    COALESCE(SUM(amount) FILTER (
      WHERE n = 1 AND date >= $2::date AND date <= $3::date
    ), 0) AS first_in_period,
    COALESCE(SUM(amount) FILTER (
      WHERE n > 1 AND date >= $2::date AND date <= $3::date
    ), 0) AS later_in_period,
    MAX(sales_payout_status) FILTER (
      WHERE n = 1 AND date >= $2::date AND date <= $3::date
    ) AS first_payout_in_period,
    CASE
      WHEN COUNT(*) FILTER (
        WHERE n > 1 AND date >= $2::date AND date <= $3::date
      ) = 0 THEN NULL
      WHEN BOOL_OR(sales_payout_status IS DISTINCT FROM 'paid') FILTER (
        WHERE n > 1 AND date >= $2::date AND date <= $3::date
      ) THEN 'pending'
      ELSE 'paid'
    END AS later_payout_in_period`
    : '';
  return `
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
    ), 0) AS later_this_month,
    MAX(sales_payout_status) FILTER (WHERE n = 1) AS first_payout_status,
    CASE
      WHEN COUNT(*) FILTER (WHERE n > 1) = 0 THEN NULL
      WHEN BOOL_OR(sales_payout_status IS DISTINCT FROM 'paid') FILTER (WHERE n > 1) THEN 'pending'
      ELSE 'paid'
    END AS later_payout_status
    ${periodCols}
  FROM (
    SELECT
      gym_id,
      amount,
      date,
      sales_payout_status,
      ROW_NUMBER() OVER (PARTITION BY gym_id ORDER BY date ASC, id ASC) AS n
    FROM SaaSPayments
  ) ranked
  GROUP BY gym_id
`;
}

function payoutStatus(value, amount) {
  if (Number(amount || 0) <= 0) return null;
  if (value === 'paid' || value === 'pending') return value;
  return null;
}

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

function salesGymSelect(hasPeriod) {
  const periodCols = hasPeriod
    ? `,
    COALESCE(pay.first_in_period, 0)::float AS first_in_period,
    COALESCE(pay.later_in_period, 0)::float AS later_in_period,
    pay.first_payout_in_period,
    pay.later_payout_in_period`
    : '';
  return `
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
    sp.price::float AS plan_price,
    COALESCE(pay.first_amount, 0)::float AS first_payment,
    COALESCE(pay.later_amount, 0)::float AS later_payment,
    COALESCE(pay.first_this_month, 0)::float AS first_this_month,
    COALESCE(pay.later_this_month, 0)::float AS later_this_month,
    pay.first_payout_status,
    pay.later_payout_status
    ${periodCols},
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
  LEFT JOIN SaaSPlans sp ON sp.id = gs.saas_plan_id
  LEFT JOIN (${paymentTotalsSql(hasPeriod)}) pay ON pay.gym_id = g.id
  WHERE g.registered_by_user_id = $1
    AND g.deleted_at IS NULL
  ORDER BY g.created_at DESC, g.name ASC
`;
}

async function listSalesGyms(salesUserId, period = null) {
  const hasPeriod = Boolean(period?.start && period?.end);
  const params = hasPeriod ? [salesUserId, period.start, period.end] : [salesUserId];
  const [result, rateResult] = await Promise.all([
    db.query(salesGymSelect(hasPeriod), params),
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
  let nextRenewal = 0;
  let periodFirstPayment = 0;
  let periodLaterPayment = 0;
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
    gym.first_payout_status = payoutStatus(gym.first_payout_status, gym.first_payment);
    gym.later_payout_status = payoutStatus(gym.later_payout_status, gym.later_payment);
    if (hasPeriod) {
      gym.first_in_period = Number(gym.first_in_period || 0);
      gym.later_in_period = Number(gym.later_in_period || 0);
      gym.first_payout_in_period = payoutStatus(gym.first_payout_in_period, gym.first_in_period);
      gym.later_payout_in_period = payoutStatus(gym.later_payout_in_period, gym.later_in_period);
      const periodParts = commissionParts(
        gym.first_in_period,
        gym.later_in_period,
        commissionPercent,
        monthlyCommissionPercent
      );
      gym.first_commission_in_period = periodParts.firstCommission;
      gym.monthly_commission_in_period = periodParts.monthlyCommission;
      gym.commission_in_period = periodParts.commission;
      periodFirstPayment += gym.first_in_period;
      periodLaterPayment += gym.later_in_period;
    }
    const planPrice = gym.plan_price == null ? null : Number(gym.plan_price);
    gym.plan_price = planPrice;
    gym.next_renewal = gym.license_bucket === 'trial' || planPrice == null || monthlyCommissionPercent == null
      ? null
      : commissionShare(planPrice, monthlyCommissionPercent);
    if (gym.next_renewal != null) nextRenewal += gym.next_renewal;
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
  const periodParts = hasPeriod
    ? commissionParts(periodFirstPayment, periodLaterPayment, commissionPercent, monthlyCommissionPercent)
    : null;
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
    nextRenewal: Math.round(nextRenewal * 100) / 100,
    period: hasPeriod ? { start: period.start, end: period.end } : null,
    periodFirstPayment: periodParts ? periodFirstPayment : null,
    periodLaterPayment: periodParts ? periodLaterPayment : null,
    periodFirstCommission: periodParts ? periodParts.firstCommission : null,
    periodMonthlyCommission: periodParts ? periodParts.monthlyCommission : null,
    periodCommission: periodParts ? periodParts.commission : null,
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
      u.is_active,
      COUNT(g.id)::int AS gym_count,
      COALESCE(SUM(pay.first_amount), 0)::float AS first_payment,
      COALESCE(SUM(pay.later_amount), 0)::float AS later_payment
    FROM Users u
    LEFT JOIN Gyms g
      ON g.registered_by_user_id = u.id
     AND g.deleted_at IS NULL
    LEFT JOIN (${paymentTotalsSql(false)}) pay ON pay.gym_id = g.id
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
      is_active: row.is_active !== false,
      first_payment: Number(row.first_payment || 0),
      later_payment: Number(row.later_payment || 0),
      ...parts,
    };
  });
}

async function listSalesGymPayments(salesUserId, gymId) {
  const gymResult = await db.query(
    `
    SELECT g.id, g.name, g.city, g.owner_name,
           u.commission_percent, u.monthly_commission_percent
    FROM Gyms g
    JOIN Users u ON u.id = g.registered_by_user_id AND u.role = $3
    WHERE g.id = $1
      AND g.registered_by_user_id = $2
      AND g.deleted_at IS NULL
    `,
    [gymId, salesUserId, ROLES.SALES]
  );
  const gym = gymResult.rows[0];
  if (!gym) return null;
  const firstPercent = asPercent(gym.commission_percent);
  const monthlyPercent = asPercent(gym.monthly_commission_percent);
  const payments = await db.query(
    `
    SELECT id, amount::float AS amount, date, sales_payout_status
    FROM SaaSPayments
    WHERE gym_id = $1
    ORDER BY date ASC, id ASC
    `,
    [gymId]
  );
  return {
    gym: {
      id: gym.id,
      name: gym.name,
      city: gym.city,
      owner_name: gym.owner_name,
    },
    payments: payments.rows.map((row, index) => {
      const signup = index === 0;
      const percent = signup ? firstPercent : monthlyPercent;
      const cut = commissionShare(row.amount, percent);
      return {
        id: row.id,
        date: row.date,
        amount: Number(row.amount),
        kind: signup ? 'signup' : 'renewal',
        percent,
        cut,
        payout_status: payoutStatus(row.sales_payout_status, cut),
      };
    }),
  };
}

module.exports = {
  listSalesGyms,
  listSalesAccounts,
  listSalesGymPayments,
  commissionShare,
};
