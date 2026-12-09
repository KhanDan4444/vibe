-- Monthly commission is the smaller percent of license payments after the first one,
-- while the gym stays. commission_percent is the share of that first payment.

ALTER TABLE Users
  ADD COLUMN IF NOT EXISTS monthly_commission_percent NUMERIC(5, 2);

ALTER TABLE Users DROP CONSTRAINT IF EXISTS users_monthly_commission_percent_range;
ALTER TABLE Users ADD CONSTRAINT users_monthly_commission_percent_range
  CHECK (
    monthly_commission_percent IS NULL
    OR (monthly_commission_percent >= 0 AND monthly_commission_percent <= 100)
  );
