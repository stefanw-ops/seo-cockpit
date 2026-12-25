// Queries for the dashboard. `db` is the D1 binding (env.DB).
// Everything is a SELECT except the writes at the end: markDone, undoDone,
// dismiss and undoDismiss.

import { judge, afterPeriod, MEASURE_DELAY_DAYS } from './effect.js';

const DAY = 86_400_000;
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

export const siteName = (property) => property.replace(/^sc-domain:/, '').replace(/^https?:\/\//, '').replace(/\/$/, '');

const ctr = (clicks, impressions) => (impressions ? clicks / impressions : null);
const pos = (posSum, impressions) => (impressions ? posSum / impressions : null);

export function periods(through, days) {
  const curFrom = addDays(through, -(days - 1));
  const prevTo = addDays(curFrom, -1);
  const prevFrom = addDays(prevTo, -(days - 1));
  return { curFrom, through, prevFrom, prevTo };
}

export async function overview(db, days = 28) {
  const through = (await db.prepare('SELECT MAX(date) AS d FROM site_daily').first())?.d ?? null;
  const lastSyncRow = await db.prepare("SELECT value FROM meta WHERE key = 'last_sync'").first();
  const lastSync = lastSyncRow ? JSON.parse(lastSyncRow.value) : null;
  if (!through) return { through: null, lastSync, days, totals: null, sites: [] };

  const p = periods(through, days);

  const totalsSql = `SELECT COALESCE(SUM(clicks),0) AS clicks, COALESCE(SUM(impressions),0) AS impressions,
    COALESCE(SUM(pos_sum),0) AS pos_sum FROM site_daily WHERE date BETWEEN ? AND ?`;
  const cur = await db.prepare(totalsSql).bind(p.curFrom, p.through).first();
  const prev = await db.prepare(totalsSql).bind(p.prevFrom, p.prevTo).first();

  const { results: siteRows } = await db.prepare(
    `SELECT s.id, s.label, s.property,
       COALESCE(SUM(CASE WHEN d.date >= ? THEN d.clicks END), 0) AS clicks,
       COALESCE(SUM(CASE WHEN d.date >= ? THEN d.impressions END), 0) AS impressions,
       COALESCE(SUM(CASE WHEN d.date >= ? THEN d.pos_sum END), 0) AS pos_sum,
       COALESCE(SUM(CASE WHEN d.date < ? THEN d.clicks END), 0) AS prev_clicks,
       COALESCE(SUM(CASE WHEN d.date < ? THEN d.impressions END), 0) AS prev_impressions
     FROM sites s LEFT JOIN site_daily d ON d.site_id = s.id AND d.date BETWEEN ? AND ?
     WHERE s.active = 1 GROUP BY s.id`,
  ).bind(p.curFrom, p.curFrom, p.curFrom, p.curFrom, p.curFrom, p.prevFrom, p.through).all();

  // A comparison is only meaningful if a site had data for the whole previous
  // period. New sites show "för kort historik" instead of +500 %.
  const { results: firsts } = await db.prepare(
    'SELECT site_id, MIN(date) AS first FROM site_daily WHERE impressions > 0 GROUP BY site_id',
  ).all();
  const firstDate = new Map(firsts.map((r) => [r.site_id, r.first]));
  const fullHistory = (id) => (firstDate.get(id) ?? '9999') <= p.prevFrom;

  const { results: daily } = await db.prepare(
    'SELECT site_id, date, clicks, impressions FROM site_daily WHERE date BETWEEN ? AND ?',
  ).bind(p.curFrom, p.through).all();

  const dates = [];
  for (let d = p.curFrom; d <= p.through; d = addDays(d, 1)) dates.push(d);
  const series = new Map();
  for (const r of daily) {
    if (!series.has(r.site_id)) series.set(r.site_id, new Map());
    series.get(r.site_id).set(r.date, r);
  }

  const sites = siteRows.map((r) => {
    const s = series.get(r.id) ?? new Map();
    return {
      id: r.id,
      name: r.label || siteName(r.property),
      clicks: r.clicks,
      impressions: r.impressions,
      ctr: ctr(r.clicks, r.impressions),
      position: pos(r.pos_sum, r.impressions),
      prevClicks: r.prev_clicks,
      prevImpressions: r.prev_impressions,
      comparable: fullHistory(r.id),
      daily: dates.map((d) => s.get(d)?.clicks ?? 0),
      dailyImpressions: dates.map((d) => s.get(d)?.impressions ?? 0),
    };
  }).sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions);

  const summarise = (t) => ({
    clicks: t.clicks, impressions: t.impressions,
    ctr: ctr(t.clicks, t.impressions), position: pos(t.pos_sum, t.impressions),
  });

  // For the status panel: today's D1 writes and how many sites have data for
  // the latest day.
  const todayUtc = new Date().toISOString().slice(0, 10);
  const usageRow = await db.prepare('SELECT rows_written FROM d1_usage WHERE day = ?').bind(todayUtc).first();
  const coverRow = await db.prepare('SELECT COUNT(*) AS n FROM site_daily WHERE date = ? AND impressions > 0').bind(through).first();
  const status = {
    writesToday: usageRow?.rows_written ?? 0,
    writeBudget: 80000,
    sitesWithLatestDay: coverRow?.n ?? 0,
    activeSites: sites.length,
  };

  const withData = sites.filter((s) => s.impressions > 0);
  const comparable = withData.length > 0 && withData.every((s) => s.comparable);
  return { through, lastSync, days, period: p, status, totals: { current: summarise(cur), previous: summarise(prev), comparable }, sites };
}

