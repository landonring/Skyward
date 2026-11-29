-- Ad slots + marquee config (mirrors backend/ads.py's JSON shape, stored as
-- a single blob per key since it's always read/written as a whole).
CREATE TABLE IF NOT EXISTS site_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- User-submitted bug reports (mirrors backend/issues.py).
CREATE TABLE IF NOT EXISTS issues (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  page TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open'
);
