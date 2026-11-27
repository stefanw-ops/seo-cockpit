-- SEO-cockpit, schema version 3.
--
-- The first collection run (27 November 2026) fetched every day in the
-- 16-month window and marked days without rows as done. From now on only
-- days that Search Console reports as having data are fetched, so those
-- empty markers are removed once. Days that really had data are then
-- planned and fetched again; days without data are simply never fetched.
-- The cut-off date makes this a one-time cleanup even though it runs nightly.
DELETE FROM site_days
WHERE page_rows = 0 AND query_rows = 0 AND synced_at < '2026-11-28T01:00:00Z'
;;
INSERT INTO meta (key, value) VALUES ('schema_version', '3')
  ON CONFLICT (key) DO UPDATE SET value = excluded.value
