CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS schema_migrations (
  id text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TYPE user_role AS ENUM ('player', 'admin');
CREATE TYPE invite_status AS ENUM ('pending', 'accepted', 'rejected', 'cancelled');
CREATE TYPE tournament_state AS ENUM ('draft', 'registration_open', 'registration_closed', 'cancelled');
CREATE TYPE registration_state AS ENUM ('confirmed', 'waitlisted', 'cancelled');

CREATE TABLE users (
  id uuid PRIMARY KEY,
  username text NOT NULL,
  dob date NOT NULL,
  role user_role NOT NULL DEFAULT 'player',
  university text,
  location text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_username_lower_uidx ON users (lower(username));

CREATE TABLE games (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL
);

INSERT INTO games (code, name) VALUES
  ('bgmi', 'BGMI'),
  ('ff_max', 'Free Fire MAX');

CREATE TABLE game_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id),
  game_id uuid NOT NULL REFERENCES games (id),
  ingame_uid text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT game_profiles_game_uid_uidx UNIQUE (game_id, ingame_uid),
  CONSTRAINT game_profiles_user_game_uidx UNIQUE (user_id, game_id),
  CONSTRAINT game_profiles_ingame_uid_trimmed CHECK (char_length(ingame_uid) > 0 AND ingame_uid = btrim(ingame_uid))
);

CREATE TABLE teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL REFERENCES games (id),
  name text NOT NULL,
  captain_id uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE team_members (
  team_id uuid NOT NULL REFERENCES teams (id),
  user_id uuid NOT NULL REFERENCES users (id),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, user_id)
);

CREATE TABLE team_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES teams (id),
  invitee_id uuid NOT NULL REFERENCES users (id),
  status invite_status NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz
);
CREATE UNIQUE INDEX team_invites_pending_uidx
  ON team_invites (team_id, invitee_id)
  WHERE status = 'pending';

CREATE TABLE tournaments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL REFERENCES games (id),
  name text NOT NULL,
  team_size smallint NOT NULL,
  capacity integer NOT NULL,
  slots_taken integer NOT NULL DEFAULT 0,
  state tournament_state NOT NULL DEFAULT 'draft',
  reg_opens_at timestamptz NOT NULL,
  reg_closes_at timestamptz NOT NULL,
  created_by uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tournaments_team_size_chk CHECK (team_size IN (1, 2, 4)),
  CONSTRAINT tournaments_capacity_chk CHECK (capacity > 0),
  CONSTRAINT tournaments_slots_chk CHECK (slots_taken >= 0 AND slots_taken <= capacity),
  CONSTRAINT tournaments_window_chk CHECK (reg_closes_at > reg_opens_at)
);
CREATE INDEX tournaments_game_state_idx ON tournaments (game_id, state);

CREATE TABLE registrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL REFERENCES tournaments (id),
  team_id uuid REFERENCES teams (id),
  captain_id uuid NOT NULL REFERENCES users (id),
  state registration_state NOT NULL,
  waitlist_no integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT registrations_waitlist_chk CHECK (
    (state = 'waitlisted' AND waitlist_no IS NOT NULL)
    OR (state <> 'waitlisted' AND waitlist_no IS NULL)
  )
);
CREATE UNIQUE INDEX registrations_active_team_uidx
  ON registrations (tournament_id, team_id)
  WHERE team_id IS NOT NULL AND state <> 'cancelled';
CREATE UNIQUE INDEX registrations_active_solo_uidx
  ON registrations (tournament_id, captain_id)
  WHERE team_id IS NULL AND state <> 'cancelled';
CREATE INDEX registrations_waitlist_idx
  ON registrations (tournament_id, waitlist_no)
  WHERE state = 'waitlisted';

CREATE TABLE registration_players (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id uuid NOT NULL REFERENCES registrations (id),
  tournament_id uuid NOT NULL REFERENCES tournaments (id),
  user_id uuid NOT NULL REFERENCES users (id),
  ingame_uid text NOT NULL,
  active boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX registration_players_active_uidx
  ON registration_players (tournament_id, user_id)
  WHERE active;

CREATE TABLE idempotency_keys (
  user_id uuid NOT NULL REFERENCES users (id),
  key text NOT NULL,
  method text NOT NULL,
  path text NOT NULL,
  request_hash text NOT NULL,
  status_code integer,
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);

ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE games ENABLE ROW LEVEL SECURITY;
ALTER TABLE game_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE tournaments ENABLE ROW LEVEL SECURITY;
ALTER TABLE registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE registration_players ENABLE ROW LEVEL SECURITY;
ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;
