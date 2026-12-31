CREATE TYPE registration_mode AS ENUM ('team', 'leader');
CREATE TYPE tournament_round AS ENUM ('qualifier', 'final');

CREATE TYPE registration_state_v2 AS ENUM (
  'confirmed',
  'waitlisted',
  'cancelled',
  'pending',
  'approved',
  'rejected'
);

DROP INDEX registrations_active_team_uidx;
DROP INDEX registrations_active_solo_uidx;
DROP INDEX registrations_waitlist_idx;
ALTER TABLE registrations DROP CONSTRAINT registrations_waitlist_chk;

ALTER TABLE registrations ALTER COLUMN state DROP DEFAULT;
ALTER TABLE registrations
  ALTER COLUMN state TYPE registration_state_v2
  USING state::text::registration_state_v2;
DROP TYPE registration_state;
ALTER TYPE registration_state_v2 RENAME TO registration_state;

ALTER TABLE registrations
  ADD CONSTRAINT registrations_waitlist_chk CHECK (
    (state = 'waitlisted' AND waitlist_no IS NOT NULL)
    OR (state <> 'waitlisted' AND waitlist_no IS NULL)
  );
CREATE INDEX registrations_waitlist_idx
  ON registrations (tournament_id, waitlist_no)
  WHERE state = 'waitlisted';

ALTER TABLE tournaments
  ADD COLUMN registration_mode registration_mode NOT NULL DEFAULT 'team',
  ADD COLUMN room_details_release_at timestamptz;

ALTER TABLE registrations
  ADD COLUMN squad_name text,
  ADD COLUMN leader_name text,
  ADD COLUMN whatsapp text,
  ADD COLUMN email text,
  ADD COLUMN consent_18_plus boolean,
  ADD COLUMN lobby smallint,
  ADD COLUMN admin_tie_break integer,
  ADD COLUMN finalist boolean NOT NULL DEFAULT false;

ALTER TABLE registrations
  ADD CONSTRAINT registrations_whatsapp_chk
    CHECK (whatsapp IS NULL OR whatsapp ~ '^[6-9][0-9]{9}$'),
  ADD CONSTRAINT registrations_lobby_chk
    CHECK (lobby IS NULL OR lobby BETWEEN 1 AND 5),
  ADD CONSTRAINT registrations_squad_name_chk
    CHECK (squad_name IS NULL OR (char_length(squad_name) > 0 AND squad_name = btrim(squad_name)));

ALTER TABLE registration_players
  ALTER COLUMN user_id DROP NOT NULL;

CREATE UNIQUE INDEX registrations_active_team_uidx
  ON registrations (tournament_id, team_id)
  WHERE team_id IS NOT NULL AND state NOT IN ('cancelled', 'rejected');
CREATE UNIQUE INDEX registrations_active_solo_uidx
  ON registrations (tournament_id, captain_id)
  WHERE team_id IS NULL AND state NOT IN ('cancelled', 'rejected');
CREATE UNIQUE INDEX registrations_active_squad_name_uidx
  ON registrations (tournament_id, lower(squad_name))
  WHERE squad_name IS NOT NULL AND state NOT IN ('cancelled', 'rejected');

DROP INDEX registration_players_active_uidx;
CREATE UNIQUE INDEX registration_players_active_user_uidx
  ON registration_players (tournament_id, user_id)
  WHERE active AND user_id IS NOT NULL;
CREATE UNIQUE INDEX registration_players_active_uid_uidx
  ON registration_players (tournament_id, ingame_uid)
  WHERE active;

CREATE TABLE tournament_rooms (
  tournament_id uuid NOT NULL REFERENCES tournaments (id),
  round tournament_round NOT NULL,
  lobby smallint NOT NULL,
  room_id text NOT NULL,
  room_password text NOT NULL,
  PRIMARY KEY (tournament_id, round, lobby),
  CONSTRAINT tournament_rooms_lobby_chk CHECK (
    (round = 'qualifier' AND lobby BETWEEN 1 AND 5)
    OR (round = 'final' AND lobby = 1)
  )
);

CREATE TABLE tournament_announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL REFERENCES tournaments (id),
  body text NOT NULL,
  created_by uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tournament_announcements_body_chk
    CHECK (char_length(body) > 0 AND body = btrim(body))
);

CREATE TABLE registration_results (
  registration_id uuid NOT NULL REFERENCES registrations (id),
  round tournament_round NOT NULL,
  placement integer NOT NULL,
  kills integer NOT NULL,
  PRIMARY KEY (registration_id, round),
  CONSTRAINT registration_results_placement_chk CHECK (placement BETWEEN 1 AND 12),
  CONSTRAINT registration_results_kills_chk CHECK (kills >= 0)
);

ALTER TABLE tournament_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE tournament_announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE registration_results ENABLE ROW LEVEL SECURITY;
