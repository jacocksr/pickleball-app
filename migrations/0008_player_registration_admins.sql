-- Add only account registration settings and explicit account-based admin grants.
-- The existing password administrator remains the only role-grant authority.
CREATE TABLE IF NOT EXISTS player_registration_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  trusted_claims INTEGER NOT NULL CHECK(trusted_claims IN(0,1)),
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS player_account_admins (
  player_id INTEGER PRIMARY KEY,
  workos_user_id TEXT NOT NULL UNIQUE,
  linked_at INTEGER NOT NULL,
  granted_at INTEGER NOT NULL
);
