-- OGFN Season X platform schema (PostgreSQL 14+)
-- Applied by backend/src/db/migrate.ts in lexical filename order.

BEGIN;

-- ---------------------------------------------------------------------------
-- Accounts
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS users (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      text NOT NULL UNIQUE,
  email           text NOT NULL,
  username        text NOT NULL,
  password_hash   text NOT NULL,
  role            text NOT NULL DEFAULT 'player' CHECK (role IN ('player', 'moderator', 'admin')),
  banned          boolean NOT NULL DEFAULT false,
  ban_reason      text,
  display_name    text,
  bio             text NOT NULL DEFAULT '',
  country         text,
  avatar_url      text,
  discord_id      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  last_login_at   timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_uq ON users (lower(email));
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_uq ON users (lower(username));
CREATE INDEX IF NOT EXISTS users_created_at_idx ON users (created_at DESC);

CREATE TABLE IF NOT EXISTS sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_hash  text NOT NULL UNIQUE,
  user_agent    text,
  ip            text,
  device_name   text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz
);

CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_active_idx ON sessions (expires_at) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS user_settings (
  user_id        uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  theme          text NOT NULL DEFAULT 'ember',
  language       text NOT NULL DEFAULT 'en',
  notifications  jsonb NOT NULL DEFAULT '{}'::jsonb,
  launcher       jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Game protocol document store
--
-- Sirius' game services (OAuth, MCP profiles, XMPP, matchmaker) were written
-- against MongoDB documents. Rather than weakening those proven code paths,
-- the document collections live in JSONB with the same shape and are indexed
-- on the fields the game queries use.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS game_documents (
  collection  text NOT NULL,
  id          text NOT NULL,
  data        jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (collection, id)
);

CREATE INDEX IF NOT EXISTS game_documents_gin ON game_documents USING gin (data jsonb_path_ops);

CREATE UNIQUE INDEX IF NOT EXISTS game_users_email_uq
  ON game_documents (lower(data->>'email')) WHERE collection = 'Users';
CREATE UNIQUE INDEX IF NOT EXISTS game_users_username_uq
  ON game_documents (lower(data->>'username')) WHERE collection = 'Users';
CREATE UNIQUE INDEX IF NOT EXISTS game_users_account_uq
  ON game_documents ((data->>'accountId')) WHERE collection = 'Users';
CREATE UNIQUE INDEX IF NOT EXISTS game_accounts_account_uq
  ON game_documents ((data->>'accountId')) WHERE collection = 'Accounts';
CREATE UNIQUE INDEX IF NOT EXISTS game_friends_account_uq
  ON game_documents ((data->>'accountId')) WHERE collection = 'Friends';
CREATE UNIQUE INDEX IF NOT EXISTS game_exchange_code_uq
  ON game_documents ((data->>'exchange_code')) WHERE collection = 'ExchangeCodes';
CREATE INDEX IF NOT EXISTS game_servers_lookup
  ON game_documents ((data->>'playlist'), (data->>'region'), (data->>'buildId'))
  WHERE collection = 'Servers';

-- ---------------------------------------------------------------------------
-- Career statistics (website-facing aggregates; game profiles remain the
-- authoritative in-game records)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS player_stats (
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode         text NOT NULL CHECK (mode IN ('solos', 'duos', 'squad', 'ltm')),
  matches      integer NOT NULL DEFAULT 0,
  wins         integer NOT NULL DEFAULT 0,
  kills        integer NOT NULL DEFAULT 0,
  deaths       integer NOT NULL DEFAULT 0,
  damage       integer NOT NULL DEFAULT 0,
  minutes      integer NOT NULL DEFAULT 0,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, mode)
);

