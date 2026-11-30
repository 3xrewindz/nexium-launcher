-- Discord owner IDs remain in the deployment environment (DISCORD_ADMIN_IDS).
-- This table is the separate, revocable website administrator whitelist. Only
-- the Discord bot's permanent-owner commands may grant or revoke rows here.

CREATE TABLE IF NOT EXISTS admin_whitelist (
  discord_id  text PRIMARY KEY,
  granted_by  text NOT NULL,
  granted_at  timestamptz NOT NULL DEFAULT now(),
  revoked_by  text,
  revoked_at  timestamptz
);

CREATE INDEX IF NOT EXISTS admin_whitelist_active_idx
  ON admin_whitelist (discord_id)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS admin_whitelist_events (
  id               bigserial PRIMARY KEY,
  action           text NOT NULL CHECK (action IN ('grant', 'revoke')),
  discord_id       text NOT NULL,
  actor_discord_id text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS admin_whitelist_events_created_idx
  ON admin_whitelist_events (created_at DESC);
