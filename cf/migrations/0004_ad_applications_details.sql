-- More detail on each application, and the footer-slot-only pricing model:
-- applicants now choose a commitment length instead of getting footer +
-- marquee bundled automatically.
ALTER TABLE ad_applications ADD COLUMN contact_name TEXT NOT NULL DEFAULT '';
ALTER TABLE ad_applications ADD COLUMN website TEXT NOT NULL DEFAULT '';
ALTER TABLE ad_applications ADD COLUMN phone TEXT NOT NULL DEFAULT '';
ALTER TABLE ad_applications ADD COLUMN duration_months INTEGER NOT NULL DEFAULT 1;
ALTER TABLE ad_applications ADD COLUMN total_usd INTEGER NOT NULL DEFAULT 100;