export const TABLE_LIMIT = 500;

// Pages or queries for one site or all sites, optionally filtered by text.
export async function table(db, { kind, site, q, days }) {
  const through = (await db.prepare('SELECT MAX(date) AS d FROM site_daily').first())?.d;
  if (!through) return { through: null, rows: [], truncated: false };
  const p = periods(through, days);

  const { results: active } = await db.prepare('SELECT id, label, property FROM sites WHERE active = 1').all();
  const names = new Map(active.map((s) => [s.id, s.label || siteName(s.property)]));
  const ids = site ? active.filter((s) => s.id === site).map((s) => s.id) : active.map((s) => s.id);
  if (!ids.length) return { through, rows: [], truncated: false };

  // site_id IN (...) plus the date range lets SQLite use the primary key
  // (site_id, date, ...) for each site instead of scanning the whole table.
  const inList = ids.map(() => '?').join(',');
  const filter = q ? 'AND instr(lower(t.text), lower(?)) > 0' : '';
  const sql = kind === 'queries'
    ? `SELECT d.site_id, t.query AS text, SUM(d.clicks) AS clicks, SUM(d.impressions) AS impressions,
         SUM(d.pos_sum) AS pos_sum, COUNT(DISTINCT d.page_id) AS pages
       FROM query_page_day d JOIN queries t ON t.id = d.query_id
       WHERE d.site_id IN (${inList}) AND d.date BETWEEN ? AND ? ${filter.replace('t.text', 't.query')}
       GROUP BY d.site_id, d.query_id`
    : `SELECT d.site_id, t.url AS text, SUM(d.clicks) AS clicks, SUM(d.impressions) AS impressions,
         SUM(d.pos_sum) AS pos_sum
       FROM page_day d JOIN pages t ON t.id = d.page_id
       WHERE d.site_id IN (${inList}) AND d.date BETWEEN ? AND ? ${filter.replace('t.text', 't.url')}
       GROUP BY d.site_id, d.page_id`;
  const params = [...ids, p.curFrom, p.through, ...(q ? [q] : [])];
  const { results } = await db.prepare(
    `${sql} ORDER BY clicks DESC, impressions DESC LIMIT ${TABLE_LIMIT + 1}`,
  ).bind(...params).all();

  const rows = results.slice(0, TABLE_LIMIT).map((r) => ({
    site: names.get(r.site_id),
    siteId: r.site_id,
    text: r.text,
    clicks: r.clicks,
    impressions: r.impressions,
    ctr: ctr(r.clicks, r.impressions),
    position: pos(r.pos_sum, r.impressions),
    ...(kind === 'queries' ? { pages: r.pages } : {}),
  }));
  return { through, period: p, rows, truncated: results.length > TABLE_LIMIT };
}

