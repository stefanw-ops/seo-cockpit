// Nightly collection with a write budget.
//
// Order of work:
//   1. Recent days: any missing day in the last week, for every site.
//   2. History: every other missing day, OLDEST FIRST across all sites.
//      Search Console drops one day of history every day, so the oldest
//      missing day is always the one most at risk.
// The run stops when today's D1 write budget or the time limit is reached;
// the next run carries on where this one stopped.

import { log } from './log.js';
import { today, addDays } from './dates.js';
import { fetchDay, storeDay, estimateWrites } from './collect.js';

export const HISTORY_DAYS = 490;   // a little over 16 months; days Google no longer has come back empty
const RECENT_DAYS = 7;

export async function usedToday(db, day) {
  const { rows } = await db.query('SELECT rows_written FROM d1_usage WHERE day = ?', [day]);
  return rows[0]?.rows_written ?? 0;
}

export async function addUsage(db, day, n) {
  await db.query(
    `INSERT INTO d1_usage (day, rows_written) VALUES (?, ?)
     ON CONFLICT (day) DO UPDATE SET rows_written = rows_written + excluded.rows_written`,
    [day, n],
  );
}

// One request per site lists every day that has final data in the window.
// Only those days are fetched, so days before a site existed cost nothing.
export async function daysWithData(gsc, property, todayStr) {
  const res = await gsc.query(property, {
    startDate: addDays(todayStr, -(HISTORY_DAYS + 10)),
    endDate: todayStr,
    dimensions: ['date'],
    type: 'web',
    dataState: 'final',
    rowLimit: 1000,
  });
  return (res.rows ?? []).filter((r) => r.impressions > 0).map((r) => r.keys[0]).sort();
}

// site_daily arrived after the first collections: fill it once from page_day.
// A meta flag keeps this a one-time read of the raw table.
export async function backfillSiteDaily(db) {
  const { rows } = await db.query("SELECT value FROM meta WHERE key = 'site_daily_filled'");
  if (rows[0]) return;
  await db.query(
    `INSERT INTO site_daily (site_id, date, clicks, impressions, pos_sum, pages)
     SELECT site_id, date, SUM(clicks), SUM(impressions), SUM(pos_sum), COUNT(*)
     FROM page_day WHERE true GROUP BY site_id, date
     ON CONFLICT (site_id, date) DO NOTHING`,
  );
  await db.query("INSERT INTO meta (key, value) VALUES ('site_daily_filled', '1') ON CONFLICT (key) DO NOTHING");
  log('Dagssummor fyllda');
}

export async function planWork(db, gsc, sites, todayStr) {
  const recent = [];
  const history = [];
  for (const site of sites) {
    const dates = await daysWithData(gsc, site.property, todayStr);
    const latest = dates.at(-1);
    if (!latest) continue;
    const { rows } = await db.query('SELECT date FROM site_days WHERE site_id = ?', [site.id]);
    const done = new Set(rows.map((r) => r.date));
    const recentFrom = addDays(latest, -(RECENT_DAYS - 1));
    const from = addDays(latest, -(HISTORY_DAYS - 1));
    for (const date of dates) {
      if (date < from || done.has(date)) continue;
      (date >= recentFrom ? recent : history).push({ site, date });
    }
  }
  // Newest first for recent days, oldest first for history; sites interleaved.
  recent.sort((a, b) => (b.date.localeCompare(a.date) || a.site.id - b.site.id));
  history.sort((a, b) => (a.date.localeCompare(b.date) || a.site.id - b.site.id));
  return [...recent, ...history];
}

export async function runSync(db, gsc, opts = {}) {
  const todayStr = opts.today ?? today();
  const budget = opts.budget ?? 80000;
  const deadline = Date.now() + (opts.maxMinutes ?? 150) * 60_000;
  const writeLog = opts.writeLog ?? (async () => {});

  await backfillSiteDaily(db);
  const { rows: sites } = await db.query('SELECT id, property FROM sites WHERE active = 1 ORDER BY id');
  const work = await planWork(db, gsc, sites, todayStr);
  log('Plan klar', { sites: sites.length, days_missing: work.length });

  // D1's daily limit resets at midnight UTC, so usage is counted per UTC day
  // as the run goes, not per run.
  const clock = opts.today ? () => opts.today : today;
  let usageDay = clock();
  let used = await usedToday(db, usageDay);
  const totals = { days: 0, page_rows: 0, query_rows: 0, errors: 0 };
  let stopReason = 'done';

  for (const item of work) {
    if (Date.now() > deadline) { stopReason = 'time_limit'; break; }
    if (clock() !== usageDay) {
      usageDay = clock();
      used = await usedToday(db, usageDay);
    }
    const startedAt = new Date().toISOString();
    let day;
    try {
      day = await fetchDay(gsc, item.site.property, item.date);
    } catch (err) {
      totals.errors += 1;
      await writeLog({ task: 'day', siteId: item.site.id, date: item.date, status: 'error',
        error: `${err.safeMessage}: ${err.detail ?? ''}`, startedAt });
      log('Hämtning misslyckades', { site: item.site.id, http: err.status ?? 0 });
      if (totals.errors >= 20) { stopReason = 'too_many_errors'; break; }
      continue;
    }

    if (used + estimateWrites(day) > budget) { stopReason = 'budget'; break; }

    const before = db.stats.rowsWritten;
    await storeDay(db, item.site.id, item.date, day, new Date().toISOString());
    await writeLog({ task: 'day', siteId: item.site.id, date: item.date, status: 'ok',
      rows: day.pages.length + day.queries.length, startedAt });
    const written = db.stats.rowsWritten - before;
    await addUsage(db, usageDay, written);
    used += written;

    totals.days += 1;
    totals.page_rows += day.pages.length;
    totals.query_rows += day.queries.length;
  }

  await db.query(
    `INSERT INTO meta (key, value) VALUES ('last_sync', ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    [JSON.stringify({ finished_at: new Date().toISOString(), days: totals.days, errors: totals.errors,
      days_left: work.length - totals.days, stopped: stopReason })],
  );

  log('Insamling klar', {
    ...totals,
    days_left: work.length - totals.days,
    rows_written_today: used,
    stopped: stopReason,
  });
  return { ...totals, left: work.length - totals.days, used, stopReason };
}
