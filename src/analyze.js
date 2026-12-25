// Weekly analysis: two finding types, each valued in extra clicks per month.
//
//   near_top3  A query whose average position is 4-15: value = the clicks it
//              would get at position 3 minus the clicks it gets now.
//   low_ctr    A query already in the top 3 (position < 4) whose click rate is
//              clearly below what that position normally gets: value = the
//              missing clicks at its current position.
//   broad      A query shown for many pages with no clear main page, like
//              "golf range" across 19 city pages: aimed at the closest common
//              parent page (e.g. /driving-ranges/), which may need creating.
//              Also a query that names no place but is shown for a place's page
//              (/stad/exempelby/bowling/ for "bowling"): aimed at the page for
//              the topic without a place, to be looked into before any change.
// The types never overlap, so no click is counted twice.
//
// Expected click rate per position comes from Stefan's own data (query level,
// last 28 days), per market where there is enough data. Where the own data is
// thin it leans on a rough industry curve (PRIOR). Every finding stores the
// numbers it was based on, so it can be checked.

import { log } from './log.js';
import { addDays } from './dates.js';

export const SETTINGS = {
  windowDays: 28,
  minImpressions: 50,        // per query and 28 days: below this the numbers are noise
  nearTop3: { minPos: 4, maxPos: 15, targetPos: 3 },
  lowCtr: { maxPos: 4, maxShareOfExpected: 0.6, minMissingClicks: 3 },
  shrinkImpressions: 200,    // how much own data a position needs before it outweighs the prior
  minValue: 1,               // clicks per month
  doneQuietDays: 56,         // a query marked done is left alone this long, so its effect can show
  // A query shown for many pages with no clear main page is broader than any
  // one page (e.g. "golf range" across 19 city pages): not a page action.
  broad: { minPages: 4, maxMainShare: 0.5 },
  // A page that is one of many siblings (city pages) is too narrow for a query
  // that does not mention what makes the page specific (the city).
  narrowPage: { minSiblings: 3 },
  // A word in at least this share of a site's queries is what the whole site is
  // about ("sauna" on a sauna site), so it does not make a query specific.
  siteTopicShare: 0.3,
};

// Rough industry click rates for desktop and mobile combined (approximate).
export const PRIOR = [null, 0.28, 0.16, 0.11, 0.08, 0.065, 0.05, 0.04, 0.033, 0.028, 0.024,
  0.016, 0.014, 0.012, 0.011, 0.01, 0.009, 0.008, 0.007, 0.006, 0.005, 0.003];
const MAX_BUCKET = PRIOR.length - 1;
const bucket = (pos) => Math.min(MAX_BUCKET, Math.max(1, Math.round(pos)));
const MONTH = 30 / 28;

function shrink(sums, base, m) {
  const curve = [null];
  for (let b = 1; b <= MAX_BUCKET; b++) {
    const s = sums[b] ?? { clicks: 0, impressions: 0 };
    curve[b] = (s.clicks + m * base[b]) / (s.impressions + m);
  }
  // A lower position should never be expected to get more clicks than a higher one.
  for (let b = 2; b <= MAX_BUCKET; b++) curve[b] = Math.min(curve[b], curve[b - 1]);
  return curve;
}

// rows: { market, clicks, impressions, position } at query level.
export function buildCurves(rows, m = SETTINGS.shrinkImpressions) {
  const global = {}; const byMarket = {};
  for (const r of rows) {
    const b = bucket(r.position);
    for (const target of [global, (byMarket[r.market ?? ''] ??= {})]) {
      const s = (target[b] ??= { clicks: 0, impressions: 0 });
      s.clicks += r.clicks; s.impressions += r.impressions;
    }
  }
  const g = shrink(global, PRIOR, m);
  const markets = {};
  for (const [market, sums] of Object.entries(byMarket)) markets[market] = shrink(sums, g, m);
  const ownImpressions = Object.values(global).reduce((a, s) => a + s.impressions, 0);
  return { global: g, markets, ownImpressions };
}