// This week's open findings, most valuable first.
export async function findings(db) {
  const metaRow = await db.prepare("SELECT value FROM meta WHERE key = 'analysis'").first();
  const analysis = metaRow ? JSON.parse(metaRow.value) : null;
  if (!analysis) return { analysis: null, items: [], total: 0, totalValue: 0 };
  const { results } = await db.prepare(
    `SELECT f.id, f.type, f.value_clicks, f.evidence, f.site_id, s.label, s.property, p.url, q.query
     FROM findings f
     JOIN sites s ON s.id = f.site_id
     LEFT JOIN pages p ON p.id = f.page_id
     LEFT JOIN queries q ON q.id = f.query_id
     WHERE f.week = ? AND f.status = 'open'
     ORDER BY f.value_clicks DESC LIMIT 200`,
  ).bind(analysis.week).all();
  const items = results.map((r) => ({
    id: r.id,
    type: r.type,
    value: r.value_clicks,
    siteId: r.site_id,
    site: r.label || siteName(r.property),
    page: r.url ?? JSON.parse(r.evidence ?? '{}').hub_url ?? null,
    query: r.query,
    evidence: JSON.parse(r.evidence ?? '{}'),
  }));
  return {
    analysis: { week: analysis.week, from: analysis.from, to: analysis.to, computedAt: analysis.computed_at },
    items,
    total: items.length,
    totalValue: Math.round(items.reduce((a, f) => a + f.value, 0)),
  };
}

