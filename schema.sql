-- =========================================================================
-- @file schema.sql
-- @description Core multi-tenant database layout initialization and seeding.
-- Optimized for case-insensitive metric processing and sequence tracking synchronization.
-- =========================================================================

-- 1. Create Gyms (Tenants) Table
CREATE TABLE IF NOT EXISTS Gyms (
    id SERIAL PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    owner_name VARCHAR(255) NOT NULL,
    phone VARCHAR(50),
    city VARCHAR(100),
    address TEXT,
    subscription_status VARCHAR(50) DEFAULT 'active', -- active, expired, suspended
    telegram_chat_id BIGINT,
    telegram_linked_at TIMESTAMPTZ,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    deleted_at TIMESTAMPTZ,
    -- Forces system-level tenant status values to remain uniform
    CONSTRAINT check_subscription_status_lowercase CHECK (subscription_status = LOWER(subscription_status))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_gyms_telegram_chat_id
  ON Gyms (telegram_chat_id)
  WHERE telegram_chat_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_gyms_live
  ON Gyms (id)
  WHERE deleted_at IS NULL;

-- 2. Create Users Table (System-wide logins)
CREATE TABLE IF NOT EXISTS Users (
    id SERIAL PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    email VARCHAR(255) UNIQUE,
    username VARCHAR(50) UNIQUE NOT NULL,
    password VARCHAR(255) NOT NULL,
    phone VARCHAR(20), -- staff contact; gym owner login phone stays on Gyms
    role VARCHAR(50) NOT NULL, -- "Platform Admin", "Sales", "Gym Owner", or staff job role e.g. "Front Desk"
    gym_id INT REFERENCES Gyms(id) ON DELETE SET NULL,
    is_active BOOLEAN DEFAULT true,
    password_changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    commission_percent NUMERIC(5, 2),
    monthly_commission_percent NUMERIC(5, 2)
);

ALTER TABLE Users
  ADD COLUMN IF NOT EXISTS commission_percent NUMERIC(5, 2);

ALTER TABLE Users
  ADD COLUMN IF NOT EXISTS monthly_commission_percent NUMERIC(5, 2);

ALTER TABLE Users DROP CONSTRAINT IF EXISTS users_commission_percent_range;
ALTER TABLE Users ADD CONSTRAINT users_commission_percent_range
  CHECK (
    commission_percent IS NULL
    OR (commission_percent >= 0 AND commission_percent <= 100)
  );

ALTER TABLE Users DROP CONSTRAINT IF EXISTS users_monthly_commission_percent_range;
ALTER TABLE Users ADD CONSTRAINT users_monthly_commission_percent_range
  CHECK (
    monthly_commission_percent IS NULL
    OR (monthly_commission_percent >= 0 AND monthly_commission_percent <= 100)
  );

ALTER TABLE Gyms
  ADD COLUMN IF NOT EXISTS registered_by_user_id INT REFERENCES Users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_gyms_registered_by
  ON Gyms (registered_by_user_id)
  WHERE registered_by_user_id IS NOT NULL;

-- 3. Create Membership Plans Table
CREATE TABLE IF NOT EXISTS Plans (
    id SERIAL PRIMARY KEY,
    gym_id INT NOT NULL REFERENCES Gyms(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    duration INT NOT NULL, -- duration in months
    price DECIMAL(10, 2) NOT NULL
);

-- 3b. Gym branches (locations) — Phase 1 multi-branch
CREATE TABLE IF NOT EXISTS Branches (
    id SERIAL PRIMARY KEY,
    gym_id INT NOT NULL REFERENCES Gyms(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    phone VARCHAR(50),
    address TEXT,
    is_default BOOLEAN DEFAULT false,
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_branches_one_default_per_gym
    ON Branches (gym_id) WHERE is_default = true;

CREATE INDEX IF NOT EXISTS idx_branches_gym_id ON Branches(gym_id);

CREATE TABLE IF NOT EXISTS Trainers (
    id SERIAL PRIMARY KEY,
    gym_id INT NOT NULL REFERENCES Gyms(id) ON DELETE CASCADE,
    branch_id INT NOT NULL REFERENCES Branches(id) ON DELETE RESTRICT,
    name VARCHAR(200) NOT NULL,
    phone VARCHAR(30),
    specialty VARCHAR(120),
    certification_url VARCHAR(512),
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_trainers_gym_live
  ON Trainers (gym_id)
  WHERE deleted_at IS NULL;

-- 4. Create Members Table
CREATE TABLE IF NOT EXISTS Members (
    id SERIAL PRIMARY KEY,
    gym_id INT NOT NULL REFERENCES Gyms(id) ON DELETE CASCADE,
    branch_id INT REFERENCES Branches(id) ON DELETE RESTRICT,
    name VARCHAR(255) NOT NULL,
    phone VARCHAR(50),
    plan_id INT REFERENCES Plans(id) ON DELETE SET NULL,
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    status VARCHAR(50) DEFAULT 'active', -- active, expired, due soon
    photo_url VARCHAR(512),
    deleted_at TIMESTAMPTZ,
    /** Immutable registration time — renew must not change this (new-members metrics). */
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    pass_version INT NOT NULL DEFAULT 1,
    pass_public_code VARCHAR(16),
    telegram_chat_id BIGINT,
    telegram_linked_at TIMESTAMPTZ,
    preferred_channel VARCHAR(16) DEFAULT 'sms'
      CHECK (preferred_channel IS NULL OR preferred_channel IN ('sms', 'telegram', 'both')),
    -- Forces client-level member tracking records to remain uniform
    CONSTRAINT check_member_status_lowercase CHECK (status = LOWER(status))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_members_telegram_chat_id
    ON Members (telegram_chat_id)
    WHERE telegram_chat_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_members_pass_public_code
    ON Members (pass_public_code)
    WHERE pass_public_code IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_members_gym_live
    ON Members (gym_id)
    WHERE deleted_at IS NULL;

-- 5. Create Payments Table
CREATE TABLE IF NOT EXISTS Payments (
    id SERIAL PRIMARY KEY,
    member_id INT NOT NULL REFERENCES Members(id) ON DELETE CASCADE,
    gym_id INT NOT NULL REFERENCES Gyms(id) ON DELETE CASCADE,
    amount DECIMAL(10, 2) NOT NULL,
    date DATE NOT NULL DEFAULT CURRENT_DATE,
    method VARCHAR(50) DEFAULT 'Cash',
    source VARCHAR(50) DEFAULT 'collect' CHECK (source IN ('enroll', 'collect', 'renew', 'change_plan', 'trainer'))
);

-- 6. Platform SaaS plan catalog (offered to gyms by platform admin)
CREATE TABLE IF NOT EXISTS SaaSPlans (
    id SERIAL PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    duration INT NOT NULL,
    price DECIMAL(10, 2) NOT NULL,
    description TEXT,
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 7. Create GymSubscriptions Table (SaaS Billing Layer — gym's platform license)
CREATE TABLE IF NOT EXISTS GymSubscriptions (
    gym_id INT PRIMARY KEY REFERENCES Gyms(id) ON DELETE CASCADE,
    saas_plan_id INT REFERENCES SaaSPlans(id) ON DELETE SET NULL,
    plan VARCHAR(100) NOT NULL,
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    status VARCHAR(50) DEFAULT 'active',
    CONSTRAINT check_gym_sub_status_lowercase CHECK (status = LOWER(status))
);

ALTER TABLE GymSubscriptions ADD COLUMN IF NOT EXISTS saas_plan_id INT REFERENCES SaaSPlans(id) ON DELETE SET NULL;

-- 8. Platform SaaS payments (gym → platform revenue)
CREATE TABLE IF NOT EXISTS SaaSPayments (
    id SERIAL PRIMARY KEY,
    gym_id INT NOT NULL REFERENCES Gyms(id) ON DELETE CASCADE,
    saas_plan_id INT REFERENCES SaaSPlans(id) ON DELETE SET NULL,
    amount DECIMAL(10, 2) NOT NULL,
    date DATE NOT NULL DEFAULT CURRENT_DATE,
    coverage_start_date DATE,
    method VARCHAR(50) DEFAULT 'Bank Transfer',
    notes TEXT,
    source VARCHAR(50) DEFAULT 'collect' CHECK (source IN ('enroll', 'collect', 'renew', 'change_plan'))
);

ALTER TABLE SaaSPayments ADD COLUMN IF NOT EXISTS coverage_start_date DATE;

ALTER TABLE SaaSPayments ADD COLUMN IF NOT EXISTS sales_payout_status VARCHAR(20) NOT NULL DEFAULT 'pending';
ALTER TABLE SaaSPayments DROP CONSTRAINT IF EXISTS saaspayments_sales_payout_status;
ALTER TABLE SaaSPayments ADD CONSTRAINT saaspayments_sales_payout_status
  CHECK (sales_payout_status IN ('pending', 'paid'));

-- 9. Password reset tokens (forgot-password flow)
CREATE TABLE IF NOT EXISTS PasswordResetTokens (
    id SERIAL PRIMARY KEY,
    user_id INT NOT NULL REFERENCES Users(id) ON DELETE CASCADE,
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    expires_at TIMESTAMP NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user_id ON PasswordResetTokens(user_id);

-- 10. Gym activity audit log (owner-visible trail of staff + owner changes)
CREATE TABLE IF NOT EXISTS AuditLogs (
    id SERIAL PRIMARY KEY,
    gym_id INT NOT NULL REFERENCES Gyms(id) ON DELETE CASCADE,
    branch_id INT REFERENCES Branches(id) ON DELETE SET NULL,
    actor_id INT REFERENCES Users(id) ON DELETE SET NULL,
    actor_name VARCHAR(255) NOT NULL,
    actor_email VARCHAR(255),
    actor_role VARCHAR(50) NOT NULL,
    action VARCHAR(80) NOT NULL,
    entity_type VARCHAR(50) NOT NULL,
    entity_id INT,
    entity_label VARCHAR(255),
    details JSONB DEFAULT '{}',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_gym_created ON AuditLogs(gym_id, created_at DESC);

ALTER TABLE Users ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;
ALTER TABLE Users ADD COLUMN IF NOT EXISTS username VARCHAR(50);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_unique ON Users (LOWER(username)) WHERE username IS NOT NULL;
ALTER TABLE Users ADD COLUMN IF NOT EXISTS branch_id INT REFERENCES Branches(id) ON DELETE SET NULL;
ALTER TABLE Members ADD COLUMN IF NOT EXISTS branch_id INT REFERENCES Branches(id) ON DELETE RESTRICT;
ALTER TABLE Members ADD COLUMN IF NOT EXISTS photo_url VARCHAR(512);
ALTER TABLE Members ADD COLUMN IF NOT EXISTS trainer_id INT REFERENCES Trainers(id) ON DELETE SET NULL;
ALTER TABLE Members ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ;

-- Backfill registration time (never use renewed start_date when renew payments exist).
UPDATE Members m
SET created_at = (e.enrolled_on + TIME '12:00') AT TIME ZONE 'Africa/Addis_Ababa'
FROM (
  SELECT member_id, MIN(date) AS enrolled_on
  FROM Payments
  WHERE source = 'enroll'
  GROUP BY member_id
) e
WHERE m.id = e.member_id AND m.created_at IS NULL;

UPDATE Members m
SET created_at = (f.first_on + TIME '12:00') AT TIME ZONE 'Africa/Addis_Ababa'
FROM (
  SELECT member_id, MIN(date) AS first_on
  FROM Payments
  WHERE COALESCE(source, 'collect') <> 'trainer'
  GROUP BY member_id
) f
WHERE m.id = f.member_id AND m.created_at IS NULL;

UPDATE Members m
SET created_at = (m.start_date + TIME '12:00') AT TIME ZONE 'Africa/Addis_Ababa'
WHERE m.created_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM Payments p
    WHERE p.member_id = m.id AND p.source IN ('renew', 'change_plan')
  );

UPDATE Members
SET created_at = TIMESTAMP WITH TIME ZONE '2000-01-01 00:00:00+00'
WHERE created_at IS NULL;

ALTER TABLE Members ALTER COLUMN created_at SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE Members ALTER COLUMN created_at SET NOT NULL;
ALTER TABLE AuditLogs ADD COLUMN IF NOT EXISTS branch_id INT REFERENCES Branches(id) ON DELETE SET NULL;

UPDATE Users SET is_active = true WHERE is_active IS NULL;

-- Default "Main" branch per gym + backfill existing rows
INSERT INTO Branches (gym_id, name, is_default, is_active)
SELECT g.id, 'Main', true, true
FROM Gyms g
WHERE NOT EXISTS (
    SELECT 1 FROM Branches b WHERE b.gym_id = g.id AND b.is_default = true
);

UPDATE Members m
SET branch_id = b.id
FROM Branches b
WHERE m.branch_id IS NULL AND b.gym_id = m.gym_id AND b.is_default = true;

UPDATE AuditLogs a
SET branch_id = b.id
FROM Branches b
WHERE a.branch_id IS NULL AND b.gym_id = a.gym_id AND b.is_default = true;

UPDATE Users u
SET branch_id = b.id
FROM Branches b
WHERE u.branch_id IS NULL
  AND u.gym_id = b.gym_id
  AND b.is_default = true
  AND u.role IN ('Front Desk', 'Help Desk');

-- Normalize legacy role/status values from earlier app versions
UPDATE Users SET role = 'Platform Admin' WHERE role IN ('Admin', 'admin');
UPDATE Users SET role = 'Front Desk' WHERE role IN ('Gym Staff', 'Help Desk');
UPDATE Members SET status = LOWER(TRIM(status)) WHERE status IS NOT NULL AND status <> LOWER(TRIM(status));
UPDATE Gyms SET subscription_status = LOWER(TRIM(subscription_status))
  WHERE subscription_status IS NOT NULL AND subscription_status <> LOWER(TRIM(subscription_status));

-- SMS OTP sessions and outbound message log
CREATE TABLE IF NOT EXISTS PhoneOtpSessions (
    id UUID PRIMARY KEY,
    purpose VARCHAR(32) NOT NULL,
    phone VARCHAR(20) NOT NULL,
    verification_id VARCHAR(255) NOT NULL,
    user_id INT REFERENCES Users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    verified_at TIMESTAMPTZ,
    consumed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_phone_otp_sessions_expires ON PhoneOtpSessions (expires_at);
CREATE INDEX IF NOT EXISTS idx_phone_otp_sessions_user ON PhoneOtpSessions (user_id) WHERE user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS SmsLog (
    id SERIAL PRIMARY KEY,
    recipient_phone VARCHAR(20),
    recipient_address VARCHAR(64),
    channel VARCHAR(16) NOT NULL DEFAULT 'sms',
    message_type VARCHAR(64) NOT NULL,
    entity_type VARCHAR(32),
    entity_id INT,
    message_id VARCHAR(255),
    sent_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS TelegramLinkTokens (
    id SERIAL PRIMARY KEY,
    member_id INT REFERENCES Members(id) ON DELETE CASCADE,
    gym_id INT REFERENCES Gyms(id) ON DELETE CASCADE,
    token VARCHAR(16) NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT telegram_link_tokens_target_check CHECK (
      (member_id IS NOT NULL AND gym_id IS NULL)
      OR (member_id IS NULL AND gym_id IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_telegram_link_tokens_member
    ON TelegramLinkTokens (member_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_telegram_link_tokens_gym
    ON TelegramLinkTokens (gym_id, created_at DESC)
    WHERE gym_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_telegram_link_tokens_expires
    ON TelegramLinkTokens (expires_at)
    WHERE used_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_sms_log_daily_dedupe
    ON SmsLog (message_type, entity_type, entity_id, ((sent_at AT TIME ZONE 'UTC')::date))
    WHERE entity_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sms_log_sent_at ON SmsLog (sent_at);
CREATE INDEX IF NOT EXISTS idx_sms_log_channel ON SmsLog (channel);

-- Desk check-ins + gym visit-cap settings (Phase 2)
CREATE TABLE IF NOT EXISTS CheckIns (
    id SERIAL PRIMARY KEY,
    gym_id INT NOT NULL REFERENCES Gyms(id) ON DELETE CASCADE,
    branch_id INT NOT NULL REFERENCES Branches(id) ON DELETE RESTRICT,
    member_id INT NOT NULL REFERENCES Members(id) ON DELETE CASCADE,
    checked_in_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    checked_in_by_user_id INT REFERENCES Users(id) ON DELETE SET NULL,
    method VARCHAR(30) NOT NULL DEFAULT 'search'
      CHECK (method IN ('search', 'member_qr', 'station_qr')),
    notes TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_checkins_gym_branch_at
  ON CheckIns (gym_id, branch_id, checked_in_at DESC);

CREATE INDEX IF NOT EXISTS idx_checkins_member_at
  ON CheckIns (member_id, checked_in_at DESC);

CREATE INDEX IF NOT EXISTS idx_checkins_gym_at
  ON CheckIns (gym_id, checked_in_at DESC);

CREATE TABLE IF NOT EXISTS NotificationInbox (
  user_id INTEGER PRIMARY KEY REFERENCES Users(id) ON DELETE CASCADE,
  read_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  dismissed_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE Gyms
  ADD COLUMN IF NOT EXISTS visits_per_week SMALLINT
    CHECK (visits_per_week IS NULL OR (visits_per_week >= 1 AND visits_per_week <= 7)),
  ADD COLUMN IF NOT EXISTS week_starts_on VARCHAR(10) NOT NULL DEFAULT 'monday'
    CHECK (week_starts_on IN ('monday', 'sunday')),
  ADD COLUMN IF NOT EXISTS one_checkin_per_day BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS over_limit_policy VARCHAR(20) NOT NULL DEFAULT 'block'
    CHECK (over_limit_policy IN ('block', 'warn_allow')),
  ADD COLUMN IF NOT EXISTS station_self_checkin BOOLEAN NOT NULL DEFAULT false;

-- Default SaaS plan catalog (production + fresh installs; skipped once plans exist)
INSERT INTO SaaSPlans (name, duration, price, description, is_active)
SELECT v.name, v.duration, v.price, v.description, v.is_active
FROM (VALUES
    ('Monthly Starter', 1, 99.00, 'Monthly platform license for a single gym.', true),
    ('Quarterly Pro', 3, 249.00, 'Quarterly billing with standard support.', true),
    ('Yearly Standard', 12, 899.00, 'Annual license — best value.', true)
) AS v(name, duration, price, description, is_active)
WHERE NOT EXISTS (SELECT 1 FROM SaaSPlans LIMIT 1);
