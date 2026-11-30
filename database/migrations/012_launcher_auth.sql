-- Shared launcher/website Discord OAuth handoff.
-- The launcher starts the flow against the website API, Discord redirects to
-- the website callback, and the launcher polls the API with a secret that never
-- appears in a URL. Rows are short-lived and consumed exactly once.

CREATE TABLE IF NOT EXISTS launcher_auth_requests (
  id              uuid PRIMARY KEY,
  state           text NOT NULL UNIQUE,
  poll_hash       text NOT NULL,
  verifier        text NOT NULL,
  redirect_uri    text NOT NULL,
  status          text NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'exchanging', 'completed', 'error', 'expired', 'consumed')),
  user_id         uuid REFERENCES users(id) ON DELETE CASCADE,
  refresh_token   text,
  error           text,
  created         boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  completed_at    timestamptz,
  consumed_at     timestamptz
);

CREATE INDEX IF NOT EXISTS launcher_auth_expiry_idx
  ON launcher_auth_requests (expires_at);

CREATE INDEX IF NOT EXISTS launcher_auth_status_idx
  ON launcher_auth_requests (status);