// The other place pages of a finding's page (same address, another place) with
// their numbers in the same period, most shown first.
export const PLACE_LIMIT = 10;
async function otherPlaces(db, f, group, from, to) {
  const { before, after } = group;
  const { results } = await db.prepare(
    `SELECT p.id, p.url, q.query, SUM(d.clicks) AS clicks, SUM(d.impressions) AS impressions, SUM(d.pos_sum) AS pos_sum
     FROM query_page_day d JOIN pages p ON p.id = d.page_id JOIN queries q ON q.id = d.query_id
     WHERE d.site_id = ?1 AND d.date BETWEEN ?2 AND ?3 AND d.page_id <> ?4
       AND substr(p.url, 1, length(?5)) = ?5 AND (?6 = '' OR substr(p.url, -length(?6)) = ?6)
     GROUP BY d.page_id, d.query_id ORDER BY impressions DESC`,
  ).bind(f.site_id, from, to, f.page_id, before, after).all();
  const byPage = new Map();
  for (const r of results) {
    const place = r.url.slice(before.length, r.url.length - after.length);
    if (!place || /[/?#]/.test(place)) continue;
    // Rows come most shown first, so the first query of a page is its largest.
    const p = byPage.get(r.id) ?? { page: r.url, clicks: 0, impressions: 0, pos_sum: 0, query: r.query };
    p.clicks += r.clicks; p.impressions += r.impressions; p.pos_sum += r.pos_sum;
    byPage.set(r.id, p);
  }
  const shown = [...byPage.values()].filter((p) => p.impressions > 0).sort((a, b) => b.impressions - a.impressions);
  return {
    pattern: `${before}[ort]${after}`, count: group.count, shown: shown.length,
    top: shown.slice(0, PLACE_LIMIT).map(({ pos_sum, ...p }) => ({ ...p, position: pos_sum / p.impressions })),
  };
}

// Context for the prompt of one finding: the finding itself, the other queries
// its page is shown for in the same period and, for a place page, the others.
export async function findingContext(db, id) {
  const f = await db.prepare(
    `SELECT f.id, f.type, f.value_clicks, f.evidence, f.site_id, f.page_id, s.label, s.property, p.url, p.market, q.query
     FROM findings f JOIN sites s ON s.id = f.site_id
     LEFT JOIN pages p ON p.id = f.page_id LEFT JOIN queries q ON q.id = f.query_id
     WHERE f.id = ?`,
  ).bind(id).first();
  if (!f) return null;
  const evidence = JSON.parse(f.evidence ?? '{}');
  const from = evidence.period?.from; const to = evidence.period?.to;
  let related = [];
  if (f.page_id && from && to) {
    const { results } = await db.prepare(
      `SELECT q.query, SUM(d.clicks) AS clicks, SUM(d.impressions) AS impressions, SUM(d.pos_sum) AS pos_sum
       FROM query_page_day d JOIN queries q ON q.id = d.query_id
       WHERE d.site_id = ? AND d.date BETWEEN ? AND ? AND d.page_id = ?
       GROUP BY d.query_id ORDER BY impressions DESC LIMIT 16`,
    ).bind(f.site_id, from, to, f.page_id).all();
    related = results.filter((r) => r.query !== f.query).slice(0, 15).map((r) => ({
      query: r.query, clicks: r.clicks, impressions: r.impressions,
      position: r.impressions ? r.pos_sum / r.impressions : null,
    }));
  }
  const places = evidence.places && f.page_id && from && to ? await otherPlaces(db, f, evidence.places, from, to) : null;
  return {
    id: f.id, type: f.type, value: f.value_clicks, site: f.label || siteName(f.property),
    page: f.url ?? evidence.hub_url ?? null, market: f.market, query: f.query, evidence, related, places,
  };
}

// --- Marking actions done (the only writes the dashboard makes) ----------

async function sums(db, sql, params) {
  const r = await db.prepare(sql).bind(...params).first();
  const impressions = r?.impressions ?? 0;
  return {
    clicks: r?.clicks ?? 0,
    impressions,
    position: impressions ? (r.pos_sum ?? 0) / impressions : null,
  };
}

// Marks an open finding done and stores the baseline: the page and the query
// over the 28 days up to the latest data, to compare against four weeks later.
export async function markDone(db, id, now = new Date()) {
  const f = await db.prepare(
    "SELECT id, site_id, page_id, query_id, type FROM findings WHERE id = ? AND status = 'open'",
  ).bind(id).first();
  if (!f) return { ok: false, error: 'Åtgärden finns inte eller är redan hanterad' };

  const through = (await db.prepare('SELECT MAX(date) AS d FROM site_daily WHERE site_id = ?').bind(f.site_id).first())?.d;
  let baseline = null;
  if (through) {
    const p = periods(through, 28);
    baseline = {
      period: { from: p.curFrom, to: p.through },
      page: f.page_id ? await sums(db,
        `SELECT SUM(clicks) AS clicks, SUM(impressions) AS impressions, SUM(pos_sum) AS pos_sum
         FROM page_day WHERE site_id = ? AND date BETWEEN ? AND ? AND page_id = ?`,
        [f.site_id, p.curFrom, p.through, f.page_id]) : null,
      query: f.query_id ? await sums(db,
        `SELECT SUM(clicks) AS clicks, SUM(impressions) AS impressions, SUM(pos_sum) AS pos_sum
         FROM query_page_day WHERE site_id = ? AND date BETWEEN ? AND ? AND query_id = ?`,
        [f.site_id, p.curFrom, p.through, f.query_id]) : null,
    };
  }

  const done = await db.prepare("UPDATE findings SET status = 'done' WHERE id = ? AND status = 'open'").bind(id).run();
  if (!(done.meta?.changes > 0)) return { ok: false, error: 'Åtgärden hann ändras, ladda om sidan' };
  await db.prepare(
    `INSERT INTO actions (finding_id, site_id, page_id, description, done_at, baseline)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).bind(f.id, f.site_id, f.page_id, f.type, now.toISOString(), JSON.stringify(baseline)).run();
  return { ok: true, id };
}

// Undo a mark made by mistake: the finding is open again and its log row goes.
// Not after the effect has been measured: then the action is history.
export async function undoDone(db, id) {
  const measured = await db.prepare('SELECT 1 AS x FROM actions WHERE finding_id = ? AND measured_at IS NOT NULL').bind(id).first();
  if (measured) return { ok: false, error: 'Effekten är redan mätt och kan inte ångras' };
  const r = await db.prepare("UPDATE findings SET status = 'open' WHERE id = ? AND status = 'done'").bind(id).run();
  if (!(r.meta?.changes > 0)) return { ok: false, error: 'Inget att ångra' };
  await db.prepare('DELETE FROM actions WHERE finding_id = ? AND measured_at IS NULL').bind(id).run();

  await moveToCurrentWeek(db, id);
  return { ok: true, id };
}

// A finding from an earlier week would stay invisible when reopened: the list
// shows this week's analysis, which skipped the query while it was handled.
// Move it into this week, unless this week already has the same suggestion.
async function moveToCurrentWeek(db, id) {
  const metaRow = await db.prepare("SELECT value FROM meta WHERE key = 'analysis'").first();
  const week = metaRow ? JSON.parse(metaRow.value).week : null;
  if (!week) return;
  await db.prepare(
    `UPDATE findings SET week = ? WHERE id = ? AND week <> ? AND NOT EXISTS (
       SELECT 1 FROM findings o WHERE o.week = ? AND o.status = 'open' AND o.id <> findings.id
         AND o.site_id = findings.site_id AND o.type = findings.type
         AND o.query_id IS findings.query_id AND o.page_id IS findings.page_id)`,
  ).bind(week, id, week, week).run();
}

// --- Removing a suggestion ------------------------------------------------------

// "Ta bort": the suggestion is not relevant. It leaves the list, nothing is
// measured, and the analysis stops suggesting that query for that site.
export async function dismiss(db, id) {
  const r = await db.prepare("UPDATE findings SET status = 'dismissed' WHERE id = ? AND status = 'open'").bind(id).run();
  if (!(r.meta?.changes > 0)) return { ok: false, error: 'Åtgärden finns inte eller är redan hanterad' };
  return { ok: true, id };
}

export async function undoDismiss(db, id) {
  const r = await db.prepare("UPDATE findings SET status = 'open' WHERE id = ? AND status = 'dismissed'").bind(id).run();
  if (!(r.meta?.changes > 0)) return { ok: false, error: 'Inget att ångra' };
  await moveToCurrentWeek(db, id);
  return { ok: true, id };
}

// --- Follow-up: every action marked done, measured or waiting --------------

// Actions newest first, each judged if measured, otherwise with the date it
// is expected to be measured. `value` is what the analysis estimated, so the
// estimate can be compared with what happened.
export async function followup(db) {
  const { results } = await db.prepare(
    `SELECT a.id, a.finding_id, a.site_id, a.done_at, a.baseline, a.measured_at, a.effect,
       f.type, f.value_clicks, f.evidence, s.label, s.property, p.url, q.query
     FROM actions a
     JOIN sites s ON s.id = a.site_id
     LEFT JOIN findings f ON f.id = a.finding_id
     LEFT JOIN pages p ON p.id = a.page_id
     LEFT JOIN queries q ON q.id = f.query_id
     ORDER BY a.done_at DESC LIMIT 300`,
  ).all();

  const items = results.map((r) => {
    const baseline = r.baseline ? JSON.parse(r.baseline) : null;
    const effect = r.effect ? JSON.parse(r.effect) : null;
    const after = afterPeriod(r.done_at);
    const evidence = r.evidence ? JSON.parse(r.evidence) : {};
    return {
      id: r.id,
      findingId: r.finding_id,
      type: r.type,
      value: r.value_clicks,
      siteId: r.site_id,
      site: r.label || siteName(r.property),
      page: r.url ?? evidence.hub_url ?? null,
      query: r.query,
      doneAt: r.done_at,
      baseline,
      after,
      measureFrom: addDays(after.to, MEASURE_DELAY_DAYS),
      measuredAt: r.measured_at,
      effect,
      result: effect ? judge(baseline, effect) : null,
    };
  });

  const measured = items.filter((i) => i.result);
  const judged = measured.filter((i) => i.result.level);
  return {
    items,
    summary: {
      done: items.length,
      measured: measured.length,
      waiting: items.length - measured.length,
      up: judged.filter((i) => i.result.verdict === 'up').length,
      flat: judged.filter((i) => i.result.verdict === 'flat').length,
      down: judged.filter((i) => i.result.verdict === 'down').length,
      netPerMonth: Math.round(judged.reduce((a, i) => a + i.result.netPerMonth, 0)),
      estimatedPerMonth: Math.round(judged.reduce((a, i) => a + (i.value ?? 0), 0)),
    },
  };
}