export function expectedCtr(curves, position, market) {
  const c = curves.markets[market ?? ''] ?? curves.global;
  const p = Math.min(MAX_BUCKET, Math.max(1, position));
  const lo = Math.floor(p); const hi = Math.min(MAX_BUCKET, lo + 1);
  return c[lo] + (c[hi] - c[lo]) * (p - lo);
}

function brandStems(site) {
  const stems = [];
  const host = site.property.replace(/^sc-domain:/, '').replace(/^www\./, '');
  const first = host.split('.')[0].replace(/[^a-z0-9]/gi, '').toLowerCase();
  if (first.length >= 4) stems.push(first);
  try { for (const t of JSON.parse(site.brand_terms ?? '[]')) stems.push(String(t).toLowerCase().replace(/[^a-z0-9åäö]/g, '')); } catch { /* ignore */ }
  return stems.filter(Boolean);
}
const isBrand = (query, stems) => {
  const q = query.toLowerCase().replace(/[^a-z0-9åäö]/g, '');
  return stems.some((s) => q.includes(s));
};

const r1 = (x) => Math.round(x * 10) / 10;
const r4 = (x) => Math.round(x * 10000) / 10000;

// queries: one row per (site, query) with clicks, impressions, position,
// market and main page. Returns findings ready to store.
export function findOpportunities(queries, curves, s = SETTINGS) {
  const out = [];
  for (const q of queries) {
    if (q.impressions < s.minImpressions || q.brand) continue;
    const ctr = q.clicks / q.impressions;
    if (isBroad(q, s)) {
      if (!q.hub || q.position < s.nearTop3.minPos || q.position > s.nearTop3.maxPos) continue;
      const target = expectedCtr(curves, s.nearTop3.targetPos, q.market);
      const value = (q.impressions * target - q.clicks) * MONTH;
      if (value >= s.minValue) {
        out.push({ site_id: q.site_id, query_id: q.query_id, page_id: q.hub.pageId ?? null, type: 'broad', value_clicks: r1(value), evidence: {
          position: r1(q.position), impressions: q.impressions, clicks: q.clicks, ctr: r4(ctr),
          target_position: s.nearTop3.targetPos, expected_ctr_at_target: r4(target), pages: q.pages,
          reason: q.hub.reason ?? (q.hub.entity ? 'entity' : 'spread'), entity: q.hub.entity ?? null,
          main_share: r4(q.mainShare), hub_url: q.hub.url, hub_exists: Boolean(q.hub.pageId),
          hub_shown_for_query: Boolean(q.hub.shown), examples: q.examples, current_page: q.mainUrl, market: q.market,
        } });
      }
      continue;
    }
    if (q.narrowHub && q.position >= s.nearTop3.minPos && q.position <= s.nearTop3.maxPos) {
      const target = expectedCtr(curves, s.nearTop3.targetPos, q.market);
      const value = (q.impressions * target - q.clicks) * MONTH;
      if (value >= s.minValue) {
        out.push({ site_id: q.site_id, query_id: q.query_id, page_id: q.narrowHub.pageId ?? null, type: 'broad', value_clicks: r1(value), evidence: {
          reason: q.narrowHub.reason ?? 'narrow_page', position: r1(q.position), impressions: q.impressions, clicks: q.clicks, ctr: r4(ctr),
          target_position: s.nearTop3.targetPos, expected_ctr_at_target: r4(target), pages: q.pages,
          main_share: r4(q.mainShare ?? 1), hub_url: q.narrowHub.url, hub_exists: Boolean(q.narrowHub.pageId),
          hub_shown_for_query: Boolean(q.narrowHub.shown), examples: q.examples, current_page: q.mainUrl, market: q.market,
        } });
      }
      continue;
    }
    const base = {
      site_id: q.site_id, query_id: q.query_id, page_id: q.page_id,
    };
    if (q.position >= s.nearTop3.minPos && q.position <= s.nearTop3.maxPos) {
      const target = expectedCtr(curves, s.nearTop3.targetPos, q.market);
      const value = (q.impressions * target - q.clicks) * MONTH;
      if (value >= s.minValue) {
        out.push({ ...base, type: 'near_top3', value_clicks: r1(value), evidence: {
          position: r1(q.position), impressions: q.impressions, clicks: q.clicks, ctr: r4(ctr),
          target_position: s.nearTop3.targetPos, expected_ctr_at_target: r4(target), pages: q.pages,
          main_share: r4(q.mainShare ?? 1), market: q.market, ...(q.places ? { places: q.places } : {}),
        } });
      }
    } else if (q.position < s.lowCtr.maxPos) {
      const expected = expectedCtr(curves, q.position, q.market);
      const missing = q.impressions * expected - q.clicks;
      if (ctr < expected * s.lowCtr.maxShareOfExpected && missing >= s.lowCtr.minMissingClicks) {
        const value = missing * MONTH;
        if (value >= s.minValue) {
          out.push({ ...base, type: 'low_ctr', value_clicks: r1(value), evidence: {
            position: r1(q.position), impressions: q.impressions, clicks: q.clicks, ctr: r4(ctr),
            expected_ctr: r4(expected), pages: q.pages, main_share: r4(q.mainShare ?? 1), market: q.market,
            ...(q.places ? { places: q.places } : {}),
          } });
        }
      }
    }
  }
  return out.sort((a, b) => b.value_clicks - a.value_clicks);
}

