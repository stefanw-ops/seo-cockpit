-- SEO-cockpit, schema version 4: diagnostics.
-- The probe task stores the same day fetched with different dimension sets,
-- so totals can be compared with the Search Console interface. Results stay
-- in the private database; the public log shows only counts.
CREATE TABLE IF NOT EXISTS probe (
  run_id      TEXT    NOT NULL,
  site_id     INTEGER NOT NULL,
  date        TEXT    NOT NULL,
  variant     TEXT    NOT NULL,
  page        TEXT,               -- NULL = whole site
  clicks      INTEGER NOT NULL,
  impressions INTEGER NOT NULL
)
;;
INSERT INTO meta (key, value) VALUES ('schema_version', '4')
  ON CONFLICT (key) DO UPDATE SET value = excluded.value
