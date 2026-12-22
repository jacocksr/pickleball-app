CREATE TABLE IF NOT EXISTS player_requests (
  id TEXT PRIMARY KEY,
  workos_user_id TEXT NOT NULL UNIQUE,
  email_key TEXT NOT NULL,
  player_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
-- Any successful link supersedes competing requests, including direct invites.
CREATE TRIGGER IF NOT EXISTS requests_after_link AFTER INSERT ON player_account_links
WHEN NEW.workos_user_id IS NOT NULL BEGIN
  DELETE FROM player_requests WHERE player_id=NEW.player_id OR workos_user_id=NEW.workos_user_id;
END;
CREATE TRIGGER IF NOT EXISTS requests_after_claim AFTER UPDATE OF workos_user_id ON player_account_links
WHEN NEW.workos_user_id IS NOT NULL BEGIN
  DELETE FROM player_requests WHERE player_id=NEW.player_id OR workos_user_id=NEW.workos_user_id;
END;