export const isBroad = (q, s = SETTINGS) => q.pages >= s.broad.minPages && q.mainShare < s.broad.maxMainShare;

// --- words in a query against parts of a page address ----------------------
// Addresses are written without å, ä and ö (atervinning) while queries have
// them (återvinning), so both sides are folded to plain letters first.
const fold = (text) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/æ/g, 'ae').replace(/ø/g, 'o');
const words = (text) => (fold(text).match(/[a-z0-9]+/g) ?? []);
const stem = (w) => w.replace(/(arna|orna|erna|ar|or|er|es|s)$/, '');
function wordsMatch(a, b) {
  if (a === b) return true;
  const sa = stem(a); const sb = stem(b);
  return Math.min(sa.length, sb.length) >= 3 && (sa === sb || sa.startsWith(sb) || sb.startsWith(sa));
}
// A path segment is covered when at least half of its meaningful words occur
// in the query. Two-letter words (state codes like "ca") do not count.
export function segmentCovered(segment, query) {
  const seg = words(segment).filter((w) => w.length >= 3);
  if (!seg.length) return false;
  const q = words(query);
  const hits = seg.filter((w) => q.some((x) => wordsMatch(w, x))).length;
  return hits / seg.length >= 0.5;
}

// Every meaningful word of the query (three letters or more, not a number)
// occurs in the path segment.
export function queryInSegment(segment, query) {
  const q = words(query).filter((w) => w.length >= 3 && !/^\d+$/.test(w));
  if (!q.length) return false;
  const seg = words(segment);
  return q.every((w) => seg.some((x) => wordsMatch(w, x)));
}

// Words that carry a topic: not numbers or years, short words or filler.
const FILLER = new Set(words('och för med till från som the and for with near best bästa vad hur när var what how when where'));
const topicWords = (text) => words(text).filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !FILLER.has(w));

// Which words a whole site is about: those in its domain name, or in a large
// share of its queries. Returns a test for one (folded) word.
export function siteTopics(property, queryTexts, share = SETTINGS.siteTopicShare) {
  const host = fold(property.replace(/^sc-domain:/, '').replace(/^www\./, '').split('.')[0]);
  const count = new Map();
  for (const t of queryTexts) for (const w of new Set(topicWords(t).map(stem))) count.set(w, (count.get(w) ?? 0) + 1);
  return (w) => (stem(w).length >= 4 && host.includes(stem(w))) || (count.get(stem(w)) ?? 0) >= Math.max(5, share * queryTexts.length);
}

