-- Pricing model change: instead of a monthly subscription, advertisers pick
-- a rotation interval (minutes their ad shows before switching to the next
-- advertiser's ad) at $10/minute, and pick footer and/or marquee placement
-- (costs add together if both).
ALTER TABLE ad_applications RENAME COLUMN duration_months TO interval_minutes;
ALTER TABLE ad_applications ADD COLUMN placements TEXT NOT NULL DEFAULT 'footer';
