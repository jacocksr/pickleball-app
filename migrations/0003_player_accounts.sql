-- Additive only: existing roster IDs, games and ratings are not changed.
CREATE TABLE IF NOT EXISTS player_account_links (
  player_id INTEGER PRIMARY KEY,
  workos_user_id TEXT UNIQUE,
  invite_hash TEXT UNIQUE,
  email_key TEXT,
  invite_expires_at INTEGER,
  linked_at INTEGER
);
CREATE TABLE IF NOT EXISTS player_account_sessions (
  token_hash TEXT PRIMARY KEY,
  workos_user_id TEXT NOT NULL,
  workos_session_id TEXT NOT NULL,
  email_key TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_player_account_sessions_expiry ON player_account_sessions(expires_at);
