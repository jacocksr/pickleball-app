// Mirrors migrations/0009_social.sql through 0011_comment_reactions.sql for preview databases.
export const SOCIAL_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS social_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_type TEXT NOT NULL,
  target_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(target_type,target_key)
)`,
  `CREATE TABLE IF NOT EXISTS social_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES social_posts(id),
  author_uid TEXT NOT NULL,
  player_id INTEGER NOT NULL,
  linked_at INTEGER NOT NULL,
  client_id TEXT NOT NULL,
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 500),
  created_at INTEGER NOT NULL,
  edited_at INTEGER,
  deleted_at INTEGER,
  UNIQUE(author_uid,client_id)
)`,
  `CREATE INDEX IF NOT EXISTS idx_social_comments_post ON social_comments(post_id,id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_social_comments_author ON social_comments(author_uid,created_at)`,
  `CREATE TABLE IF NOT EXISTS social_reactions (
  post_id INTEGER NOT NULL REFERENCES social_posts(id),
  author_uid TEXT NOT NULL,
  player_id INTEGER NOT NULL,
  linked_at INTEGER NOT NULL,
  reaction TEXT NOT NULL CHECK(reaction IN ('fire','laugh','clap','brutal','rooster')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(post_id,author_uid)
)`,
  `CREATE INDEX IF NOT EXISTS idx_social_reactions_post ON social_reactions(post_id,reaction)`,
  `CREATE TABLE IF NOT EXISTS social_custom_reactions (
  post_id INTEGER NOT NULL REFERENCES social_posts(id),
  author_uid TEXT NOT NULL,
  player_id INTEGER NOT NULL,
  linked_at INTEGER NOT NULL,
  reaction TEXT NOT NULL CHECK(substr(reaction,1,6)='emoji:' AND length(reaction) BETWEEN 7 AND 70),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(post_id,author_uid)
)`,
  `CREATE INDEX IF NOT EXISTS idx_social_custom_reactions_post ON social_custom_reactions(post_id,reaction)`,
  `CREATE TABLE IF NOT EXISTS social_comment_reactions (
  comment_id INTEGER NOT NULL REFERENCES social_comments(id),
  author_uid TEXT NOT NULL,
  player_id INTEGER NOT NULL,
  linked_at INTEGER NOT NULL,
  reaction TEXT NOT NULL CHECK(reaction IN ('fire','laugh','clap','brutal','rooster') OR (substr(reaction,1,6)='emoji:' AND length(reaction) BETWEEN 7 AND 70)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(comment_id,author_uid)
)`,
  `CREATE INDEX IF NOT EXISTS idx_social_comment_reactions_comment ON social_comment_reactions(comment_id,reaction)`
];
