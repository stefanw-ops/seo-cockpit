import test from 'node:test';
import assert from 'node:assert/strict';

import { loadMigrations } from '../src/migrate.js';
import { parseBingDate, matchSites, groupByWeek, weeksToStore, collectBing, bingTokenProvider } from '../src/bing.js';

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

const ms = (d) => `/Date(${Date.parse(`${d}T00:00:00Z`)})/`;

test('Bing dates, with and without a time zone', () => {
  assert.equal(parseBingDate(ms('2026-12-05')), '2026-12-05');
  assert.equal(parseBingDate(`/Date(${Date.parse('2026-12-05T00:00:00Z')}-0700)/`), '2026-12-05');
  assert.equal(parseBingDate('nonsense'), null);
});

test('cockpit sites are matched to verified Bing sites by host, ignoring www', () => {
  const db = [{ id: 1, property: 'sc-domain:a.example' }, { id: 2, property: 'sc-domain:b.example' }, { id: 3, property: 'sc-domain:c.example' }];
  const bing = [
    { Url: 'https://www.a.example/', IsVerified: true },
    { Url: 'http://b.example/', IsVerified: false },
    { Url: 'https://other.example/', IsVerified: true },
    { Url: 'https://c.example/', IsVerified: true },
  ];
  assert.deepEqual(matchSites(db, bing).map((m) => [m.site.id, m.bingUrl]), [[1, 'https://www.a.example/'], [3, 'https://c.example/']]);
});

test('rows are grouped per week and the newest week waits', () => {
  const rows = [
    { Date: ms('2026-11-28'), Query: 'golf', Clicks: 2, Impressions: 10, AvgImpressionPosition: 5 },
    { Date: ms('2026-11-28'), Query: 'golf', Clicks: 1, Impressions: 10, AvgImpressionPosition: 7 },
    { Date: ms('2026-12-05'), Query: 'golf', Clicks: 3, Impressions: 20, AvgImpressionPosition: -1 },
  ];
  const weeks = groupByWeek(rows);
  assert.deepEqual(weeks.get('2026-11-28').get('golf'), { clicks: 3, impressions: 20, pos_sum: 120 });
  assert.equal(weeks.get('2026-12-05').get('golf').pos_sum, 0);    // no position given
  assert.deepEqual(weeksToStore(weeks.keys(), new Set()), ['2026-11-28']);
  assert.deepEqual(weeksToStore(['2026-11-21', '2026-11-28', '2026-12-05'], new Set(['2026-11-21'])), ['2026-11-28']);
});

function fakeBing(weeks = ['2026-11-21', '2026-11-28', '2026-12-05']) {
  const rows = (kind) => weeks.flatMap((w, i) => [
    { Date: ms(w), Query: kind === 'q' ? 'driving range' : 'https://a.example/driving-ranges/', Clicks: i + 1, Impressions: 10 * (i + 1), AvgImpressionPosition: 6 },
    { Date: ms(w), Query: kind === 'q' ? 'mini golf' : 'https://a.example/mini-golf/', Clicks: 0, Impressions: 5, AvgImpressionPosition: 12 },
  ]);
  return {
    userSites: async () => [{ Url: 'https://a.example/', IsVerified: true }],
    queryStats: async () => rows('q'),
    pageStats: async () => rows('p'),
    crawlIssues: async () => [{ Url: 'https://a.example/old/', HttpCode: 404, Issues: 4, InLinks: 2 }],
  };
}

async function freshDb() {
  const db = memoryD1();
  for (const s of await loadMigrations()) await db.query(s);
  db.raw.exec("INSERT INTO sites (id, property) VALUES (1, 'sc-domain:a.example'), (2, 'sc-domain:not-in-bing.example')");
  return db;
}

test('collecting stores each finished week once; a re-run adds nothing', { skip }, async () => {
  const db = await freshDb();
  const first = await collectBing(db, fakeBing());
  assert.equal(first.matched, 1);
  assert.equal(first.weeksStored, 2);
  const count = (t) => db.raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  assert.equal(count('bing_query_week'), 4);
  assert.equal(count('bing_page_week'), 4);
  assert.equal(count('bing_crawl_issues'), 1);
  const w = db.raw.prepare("SELECT clicks, impressions, pos_sum FROM bing_query_week q JOIN queries x ON x.id = q.query_id WHERE week = '2026-11-28' AND x.query = 'driving range'").get();
  assert.deepEqual({ ...w }, { clicks: 2, impressions: 20, pos_sum: 120 });

  const again = await collectBing(db, fakeBing());
  assert.equal(again.weeksStored, 0);
  assert.equal(count('bing_query_week'), 4);
  assert.equal(count('bing_crawl_issues'), 1);

  // A new week arrives: the one that was newest is now stored.
  const later = await collectBing(db, fakeBing(['2026-11-21', '2026-11-28', '2026-12-05', '2026-12-12']));
  assert.equal(later.weeksStored, 1);
  assert.equal(count('bing_query_week'), 6);
});

test('a week can be redone without duplicates', { skip }, async () => {
  const db = await freshDb();
  await collectBing(db, fakeBing());
  const redo = await collectBing(db, fakeBing(), { redoWeek: '2026-11-28' });
  assert.equal(redo.weeksStored, 1);
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM bing_query_week').get().n, 4);
});

test('one failing site does not stop the run', { skip }, async () => {
  const db = await freshDb();
  db.raw.exec("INSERT INTO sites (id, property) VALUES (3, 'sc-domain:b.example')");
  const bing = fakeBing();
  bing.userSites = async () => [{ Url: 'https://a.example/' }, { Url: 'https://b.example/' }];
  const orig = bing.queryStats;
  bing.queryStats = async (url) => { if (url.includes('b.example')) throw new Error('boom'); return orig(url); };
  const logs = [];
  const r = await collectBing(db, bing, { writeLog: async (e) => logs.push(e) });
  assert.equal(r.matched, 2);
  assert.equal(r.weeksStored, 2);
  assert.deepEqual(logs.map((l) => l.status).sort(), ['error', 'ok']);
});

test('the budget stops Bing before D1 is overrun', { skip }, async () => {
  const db = await freshDb();
  const r = await collectBing(db, fakeBing(), { budget: 5 });
  assert.equal(r.stopped, true);
  assert.equal(r.weeksStored, 0);
});

test('token refresh falls back to the second token address', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.endsWith('/oauth/token')) return { ok: false, status: 404, text: async () => 'no' };
    return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'tok', expires_in: 3599 }) };
  };
  const auth = bingTokenProvider({ clientId: 'i', clientSecret: 's', refreshToken: 'r' }, fetchImpl);
  assert.equal(await auth(), 'tok');
  assert.equal(await auth(), 'tok');          // cached
  assert.equal(calls.length, 2);
});
