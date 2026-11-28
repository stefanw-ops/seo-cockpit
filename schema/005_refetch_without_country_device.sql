-- SEO-cockpit, schema version 5.
--
-- Until 28 November 2026 both levels were fetched with country and device as
-- extra dimensions, which made Search Console drop about half the data for
-- small sites. Collection now asks for page, and query + page, only. Every day
-- collected before the change is unmarked once, so the next runs fetch it
-- again; storing a day replaces its old rows, so no duplicates remain.
-- The cut-off time makes this a one-time reset even though it runs nightly.
DELETE FROM site_days WHERE synced_at < '2026-11-28T07:10:00Z'
;;
INSERT INTO meta (key, value) VALUES ('schema_version', '5')
  ON CONFLICT (key) DO UPDATE SET value = excluded.value
