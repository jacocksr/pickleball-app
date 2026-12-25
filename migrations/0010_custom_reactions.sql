-- Keep existing themed reactions intact. Custom emoji are stored separately,
-- and the Worker switches between the two tables in one guarded transaction.
CREATE TABLE IF NOT EXISTS social_custom_reactions (
  post_id INTEGER NOT NULL REFERENCES social_posts(id),
  author_uid TEXT NOT NULL,
  player_id INTEGER NOT NULL,
  linked_at INTEGER NOT NULL,
  reaction TEXT NOT NULL CHECK(substr(reaction,1,6)='emoji:' AND length(reaction) BETWEEN 7 AND 70),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(post_id,author_uid)
);
CREATE INDEX IF NOT EXISTS idx_social_custom_reactions_post ON social_custom_reactions(post_id,reaction);
