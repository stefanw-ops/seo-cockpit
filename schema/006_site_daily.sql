-- SEO-cockpit, schema version 6: daily totals per site for the dashboard.
-- Written by the collector each time a day is stored, so the dashboard reads
-- a few hundred summary rows instead of the raw page and query rows.
-- Existing days are filled once by the collector (see src/sync.js).
CREATE TABLE IF NOT EXISTS site_daily (
  site_id     INTEGER NOT NULL,
  date        TEXT    NOT NULL,
  clicks      INTEGER NOT NULL,
  impressions INTEGER NOT NULL,
  pos_sum     REAL    NOT NULL,
  pages       INTEGER NOT NULL,     -- pages with at least one impression
  PRIMARY KEY (site_id, date)
) WITHOUT ROWID
;;
INSERT INTO meta (key, value) VALUES ('schema_version', '6')
  ON CONFLICT (key) DO UPDATE SET value = excluded.value