-- ---------------------------------------------------------------------------
-- Social
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS friendships (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  addressee_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'blocked')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  responded_at  timestamptz,
  CHECK (requester_id <> addressee_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS friendships_pair_uq
  ON friendships (least(requester_id, addressee_id), greatest(requester_id, addressee_id));
CREATE INDEX IF NOT EXISTS friendships_addressee_idx ON friendships (addressee_id, status);

CREATE TABLE IF NOT EXISTS parties (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,
  leader_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        text NOT NULL DEFAULT 'Party',
  playlist    text NOT NULL DEFAULT 'playlist_defaultsolo',
  region      text NOT NULL DEFAULT 'NAE',
  max_size    integer NOT NULL DEFAULT 4 CHECK (max_size BETWEEN 1 AND 16),
  is_open     boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS party_members (
  party_id   uuid NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       text NOT NULL DEFAULT 'member' CHECK (role IN ('leader', 'member')),
  joined_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (party_id, user_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS party_members_one_party ON party_members (user_id);

-- ---------------------------------------------------------------------------
-- Arena
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS arena_seasons (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text NOT NULL UNIQUE,
  name        text NOT NULL,
  starts_at   timestamptz NOT NULL DEFAULT now(),
  ends_at     timestamptz,
  is_active   boolean NOT NULL DEFAULT false,
  rules       jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS arena_one_active_season ON arena_seasons (is_active) WHERE is_active;

CREATE TABLE IF NOT EXISTS arena_profiles (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  season_id       uuid NOT NULL REFERENCES arena_seasons(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  points          integer NOT NULL DEFAULT 0 CHECK (points >= 0),
  highest_points  integer NOT NULL DEFAULT 0,
  division        text NOT NULL,
  matches         integer NOT NULL DEFAULT 0,
  wins            integer NOT NULL DEFAULT 0,
  kills           integer NOT NULL DEFAULT 0,
  placement_pts   integer NOT NULL DEFAULT 0,
  elimination_pts integer NOT NULL DEFAULT 0,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (season_id, user_id)
);

CREATE INDEX IF NOT EXISTS arena_profiles_leaderboard
  ON arena_profiles (season_id, points DESC, wins DESC, matches ASC);

CREATE TABLE IF NOT EXISTS arena_matches (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  season_id         uuid NOT NULL REFERENCES arena_seasons(id) ON DELETE CASCADE,
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  playlist          text NOT NULL DEFAULT 'playlist_defaultsolo',
  placement         integer NOT NULL CHECK (placement >= 1),
  eliminations      integer NOT NULL DEFAULT 0 CHECK (eliminations >= 0),
  placement_pts     integer NOT NULL DEFAULT 0,
  elimination_pts   integer NOT NULL DEFAULT 0,
  bus_fare          integer NOT NULL DEFAULT 0,
  points_delta      integer NOT NULL,
  points_after      integer NOT NULL,
  division_before   text NOT NULL,
  division_after    text NOT NULL,
  client_match_id   text,
  metadata          jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS arena_matches_user_idx ON arena_matches (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS arena_matches_season_idx ON arena_matches (season_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS arena_matches_idempotency
  ON arena_matches (user_id, client_match_id) WHERE client_match_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS arena_rank_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  season_id     uuid NOT NULL REFERENCES arena_seasons(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id      uuid REFERENCES arena_matches(id) ON DELETE SET NULL,
  division_from text NOT NULL,
  division_to   text NOT NULL,
  points_after  integer NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS arena_rank_events_user_idx ON arena_rank_events (user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Content, launcher, operations
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS news_posts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug          text NOT NULL UNIQUE,
  title         text NOT NULL,
  excerpt       text NOT NULL DEFAULT '',
  body_md       text NOT NULL DEFAULT '',
  cover_image   text,
  category      text NOT NULL DEFAULT 'news',
  author_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  is_published  boolean NOT NULL DEFAULT true,
  published_at  timestamptz NOT NULL DEFAULT now(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS news_published_idx ON news_posts (is_published, published_at DESC);

CREATE TABLE IF NOT EXISTS launcher_releases (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel       text NOT NULL DEFAULT 'stable' CHECK (channel IN ('stable', 'beta')),
  version       text NOT NULL,
  notes         text NOT NULL DEFAULT '',
  download_url  text NOT NULL,
  sha256        text NOT NULL,
  size_bytes    bigint NOT NULL DEFAULT 0,
  is_current    boolean NOT NULL DEFAULT false,
  published_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel, version)
);

CREATE UNIQUE INDEX IF NOT EXISTS launcher_one_current_release
  ON launcher_releases (channel) WHERE is_current;

CREATE TABLE IF NOT EXISTS error_reports (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  source       text NOT NULL CHECK (source IN ('launcher', 'website', 'backend', 'game')),
  message      text NOT NULL,
  stack        text,
  app_version  text,
  metadata     jsonb NOT NULL DEFAULT '{}'::jsonb,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'triaged', 'fixed', 'ignored')),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS error_reports_created_idx ON error_reports (created_at DESC);

CREATE TABLE IF NOT EXISTS server_sessions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_key        text NOT NULL UNIQUE,
  host_user_id       uuid REFERENCES users(id) ON DELETE SET NULL,
  name               text NOT NULL,
  mode               text NOT NULL DEFAULT 'listen',
  playlist           text NOT NULL,
  region             text NOT NULL,
  build_id           text NOT NULL,
  address            text,
  port               integer,
  players            integer NOT NULL DEFAULT 0,
  max_players        integer NOT NULL DEFAULT 100,
  state              text NOT NULL DEFAULT 'online' CHECK (state IN ('starting', 'online', 'full', 'offline')),
  last_heartbeat_at  timestamptz NOT NULL DEFAULT now(),
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS server_sessions_public_idx ON server_sessions (state, last_heartbeat_at DESC);

CREATE TABLE IF NOT EXISTS audit_log (
  id           bigserial PRIMARY KEY,
  actor_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  action       text NOT NULL,
  target_type  text,
  target_id    text,
  metadata     jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip           text,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS audit_log_created_idx ON audit_log (created_at DESC);

CREATE TABLE IF NOT EXISTS platform_settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Seeds
-- ---------------------------------------------------------------------------

INSERT INTO platform_settings (key, value) VALUES
  ('site', '{"name":"Nexium","tagline":"Chapter 2 Season 2. 12.50. Rebuilt.","discordUrl":"","supportEmail":"","maintenance":false,"registrationOpen":true}'::jsonb),
  ('game_build', '{"version":"12.50","cl":"13137020","season":"Chapter 2 Season 2","shippingExe":"FortniteGame/Binaries/Win64/FortniteClient-Win64-Shipping.exe","launchArgs":["-EpicPortal"]}'::jsonb),
  ('downloads', '{"gameBuildNote":"You must supply your own legally obtained Fortnite 12.50 build. No game files are distributed.","launcherChannel":"stable"}'::jsonb)
ON CONFLICT (key) DO NOTHING;

INSERT INTO arena_seasons (slug, name, starts_at, is_active, rules) VALUES (
  'season-x',
  'Season X',
  now(),
  true,
  '{
    "eliminationPoints": 1,
    "placementPoints": {"1": 20, "2": 16, "3": 13, "4": 11, "5": 10, "6": 9, "7": 8, "8": 7, "9": 6, "10": 5, "11-15": 4, "16-25": 2},
    "busFare": {"open_1": 0, "open_2": 1, "open_3": 2, "contender_1": 3, "contender_2": 3, "contender_3": 3, "champion_1": 4, "champion_2": 4, "champion_3": 4},
    "divisions": [
      {"key": "open_1", "name": "Open League I", "minPoints": 0, "tier": "open"},
      {"key": "open_2", "name": "Open League II", "minPoints": 150, "tier": "open"},
      {"key": "open_3", "name": "Open League III", "minPoints": 300, "tier": "open"},
      {"key": "contender_1", "name": "Contender League I", "minPoints": 500, "tier": "contender"},
      {"key": "contender_2", "name": "Contender League II", "minPoints": 750, "tier": "contender"},
      {"key": "contender_3", "name": "Contender League III", "minPoints": 1000, "tier": "contender"},
      {"key": "champion_1", "name": "Champion League I", "minPoints": 1500, "tier": "champion"},
      {"key": "champion_2", "name": "Champion League II", "minPoints": 2200, "tier": "champion"},
      {"key": "champion_3", "name": "Champion League III", "minPoints": 3000, "tier": "champion"}
    ]
  }'::jsonb
) ON CONFLICT (slug) DO NOTHING;

INSERT INTO news_posts (slug, title, excerpt, body_md, category, is_published, published_at) VALUES
  (
    'welcome-to-ogfn-season-x',
    'Welcome to Nexium Season X',
    'Chapter 1 Season X, build 10.40.2 (CL-9380822), running on our own backend. Here is what is live and what is still being built.',
    E'# Welcome to Nexium Season X\n\nThe server is live on **Fortnite 10.40.2 / CL-9380822**. Accounts, profiles, cosmetics, the item shop and the Arena ladder all run on our PostgreSQL-backed services.\n\n## What works today\n\n- Account registration and sign-in on the website and in the launcher\n- Full locker, cosmetics and item shop through the game''s own services\n- Friends, parties and presence\n- Arena points, divisions and public leaderboards\n\n## What is not here yet\n\nReal-player matches require a dedicated game server. The Season X client does not ship one, so lobbies are hosted client-side with bots. Read the Game Server section for the exact gap list.\n\nSee you on the island.',
    'announcement',
    true,
    now() - interval '2 days'
  ),
  (
    'arena-ladder-explained',
    'The Arena ladder, explained',
    'Eliminations, placement, bus fare and the road from Open League to Champion. All the numbers.',
    E'# Arena\n\nEvery Arena match earns **1 point per elimination**. Placement pays from **20 points for a victory royale** down to **2 points for a top 25** finish.\n\nBus fare is charged when you enter a match: free in Open League I, then 1, 2, 3 or 4 points as you climb. You can never fall below zero.\n\n## Divisions\n\n| Division | Points |\n| --- | --- |\n| Open League I | 0 |\n| Open League II | 150 |\n| Open League III | 300 |\n| Contender League I | 500 |\n| Contender League II | 750 |\n| Contender League III | 1000 |\n| Champion League I | 1500 |\n| Champion League II | 2200 |\n| Champion League III | 3000 |\n\nThe full ruleset is published on the Arena page and stored per season in the database.',
    'arena',
    true,
    now() - interval '1 day'
  ),
  (
    'launcher-security',
    'Launcher 1.0.0 and what it validates',
    'The launcher checks your installation before it lets you press Play, and never bundles game files.',
    E'# Launcher 1.0.0\n\nNexium does not distribute Fortnite. You point the launcher at a build you already own. Before Play is enabled it validates:\n\n- `FortniteClient-Win64-Shipping.exe` exists\n- the executable reports build **10.40.2** / CL **9380822**\n- the `FortniteGame/Content/Paks` directory is present and non-trivial\n- the launcher''s server DLLs match their manifest hashes\n\nIf a check fails the launcher tells you which one and why.',
    'launcher',
    true,
    now()
  )
ON CONFLICT (slug) DO NOTHING;

INSERT INTO launcher_releases (channel, version, notes, download_url, sha256, size_bytes, is_current, published_at)
VALUES ('stable', '1.0.0', 'Initial public release.', '', '', 0, true, now())
ON CONFLICT (channel, version) DO NOTHING;

COMMIT;
