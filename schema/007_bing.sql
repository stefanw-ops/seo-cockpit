-- SEO-cockpit, schema version 7: Bing Webmaster Tools (phase 6).
-- Bing's API gives weekly totals only, so these tables are per week. `week`
-- is the date Bing puts on the bucket (YYYY-MM-DD). Pages and queries share
-- the id tables with Search Console; they are only dictionaries of text.

-- Sites in the cockpit that are verified in Stefan's Bing account.
CREATE TABLE IF NOT EXISTS bing_sites (
  site_id  INTEGER PRIMARY KEY,
  bing_url TEXT    NOT NULL,        -- the site address as Bing knows it
  seen_at  TEXT    NOT NULL
)
;;
CREATE TABLE IF NOT EXISTS bing_page_week (
  site_id     INTEGER NOT NULL,
  week        TEXT    NOT NULL,
  page_id     INTEGER NOT NULL,
  clicks      INTEGER NOT NULL,
  impressions INTEGER NOT NULL,
  pos_sum     REAL    NOT NULL,     -- position * impressions, as for Google
  PRIMARY KEY (site_id, week, page_id)
) WITHOUT ROWID
;;
CREATE TABLE IF NOT EXISTS bing_query_week (
  site_id     INTEGER NOT NULL,
  week        TEXT    NOT NULL,
  query_id    INTEGER NOT NULL,
  clicks      INTEGER NOT NULL,
  impressions INTEGER NOT NULL,
  pos_sum     REAL    NOT NULL,
  PRIMARY KEY (site_id, week, query_id)
) WITHOUT ROWID
;;
-- A week is marked here once both levels are stored. Stored weeks are not
-- fetched again; `bing` with a date redoes one week.
CREATE TABLE IF NOT EXISTS bing_weeks (
  site_id    INTEGER NOT NULL,
  week       TEXT    NOT NULL,
  page_rows  INTEGER NOT NULL,
  query_rows INTEGER NOT NULL,
  synced_at  TEXT    NOT NULL,
  PRIMARY KEY (site_id, week)
) WITHOUT ROWID
;;
-- Latest list of crawl issues per site, replaced on every run.
CREATE TABLE IF NOT EXISTS bing_crawl_issues (
  site_id   INTEGER NOT NULL,
  page_id   INTEGER NOT NULL,
  http_code INTEGER,
  issues    INTEGER NOT NULL,      -- Bing's flag value, see src/bing.js
  in_links  INTEGER,
  seen_at   TEXT    NOT NULL,
  PRIMARY KEY (site_id, page_id)
) WITHOUT ROWID
;;
INSERT INTO meta (key, value) VALUES ('schema_version', '7')
  ON CONFLICT (key) DO UPDATE SET value = excluded.value
