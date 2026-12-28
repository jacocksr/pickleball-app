-- Add five optional profile accents without rewriting the existing style table.
-- Existing appearance, photos, accounts, rankings and games are unchanged.
CREATE TABLE IF NOT EXISTS player_profile_accent_colors (
  workos_user_id TEXT PRIMARY KEY,
  player_id INTEGER NOT NULL,
  color TEXT NOT NULL CHECK(color IN ('teal','indigo','orange','lime','rose'))
);
