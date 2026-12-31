ALTER TABLE tournaments
  ADD COLUMN starts_at timestamptz,
  ADD COLUMN next_waitlist_no integer NOT NULL DEFAULT 1;

UPDATE tournaments
SET starts_at = reg_closes_at + interval '1 hour'
WHERE starts_at IS NULL;

ALTER TABLE tournaments
  ALTER COLUMN starts_at SET NOT NULL;

ALTER TABLE tournaments
  ADD CONSTRAINT tournaments_starts_chk CHECK (starts_at > reg_closes_at);

CREATE UNIQUE INDEX registrations_waitlist_no_uidx
  ON registrations (tournament_id, waitlist_no)
  WHERE waitlist_no IS NOT NULL;
