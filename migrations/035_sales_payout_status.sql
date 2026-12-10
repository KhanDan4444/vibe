-- Whether the admin has paid the salesperson their cut of a license payment.
-- Pending until an admin marks it paid. The gym paying Niku does not change this.

ALTER TABLE SaaSPayments
  ADD COLUMN IF NOT EXISTS sales_payout_status VARCHAR(20) NOT NULL DEFAULT 'pending';

ALTER TABLE SaaSPayments DROP CONSTRAINT IF EXISTS saaspayments_sales_payout_status;
ALTER TABLE SaaSPayments ADD CONSTRAINT saaspayments_sales_payout_status
  CHECK (sales_payout_status IN ('pending', 'paid'));
