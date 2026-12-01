import test from 'node:test';
import assert from 'node:assert/strict';

import { measureActions, afterPeriod } from '../src/measure.js';
import { judge, afterPeriod as dashAfter } from '../dashboard/lib/effect.js';
import { loadMigrations } from '../src/migrate.js';

let sqlite;
try { sqlite = await import('node:sqlite'); } catch { sqlite = null; }
const skip = !sqlite;

const DAY = 86_400_000;
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

// One database used through both interfaces: the collector's db.query and the
// Worker's D1 binding.
async function setup() {
  const raw = new sqlite.DatabaseSync(':memory:');
  for (const s of await loadMigrations()) raw.exec(s);
  const query = async (sql, params = []) => {
    const stmt = raw.prepare(sql);
    if (/^\s*(SELECT|WITH)/i.test(sql)) return { rows: stmt.all(...params), meta: {} };
    const r = stmt.run(...params);
    return { rows: [], meta: { changes: Number(r.changes) } };
  };
  const binding = {
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...a) { args = a; return stmt; },
        async all() { return { results: raw.prepare(sql).all(...args) }; },
        async first() { return raw.prepare(sql).get(...args) ?? null; },
        async run() { const r = raw.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
      };
      return stmt;
    },
  };
  raw.exec("INSERT INTO sites (id, property) VALUES (1, 'sc-domain:golf.example')");
  raw.exec("INSERT INTO pages (id, site_id, url) VALUES (1, 1, 'https://golf.example/a'), (2, 1, 'https://golf.example/b')");
  raw.exec("INSERT INTO queries (id, site_id, query) VALUES (1, 1, 'golf stockholm')");
  raw.exec(`INSERT INTO findings (id, site_id, week, type, page_id, query_id, value_clicks, evidence, status)
    VALUES (5, 1, '2026-W44', 'near_top3', 1, 1, 9.5, '{}', 'done')`);
  return { raw, db: { query }, binding };
}

// Daily data from `from` for `days` days. Page 1 carries the query; page 2 is
// the rest of the site.
function fill(raw, from, days, { q, other }) {
  const page = raw.prepare("INSERT INTO page_day VALUES (1, ?, ?, '', '', ?, ?, ?)");
  const qp = raw.prepare("INSERT INTO query_page_day VALUES (1, ?, 1, 1, '', '', ?, ?, ?)");
  const daily = raw.prepare('INSERT INTO site_daily VALUES (1, ?, ?, ?, ?, 2)');
  for (let i = 0; i < days; i++) {
    const d = addDays(from, i);
    page.run(d, 1, q.clicks, q.impressions, q.impressions * q.position);
    page.run(d, 2, other.clicks, 50, 50 * 4);
    qp.run(d, q.clicks, q.impressions, q.impressions * q.position);
    daily.run(d, q.clicks + other.clicks, q.impressions + 50, q.impressions * q.position + 200);
  }
}

test('after period: the 28 days starting the day after marking done', () => {
  assert.deepEqual(afterPeriod('2026-11-01T22:30:00.000Z'), { from: '2026-11-02', to: '2026-11-29' });
  assert.deepEqual(dashAfter('2026-11-01T22:30:00.000Z'), afterPeriod('2026-11-01T22:30:00.000Z'), 'collector and dashboard agree');
});

test('measure: waits for final data, then stores the after period once', { skip }, async () => {
  const { raw, db } = await setup();
  // Baseline 28 days to 29 Oct, marked done 1 Nov: after period 2–29 Nov.
  fill(raw, '2026-10-02', 28, { q: { clicks: 1, impressions: 10, position: 8 }, other: { clicks: 2 } });
  fill(raw, '2026-10-30', 3, { q: { clicks: 1, impressions: 10, position: 8 }, other: { clicks: 2 } });
  fill(raw, '2026-11-02', 27, { q: { clicks: 3, impressions: 12, position: 4 }, other: { clicks: 2 } });
  const baseline = {
    period: { from: '2026-10-02', to: '2026-10-29' },
    page: { clicks: 28, impressions: 280, position: 8 },
    query: { clicks: 28, impressions: 280, position: 8 },
  };
  raw.prepare(`INSERT INTO actions (id, finding_id, site_id, page_id, description, done_at, baseline)
    VALUES (1, 5, 1, 1, 'near_top3', '2026-11-01T09:00:00.000Z', ?)`).run(JSON.stringify(baseline));

  // Data only to 28 Nov: not yet.
  assert.deepEqual(await measureActions(db), { waiting: 1, measured: 0 });
  assert.equal(raw.prepare('SELECT measured_at FROM actions').get().measured_at, null);

  fill(raw, '2026-11-29', 1, { q: { clicks: 3, impressions: 12, position: 4 }, other: { clicks: 2 } });
  assert.deepEqual(await measureActions(db, new Date('2026-12-02T04:30:00Z')), { waiting: 0, measured: 1 });
  const a = raw.prepare('SELECT measured_at, effect FROM actions').get();
  assert.equal(a.measured_at, '2026-12-02T04:30:00.000Z');
  const e = JSON.parse(a.effect);
  assert.deepEqual(e.period, { from: '2026-11-02', to: '2026-11-29' });
  assert.deepEqual(e.query, { clicks: 84, impressions: 336, position: 4 });
  assert.equal(e.page.clicks, 84);
  assert.equal(e.site.before.clicks, 28 * 3);
  assert.equal(e.site.after.clicks, 28 * 5);

  // Measured once: a second run changes nothing.
  assert.deepEqual(await measureActions(db), { waiting: 0, measured: 0 });
});

