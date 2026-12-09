-- Sales accounts register gyms. The gym remembers who registered it.
-- License revenue for a sales person is the enroll payment on those gyms, not later renewals.

ALTER TABLE Gyms
  ADD COLUMN IF NOT EXISTS registered_by_user_id INT REFERENCES Users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_gyms_registered_by
  ON Gyms (registered_by_user_id)
  WHERE registered_by_user_id IS NOT NULL;
