-- SEO-cockpit, schema version 2: collection bookkeeping.

-- The extra index on query_page_day doubled every write against D1's daily
-- write limit. The primary key (site_id, date, ...) covers the analyses.
DROP INDEX IF EXISTS query_page_day_query
;;
-- One row per site and day that has been fully collected.
-- A day without a row here is fetched again; a row is written only after
-- both levels are stored, so an interrupted day is simply redone.
CREATE TABLE IF NOT EXISTS site_days (
  site_id    INTEGER NOT NULL,
  date       TEXT    NOT NULL,
  page_rows  INTEGER NOT NULL,
  query_rows INTEGER NOT NULL,
  synced_at  TEXT    NOT NULL,
  PRIMARY KEY (site_id, date)
) WITHOUT ROWID
;;
-- Rows written to D1 per UTC day, as reported by D1 itself.
-- The collector stops before the free plan's daily limit.
CREATE TABLE IF NOT EXISTS d1_usage (
  day          TEXT PRIMARY KEY,
  rows_written INTEGER NOT NULL DEFAULT 0
)
;;
INSERT INTO meta (key, value) VALUES ('schema_version', '2')
  ON CONFLICT (key) DO UPDATE SET value = excluded.value
