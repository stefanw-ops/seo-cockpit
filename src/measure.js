// Effect measurement for actions marked done (phase 4).
//
// When an action is marked done in the dashboard, a baseline is stored: the
// page and the query over the 28 days of data before that. Four weeks later
// this step measures the same things over the 28 days that start the day
// after the action was marked done, and stores them in actions.effect.
//
// It also stores the whole site's clicks for both periods, so the dashboard
// can tell an effect of the action from the site going up or down as a whole
// (season, Google updates). How the numbers are judged lives in
// dashboard/lib/effect.js, so it can change without measuring again.
//
// Runs after each nightly sync. Only final data is used: an action is measured
// once the site has data for the last day of its after period.

import { log } from './log.js';
import { addDays } from './dates.js';

export const AFTER_DAYS = 28;

// The 28 days after the day the action was marked done.
export function afterPeriod(doneAt) {
  const from = addDays(String(doneAt).slice(0, 10), 1);
  return { from, to: addDays(from, AFTER_DAYS - 1) };
}

async function sums(db, sql, params) {
  const { rows } = await db.query(sql, params);
  const r = rows[0] ?? {};
  const impressions = r.impressions ?? 0;
  return {
    clicks: r.clicks ?? 0,
    impressions,
    position: impressions ? (r.pos_sum ?? 0) / impressions : null,
  };
}

const PAGE_SQL = `SELECT SUM(clicks) AS clicks, SUM(impressions) AS impressions, SUM(pos_sum) AS pos_sum
  FROM page_day WHERE site_id = ? AND date BETWEEN ? AND ? AND page_id = ?`;
const QUERY_SQL = `SELECT SUM(clicks) AS clicks, SUM(impressions) AS impressions, SUM(pos_sum) AS pos_sum
  FROM query_page_day WHERE site_id = ? AND date BETWEEN ? AND ? AND query_id = ?`;
const SITE_SQL = `SELECT SUM(clicks) AS clicks, SUM(impressions) AS impressions, SUM(pos_sum) AS pos_sum
  FROM site_daily WHERE site_id = ? AND date BETWEEN ? AND ?`;

export async function measureAction(db, a) {
  const after = afterPeriod(a.done_at);
  const baseline = a.baseline ? JSON.parse(a.baseline) : null;
  const before = baseline?.period ?? null;
  return {
    period: after,
    page: a.page_id ? await sums(db, PAGE_SQL, [a.site_id, after.from, after.to, a.page_id]) : null,
    query: a.query_id ? await sums(db, QUERY_SQL, [a.site_id, after.from, after.to, a.query_id]) : null,
    site: {
      before: before ? await sums(db, SITE_SQL, [a.site_id, before.from, before.to]) : null,
      after: await sums(db, SITE_SQL, [a.site_id, after.from, after.to]),
    },
  };
}

export async function measureActions(db, now = new Date()) {
  const { rows: open } = await db.query(
    `SELECT a.id, a.site_id, a.page_id, a.done_at, a.baseline, f.query_id
     FROM actions a LEFT JOIN findings f ON f.id = a.finding_id
     WHERE a.measured_at IS NULL ORDER BY a.id`,
  );
  if (!open.length) { log('Effektmätning', { waiting: 0, measured: 0 }); return { waiting: 0, measured: 0 }; }

  const { rows: latestRows } = await db.query('SELECT site_id, MAX(date) AS d FROM site_daily GROUP BY site_id');
  const latest = new Map(latestRows.map((r) => [r.site_id, r.d]));

  let measured = 0;
  for (const a of open) {
    const { to } = afterPeriod(a.done_at);
    if (!((latest.get(a.site_id) ?? '') >= to)) continue;
    const effect = await measureAction(db, a);
    const r = await db.query(
      'UPDATE actions SET measured_at = ?, effect = ? WHERE id = ? AND measured_at IS NULL',
      [now.toISOString(), JSON.stringify(effect), a.id],
    );
    measured += r.meta?.changes ?? 0;
  }
  log('Effektmätning', { waiting: open.length - measured, measured });
  return { waiting: open.length - measured, measured };
}
