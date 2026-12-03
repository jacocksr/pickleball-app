-- Adds the optional final score to games. Both columns are nullable, so existing games are unchanged.
-- Run once on each database (preview and live). Running it a second time fails with "duplicate column name", which is harmless.
ALTER TABLE games ADD COLUMN score_a INTEGER;
ALTER TABLE games ADD COLUMN score_b INTEGER;
