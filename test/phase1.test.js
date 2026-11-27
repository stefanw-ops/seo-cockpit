import test from 'node:test';
import assert from 'node:assert/strict';

import { loadMigrations } from '../src/migrate.js';
import { fetchAll, fetchDay, storeDay, marketOf, latestFinalDate } from '../src/collect.js';
import { planWork, runSync, HISTORY_DAYS } from '../src/sync.js';
import { addDays, isValidDate } from '../src/dates.js';
import { redo } from '../src/cli.js';

let sqlite;
try { sqlite = await import('node:sqlite'); } catch { sqlite = null; }
const skip = !sqlite;

function memoryD1() {
  const raw = new sqlite.DatabaseSync(':memory:');
  const stats = { rowsWritten: 0, rowsRead: 0, queries: 0 };
  return {
    raw, stats,
    async query(sql, params = []) {
      stats.queries += 1;
      const stmt = raw.prepare(sql);
      if (/^\s*(SELECT|WITH)/i.test(sql)) return { rows: stmt.all(...params), meta: {} };
      const r = stmt.run(...params);
      stats.rowsWritten += Number(r.changes);
      return { rows: [], meta: { changes: Number(r.changes), rows_written: Number(r.changes) } };
    },
  };
}

async function freshDb() {
  const db = memoryD1();
  for (const s of await loadMigrations()) await db.query(s);
  return db;
}

// Fake Search Console: final data up to LATEST; each day has `pages` page rows
// and `queries` query rows. Values depend on the date so mix-ups show.
const LATEST = '2026-11-24';
function fakeGsc({ pages = 3, queries = 5, latest = LATEST, failOn = null } = {}) {
  const calls = [];
  return {
    calls,
    async query(property, body) {
      calls.push({ property, ...body });
      if (failOn && body.startDate === failOn && body.dimensions?.[0] !== 'date') {
        const e = new Error('x'); e.safeMessage = 'Search Console svarade med fel (HTTP 500)'; throw e;
      }
      if (body.dimensions[0] === 'date') {
        const rows = [];
        for (let d = body.startDate; d <= body.endDate && d <= latest; d = addDays(d, 1)) rows.push({ keys: [d] });
        return { rows };
      }
      const n = body.dimensions[0] === 'page' ? pages : queries;
      const day = Number(body.startDate.slice(-2));
      const all = Array.from({ length: n }, (_, i) => {
        const url = `https://x.example/${i % 2 ? 'se' : 'us'}/p${i}`;
        const keys = body.dimensions[0] === 'page'
          ? [url, 'swe', 'MOBILE']
          : [`term ${i}`, url, 'swe', 'DESKTOP'];
        return { keys, clicks: day + i, impressions: 10 * (day + i), ctr: 0, position: 2.5 };
      });
      return { rows: all.slice(body.startRow ?? 0, (body.startRow ?? 0) + body.rowLimit) };
    },
  };
}

test('market comes from a locale-like first folder', () => {
  assert.equal(marketOf('https://a.example/se/golf'), 'se');
  assert.equal(marketOf('https://a.example/en-gb/x'), 'en-gb');
  assert.equal(marketOf('https://a.example/golfbanor/x'), null);
  assert.equal(marketOf('not a url'), null);
});

test('dates validate strictly', () => {
  assert.ok(isValidDate('2026-11-24'));
  assert.ok(!isValidDate('2026-02-30'));
  assert.ok(!isValidDate('2026-11-24; DROP TABLE sites'));
});

test('fetchAll pages through results of 25 000 rows', async () => {
  const gsc = fakeGsc({ pages: 25003 });
  const rows = await fetchAll(gsc, 'p', { startDate: '2026-11-01', endDate: '2026-11-01', dimensions: ['page', 'country', 'device'] });
  assert.equal(rows.length, 25003);
  assert.equal(gsc.calls.length, 2);
});

test('latest final date is found', async () => {
  assert.equal(await latestFinalDate(fakeGsc(), 'p', '2026-11-27', addDays), LATEST);
});

test('a stored day matches the source exactly, and storing it again adds no duplicates', { skip }, async () => {
  const db = await freshDb();
  await db.query("INSERT INTO sites (property) VALUES ('sc-domain:x.example')");
  const gsc = fakeGsc();
  const day = await fetchDay(gsc, 'sc-domain:x.example', '2026-11-20');

  await storeDay(db, 1, '2026-11-20', day, 'now');
  const count = () => ({
    page_day: db.raw.prepare('SELECT COUNT(*) n, SUM(clicks) c, SUM(impressions) i, SUM(pos_sum) p FROM page_day').get(),
    query_page_day: db.raw.prepare('SELECT COUNT(*) n, SUM(clicks) c FROM query_page_day').get(),
    pages: db.raw.prepare('SELECT COUNT(*) n FROM pages').get().n,
    queries: db.raw.prepare('SELECT COUNT(*) n FROM queries').get().n,
  });
  const first = count();
  assert.deepEqual({ ...first.page_day }, { n: 3, c: 20 + 21 + 22, i: 630, p: 2.5 * 630 });
  assert.deepEqual({ ...first.query_page_day }, { n: 5, c: 20 + 21 + 22 + 23 + 24 });

  await storeDay(db, 1, '2026-11-20', day, 'now');   // the re-run
  assert.deepEqual(count(), first);

  const row = db.raw.prepare(
    "SELECT p.url, p.market, d.device, d.country FROM page_day d JOIN pages p ON p.id = d.page_id WHERE p.url LIKE '%/p1'",
  ).get();
  assert.deepEqual({ ...row }, { url: 'https://x.example/se/p1', market: 'se', device: 'm', country: 'swe' });
});

