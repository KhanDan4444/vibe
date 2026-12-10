/**
 * Zod schemas for list/report query parameters.
 */

const { z } = require('zod');

const emptyToUndefined = (v) => (v === '' || v == null ? undefined : v);

const paginationQuerySchema = z.object({
  page: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).optional()),
  limit: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(200).optional()),
});

const memberListSortSchema = z.enum(['name_asc', 'name_desc', 'expiry_asc', 'expiry_desc']).optional();

const gymListSortSchema = z.enum(['name_asc', 'name_desc', 'license_asc', 'license_desc']).optional();

const paymentSortSchema = z.enum(['date_desc', 'date_asc', 'name_asc', 'name_desc']).optional();

const memberFilterSchema = z.enum(['unpaid', 'due_soon', 'expired', 'new', 'inactive_week']).optional();

const gymFilterSchema = z
  .enum(['unpaid', 'due_soon', 'trial_ending', 'on_trial', 'expired', 'new', 'needs_renewal'])
  .optional();

const subscriptionStatusQuerySchema = z
  .enum(['active', 'suspended', 'expired', 'Active', 'Suspended', 'Expired', 'All'])
  .optional();

const paymentPresetSchema = z
  .enum(['today', 'this_week', 'this_month', 'last_month', 'last_30_days', 'this_year'])
  .optional();

const isoDateQuery = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD')
  .optional();

const optionalSearch = z.preprocess(
  emptyToUndefined,
  z.string().trim().max(200).optional()
);

const optionalPositiveIntQuery = z.preprocess((v) => {
  if (v === '' || v == null || v === 'all') return undefined;
  return v;
}, z.coerce.number().int().positive().optional());

const paymentMethodFilterSchema = z.preprocess(
  emptyToUndefined,
  z.string().trim().max(50).optional()
);

const memberListQuerySchema = paginationQuerySchema.extend({
  search: optionalSearch,
  status: z.preprocess(emptyToUndefined, z.string().trim().max(50).optional()),
  filter: memberFilterSchema,
  sort: memberListSortSchema,
  branch_id: optionalPositiveIntQuery,
});

const memberPhoneCheckQuerySchema = z.object({
  phone: z.string().trim().min(1).max(30),
  exclude_member_id: optionalPositiveIntQuery,
});

const ownerPaymentListQuerySchema = paginationQuerySchema.extend({
  search: optionalSearch,
  method: paymentMethodFilterSchema,
  preset: paymentPresetSchema,
  from: isoDateQuery,
  to: isoDateQuery,
  sort: paymentSortSchema,
  branch_id: optionalPositiveIntQuery,
});

const adminGymListQuerySchema = paginationQuerySchema.extend({
  search: optionalSearch,
  status: subscriptionStatusQuerySchema,
  filter: gymFilterSchema,
  sort: gymListSortSchema,
  gym_id: optionalPositiveIntQuery,
});

const adminPaymentListQuerySchema = paginationQuerySchema.extend({
  search: optionalSearch,
  preset: paymentPresetSchema,
  from: isoDateQuery,
  to: isoDateQuery,
  sort: paymentSortSchema,
  gym_id: optionalPositiveIntQuery,
});

const ADMIN_SMS_TYPE_VALUES = [
  'all',
  'gym_license_due_in_3_days',
  'gym_license_expires_today',
  'gym_license_expired',
  'gym_license_renewed',
  'gym_trial_due_in_3_days',
  'gym_trial_expires_today',
  'gym_trial_expired',
  'otp_forgot_password',
  'otp_gym_signup',
];

const MEMBER_SMS_TYPE_VALUES = [
  'all',
  'member_due_soon',
  'member_expires_today',
  'member_expired',
  'member_renewed',
  'member_enrolled',
  'member_pass_link',
  'member_missed_you',
];

const adminGymSmsQuerySchema = paginationQuerySchema.extend({
  type: z.preprocess(
    (v) => (v == null || v === '' ? 'all' : String(v).toLowerCase()),
    z.enum(ADMIN_SMS_TYPE_VALUES)
  ),
  gym_id: optionalPositiveIntQuery,
  phone: z.preprocess(emptyToUndefined, z.string().trim().max(20).optional()),
});

const MEMBER_SMS_CHANNEL_VALUES = ['all', 'sms', 'telegram'];

const memberSmsQuerySchema = paginationQuerySchema.extend({
  type: z.preprocess(
    (v) => (v == null || v === '' ? 'all' : String(v).toLowerCase()),
    z.enum(MEMBER_SMS_TYPE_VALUES)
  ),
  channel: z.preprocess(
    (v) => (v == null || v === '' ? 'all' : String(v).toLowerCase()),
    z.enum(MEMBER_SMS_CHANNEL_VALUES)
  ),
  branch_id: optionalPositiveIntQuery,
  search: optionalSearch,
});

const ACTIVITY_ACTOR_VALUES = ['all', 'owner', 'staff'];

const ACTIVITY_ACTION_VALUES = [
  'all',
  'member',
  'payment',
  'plan',
  'staff',
  'member.created',
  'member.enrolled',
  'member.renewed',
  'member.plan_changed',
  'member.updated',
  'member.transferred',
  'member.deleted',
  'payment.recorded',
  'payment.updated',
  'payment.deleted',
  'plan.created',
  'plan.updated',
  'plan.deleted',
  'staff.created',
  'staff.updated',
];

const salesSummaryQuerySchema = z.object({
  preset: z.preprocess(
    emptyToUndefined,
    z.enum(['all_time', 'today', 'this_week', 'this_month', 'last_month', 'last_30_days', 'this_year']).optional()
  ),
  from: isoDateQuery,
  to: isoDateQuery,
});

const activityQuerySchema = paginationQuerySchema.extend({
  actor: z.preprocess(
    (v) => (v == null || v === '' ? 'all' : String(v).toLowerCase()),
    z.enum(ACTIVITY_ACTOR_VALUES)
  ),
  action: z.preprocess(
    (v) => (v == null || v === '' ? 'all' : String(v).toLowerCase()),
    z.enum(ACTIVITY_ACTION_VALUES)
  ),
  search: optionalSearch,
  branch_id: optionalPositiveIntQuery,
});

module.exports = {
  memberListQuerySchema,
  memberPhoneCheckQuerySchema,
  ownerPaymentListQuerySchema,
  adminGymListQuerySchema,
  adminPaymentListQuerySchema,
  adminGymSmsQuerySchema,
  memberSmsQuerySchema,
  activityQuerySchema,
  salesSummaryQuerySchema,
};