// If the query does not mention what is specific about the page (its last
// path segment) but does match a parent segment, return that parent address.
//
// The query must be fully described by the parent's address. A topic word left
// over ("kaffe" in "kaffe exempelby" against /stad/exempelby/) makes the query
// narrower than the parent, so the page shown today keeps it. That also covers
// synonyms the address does not contain ("bil" on /fordon/). isSiteTopic(word)
// tells which words the whole site is about; those do not count as left over.
export function broaderParent(url, query, isSiteTopic = () => false) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const parts = u.pathname.split('/').filter(Boolean);
  if (parts.length < 2 || segmentCovered(parts.at(-1), query)) return null;
  for (let i = parts.length - 2; i >= 0; i--) {
    if (segmentCovered(parts[i], query)) {
      const parentWords = parts.slice(0, i + 1).flatMap(words);
      const leftOver = topicWords(query).filter((w) => !parentWords.some((x) => wordsMatch(w, x)) && !isSiteTopic(w));
      if (leftOver.length) return null;
      const trailing = u.pathname.endsWith('/') ? '/' : '';
      return `${u.origin}/${parts.slice(0, i + 1).join('/')}${trailing}`;
    }
  }
  return null;
}

// Words that only phrase a question about the topic, not a narrower topic.
const ASKING = new Set(words('får man jag kan ska måste gäller stå stanna länge betyder innebär är regler can you does rules long mean'));

const pathParts = (u) => u.pathname.split('/').filter(Boolean);
const hostOf = (u) => u.host.replace(/^www\./, '');

// Index of a site's addresses for placelessPage(): how many places share a
// topic (/stad/<place>/bowling/), and every address split into its parts.
export function placeIndex(urls) {
  const patterns = new Map(); const pages = [];
  for (const url of urls) {
    let u;
    try { u = new URL(url); } catch { continue; }
    const parts = pathParts(u);
    if (!parts.length) continue;
    pages.push({ url, host: hostOf(u), parts });
    for (let i = 0; i < parts.length - 1; i++) {
      const key = `${hostOf(u)}/${parts.map((x, j) => (j === i ? '*' : x)).join('/')}`;
      if (!patterns.has(key)) patterns.set(key, new Set());
      patterns.get(key).add(parts[i]);
    }
  }
  return { patterns, pages };
}

// A query that names the topic of a page but not its place ("bowling" on
// /stad/exempelby/bowling/, when many places have a /bowling/ page) belongs on
// the page for the topic without a place. Returns that page if it is known
// (/bowling/), otherwise a suggested address; null when the rule does not apply.
// Any other word left over in the query may be a place we do not know or a
// narrower topic, so then the query is left where it is.
export function placelessPage(url, query, index, isSiteTopic = () => false, minPlaces = SETTINGS.narrowPage.minSiblings + 1) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const parts = pathParts(u);
  const leaf = parts.at(-1);
  if (parts.length < 2 || !segmentCovered(leaf, query)) return null;
  const leafWords = words(leaf);
  if (topicWords(query).some((w) => !leafWords.some((x) => wordsMatch(w, x)) && !ASKING.has(w) && !isSiteTopic(w))) return null;

  // The place is the part that varies most between pages with the same topic.
  let place = -1; let most = minPlaces - 1;
  for (let i = 0; i < parts.length - 1; i++) {
    const n = index.patterns.get(`${hostOf(u)}/${parts.map((x, j) => (j === i ? '*' : x)).join('/')}`)?.size ?? 0;
    if (n > most && !segmentCovered(parts[i], query)) { place = i; most = n; }
  }
  if (place < 0) return null;

  // A known page on the same topic whose other parts all occur in this address.
  const rest = parts.filter((_, i) => i !== place);
  const market = parts[0].length === 2 && place > 0 ? parts[0] : null;
  const known = index.pages
    .filter((p) => p.host === hostOf(u) && p.parts.length < parts.length && segmentCovered(p.parts.at(-1), query)
      && p.parts.slice(0, -1).every((x) => rest.includes(x)) && (!market || p.parts[0] === market))
    .sort((a, b) => (b.parts.at(-1) === leaf) - (a.parts.at(-1) === leaf) || a.parts.length - b.parts.length)[0];
  if (known) return { url: known.url, reason: 'no_place' };
  const trailing = u.pathname.endsWith('/') ? '/' : '';
  return { url: `${u.origin}/${[market, leaf].filter(Boolean).join('/')}${trailing}`, reason: 'no_place' };
}

