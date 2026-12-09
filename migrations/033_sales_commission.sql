-- First-payment commission set by the admin when a sales account is created.
-- This percent applies to the gym's first license payment. Later payments use monthly_commission_percent.

ALTER TABLE Users
  ADD COLUMN IF NOT EXISTS commission_percent NUMERIC(5, 2);

ALTER TABLE Users DROP CONSTRAINT IF EXISTS users_commission_percent_range;
ALTER TABLE Users ADD CONSTRAINT users_commission_percent_range
  CHECK (
    commission_percent IS NULL
    OR (commission_percent >= 0 AND commission_percent <= 100)
  );
