// Fetch one site and one day from Search Console and store it in D1.
//
// Two levels, as the plan requires:
//   page_day        dimension page            -> true totals, as Search Console shows them
//   query_page_day  dimensions query, page    -> detail (anonymised queries are missing)
// Storing a day first deletes whatever is there for that site and day, so a
// day can always be fetched again without duplicates.

const PAGE_SIZE = 25000;   // Search Console's maximum rows per request
const CHUNK = 1000;        // rows per D1 statement (sent as one JSON parameter)

export async function fetchAll(gsc, property, body) {
  const rows = [];
  for (let startRow = 0; ; startRow += PAGE_SIZE) {
    const res = await gsc.query(property, { ...body, rowLimit: PAGE_SIZE, startRow });
    const batch = res.rows ?? [];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) return rows;
  }
}

// Latest day with final data for a property, or null if it has none recently.
export async function latestFinalDate(gsc, property, todayStr, addDays) {
  const res = await gsc.query(property, {
    startDate: addDays(todayStr, -10),
    endDate: todayStr,
    dimensions: ['date'],
    rowLimit: 20,
  });
  const dates = (res.rows ?? []).map((r) => r.keys[0]).sort();
  return dates.at(-1) ?? null;
}

// First URL folder as market when it looks like a locale: /se/, /us/, /en-gb/.
export function marketOf(url) {
  try {
    const first = new URL(url).pathname.split('/')[1]?.toLowerCase() ?? '';
    return /^[a-z]{2}(-[a-z]{2})?$/.test(first) ? first : null;
  } catch {
    return null;
  }
}

const posSum = (r) => Math.round(r.position * r.impressions * 100) / 100;

// Only page (and query + page) are requested. Measured on 28 November 2026:
// adding country or device made Google drop about half the impressions and
// three quarters of the clicks for a small site (probe task, site 8). The
// country and device columns are kept and stored as '' meaning "all".
export async function fetchDay(gsc, property, date) {
  const base = { startDate: date, endDate: date, type: 'web', dataState: 'final' };
  const pageRows = await fetchAll(gsc, property, { ...base, dimensions: ['page'] });
  const queryRows = await fetchAll(gsc, property, { ...base, dimensions: ['query', 'page'] });
  return {
    pages: pageRows.map((r) => [r.keys[0], '', '', r.clicks, r.impressions, posSum(r)]),
    queries: queryRows.map((r) => [r.keys[1], r.keys[0], '', '', r.clicks, r.impressions, posSum(r)]),
  };
}

function chunks(list, size = CHUNK) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

// Writes are estimated before storing so a day is never started without
// room for it in today's budget. Measured writes come from D1 afterwards.
export function estimateWrites(day) {
  return 2 * (day.pages.length + day.queries.length) + 10;
}

export async function storeDay(db, siteId, date, day, nowIso) {
  await db.query('DELETE FROM page_day WHERE site_id = ? AND date = ?', [siteId, date]);
  await db.query('DELETE FROM query_page_day WHERE site_id = ? AND date = ?', [siteId, date]);

  const urls = [...new Set([...day.pages.map((r) => r[0]), ...day.queries.map((r) => r[0])])];
  for (const part of chunks(urls)) {
    await db.query(
      `INSERT INTO pages (site_id, url, market)
       SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?)
       WHERE true ON CONFLICT (site_id, url) DO NOTHING`,
      [siteId, JSON.stringify(part.map((u) => [u, marketOf(u)]))],
    );
  }

  const terms = [...new Set(day.queries.map((r) => r[1]))];
  for (const part of chunks(terms)) {
    await db.query(
      `INSERT INTO queries (site_id, query)
       SELECT ?, value FROM json_each(?)
       WHERE true ON CONFLICT (site_id, query) DO NOTHING`,
      [siteId, JSON.stringify(part)],
    );
  }

  // Ids are looked up with scalar subqueries, one index lookup per row.
  // A JOIN here lets SQLite scan every page of the site for each row, which
  // exceeded D1's CPU limit once a site had a few thousand pages.
  for (const part of chunks(day.pages)) {
    await db.query(
      `INSERT INTO page_day (site_id, date, page_id, country, device, clicks, impressions, pos_sum)
       SELECT ?, ?,
              (SELECT id FROM pages WHERE site_id = ? AND url = json_extract(j.value, '$[0]')),
              json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'),
              json_extract(j.value, '$[3]'), json_extract(j.value, '$[4]'), json_extract(j.value, '$[5]')
       FROM json_each(?) j
       WHERE true ON CONFLICT DO NOTHING`,
      [siteId, date, siteId, JSON.stringify(part)],
    );
  }

  for (const part of chunks(day.queries)) {
    await db.query(
      `INSERT INTO query_page_day (site_id, date, page_id, query_id, country, device, clicks, impressions, pos_sum)
       SELECT ?, ?,
              (SELECT id FROM pages WHERE site_id = ? AND url = json_extract(j.value, '$[0]')),
              (SELECT id FROM queries WHERE site_id = ? AND query = json_extract(j.value, '$[1]')),
              json_extract(j.value, '$[2]'), json_extract(j.value, '$[3]'),
              json_extract(j.value, '$[4]'), json_extract(j.value, '$[5]'), json_extract(j.value, '$[6]')
       FROM json_each(?) j
       WHERE true ON CONFLICT DO NOTHING`,
      [siteId, date, siteId, siteId, JSON.stringify(part)],
    );
  }

  // Daily site totals for the dashboard, from the page level (true totals).
  await db.query(
    `INSERT INTO site_daily (site_id, date, clicks, impressions, pos_sum, pages)
     SELECT ?, ?, COALESCE(SUM(clicks), 0), COALESCE(SUM(impressions), 0), COALESCE(SUM(pos_sum), 0), COUNT(*)
     FROM page_day WHERE site_id = ? AND date = ?
     ON CONFLICT (site_id, date) DO UPDATE SET clicks = excluded.clicks, impressions = excluded.impressions,
       pos_sum = excluded.pos_sum, pages = excluded.pages`,
    [siteId, date, siteId, date],
  );

  // Marked complete last: an interrupted day has no row here and is redone.
  await db.query(
    `INSERT INTO site_days (site_id, date, page_rows, query_rows, synced_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (site_id, date) DO UPDATE SET page_rows = excluded.page_rows,
       query_rows = excluded.query_rows, synced_at = excluded.synced_at`,
    [siteId, date, day.pages.length, day.queries.length, nowIso],
  );
}
