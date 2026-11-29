-- "Advertise with us" applications ($100/mo flat rate — see website #advertise).
CREATE TABLE IF NOT EXISTS ad_applications (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  company TEXT NOT NULL,
  email TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending'
);
