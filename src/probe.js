// Diagnostics: fetch one site and day with different dimension sets and store
// per-page totals for each, so it is visible which request loses data.

import { log, SafeError } from './log.js';
import { fetchAll } from './collect.js';
import { isValidDate } from './dates.js';

export const VARIANTS = {
  page: ['page'],
  page_device: ['page', 'device'],
  page_country: ['page', 'country'],
  page_country_device: ['page', 'country', 'device'],   // what page_day uses
};

export async function probe(db, gsc, siteId, date, runId) {
  if (!isValidDate(date)) throw new SafeError('Datum måste vara ÅÅÅÅ-MM-DD');
  if (!Number.isInteger(siteId) || siteId < 1) throw new SafeError('Sajt måste vara ett sajtnummer');
  const { rows } = await db.query('SELECT property FROM sites WHERE id = ?', [siteId]);
  if (!rows[0]) throw new SafeError('Sajtnumret finns inte');
  const property = rows[0].property;
  const base = { startDate: date, endDate: date, type: 'web', dataState: 'final' };

  const store = async (variant, page, clicks, impressions) => db.query(
    'INSERT INTO probe (run_id, site_id, date, variant, page, clicks, impressions) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [runId, siteId, date, variant, page, clicks, impressions],
  );

  // Whole-site totals, as the Search Console chart shows them without filters.
  for (const [variant, aggregationType] of [['site_by_property', 'byProperty'], ['site_by_page', 'byPage']]) {
    const res = await gsc.query(property, { ...base, dimensions: ['date'], aggregationType, rowLimit: 10 });
    const r = res.rows?.[0] ?? { clicks: 0, impressions: 0 };
    await store(variant, null, r.clicks, r.impressions);
  }

  // Per-page totals for each dimension set, summed over the extra dimensions.
  let stored = 0;
  for (const [variant, dimensions] of Object.entries(VARIANTS)) {
    const result = await fetchAll(gsc, property, { ...base, dimensions });
    const byPage = new Map();
    for (const r of result) {
      const t = byPage.get(r.keys[0]) ?? { clicks: 0, impressions: 0 };
      t.clicks += r.clicks;
      t.impressions += r.impressions;
      byPage.set(r.keys[0], t);
    }
    // Keep it small: the 50 pages with most impressions, plus a total row.
    const top = [...byPage.entries()].sort((a, b) => b[1].impressions - a[1].impressions).slice(0, 50);
    for (const [page, t] of top) { await store(variant, page, t.clicks, t.impressions); stored += 1; }
    const sum = [...byPage.values()].reduce((a, t) => ({ clicks: a.clicks + t.clicks, impressions: a.impressions + t.impressions }), { clicks: 0, impressions: 0 });
    await store(`${variant}_sum`, null, sum.clicks, sum.impressions);
  }
  log('Diagnos klar', { site: siteId, rows: stored });
}