// The place pages a page belongs to: the same address with another place in it.
// Either the place sits inside the address (/stad/<place>/bowling/) or ends it
// (/stad/<place>/); the second only counts when the query names the place and
// the rest of the query is what the address or the site is about, because
// articles in a folder look the same. Returns the address around the place and
// the number of places, or null.
export function placeGroup(url, query, index, isSiteTopic = () => false, minPlaces = SETTINGS.narrowPage.minSiblings + 1) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const parts = pathParts(u);
  const around = (i, count) => ({
    before: `${u.origin}/${parts.slice(0, i).map((x) => `${x}/`).join('')}`,
    after: `${parts.slice(i + 1).map((x) => `/${x}`).join('')}${u.pathname.endsWith('/') ? '/' : ''}`,
    count,
  });
  const sharedBy = (list, i) => index.patterns.get(`${hostOf(u)}/${list.map((x, j) => (j === i ? '*' : x)).join('/')}`)?.size ?? 0;

  let place = -1; let most = minPlaces - 1;
  for (let i = 0; i < parts.length - 1; i++) {
    if (i === 0 && parts[0].length === 2) continue;   // a market folder, not a place
    const n = sharedBy(parts, i);
    if (n > most) { place = i; most = n; }
  }
  if (place >= 0) return around(place, most);

  const leaf = parts.at(-1);
  if (!leaf || !segmentCovered(leaf, query)) return null;
  const siblings = index.pages.filter((p) => p.host === hostOf(u) && p.parts.length === parts.length
    && p.parts.slice(0, -1).every((x, i) => x === parts[i])).length;
  if (siblings < minPlaces) return null;
  const leafWords = words(leaf); const parentWords = parts.slice(0, -1).flatMap(words);
  const topic = topicWords(query).filter((w) => !leafWords.some((x) => wordsMatch(w, x)));
  if (!topic.length || !topic.every((w) => ASKING.has(w) || isSiteTopic(w) || parentWords.some((x) => wordsMatch(w, x)))) return null;
  return around(parts.length - 1, siblings);
}

