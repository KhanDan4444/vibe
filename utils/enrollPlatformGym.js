/**
 * Register a gym, its owner, and the platform license in one transaction.
 * Sales enrollments store the sales user on the gym. Admin enrollments leave it empty.
 */

const bcrypt = require('bcrypt');
const db = require('../config/db');
const { ROLES } = require('./roles');
const { createDefaultBranch } = require('./branches');
const { assignSaasPlanToGym, assignTrialToGym } = require('./saasSubscription');
const { validatePaymentDate, calendarDateString } = require('./saasPayments');
const { todayLocalString } = require('./localDate');
const { validatePlanPaymentAmount } = require('./paymentValidation');
const { PAYMENT_SOURCES } = require('./paymentSources');

async function enrollPlatformGym(body, { registeredByUserId = null } = {}) {
  const {
    gym_name,
    owner_name,
    email,
    username,
    password,
    phone,
    city,
    address,
    saas_plan_id,
    trial_days,
    amount,
    date,
    method,
    skip_payment,
    start_date,
  } = body;

  const trialDays = trial_days != null ? parseInt(trial_days, 10) : 0;
  const isTrial = !Number.isNaN(trialDays) && trialDays > 0;

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    const gymResult = await client.query(
      `
      INSERT INTO Gyms (name, owner_name, phone, city, address, registered_by_user_id)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *
      `,
      [
        gym_name.trim(),
        owner_name.trim(),
        phone?.trim() || null,
        city?.trim() || null,
        address?.trim() || null,
        registeredByUserId,
      ]
    );
    const gymId = gymResult.rows[0].id;

    await createDefaultBranch(client, gymId);

    const hashedPassword = await bcrypt.hash(password, 10);
    const userResult = await client.query(
      `
      INSERT INTO Users (name, email, username, password, role, gym_id)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING id, name, email, username, role, gym_id
      `,
      [owner_name.trim(), email ?? null, username, hashedPassword, ROLES.GYM_OWNER, gymId]
    );

    const licenseStart =
      isTrial || skip_payment
        ? calendarDateString(start_date || todayLocalString())
        : calendarDateString(date || start_date || todayLocalString());

    let subscription;
    if (isTrial) {
      subscription = await assignTrialToGym(client, gymId, trialDays, licenseStart);
    } else {
      subscription = await assignSaasPlanToGym(
        client,
        gymId,
        parseInt(saas_plan_id, 10),
        licenseStart
      );
    }

    let payment = null;
    if (!isTrial && !skip_payment) {
      const subscriptionStart = subscription.start_date;
      const paymentDateCheck = validatePaymentDate(date || todayLocalString(), subscriptionStart);
      if (!paymentDateCheck.ok) {
        await client.query('ROLLBACK');
        return { ok: false, status: 400, error: paymentDateCheck.error };
      }

      const paymentAmount = amount != null ? parseFloat(amount) : parseFloat(subscription.plan.price);
      const amountCheck = validatePlanPaymentAmount(paymentAmount, subscription.plan.price);
      if (!amountCheck.ok) {
        await client.query('ROLLBACK');
        return { ok: false, status: 400, error: amountCheck.error };
      }

      const paymentResult = await client.query(
        `
        INSERT INTO SaaSPayments (gym_id, saas_plan_id, amount, date, coverage_start_date, method, source)
        VALUES ($1, $2, $3, COALESCE($4, CURRENT_DATE), $5, COALESCE($6, 'Bank Transfer'), $7)
        RETURNING *
        `,
        [
          gymId,
          parseInt(saas_plan_id, 10),
          paymentAmount,
          date || null,
          subscription.start_date,
          method || 'Bank Transfer',
          PAYMENT_SOURCES.ENROLL,
        ]
      );
      payment = paymentResult.rows[0];
    }

    await client.query('COMMIT');
    return {
      ok: true,
      status: 201,
      payload: {
        gym: gymResult.rows[0],
        owner: userResult.rows[0],
        subscription: {
          plan_name: subscription.plan.name,
          start_date: subscription.start_date,
          end_date: subscription.end_date,
          is_trial: isTrial || Boolean(subscription.is_trial),
          trial_days: isTrial ? trialDays : undefined,
        },
        payment,
      },
    };
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.statusCode === 404) {
      return { ok: false, status: 404, error: error.message };
    }
    if (error.code === '23505') {
      return { ok: false, status: 400, error: 'Email or username is already in use.' };
    }
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { enrollPlatformGym };