test('judge: the rest of the site is taken out of the effect', () => {
  const baseline = { query: { clicks: 20, impressions: 400, position: 7 }, page: { clicks: 30, impressions: 500, position: 6 } };
  // Rest of the site: 100 → 150 clicks (+50 %). Query 20 → 40: 30 expected, net +10.
  const effect = {
    query: { clicks: 40, impressions: 420, position: 4 },
    page: { clicks: 50, impressions: 520, position: 4 },
    site: { before: { clicks: 130 }, after: { clicks: 200 } },
  };
  const r = judge(baseline, effect);
  assert.equal(r.level, 'query');
  assert.ok(Math.abs(r.siteChange - 0.5) < 1e-9);
  assert.equal(r.expected, 30);
  assert.ok(Math.abs(r.netPerMonth - 10 * 30 / 28) < 1e-9);
  assert.equal(r.verdict, 'up');
  assert.equal(r.positionChange, -3);
});

test('judge: small changes are not called an effect; tiny sites are not adjusted', () => {
  const baseline = { query: { clicks: 2, impressions: 100, position: 6 }, page: null };
  const flat = judge(baseline, { query: { clicks: 4, impressions: 100, position: 6 }, page: null, site: { before: { clicks: 10 }, after: { clicks: 30 } } });
  assert.equal(flat.siteChange, null, 'rest of site under 20 clicks');
  assert.equal(flat.verdict, 'flat', 'net +2 is noise');
  const down = judge({ query: { clicks: 30, impressions: 300, position: 3 } }, { query: { clicks: 10, impressions: 300, position: 5 }, site: null });
  assert.equal(down.verdict, 'down');
  assert.equal(judge(null, { query: { clicks: 1 } }).verdict, 'unknown');
});

test('follow-up API: measured and waiting actions with a summary; measured cannot be undone', { skip }, async () => {
  const { followup, undoDone } = await import('../dashboard/lib/queries.js');
  const { raw, binding } = await setup();
  raw.exec(`INSERT INTO findings (id, site_id, week, type, page_id, query_id, value_clicks, evidence, status)
    VALUES (6, 1, '2026-W48', 'low_ctr', 2, 1, 4, '{}', 'done')`);
  const base = JSON.stringify({ period: { from: '2026-10-02', to: '2026-10-29' }, query: { clicks: 20, impressions: 400, position: 7 }, page: { clicks: 30, impressions: 500, position: 6 } });
  const eff = JSON.stringify({ period: { from: '2026-11-02', to: '2026-11-29' }, query: { clicks: 40, impressions: 420, position: 4 }, page: { clicks: 50, impressions: 520, position: 4 }, site: { before: { clicks: 130 }, after: { clicks: 200 } } });
  raw.prepare(`INSERT INTO actions (id, finding_id, site_id, page_id, description, done_at, baseline, measured_at, effect)
    VALUES (1, 5, 1, 1, 'near_top3', '2026-11-01T09:00:00Z', ?, '2026-12-02T04:30:00Z', ?)`).run(base, eff);
  raw.prepare(`INSERT INTO actions (id, finding_id, site_id, page_id, description, done_at, baseline)
    VALUES (2, 6, 1, 2, 'low_ctr', '2026-11-29T08:00:00Z', ?)`).run(base);

  const f = await followup(binding);
  assert.equal(f.items.length, 2);
  const [waiting, measured] = f.items;   // newest first
  assert.equal(waiting.result, null);
  assert.deepEqual(waiting.after, { from: '2026-11-30', to: '2026-12-27' });
  assert.equal(waiting.measureFrom, '2026-12-30');
  assert.equal(measured.query, 'golf stockholm');
  assert.equal(measured.site, 'golf.example');
  assert.equal(measured.result.verdict, 'up');
  assert.deepEqual(f.summary, { done: 2, measured: 1, waiting: 1, up: 1, flat: 0, down: 0, netPerMonth: 11, estimatedPerMonth: 10 });

  const r = await undoDone(binding, 5);
  assert.equal(r.ok, false);
  assert.equal(raw.prepare('SELECT status FROM findings WHERE id = 5').get().status, 'done', 'finding untouched');
  assert.equal((await undoDone(binding, 6)).ok, true, 'a waiting action can still be undone');
});

test('undo of an action from an earlier week puts it back in this week\'s list', { skip }, async () => {
  const { undoDone, findings } = await import('../dashboard/lib/queries.js');
  const { raw, binding } = await setup();
  raw.exec(`INSERT INTO meta (key, value) VALUES ('analysis', '{"week":"2026-W49","from":"2026-11-01","to":"2026-11-28"}')`);
  raw.exec(`INSERT INTO findings (id, site_id, week, type, page_id, query_id, value_clicks, evidence, status)
    VALUES (7, 1, '2026-W48', 'low_ctr', 2, 1, 4, '{}', 'done')`);
  raw.exec(`INSERT INTO actions (finding_id, site_id, page_id, description, done_at) VALUES (7, 1, 2, 'low_ctr', '2026-11-27T08:00:00Z')`);

  assert.equal((await undoDone(binding, 7)).ok, true);
  const list = await findings(binding);
  assert.deepEqual(list.items.map((i) => i.id), [7], 'shown in this week\'s list');

  // If this week already suggests the same thing, the old one is not duplicated.
  raw.exec(`INSERT INTO findings (id, site_id, week, type, page_id, query_id, value_clicks, evidence, status)
    VALUES (8, 1, '2026-W48', 'near_top3', 1, 1, 9, '{}', 'done'), (9, 1, '2026-W49', 'near_top3', 1, 1, 11, '{}', 'open')`);
  assert.equal((await undoDone(binding, 8)).ok, true);
  assert.deepEqual((await findings(binding)).items.map((i) => i.id), [9, 7]);
});
