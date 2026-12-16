// Bing Webmaster Tools (phase 6), read-only.
//
// Login: OAuth with the scope webmaster.read. The refresh token, client id and
// client secret are GitHub secrets (BING_CLIENT_ID, BING_CLIENT_SECRET,
// BING_REFRESH_TOKEN), set once with scripts/bing-auth.mjs.
//
// Which sites: those in the cockpit's database that are also verified in the
// Bing account. Adding a site in Bing Webmaster Tools is what turns Bing on.
//
// Data: Bing's API has no date parameters and returns weekly totals for all
// weeks it keeps. The newest week may still be filling, so it is skipped
// until a newer week exists. Every other week is stored once (delete, then
// insert, then marked in bing_weeks), so a re-run never duplicates rows.
// Crawl issues are a snapshot, replaced on every run.

import { log, SafeError, mask } from './log.js';
import { usedToday, addUsage } from './sync.js';
import { today } from './dates.js';

const TOKEN_URLS = ['https://www.bing.com/webmasters/oauth/token', 'https://www.bing.com/webmasters/token'];
const API = 'https://www.bing.com/webmaster/api.svc/json';
const CHUNK = 1000;

export function bingConfigured(env = process.env) {
  return Boolean(env.BING_CLIENT_ID && env.BING_CLIENT_SECRET && env.BING_REFRESH_TOKEN);
}

export function bingTokenProvider({ clientId, clientSecret, refreshToken }, fetchImpl = fetch) {
  let token = null; let expires = 0;
  return async () => {
    if (token && Date.now() < expires - 60_000) return token;
    let lastStatus = 0; let lastText = '';
    for (const url of TOKEN_URLS) {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }),
      });
      lastStatus = res.status; lastText = await res.text();
      if (!res.ok) continue;
      let data; try { data = JSON.parse(lastText); } catch { data = {}; }
      if (!data.access_token) continue;
      token = data.access_token; mask(token);
      expires = Date.now() + (Number(data.expires_in) || 3600) * 1000;
      return token;
    }
    throw new SafeError(`Inloggning mot Bing misslyckades (HTTP ${lastStatus})`, lastText);
  };
}

export function createBing(auth, fetchImpl = fetch) {
  async function call(method, params = {}) {
    const url = `${API}/${method}?${new URLSearchParams(params)}`;
    for (let attempt = 0; ; attempt++) {
      const res = await fetchImpl(url, { headers: { authorization: `Bearer ${await auth()}` } });
      if ((res.status >= 500 || res.status === 429) && attempt < 3) {
        await new Promise((r) => setTimeout(r, 3000 * 2 ** attempt));
        continue;
      }
      const text = await res.text();
      if (!res.ok) throw new SafeError(`Bing svarade med fel (HTTP ${res.status})`, text);
      let data; try { data = JSON.parse(text); } catch { throw new SafeError('Bing svarade inte med JSON', text); }
      return data && typeof data === 'object' && 'd' in data ? data.d : data;
    }
  }
  return {
    userSites: async () => (await call('GetUserSites')) ?? [],
    queryStats: async (siteUrl) => (await call('GetQueryStats', { siteUrl })) ?? [],
    pageStats: async (siteUrl) => (await call('GetPageStats', { siteUrl })) ?? [],
    crawlIssues: async (siteUrl) => (await call('GetCrawlIssues', { siteUrl })) ?? [],
  };
}