test('storing a day stays fast when a site already has many pages (D1 CPU limit)', { skip }, async () => {
  const db = await freshDb();
  await db.query("INSERT INTO sites (property) VALUES ('sc-domain:x.example')");
  const ins = db.raw.prepare('INSERT INTO pages (site_id, url) VALUES (1, ?)');
  const qins = db.raw.prepare('INSERT INTO queries (site_id, query) VALUES (1, ?)');
  db.raw.exec('BEGIN');
  for (let i = 0; i < 20000; i++) { ins.run(`https://x.example/p${i}`); qins.run(`term ${i}`); }
  db.raw.exec('COMMIT');
  const day = {
    pages: Array.from({ length: 1000 }, (_, i) => [`https://x.example/p${i * 7}`, 'swe', 'm', 1, 2, 3]),
    queries: Array.from({ length: 1000 }, (_, i) => [`https://x.example/p${i * 7}`, `term ${i * 13}`, 'swe', 'm', 1, 2, 3]),
  };
  const t = performance.now();
  await storeDay(db, 1, '2026-11-20', day, 'now');
  const ms = performance.now() - t;
  assert.ok(ms < 1000, `storeDay took ${Math.round(ms)} ms`);
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM query_page_day WHERE page_id IS NOT NULL AND query_id IS NOT NULL').get().n, 1000);
});

test('plan: recent days newest first, then history oldest first, done days skipped', { skip }, async () => {
  const db = await freshDb();
  await db.query("INSERT INTO sites (property) VALUES ('sc-domain:a.example'), ('sc-domain:b.example')");
  await db.query("INSERT INTO site_days VALUES (1, '2026-11-24', 0, 0, 'x')");
  const sites = [{ id: 1, property: 'sc-domain:a.example' }, { id: 2, property: 'sc-domain:b.example' }];
  const work = await planWork(db, fakeGsc(), sites, '2026-11-27');

  assert.equal(work.length, 2 * HISTORY_DAYS - 1);
  assert.deepEqual(work.slice(0, 3).map((w) => [w.site.id, w.date]), [[2, '2026-11-24'], [1, '2026-11-23'], [2, '2026-11-23']]);
  const firstHistory = work[13];
  assert.equal(firstHistory.date, addDays(LATEST, -(HISTORY_DAYS - 1)));
  assert.equal(firstHistory.site.id, 1);
});

test('sync stops at the write budget and the next run carries on', { skip }, async () => {
  const db = await freshDb();
  await db.query("INSERT INTO sites (property) VALUES ('sc-domain:a.example')");
  const gsc = fakeGsc();
  const opts = { today: '2026-11-27', budget: 120 };

  const r1 = await runSync(db, gsc, opts);
  assert.equal(r1.stopReason, 'budget');
  assert.ok(r1.days > 0 && r1.left > 0);
  const used = db.raw.prepare("SELECT rows_written FROM d1_usage WHERE day = '2026-11-27'").get().rows_written;
  assert.ok(used <= 120);

  // Same UTC day: the budget is already spent, nothing more is done.
  const r2 = await runSync(db, gsc, opts);
  assert.equal(r2.days, 0);

  // Next day: carries on.
  const r3 = await runSync(db, gsc, { ...opts, today: '2026-11-28' });
  assert.ok(r3.days > 0);
  const dupes = db.raw.prepare('SELECT COUNT(*) n FROM (SELECT site_id, date FROM page_day GROUP BY site_id, date, page_id, country, device HAVING COUNT(*) > 1)').get().n;
  assert.equal(dupes, 0);
});

test('a failing day is logged and skipped, the rest continues', { skip }, async () => {
  const db = await freshDb();
  await db.query("INSERT INTO sites (property) VALUES ('sc-domain:a.example')");
  const logged = [];
  const r = await runSync(db, fakeGsc({ failOn: '2026-11-24' }), {
    today: '2026-11-27', budget: 300, writeLog: async (e) => logged.push(e),
  });
  assert.equal(r.errors, 1);
  assert.ok(r.days > 0);
  assert.ok(logged.some((e) => e.status === 'error' && e.date === '2026-11-24'));
  const done = db.raw.prepare("SELECT COUNT(*) n FROM site_days WHERE date = '2026-11-24'").get().n;
  assert.equal(done, 0);   // retried next run
});

test('redo refuses a malformed date', { skip }, async () => {
  const db = await freshDb();
  await assert.rejects(redo(db, fakeGsc(), "2026-11-24' OR 1=1", async () => {}), /REDO_DATE/);
});
