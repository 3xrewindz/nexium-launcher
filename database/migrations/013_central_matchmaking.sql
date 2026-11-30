-- Central matchmaking and dedicated game-server registry.
--
-- The game protocol matchmaker must never allocate a loopback or invented
-- server. A server can only be selected after a trusted game-service agent has
-- registered it and refreshed its heartbeat, and a matchmaking ticket is only
-- marked matched after a real server row has been reserved for it.

CREATE TABLE IF NOT EXISTS game_servers (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  server_key        text NOT NULL UNIQUE,
  name              text NOT NULL,
  address           text NOT NULL,
  port              integer NOT NULL CHECK (port BETWEEN 1 AND 65535),
  region            text NOT NULL CHECK (region IN ('NAE', 'NAW', 'NAC', 'EU')),
  playlist          text NOT NULL,
  build_id          text NOT NULL,
  capacity          integer NOT NULL DEFAULT 100 CHECK (capacity BETWEEN 1 AND 1000),
  players           integer NOT NULL DEFAULT 0 CHECK (players >= 0),
  state             text NOT NULL DEFAULT 'online'
                    CHECK (state IN ('starting', 'online', 'full', 'draining', 'offline')),
  last_heartbeat_at timestamptz NOT NULL DEFAULT now(),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS game_servers_available_idx
  ON game_servers (region, playlist, build_id, state, last_heartbeat_at DESC);

CREATE TABLE IF NOT EXISTS matchmaking_tickets (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id       text NOT NULL UNIQUE,
  user_id         uuid REFERENCES users(id) ON DELETE SET NULL,
  account_id      text NOT NULL,
  build_id        text NOT NULL,
  playlist        text NOT NULL,
  region          text NOT NULL CHECK (region IN ('NAE', 'NAW', 'NAC', 'EU')),
  party_size      integer NOT NULL DEFAULT 1 CHECK (party_size BETWEEN 1 AND 4),
  status          text NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued', 'matched', 'cancelled', 'expired')),
  server_id       uuid REFERENCES game_servers(id) ON DELETE SET NULL,
  session_id      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  matched_at      timestamptz,
  expires_at      timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS matchmaking_tickets_queue_idx
  ON matchmaking_tickets (status, region, playlist, build_id, created_at)
  WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS matchmaking_tickets_account_idx
  ON matchmaking_tickets (account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS matchmaking_sessions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id      text NOT NULL,
  ticket_id       uuid NOT NULL UNIQUE REFERENCES matchmaking_tickets(id) ON DELETE CASCADE,
  user_id         uuid REFERENCES users(id) ON DELETE SET NULL,
  account_id      text NOT NULL,
  server_id       uuid NOT NULL REFERENCES game_servers(id) ON DELETE RESTRICT,
  region          text NOT NULL CHECK (region IN ('NAE', 'NAW', 'NAC', 'EU')),
  playlist        text NOT NULL,
  status          text NOT NULL DEFAULT 'assigned'
                  CHECK (status IN ('assigned', 'connected', 'ended', 'abandoned')),
  assigned_at     timestamptz NOT NULL DEFAULT now(),
  connected_at    timestamptz,
  ended_at        timestamptz
);

CREATE INDEX IF NOT EXISTS matchmaking_sessions_lookup_idx
  ON matchmaking_sessions (session_id, account_id, status);
CREATE INDEX IF NOT EXISTS matchmaking_sessions_server_idx
  ON matchmaking_sessions (server_id, status);

CREATE TABLE IF NOT EXISTS matchmaking_results (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id      text NOT NULL,
  account_id      text NOT NULL,
  placement       integer CHECK (placement BETWEEN 1 AND 1000),
  eliminations    integer CHECK (eliminations >= 0),
  outcome         text NOT NULL DEFAULT 'completed'
                  CHECK (outcome IN ('completed', 'eliminated', 'abandoned')),
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, account_id)
);

CREATE INDEX IF NOT EXISTS matchmaking_results_created_idx
  ON matchmaking_results (created_at DESC);

-- Player region preference is stored in the existing launcher settings JSON.
-- The matchmaking ticket endpoint reads it so the launcher's region selector
-- genuinely changes which server pool is used.
UPDATE user_settings
   SET launcher = jsonb_set(COALESCE(launcher, '{}'::jsonb), '{region}', '"NAE"'::jsonb, true)
 WHERE launcher->>'region' IS NULL;
