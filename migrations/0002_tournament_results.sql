-- Existing rows in games are all pickup games and do not need to be changed.
-- One revisioned snapshot per shared tournament; each scored game is in games_json.
CREATE TABLE IF NOT EXISTS tournament_results (
  id TEXT PRIMARY KEY NOT NULL,
  creator_hash TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  payload_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  games_json TEXT NOT NULL CHECK (json_valid(games_json) AND json_type(games_json) = 'array')
);
CREATE INDEX IF NOT EXISTS idx_tournament_results_creator
  ON tournament_results (creator_hash, created_at);