// Choose the overview page for a query spread over many pages:
//   1. among folders whose name matches the query and that hold at least
//      40 % of the impressions, the one with most ("driving range" ->
//      /driving-ranges/); a loose name match on a small folder is not enough,
//   2. otherwise the deepest folder holding at least 70 % of them,
//   3. never the home page: that is not something to act on.
// Within the chosen folder, if most pages start with the same word and the
// query names it ("topgolf-dallas-tx", "topgolf-atlanta-..." for "what time
// does topgolf close"), the target is a collection page for that word
// (/places/topgolf/) rather than the whole folder.
export function chooseHub(rows, query) {
  const byFolder = new Map();
  let total = 0;
  for (const r of rows) {
    let u;
    try { u = new URL(r.url); } catch { continue; }
    total += r.impressions;
    const parts = u.pathname.split('/').filter(Boolean);
    const trailing = u.pathname.endsWith('/') ? '/' : '';
    for (let i = 1; i < parts.length; i++) {
      const key = `${u.origin}/${parts.slice(0, i).join('/')}${trailing}`;
      const f = byFolder.get(key) ?? { url: key, depth: i, segment: parts[i - 1], impressions: 0, leaves: [] };
      f.impressions += r.impressions;
      f.leaves.push({ slug: parts[i], impressions: r.impressions });
      byFolder.set(key, f);
    }
  }
  if (!total) return null;
  const folders = [...byFolder.values()].sort((a, b) => b.depth - a.depth || b.impressions - a.impressions);
  const named = folders
    .filter((f) => f.impressions / total >= 0.4 && segmentCovered(f.segment, query))
    .sort((a, b) => b.impressions - a.impressions || b.depth - a.depth)[0];
  if (named) return { url: named.url };
  const dominant = folders.find((f) => f.impressions / total >= 0.7);
  if (!dominant) return null;

  // The query names what the pages themselves are about ("parkering" over
  // /stad/<city>/gratis-parkering/), not the folder that holds them: the
  // folder (/stad/) is no page for it, so leave the query alone.
  let namedLeaves = 0;
  for (const r of rows) {
    try {
      const leaf = new URL(r.url).pathname.split('/').filter(Boolean).at(-1) ?? '';
      if (queryInSegment(leaf, query)) namedLeaves += r.impressions;
    } catch { /* ignore odd addresses */ }
  }
  if (namedLeaves / total >= 0.5) return null;

  // A shared first word among the pages in the folder, named in the query.
  const firstWord = new Map();
  for (const l of dominant.leaves) {
    const w = words(l.slug)[0];
    if (w && w.length >= 3) firstWord.set(w, (firstWord.get(w) ?? 0) + l.impressions);
  }
  const [entity, share] = [...firstWord.entries()].sort((a, b) => b[1] - a[1])[0] ?? [];
  if (entity && share / dominant.impressions >= 0.6 && words(query).some((w) => wordsMatch(w, entity))) {
    const sep = dominant.url.endsWith('/') ? '' : '/';
    return { url: `${dominant.url}${sep}${entity}/`, entity };
  }
  return { url: dominant.url };
}

// Closest common parent of a set of page addresses on the same host:
// /driving-ranges/los-angeles-ca/ + /driving-ranges/phoenix-az/ -> /driving-ranges/
export function commonParent(urls) {
  const parsed = urls.map((u) => { try { return new URL(u); } catch { return null; } }).filter(Boolean);
  if (!parsed.length) return null;
  const hosts = new Set(parsed.map((u) => u.origin));
  if (hosts.size !== 1) return null;
  const parts = parsed.map((u) => u.pathname.split('/').filter(Boolean));
  const common = [];
  for (let i = 0; ; i++) {
    const seg = parts[0][i];
    if (seg === undefined || !parts.every((p) => p[i] === seg)) break;
    common.push(seg);
  }
  const trailing = parsed.filter((u) => u.pathname.endsWith('/')).length >= parsed.length / 2;
  const path = common.length ? `/${common.join('/')}${trailing ? '/' : ''}` : '/';
  return `${parsed[0].origin}${path}`;
}

