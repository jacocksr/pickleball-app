-- New allowed options without rebuilding the already-deployed v1 table.
-- Existing v1 preferences remain readable. An account's next appearance save
-- upserts its v2 preferences and retires only its redundant v1 row atomically.
CREATE TABLE IF NOT EXISTS player_profile_styles_v2 (
  workos_user_id TEXT PRIMARY KEY,
  player_id INTEGER NOT NULL,
  avatar TEXT NOT NULL CHECK(avatar IN ('initials','ball','trophy','player','photo') OR (avatar LIKE 'preset:%' AND length(avatar) BETWEEN 8 AND 47)),
  font TEXT NOT NULL CHECK(font IN ('dink','sport','classic')),
  color TEXT NOT NULL CHECK(color IN ('mint','blue','gold','plum','coral','slate','garnet')),
  photo TEXT,
  updated_at INTEGER NOT NULL,
  CHECK ((avatar='photo' AND photo IS NOT NULL AND length(photo)<=80000) OR (avatar<>'photo' AND photo IS NULL))
);
