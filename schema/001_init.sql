-- SEO-cockpit, schema version 1.
-- Every statement is idempotent so `setup` can be re-run safely.
-- Statements are separated by a line holding only ";;" (see src/migrate.js).

-- Properties to collect. Filled from Search Console by `setup`, never from the repo.
CREATE TABLE IF NOT EXISTS sites (
  id          INTEGER PRIMARY KEY,
  property    TEXT    NOT NULL UNIQUE,          -- e.g. sc-domain:<domain>
  label       TEXT,                             -- short display name, set by hand
  markets     TEXT,                             -- JSON list of URL folders, e.g. ["se","us"]
  brand_terms TEXT,                             -- JSON list of brand words
  active      INTEGER NOT NULL DEFAULT 1,
  added_at    TEXT    NOT NULL DEFAULT (datetime('now'))
)
;;
-- URLs are stored once and referenced by id to keep the big tables small.
CREATE TABLE IF NOT EXISTS pages (
  id      INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  url     TEXT    NOT NULL,
  market  TEXT,                                 -- derived from the first URL folder (/se/, /us/)
  UNIQUE (site_id, url)
)
;;
CREATE TABLE IF NOT EXISTS queries (
  id      INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  query   TEXT    NOT NULL,
  UNIQUE (site_id, query)
)
;;
-- True totals per page. Trends are computed from this level.
-- pos_sum = position * impressions, so averages over many days stay correct.
CREATE TABLE IF NOT EXISTS page_day (
  site_id     INTEGER NOT NULL,
  date        TEXT    NOT NULL,                 -- YYYY-MM-DD
  page_id     INTEGER NOT NULL,
  country     TEXT    NOT NULL,                 -- ISO 3166 alpha-3, lower case
  device      TEXT    NOT NULL,                 -- d = desktop, m = mobile, t = tablet
  clicks      INTEGER NOT NULL,
  impressions INTEGER NOT NULL,
  pos_sum     REAL    NOT NULL,
  PRIMARY KEY (site_id, date, page_id, country, device)
) WITHOUT ROWID
;;
-- Query detail. Lower than page totals because Google drops anonymised queries.
CREATE TABLE IF NOT EXISTS query_page_day (
  site_id     INTEGER NOT NULL,
  date        TEXT    NOT NULL,
  page_id     INTEGER NOT NULL,
  query_id    INTEGER NOT NULL,
  country     TEXT    NOT NULL,
  device      TEXT    NOT NULL,
  clicks      INTEGER NOT NULL,
  impressions INTEGER NOT NULL,
  pos_sum     REAL    NOT NULL,
  PRIMARY KEY (site_id, date, page_id, query_id, country, device)
) WITHOUT ROWID
;;
CREATE INDEX IF NOT EXISTS query_page_day_query ON query_page_day (site_id, query_id, date)
;;
CREATE TABLE IF NOT EXISTS index_status (
  page_id        INTEGER PRIMARY KEY REFERENCES pages(id),
  verdict        TEXT,
  coverage_state TEXT,
  last_checked   TEXT
)
;;
CREATE TABLE IF NOT EXISTS findings (
  id           INTEGER PRIMARY KEY,
  site_id      INTEGER NOT NULL,
  week         TEXT    NOT NULL,                -- ISO week the finding was computed, e.g. 2026-W48
  type         TEXT    NOT NULL,                -- near_top3, low_ctr, loser, cannibal, gap
  page_id      INTEGER,
  query_id     INTEGER,
  value_clicks REAL    NOT NULL,                -- estimated extra clicks per month
  evidence     TEXT,                            -- JSON
  status       TEXT    NOT NULL DEFAULT 'open', -- open, done, dismissed
  created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
)
;;
CREATE INDEX IF NOT EXISTS findings_status ON findings (status, value_clicks)
;;
CREATE TABLE IF NOT EXISTS actions (
  id          INTEGER PRIMARY KEY,
  finding_id  INTEGER REFERENCES findings(id),
  site_id     INTEGER NOT NULL,
  page_id     INTEGER,
  description TEXT    NOT NULL,
  done_at     TEXT    NOT NULL,
  baseline    TEXT,                             -- JSON, 28 days before done_at
  measured_at TEXT,
  effect      TEXT                              -- JSON, 28 days from done_at + 28
)
;;
CREATE TABLE IF NOT EXISTS annotations (
  id      INTEGER PRIMARY KEY,
  site_id INTEGER,                              -- NULL = applies to all sites (Google update)
  date    TEXT NOT NULL,
  kind    TEXT NOT NULL,                        -- deploy, google_update, note
  note    TEXT
)
;;
-- One row per task (and per site and day once collection starts).
-- error holds the full message here in the private database, never in the public log.
CREATE TABLE IF NOT EXISTS sync_log (
  id          INTEGER PRIMARY KEY,
  run_id      TEXT    NOT NULL,
  task        TEXT    NOT NULL,
  site_id     INTEGER,
  date        TEXT,
  rows        INTEGER,
  status      TEXT    NOT NULL,                 -- ok, error
  error       TEXT,
  started_at  TEXT    NOT NULL,
  finished_at TEXT    NOT NULL DEFAULT (datetime('now'))
)
;;
CREATE INDEX IF NOT EXISTS sync_log_recent ON sync_log (task, finished_at)
;;
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT
)
;;
INSERT INTO meta (key, value) VALUES ('schema_version', '1')
  ON CONFLICT (key) DO UPDATE SET value = excluded.value