export function isoWeek(date) {
  const d = new Date(`${date}T00:00:00Z`);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d - firstThursday) / 86_400_000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export async function loadQueries(db, s = SETTINGS) {
  const { rows: through } = await db.query('SELECT MAX(date) AS d FROM site_daily');
  const to = through[0]?.d;
  if (!to) return { to: null, from: null, queries: [], sites: [] };
  const from = addDays(to, -(s.windowDays - 1));

  const { rows: sites } = await db.query('SELECT id, property, brand_terms FROM sites WHERE active = 1');
  if (!sites.length) return { to, from, queries: [], sites };
  const inList = sites.map(() => '?').join(',');
  // site_id IN (...) with the date range uses the primary key per site.
  const { rows } = await db.query(
    `SELECT d.site_id, d.query_id, d.page_id, p.market, p.url,
            SUM(d.clicks) AS clicks, SUM(d.impressions) AS impressions, SUM(d.pos_sum) AS pos_sum
     FROM query_page_day d JOIN pages p ON p.id = d.page_id
     WHERE d.site_id IN (${inList}) AND d.date BETWEEN ? AND ?
     GROUP BY d.site_id, d.query_id, d.page_id`,
    [...sites.map((x) => x.id), from, to],
  );

  const stems = new Map(sites.map((x) => [x.id, brandStems(x)]));
  const { rows: names } = await db.query(
    `SELECT id, site_id, query FROM queries WHERE site_id IN (${inList})`, sites.map((x) => x.id),
  );
  const text = new Map(names.map((r) => [r.id, r.query]));
  const siteTexts = new Map(sites.map((x) => [x.id, []]));
  for (const r of names) siteTexts.get(r.site_id)?.push(r.query);
  const topics = new Map(sites.map((x) => [x.id, siteTopics(x.property, siteTexts.get(x.id), s.siteTopicShare)]));

  // Combine the pages of each query; the page with most impressions is the main one.
  const byQuery = new Map();
  for (const r of rows) {
    const key = `${r.site_id}:${r.query_id}`;
    const q = byQuery.get(key) ?? { site_id: r.site_id, query_id: r.query_id, clicks: 0, impressions: 0, pos_sum: 0, pages: 0, top: null, rows: [] };
    q.clicks += r.clicks; q.impressions += r.impressions; q.pos_sum += r.pos_sum; q.pages += 1; q.rows.push(r);
    if (!q.top || r.impressions > q.top.impressions) q.top = r;
    byQuery.set(key, q);
  }
  // Page ids by address, to know whether a common parent page already exists.
  const { rows: pageRows } = await db.query(`SELECT id, site_id, url FROM pages WHERE site_id IN (${inList})`, sites.map((x) => x.id));
  const pageId = new Map(pageRows.map((p) => [`${p.site_id} ${p.url}`, p.id]));
  // Number of pages directly under each folder, to recognise city-page patterns.
  const siblings = new Map();
  for (const p of pageRows) {
    try {
      const u = new URL(p.url);
      const parent = `${p.site_id} ${u.origin}${u.pathname.replace(/[^/]+\/?$/, '')}`;
      siblings.set(parent, (siblings.get(parent) ?? 0) + 1);
    } catch { /* ignore odd addresses */ }
  }
  const urlsBySite = new Map(sites.map((x) => [x.id, []]));
  for (const p of pageRows) urlsBySite.get(p.site_id)?.push(p.url);
  const places = new Map(sites.map((x) => [x.id, placeIndex(urlsBySite.get(x.id))]));
  const placelessFor = (q, url, text) => {
    const hub = placelessPage(url, text, places.get(q.site_id), topics.get(q.site_id), s.narrowPage.minSiblings + 1);
    if (!hub) return null;
    const id = pageId.get(`${q.site_id} ${hub.url}`) ?? null;
    return { ...hub, pageId: id, shown: q.rows.some((r) => r.page_id === id) };
  };
  const narrowHubFor = (q, url, text) => {
    try {
      const u = new URL(url);
      const parent = `${q.site_id} ${u.origin}${u.pathname.replace(/[^/]+\/?$/, '')}`;
      if ((siblings.get(parent) ?? 0) < s.narrowPage.minSiblings + 1) return null;
    } catch { return null; }
    const hubUrl = broaderParent(url, text, topics.get(q.site_id));
    if (!hubUrl) return null;
    const id = pageId.get(`${q.site_id} ${hubUrl}`) ?? null;
    return { url: hubUrl, pageId: id, shown: q.rows.some((r) => r.page_id === id) };
  };
  const hubFor = (q) => {
    const hub = chooseHub(q.rows, text.get(q.query_id) ?? '');
    if (!hub) return null;
    const id = pageId.get(`${q.site_id} ${hub.url}`) ?? null;
    return { url: hub.url, entity: hub.entity ?? null, pageId: id, shown: q.rows.some((r) => r.page_id === id) };
  };

  const queries = [...byQuery.values()].filter((q) => q.impressions > 0).map((q) => ({
    site_id: q.site_id, query_id: q.query_id, page_id: q.top.page_id, market: q.top.market ?? null,
    clicks: q.clicks, impressions: q.impressions, position: q.pos_sum / q.impressions, pages: q.pages,
    mainShare: q.top.impressions / q.impressions,
    hub: q.pages >= s.broad.minPages ? hubFor(q) ?? placelessFor(q, q.top.url, text.get(q.query_id) ?? '') : null,
    narrowHub: narrowHubFor(q, q.top.url, text.get(q.query_id) ?? '') ?? placelessFor(q, q.top.url, text.get(q.query_id) ?? ''),
    mainUrl: q.top.url,
    places: q.impressions >= s.minImpressions
      ? placeGroup(q.top.url, text.get(q.query_id) ?? '', places.get(q.site_id), topics.get(q.site_id), s.narrowPage.minSiblings + 1) : null,
    examples: [...q.rows].sort((a, b) => b.impressions - a.impressions).slice(0, 3).map((r) => r.url),
    brand: isBrand(text.get(q.query_id) ?? '', stems.get(q.site_id) ?? []),
  }));
  return { to, from, queries, sites };
}

