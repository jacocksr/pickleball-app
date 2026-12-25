-- Match comments have their own independent one-reaction-per-account state.
CREATE TABLE IF NOT EXISTS social_comment_reactions (
  comment_id INTEGER NOT NULL REFERENCES social_comments(id),
  author_uid TEXT NOT NULL,
  player_id INTEGER NOT NULL,
  linked_at INTEGER NOT NULL,
  reaction TEXT NOT NULL CHECK(reaction IN ('fire','laugh','clap','brutal','rooster') OR (substr(reaction,1,6)='emoji:' AND length(reaction) BETWEEN 7 AND 70)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(comment_id,author_uid)
);
CREATE INDEX IF NOT EXISTS idx_social_comment_reactions_comment ON social_comment_reactions(comment_id,reaction);