// "/Date(1399100400000)/" or "/Date(1399100400000-0700)/" -> "2014-05-03" (UTC).
export function parseBingDate(value) {
  const m = /\/Date\((-?\d+)/.exec(String(value ?? ''));
  if (!m) return null;
  return new Date(Number(m[1])).toISOString().slice(0, 10);
}

const hostOf = (value) => {
  const s = String(value ?? '').trim().toLowerCase().replace(/^sc-domain:/, '');
  let host;
  try { host = new URL(s.includes('://') ? s : `https://${s}`).hostname; } catch { return null; }
  return host.replace(/^www\./, '');
};

// Cockpit sites (sc-domain:<domain>) matched to verified Bing sites by host,
// ignoring www. Returns [{ site, bingUrl }].
export function matchSites(dbSites, bingSites) {
  const byHost = new Map();
  for (const b of bingSites) {
    if (b.IsVerified === false) continue;
    const h = hostOf(b.Url);
    if (h && !byHost.has(h)) byHost.set(h, b.Url);
  }
  return dbSites.map((site) => ({ site, bingUrl: byHost.get(hostOf(site.property)) })).filter((x) => x.bingUrl);
}

const posOf = (r) => {
  const p = Number(r.AvgImpressionPosition);
  return Number.isFinite(p) && p > 0 ? p : 0;
};

// Rows from GetQueryStats or GetPageStats -> Map(week -> Map(key -> totals)).
// The key (query text or page address) is in the field Query for both.
export function groupByWeek(rows) {
  const weeks = new Map();
  for (const r of rows) {
    const week = parseBingDate(r.Date);
    const key = typeof r.Query === 'string' ? r.Query.trim() : '';
    if (!week || !key) continue;
    const w = weeks.get(week) ?? new Map();
    const t = w.get(key) ?? { clicks: 0, impressions: 0, pos_sum: 0 };
    const imp = Number(r.Impressions) || 0;
    t.clicks += Number(r.Clicks) || 0;
    t.impressions += imp;
    t.pos_sum += Math.round(posOf(r) * imp * 100) / 100;
    w.set(key, t);
    weeks.set(week, w);
  }
  return weeks;
}

// Weeks to store: all but the newest (it may still be filling), minus those
// already stored.
export function weeksToStore(allWeeks, stored) {
  const sorted = [...allWeeks].sort();
  return sorted.slice(0, -1).filter((w) => !stored.has(w));
}

function chunks(list, size = CHUNK) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

async function ensurePages(db, siteId, urls) {
  for (const part of chunks(urls)) {
    await db.query(
      `INSERT INTO pages (site_id, url) SELECT ?, value FROM json_each(?)
       WHERE true ON CONFLICT (site_id, url) DO NOTHING`,
      [siteId, JSON.stringify(part)],
    );
  }
}

async function ensureQueries(db, siteId, terms) {
  for (const part of chunks(terms)) {
    await db.query(
      `INSERT INTO queries (site_id, query) SELECT ?, value FROM json_each(?)
       WHERE true ON CONFLICT (site_id, query) DO NOTHING`,
      [siteId, JSON.stringify(part)],
    );
  }
}

export async function storeWeek(db, siteId, week, pages, queries, nowIso) {
  await db.query('DELETE FROM bing_page_week WHERE site_id = ? AND week = ?', [siteId, week]);
  await db.query('DELETE FROM bing_query_week WHERE site_id = ? AND week = ?', [siteId, week]);
  const pageRows = [...pages.entries()].map(([k, t]) => [k, t.clicks, t.impressions, t.pos_sum]);
  const queryRows = [...queries.entries()].map(([k, t]) => [k, t.clicks, t.impressions, t.pos_sum]);
  await ensurePages(db, siteId, pageRows.map((r) => r[0]));
  await ensureQueries(db, siteId, queryRows.map((r) => r[0]));
  for (const part of chunks(pageRows)) {
    await db.query(
      `INSERT INTO bing_page_week (site_id, week, page_id, clicks, impressions, pos_sum)
       SELECT ?, ?, (SELECT id FROM pages WHERE site_id = ? AND url = json_extract(j.value, '$[0]')),
              json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'), json_extract(j.value, '$[3]')
       FROM json_each(?) j WHERE true ON CONFLICT DO NOTHING`,
      [siteId, week, siteId, JSON.stringify(part)],
    );
  }
  for (const part of chunks(queryRows)) {
    await db.query(
      `INSERT INTO bing_query_week (site_id, week, query_id, clicks, impressions, pos_sum)
       SELECT ?, ?, (SELECT id FROM queries WHERE site_id = ? AND query = json_extract(j.value, '$[0]')),
              json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'), json_extract(j.value, '$[3]')
       FROM json_each(?) j WHERE true ON CONFLICT DO NOTHING`,
      [siteId, week, siteId, JSON.stringify(part)],
    );
  }
  await db.query(
    `INSERT INTO bing_weeks (site_id, week, page_rows, query_rows, synced_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (site_id, week) DO UPDATE SET page_rows = excluded.page_rows,
       query_rows = excluded.query_rows, synced_at = excluded.synced_at`,
    [siteId, week, pageRows.length, queryRows.length, nowIso],
  );
  return pageRows.length + queryRows.length;
}

export async function storeCrawlIssues(db, siteId, issues, nowIso) {
  const rows = issues
    .filter((i) => typeof i.Url === 'string' && i.Url)
    .map((i) => [i.Url, Number(i.HttpCode) || null, Number(i.Issues) || 0, Number(i.InLinks) || 0]);
  await db.query('DELETE FROM bing_crawl_issues WHERE site_id = ?', [siteId]);
  await ensurePages(db, siteId, [...new Set(rows.map((r) => r[0]))]);
  for (const part of chunks(rows)) {
    await db.query(
      `INSERT INTO bing_crawl_issues (site_id, page_id, http_code, issues, in_links, seen_at)
       SELECT ?, (SELECT id FROM pages WHERE site_id = ? AND url = json_extract(j.value, '$[0]')),
              json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'), json_extract(j.value, '$[3]'), ?
       FROM json_each(?) j WHERE true ON CONFLICT DO NOTHING`,
      [siteId, siteId, nowIso, JSON.stringify(part)],
    );
  }
  return rows.length;
}

// Rough writes for a week: two per row (id table + week table) plus a few.
const estimate = (pages, queries) => 2 * (pages.size + queries.size) + 10;

// One run over all matched sites. `redoWeek` stores that week again.
export async function collectBing(db, bing, { budget = 80000, writeLog, redoWeek = null, now = () => new Date().toISOString() } = {}) {
  const { rows: dbSites } = await db.query('SELECT id, property FROM sites WHERE active = 1 ORDER BY id');
  const matched = matchSites(dbSites, await bing.userSites());
  for (const { site, bingUrl } of matched) {
    await db.query(
      `INSERT INTO bing_sites (site_id, bing_url, seen_at) VALUES (?, ?, ?)
       ON CONFLICT (site_id) DO UPDATE SET bing_url = excluded.bing_url, seen_at = excluded.seen_at`,
      [site.id, bingUrl, now()],
    );
  }
  log('Bing sajter', { in_cockpit: dbSites.length, matched: matched.length });

  // Same daily D1 budget as the Google collection, counted per UTC day.
  const day = today();
  let used = await usedToday(db, day);
  const track = async (fn) => {
    const before = db.stats.rowsWritten;
    const out = await fn();
    const written = db.stats.rowsWritten - before;
    await addUsage(db, day, written);
    used += written;
    return out;
  };

  let weeksStored = 0; let rows = 0; let issues = 0; let stopped = false;
  // Totals over all sites (never per site), to see where rows go missing.
  const seen = { raw_query_rows: 0, raw_page_rows: 0, raw_crawl_rows: 0, weeks_found: 0, weeks_new: 0, null_answers: 0 };
  for (const { site, bingUrl } of matched) {
    const startedAt = now();
    try {
      const rawQ = await bing.queryStats(bingUrl);
      const rawP = await bing.pageStats(bingUrl);
      if (!Array.isArray(rawQ) || !Array.isArray(rawP)) seen.null_answers += 1;
      seen.raw_query_rows += Array.isArray(rawQ) ? rawQ.length : 0;
      seen.raw_page_rows += Array.isArray(rawP) ? rawP.length : 0;
      const queryWeeks = groupByWeek(Array.isArray(rawQ) ? rawQ : []);
      const pageWeeks = groupByWeek(Array.isArray(rawP) ? rawP : []);
      const all = new Set([...queryWeeks.keys(), ...pageWeeks.keys()]);
      seen.weeks_found += all.size;
      const { rows: done } = await db.query('SELECT week FROM bing_weeks WHERE site_id = ?', [site.id]);
      const stored = new Set(done.map((r) => r.week));
      if (redoWeek) stored.delete(redoWeek);
      let todo = weeksToStore(all, stored);
      if (redoWeek) todo = todo.filter((w) => w === redoWeek);
      seen.weeks_new += todo.length;
      let siteRows = 0;
      for (const week of todo) {
        const pages = pageWeeks.get(week) ?? new Map();
        const queries = queryWeeks.get(week) ?? new Map();
        if (used + estimate(pages, queries) > budget) { stopped = true; break; }
        siteRows += await track(() => storeWeek(db, site.id, week, pages, queries, now()));
        weeksStored += 1;
      }
      rows += siteRows;
      const rawC = await bing.crawlIssues(bingUrl);
      const crawl = Array.isArray(rawC) ? rawC : [];
      seen.raw_crawl_rows += crawl.length;
      if (!stopped && used + 2 * crawl.length + 10 <= budget) {
        issues += await track(() => storeCrawlIssues(db, site.id, crawl, now()));
      }
      await writeLog?.({ task: 'bing', siteId: site.id, rows: siteRows, status: 'ok', startedAt });
    } catch (err) {
      // One site failing must not stop the others or the Google collection.
      log('Bing fel för sajt', { site: site.id });
      await writeLog?.({ task: 'bing', siteId: site.id, status: 'error', startedAt,
        error: `${err.safeMessage ?? err.name}: ${err.detail ?? err.message ?? ''}` });
    }
    if (stopped) break;
  }
  log('Bing svar', seen);
  log('Bing klart', { weeks_stored: weeksStored, rows, crawl_issues: issues, stopped_budget: stopped });
  return { matched: matched.length, weeksStored, rows, issues, stopped };
}