export async function runAnalysis(db, { week, s = SETTINGS } = {}) {
  const { to, from, queries } = await loadQueries(db, s);
  if (!to) { log('Analys hoppades över, ingen data'); return null; }
  const thisWeek = week ?? isoWeek(new Date().toISOString().slice(0, 10));

  const curves = buildCurves(queries.filter((q) => !q.brand));

  // Queries whose action was marked done recently are not suggested again.
  const since = new Date(Date.now() - s.doneQuietDays * 86_400_000).toISOString();
  const { rows: doneRows } = await db.query(
    `SELECT f.site_id, f.query_id FROM actions a JOIN findings f ON f.id = a.finding_id WHERE a.done_at >= ?`, [since],
  );
  const quiet = new Set(doneRows.map((r) => `${r.site_id}:${r.query_id}`));
  // Queries someone removed as not relevant are never suggested again.
  const { rows: dismissedRows } = await db.query(
    "SELECT DISTINCT site_id, query_id FROM findings WHERE status = 'dismissed'",
  );
  for (const r of dismissedRows) quiet.add(`${r.site_id}:${r.query_id}`);
  const findings = findOpportunities(queries.filter((q) => !quiet.has(`${q.site_id}:${q.query_id}`)), curves, s);

  // Replace this week's open findings; findings someone has acted on stay.
  await db.query("DELETE FROM findings WHERE week = ? AND status = 'open'", [thisWeek]);
  for (const f of findings) {
    await db.query(
      `INSERT INTO findings (site_id, week, type, page_id, query_id, value_clicks, evidence)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [f.site_id, thisWeek, f.type, f.page_id, f.query_id, f.value_clicks,
        JSON.stringify({ ...f.evidence, period: { from, to } })],
    );
  }
  const meta = { week: thisWeek, from, to, own_impressions: curves.ownImpressions,
    curve: curves.global.slice(1, 11).map(r4), computed_at: new Date().toISOString() };
  await db.query(
    `INSERT INTO meta (key, value) VALUES ('analysis', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    [JSON.stringify(meta)],
  );
  const count = (t) => findings.filter((f) => f.type === t).length;
  log('Analys klar', { queries: queries.length, near_top: count('near_top3'), low_ctr: count('low_ctr'), broad: count('broad'), place_pages: findings.filter((f) => f.evidence.places).length, resting: quiet.size });
  return { week: thisWeek, findings };
}

// Once per ISO week, on the first run of the week.
export async function maybeAnalyze(db, today) {
  const week = isoWeek(today);
  const { rows } = await db.query("SELECT value FROM meta WHERE key = 'analysis'");
  const last = rows[0] ? JSON.parse(rows[0].value).week : null;
  if (last === week) return null;
  return runAnalysis(db, { week });
}
