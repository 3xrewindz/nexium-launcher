-- Server-authoritative V-Bucks rewards and the free Chapter 2 Season 2 Battle Pass.
-- Every mutation is keyed so a retried or duplicated match report cannot pay twice.

CREATE TABLE IF NOT EXISTS reward_streaks (
  user_id        uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  current_streak integer NOT NULL DEFAULT 0 CHECK (current_streak >= 0),
  last_win_at    timestamptz,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS reward_matches (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_key         text NOT NULL,
  playlist          text NOT NULL DEFAULT 'playlist_defaultsolo',
  placement         integer NOT NULL CHECK (placement >= 1),
  eliminations      integer NOT NULL DEFAULT 0 CHECK (eliminations >= 0),
  victory           boolean NOT NULL DEFAULT false,
  streak_before     integer NOT NULL DEFAULT 0,
  streak_after      integer NOT NULL DEFAULT 0,
  elimination_vbucks integer NOT NULL DEFAULT 0,
  victory_vbucks    integer NOT NULL DEFAULT 0,
  streak_vbucks     integer NOT NULL DEFAULT 0,
  vbucks_earned     integer NOT NULL DEFAULT 0,
  balance_after     bigint NOT NULL DEFAULT 0,
  battle_pass_xp    integer NOT NULL DEFAULT 0,
  battle_pass_level integer NOT NULL DEFAULT 1,
  source            text NOT NULL DEFAULT 'service' CHECK (source = 'service'),
  metadata          jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, match_key)
);

CREATE INDEX IF NOT EXISTS reward_matches_user_idx ON reward_matches (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS reward_transactions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id      uuid NOT NULL REFERENCES reward_matches(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('elimination', 'victory', 'win_streak')),
  amount        integer NOT NULL CHECK (amount > 0),
  balance_after bigint NOT NULL,
  description   text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (match_id, kind)
);

CREATE INDEX IF NOT EXISTS reward_transactions_user_idx
  ON reward_transactions (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS battle_pass_progress (
  user_id     uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  season      integer NOT NULL DEFAULT 12,
  total_xp    integer NOT NULL DEFAULT 0 CHECK (total_xp >= 0),
  level       integer NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 100),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS battle_pass_claims (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  season        integer NOT NULL DEFAULT 12,
  reward_key    text NOT NULL,
  tier          integer NOT NULL CHECK (tier BETWEEN 1 AND 100),
  track         text NOT NULL CHECK (track IN ('free', 'paid')),
  item_template text NOT NULL,
  item_name     text NOT NULL,
  quantity      integer NOT NULL DEFAULT 1 CHECK (quantity > 0),
  claimed_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, season, reward_key)
);

CREATE INDEX IF NOT EXISTS battle_pass_claims_user_idx
  ON battle_pass_claims (user_id, season, tier);
