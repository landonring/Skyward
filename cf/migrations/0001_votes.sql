-- "Do you want a Skyward iOS app?" vote counter — one row per voter.
CREATE TABLE IF NOT EXISTS votes (
  voter_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
