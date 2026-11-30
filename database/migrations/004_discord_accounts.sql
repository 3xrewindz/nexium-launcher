-- Discord account linking.
-- Discord is optional: local installs work entirely with email + password.
-- Accounts created through Discord start with password_set = false so the
-- player can choose a launcher password later without knowing a random one.

BEGIN;

ALTER TABLE users ADD COLUMN IF NOT EXISTS discord_linked_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_set boolean NOT NULL DEFAULT true;

CREATE UNIQUE INDEX IF NOT EXISTS users_discord_id_uq
  ON users (discord_id)
  WHERE discord_id IS NOT NULL AND discord_id <> '';

COMMIT;
