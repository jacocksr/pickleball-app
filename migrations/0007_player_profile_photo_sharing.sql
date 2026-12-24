-- Optional sharing consent, off for every existing uploaded photo.
CREATE TABLE IF NOT EXISTS player_profile_photo_sharing (
  workos_user_id TEXT PRIMARY KEY,
  player_id INTEGER NOT NULL
);
