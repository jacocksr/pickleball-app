-- Additive, idempotent, private per-account appearance. No roster IDs or stats change.
CREATE TABLE IF NOT EXISTS player_profile_styles (
  workos_user_id TEXT PRIMARY KEY,
  player_id INTEGER NOT NULL,
  avatar TEXT NOT NULL CHECK(avatar IN ('initials','ball','trophy','player','photo')),
  font TEXT NOT NULL CHECK(font IN ('dink','sport','classic')),
  color TEXT NOT NULL CHECK(color IN ('mint','blue','gold','plum','coral','slate')),
  photo TEXT,
  updated_at INTEGER NOT NULL,
  CHECK ((avatar='photo' AND photo IS NOT NULL AND length(photo)<=80000) OR (avatar<>'photo' AND photo IS NULL))
);
