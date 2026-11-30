-- Web account administration. Accounts are soft-deleted so the game's
-- document store, match history and audit trail keep referential integrity,
-- while the player disappears from the site and leaderboards immediately.

ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

CREATE INDEX IF NOT EXISTS users_deleted_idx ON users (deleted_at);
CREATE INDEX IF NOT EXISTS users_banned_idx ON users (banned) WHERE banned = true;