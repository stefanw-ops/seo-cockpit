import test from 'node:test';
import assert from 'node:assert/strict';

import { buildCurves, expectedCtr, findOpportunities, isoWeek, runAnalysis, maybeAnalyze, commonParent, chooseHub, broaderParent, segmentCovered, siteTopics, placeIndex, placelessPage, placeGroup, PRIOR, SETTINGS } from '../src/analyze.js';
import { loadMigrations } from '../src/migrate.js';

let sqlite;
try { sqlite = await import('node:sqlite'); } catch { sqlite = null; }
const skip = !sqlite;

function memoryD1() {
  const raw = new sqlite.DatabaseSync(':memory:');
  return {
    raw,
    async query(sql, params = []) {
      const stmt = raw.prepare(sql);
      if (/^\s*(SELECT|WITH)/i.test(sql)) return { rows: stmt.all(...params), meta: {} };
      const r = stmt.run(...params);
      return { rows: [], meta: { changes: Number(r.changes) } };
    },
  };
}

test('curve: without own data it is the prior; it never rises with position', () => {
  const c = buildCurves([]);
  assert.ok(Math.abs(c.global[1] - PRIOR[1]) < 1e-12);
  assert.ok(Math.abs(c.global[3] - PRIOR[3]) < 1e-12);
  for (let b = 2; b < c.global.length; b++) assert.ok(c.global[b] <= c.global[b - 1]);
});

test('curve: plenty of own data outweighs the prior', () => {
  const rows = Array.from({ length: 50 }, () => ({ market: 'se', position: 3, clicks: 2, impressions: 100 }));
  const c = buildCurves(rows);   // own CTR at position 3 = 2 % over 5 000 impressions
  assert.ok(c.global[3] < 0.025 && c.global[3] > 0.02, `got ${c.global[3]}`);
  assert.ok(expectedCtr(c, 3, 'se') < 0.03);
  assert.ok(Math.abs(expectedCtr(c, 3, 'us') - c.global[3]) < 1e-12, 'unknown market falls back to the global curve');
  // Interpolation between positions.
  const mid = expectedCtr(c, 4.5, null);
  assert.ok(mid <= c.global[4] && mid >= c.global[5]);
});

const curves = buildCurves([]);   // = prior, easy to reason about
const q = (over) => ({ site_id: 1, query_id: 1, page_id: 1, market: null, clicks: 0, impressions: 200, position: 7, pages: 1, mainShare: 1, brand: false, ...over });

test('near top 3: valued as clicks at position 3 minus clicks today, per month', () => {
  const [f] = findOpportunities([q({ clicks: 4 })], curves);
  assert.equal(f.type, 'near_top3');
  assert.equal(f.value_clicks, Math.round((200 * PRIOR[3] - 4) * (30 / 28) * 10) / 10);
  assert.equal(f.evidence.position, 7);
  assert.equal(f.evidence.expected_ctr_at_target, PRIOR[3]);
});

test('low CTR: only in the top 3 and only when clearly below the curve', () => {
  const low = findOpportunities([q({ position: 2, clicks: 3, impressions: 200 })], curves);
  assert.equal(low[0].type, 'low_ctr');           // 1,5 % against an expected ~16 %
  const fine = findOpportunities([q({ position: 2, clicks: 30, impressions: 200 })], curves);
  assert.equal(fine.length, 0);                   // 15 % is normal for position 2
});

test('noise, brand and position limits filter findings out', () => {
  assert.equal(findOpportunities([q({ impressions: SETTINGS.minImpressions - 1 })], curves).length, 0);
  assert.equal(findOpportunities([q({ brand: true })], curves).length, 0);
  assert.equal(findOpportunities([q({ position: 16 })], curves).length, 0);
  assert.equal(findOpportunities([q({ position: 3.5, clicks: 20 })], curves).length, 0);  // fine CTR at 3,5
  // The two types never overlap: a query at 4-15 is only ever near_top3.
  const both = findOpportunities([q({ position: 5, clicks: 0 })], curves);
  assert.deepEqual(both.map((f) => f.type), ['near_top3']);
});

test('ISO weeks', () => {
  assert.equal(isoWeek('2026-11-28'), '2026-W48');
  assert.equal(isoWeek('2026-11-30'), '2026-W49');
  assert.equal(isoWeek('2027-01-01'), '2026-W53');
  assert.equal(isoWeek('2026-01-01'), '2026-W01');
});

async function seeded() {
  const db = memoryD1();
  for (const s of await loadMigrations()) db.raw.exec(s);
  db.raw.exec("INSERT INTO sites (id, property) VALUES (1, 'sc-domain:golfbanor.example')");
  db.raw.exec("INSERT INTO pages (id, site_id, url, market) VALUES (1, 1, 'https://golfbanor.example/se/a', 'se'), (2, 1, 'https://golfbanor.example/se/b', 'se')");
  db.raw.exec("INSERT INTO queries (id, site_id, query) VALUES (1, 1, 'golf stockholm'), (2, 1, 'golfbanor kontakt'), (3, 1, 'putt')");
  const ins = db.raw.prepare("INSERT INTO query_page_day VALUES (1, ?, ?, ?, '', '', ?, ?, ?)");
  for (let i = 0; i < 28; i++) {
    const date = new Date(Date.parse('2026-11-25T00:00:00Z') - i * 86_400_000).toISOString().slice(0, 10);
    // (date, page_id, query_id, clicks, impressions, pos_sum)
    ins.run(date, 1, 1, 0, 8, 8 * 7);     // 'golf stockholm' at 7: near top 3
    ins.run(date, 2, 1, 0, 1, 1 * 7);     //   ... a second page for the same query
    ins.run(date, 1, 2, 0, 9, 9 * 6);     // brand query: never a finding
    ins.run(date, 2, 3, 0, 1, 1 * 9);     // too few impressions
    db.raw.prepare('INSERT OR IGNORE INTO site_daily VALUES (1, ?, 0, 1, 1, 1)').run(date);
  }
  return db;
}

test('analysis on the database: stores findings with evidence and replaces open ones', { skip }, async () => {
  const db = await seeded();
  const r = await runAnalysis(db, { week: '2026-W48' });
  assert.equal(r.findings.length, 1);
  const rows = db.raw.prepare('SELECT * FROM findings').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].type, 'near_top3');
  assert.equal(rows[0].page_id, 1);                 // the page with most impressions
  const ev = JSON.parse(rows[0].evidence);
  assert.equal(ev.impressions, 28 * 9); assert.equal(ev.pages, 2);
  assert.deepEqual(ev.period, { from: '2026-10-29', to: '2026-11-25' });

  // Re-running the same week replaces open findings but keeps handled ones.
  db.raw.exec("UPDATE findings SET status = 'done'");
  await runAnalysis(db, { week: '2026-W48' });
  assert.deepEqual(db.raw.prepare('SELECT status FROM findings ORDER BY id').all().map((x) => x.status), ['done', 'open']);
  await runAnalysis(db, { week: '2026-W48' });
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM findings WHERE status = 'open'").get().n, 1);
});

test('the nightly run analyses once per week', { skip }, async () => {
  const db = await seeded();
  assert.ok(await maybeAnalyze(db, '2026-11-28'));
  assert.equal(await maybeAnalyze(db, '2026-11-29'), null);   // same week (Sunday)
  assert.ok(await maybeAnalyze(db, '2026-11-30'));             // Monday: new week
});

test('broad queries become a finding for the common parent page, not for a city page', () => {
  // "golf range": 19 city pages, the main one has 20 % of the impressions.
  const hub = { url: 'https://r.example/driving-ranges/', pageId: 9, shown: false };
  const [f] = findOpportunities([q({ pages: 19, mainShare: 0.2, page_id: 3, hub, examples: ['https://r.example/driving-ranges/los-angeles-ca/'] })], curves);
  assert.equal(f.type, 'broad');
  assert.equal(f.page_id, 9);
  assert.equal(f.evidence.hub_url, 'https://r.example/driving-ranges/');
  assert.equal(f.evidence.hub_exists, true);
  // No parent found: nothing to recommend.
  assert.equal(findOpportunities([q({ pages: 19, mainShare: 0.2, hub: null })], curves).length, 0);
  // Few pages, or one clear main page: still a finding.
  assert.equal(findOpportunities([q({ pages: 3, mainShare: 0.3 })], curves).length, 1);
  assert.equal(findOpportunities([q({ pages: 6, mainShare: 0.8 })], curves).length, 1);
});

test('common parent of page addresses', () => {
  assert.equal(commonParent(['https://r.example/driving-ranges/los-angeles-ca/', 'https://r.example/driving-ranges/phoenix-az/', 'https://r.example/driving-ranges/los-angeles-ca/with-lights/']),
    'https://r.example/driving-ranges/');
  assert.equal(commonParent(['https://r.example/driving-ranges/', 'https://r.example/driving-ranges/phoenix-az/']), 'https://r.example/driving-ranges/');
  assert.equal(commonParent(['https://r.example/a/x', 'https://r.example/b/y']), 'https://r.example/');
  assert.equal(commonParent(['https://a.example/x/', 'https://b.example/x/']), null);
});

test('on the database: a broad query is aimed at the existing parent page', { skip }, async () => {
  const db = memoryD1();
  for (const s of await loadMigrations()) db.raw.exec(s);
  db.raw.exec("INSERT INTO sites (id, property) VALUES (1, 'sc-domain:r.example')");
  const cities = ['los-angeles-ca', 'phoenix-az', 'austin-tx', 'denver-co'];
  db.raw.exec("INSERT INTO pages (id, site_id, url) VALUES (100, 1, 'https://r.example/driving-ranges/')");
  cities.forEach((c, i) => db.raw.prepare('INSERT INTO pages (id, site_id, url) VALUES (?, 1, ?)').run(i + 1, `https://r.example/driving-ranges/${c}/`));
  db.raw.exec("INSERT INTO queries (id, site_id, query) VALUES (1, 1, 'golf range')");
  const ins = db.raw.prepare("INSERT INTO query_page_day VALUES (1, ?, ?, 1, '', '', 0, ?, ?)");
  for (let d = 0; d < 28; d++) {
    const date = new Date(Date.parse('2026-11-25T00:00:00Z') - d * 86_400_000).toISOString().slice(0, 10);
    cities.forEach((c, i) => ins.run(date, i + 1, 2, 2 * 12));       // equal share, position 12
    db.raw.prepare('INSERT INTO site_daily VALUES (1, ?, 0, 1, 1, 1)').run(date);
  }
  const { findings } = await runAnalysis(db, { week: '2026-W48' });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].type, 'broad');
  assert.equal(findings[0].page_id, 100);
  assert.equal(findings[0].evidence.hub_url, 'https://r.example/driving-ranges/');
  assert.equal(findings[0].evidence.pages, 4);
});

test('rule B: a query that skips what makes the page specific goes to the parent', () => {
  const la = 'https://r.example/driving-ranges/los-angeles-ca/';
  assert.equal(broaderParent(la, 'driving range'), 'https://r.example/driving-ranges/');
  assert.equal(broaderParent(la, 'driving range los angeles'), null);
  assert.equal(broaderParent('https://r.example/san-francisco/good-hot/', 'good hot'), null);
  assert.equal(broaderParent('https://r.example/san-francisco/good-hot/', 'sauna san francisco', (w) => w === 'sauna'), 'https://r.example/san-francisco/');
  assert.equal(broaderParent('https://r.example/blogg/basta-bastun/', 'kaffe'), null);   // nothing matches: leave it
  assert.ok(!segmentCovered('los-angeles-ca', 'driving range'));
  assert.ok(segmentCovered('driving-ranges', 'driving range'));
  assert.ok(segmentCovered('golfbanor', 'golfbana'));
});

test('on the database: "driving range" on one of many city pages is aimed at /driving-ranges/', { skip }, async () => {
  const db = memoryD1();
  for (const s of await loadMigrations()) db.raw.exec(s);
  db.raw.exec("INSERT INTO sites (id, property) VALUES (1, 'sc-domain:r.example')");
  const cities = ['los-angeles-ca', 'phoenix-az', 'austin-tx', 'denver-co'];
  cities.forEach((c, i) => db.raw.prepare('INSERT INTO pages (id, site_id, url) VALUES (?, 1, ?)').run(i + 1, `https://r.example/driving-ranges/${c}/`));
  db.raw.exec("INSERT INTO queries (id, site_id, query) VALUES (1, 1, 'driving range'), (2, 1, 'driving range los angeles')");
  const ins = db.raw.prepare("INSERT INTO query_page_day VALUES (1, ?, 1, ?, '', '', 0, 10, ?)");
  for (let d = 0; d < 28; d++) {
    const date = new Date(Date.parse('2026-11-25T00:00:00Z') - d * 86_400_000).toISOString().slice(0, 10);
    ins.run(date, 1, 10 * 9.8);   // only the LA page, position 9,8
    ins.run(date, 2, 10 * 8);
    db.raw.prepare('INSERT INTO site_daily VALUES (1, ?, 0, 1, 1, 1)').run(date);
  }
  const { findings } = await runAnalysis(db, { week: '2026-W48' });
  const byQuery = Object.fromEntries(findings.map((f) => [f.query_id, f]));
  assert.equal(byQuery[1].type, 'broad');
  assert.equal(byQuery[1].evidence.reason, 'narrow_page');
  assert.equal(byQuery[1].evidence.hub_url, 'https://r.example/driving-ranges/');
  assert.equal(byQuery[1].evidence.hub_exists, false);
  assert.equal(byQuery[2].type, 'near_top3');            // mentions the city: stays on the city page
  assert.equal(byQuery[2].page_id, 1);
});

test('overview page for a spread query: the matching folder, never the home page', () => {
  const rows = [
    ...['los-angeles-ca', 'seattle-wa', 'sacramento-ca', 'phoenix-az'].map((c) => ({ url: `https://r.example/driving-ranges/${c}/`, impressions: 50 })),
    { url: 'https://r.example/mini-golf/los-angeles-ca/', impressions: 40 },
    { url: 'https://r.example/places/aroma-golf-range-los-angeles-ca/', impressions: 30 },
  ];
  assert.deepEqual(chooseHub(rows, 'driving range'), { url: 'https://r.example/driving-ranges/' });
  // No folder named like the query: the folder with most of the impressions.
  assert.deepEqual(chooseHub(rows, 'golf practice'), { url: 'https://r.example/driving-ranges/' });   // 200 of 270 = 74 %
  const mixed = [...rows, { url: 'https://r.example/mini-golf/phoenix-az/', impressions: 60 }];
  assert.equal(chooseHub(mixed, 'golf practice'), null);                                  // 200 of 330 = 61 %
  // Spread evenly over unrelated folders: no overview page to point at.
  assert.equal(chooseHub([{ url: 'https://r.example/a/x/', impressions: 10 }, { url: 'https://r.example/b/y/', impressions: 10 }], 'q'), null);
});

test('spread over many places of one brand: a collection page for the brand', () => {
  const rows = ['dallas-tx', 'atlanta-midtown-ga', 'glendale-az', 'denver-co'].map((c) => ({ url: `https://r.example/places/topgolf-${c}/`, impressions: 40 }));
  rows.push({ url: 'https://r.example/places/aroma-golf-range-los-angeles-ca/', impressions: 10 });
  assert.deepEqual(chooseHub(rows, 'what time does topgolf close'), { url: 'https://r.example/places/topgolf/', entity: 'topgolf' });
  // The brand word is not in the query: the folder itself.
  assert.deepEqual(chooseHub(rows, 'golf near me open late'), { url: 'https://r.example/places/' });
});

test('a query marked done is not suggested again for eight weeks', { skip }, async () => {
  const db = await seeded();
  const first = await runAnalysis(db, { week: '2026-W48' });
  assert.equal(first.findings.length, 1);
  const id = db.raw.prepare('SELECT id FROM findings').get().id;
  db.raw.exec(`UPDATE findings SET status = 'done' WHERE id = ${id}`);
  db.raw.prepare('INSERT INTO actions (finding_id, site_id, description, done_at) VALUES (?, 1, ?, ?)').run(id, 'near_top3', new Date().toISOString());
  const again = await runAnalysis(db, { week: '2026-W49' });
  assert.equal(again.findings.length, 0);
  // After the quiet period it may come back.
  db.raw.prepare('UPDATE actions SET done_at = ?').run(new Date(Date.now() - 60 * 86_400_000).toISOString());
  assert.equal((await runAnalysis(db, { week: '2026-W50' })).findings.length, 1);
});

test('a removed suggestion is not suggested again, and comes back if the removal is undone', { skip }, async () => {
  const db = await seeded();
  assert.equal((await runAnalysis(db, { week: '2026-W48' })).findings.length, 1);
  db.raw.exec("UPDATE findings SET status = 'dismissed'");
  assert.equal((await runAnalysis(db, { week: '2026-W49' })).findings.length, 0);
  assert.equal((await runAnalysis(db, { week: '2026-W60' })).findings.length, 0, 'no quiet period: removed for good');
  db.raw.exec("UPDATE findings SET status = 'open'");
  assert.equal((await runAnalysis(db, { week: '2026-W61' })).findings.length, 1);
});

test('å, ä and ö in the query match addresses written without them', () => {
  const page = 'https://k.example/stad/exempelby/atervinning/';
  assert.ok(segmentCovered('atervinning', 'återvinning exempelby 2026'));
  assert.equal(broaderParent(page, 'återvinning exempelby 2026'), null);     // the page is the right one
  assert.equal(broaderParent(page, 'återvinning'), null);                      // nothing broader to aim at
  assert.equal(broaderParent(page, 'exempelby stad'), 'https://k.example/stad/exempelby/');
  assert.ok(segmentCovered('goteborg', 'bowling göteborg'));
});

test('a query that names what the pages are about is not aimed at the folder holding them', () => {
  const rows = [
    { url: 'https://k.example/stad/halmstad/gratis-parkering/', impressions: 11 },
    { url: 'https://k.example/stad/umea/vad-kostar-parkering/', impressions: 10 },
    { url: 'https://k.example/stad/helsingborg/vad-kostar-parkering/', impressions: 9 },
    { url: 'https://k.example/stad/malmo/parkering/', impressions: 8 },
    { url: 'https://k.example/stad/lund/atervinning/', impressions: 3 },
  ];
  assert.equal(chooseHub(rows, 'parkering'), null);
  // A folder named like the query still wins.
  const named = rows.map((r) => ({ ...r, url: r.url.replace('/stad/', '/parkering/') }));
  assert.deepEqual(chooseHub(named, 'parkering'), { url: 'https://k.example/parkering/' });
});

test('a query with a topic the parent page does not name stays on the page shown today', () => {
  const waste = 'https://k.example/stad/exempelby/vad-kostar-kaffe/';
  const build = 'https://k.example/stad/exempelby/fordon/';
  assert.equal(broaderParent(waste, 'exempelby stad kaffe 2026'), null);
  assert.equal(broaderParent(build, 'bil exempelby'), null);               // a synonym of the page's topic
  // Only the place, with or without a year: the overview page is right.
  assert.equal(broaderParent(waste, 'exempelby stad 2026'), 'https://k.example/stad/exempelby/');
  assert.equal(broaderParent(build, 'exempelby'), 'https://k.example/stad/exempelby/');
});

test('site topics: words in the domain name or in many of the site\'s queries', () => {
  const texts = ['sauna dallas', 'sauna austin', 'saunas in denver', 'best sauna', 'sauna near me', 'parking austin', 'parking'];
  const topic = siteTopics('sc-domain:minigolf.example', texts);
  assert.ok(topic('sauna'));
  assert.ok(topic('golf'));
  assert.ok(!topic('parking'));
});

test('on the database: a topic query on one of many sibling pages is a page action, not a broad one', { skip }, async () => {
  const db = memoryD1();
  for (const s of await loadMigrations()) db.raw.exec(s);
  db.raw.exec("INSERT INTO sites (id, property) VALUES (1, 'sc-domain:k.example')");
  ['fordon', 'vad-kostar-kaffe', 'bowling', 'parkering', 'eldning'].forEach((p, i) =>
    db.raw.prepare('INSERT INTO pages (id, site_id, url) VALUES (?, 1, ?)').run(i + 1, `https://k.example/stad/exempelby/${p}/`));
  db.raw.exec("INSERT INTO queries (id, site_id, query) VALUES (1, 1, 'bil exempelby'), (2, 1, 'exempelby stad kaffe 2026'), (3, 1, 'exempelby stad')");
  const ins = db.raw.prepare("INSERT INTO query_page_day VALUES (1, ?, ?, ?, '', '', 0, 10, 100)");
  for (let d = 0; d < 28; d++) {
    const date = new Date(Date.parse('2026-11-25T00:00:00Z') - d * 86_400_000).toISOString().slice(0, 10);
    ins.run(date, 1, 1); ins.run(date, 2, 2); ins.run(date, 3, 3);
    db.raw.prepare('INSERT INTO site_daily VALUES (1, ?, 0, 1, 1, 1)').run(date);
  }
  const { findings } = await runAnalysis(db, { week: '2026-W48' });
  const by = Object.fromEntries(findings.map((f) => [f.query_id, f]));
  assert.deepEqual([by[1].type, by[1].page_id], ['near_top3', 1]);
  assert.deepEqual([by[2].type, by[2].page_id], ['near_top3', 2]);
  assert.equal(by[3].type, 'broad');
});

const CITIES = ['exempelby', 'provstad', 'testkoping', 'mallinge'];
const cityPages = CITIES.map((c) => `https://k.example/stad/${c}/bowling/`);

test('a query without a place on a place page is aimed at the topic page without a place', () => {
  const here = cityPages[0];
  const known = placeIndex([...cityPages, 'https://k.example/bowling/', 'https://k.example/bowling/norra-lanet/']);
  const none = placeIndex(cityPages);
  assert.deepEqual(placelessPage(here, 'bowling', known), { url: 'https://k.example/bowling/', reason: 'no_place' });
  assert.equal(placelessPage(here, 'får man stå på bowling', known)?.url, 'https://k.example/bowling/');
  assert.equal(placelessPage(here, 'bowling', none).url, 'https://k.example/bowling/');   // suggested address
  // Names a place, known or not, or a narrower topic: left alone.
  assert.equal(placelessPage(here, 'bowling exempelby', known), null);
  assert.equal(placelessPage(here, 'bowling okändstad', known), null);
  assert.equal(placelessPage(here, 'kaffe', known), null);
  // Already on the page without a place, or too few places to be a pattern.
  assert.equal(placelessPage('https://k.example/bowling/', 'bowling', known), null);
  assert.equal(placelessPage(here, 'bowling', placeIndex(cityPages.slice(0, 3))), null);
  // Another market's page is not a candidate, and the market stays in the suggestion.
  const se = CITIES.map((c) => `https://k.example/se/${c}/bowling/`);
  assert.equal(placelessPage(se[0], 'bowling', placeIndex([...se, 'https://k.example/bowling/'])).url, 'https://k.example/se/bowling/');
});

for (const [name, shown, hubExists] of [['one place page', 1, true], ['spread over place pages', 4, false]]) {
  test(`on the database: a query without a place, ${name}`, { skip }, async () => {
    const db = memoryD1();
    for (const s of await loadMigrations()) db.raw.exec(s);
    db.raw.exec("INSERT INTO sites (id, property) VALUES (1, 'sc-domain:k.example')");
    cityPages.forEach((u, i) => db.raw.prepare('INSERT INTO pages (id, site_id, url) VALUES (?, 1, ?)').run(i + 1, u));
    if (hubExists) db.raw.exec("INSERT INTO pages (id, site_id, url) VALUES (50, 1, 'https://k.example/bowling/')");
    db.raw.exec("INSERT INTO queries (id, site_id, query) VALUES (1, 1, 'bowling'), (2, 1, 'bowling exempelby')");
    const ins = db.raw.prepare("INSERT INTO query_page_day VALUES (1, ?, ?, ?, '', '', 0, 4, 48)");
    for (let d = 0; d < 28; d++) {
      const date = new Date(Date.parse('2026-11-25T00:00:00Z') - d * 86_400_000).toISOString().slice(0, 10);
      for (let p = 1; p <= shown; p++) ins.run(date, p, 1);
      ins.run(date, 1, 2);
      db.raw.prepare('INSERT INTO site_daily VALUES (1, ?, 0, 1, 1, 1)').run(date);
    }
    const { findings } = await runAnalysis(db, { week: '2026-W48' });
    const by = Object.fromEntries(findings.map((f) => [f.query_id, f]));
    assert.equal(by[1].type, 'broad');
    assert.equal(by[1].evidence.reason, 'no_place');
    assert.equal(by[1].evidence.hub_url, 'https://k.example/bowling/');
    assert.equal(by[1].evidence.hub_exists, hubExists);
    assert.equal(by[1].page_id, hubExists ? 50 : null);
    assert.ok(by[1].evidence.current_page.startsWith('https://k.example/stad/'));
    assert.equal(by[2].type, 'near_top3');
    assert.deepEqual(by[2].evidence.places, { before: 'https://k.example/stad/', after: '/bowling/', count: 4 });
  });
}

test('place pages are recognised as a group, articles and markets are not', () => {
  const index = placeIndex(cityPages);
  assert.deepEqual(placeGroup(cityPages[0], 'bowlinghall exempelby', index), { before: 'https://k.example/stad/', after: '/bowling/', count: 4 });
  assert.equal(placeGroup(cityPages[0], 'bowling exempelby', placeIndex(cityPages.slice(0, 3))), null);
  // The place ends the address: only when the query is topic plus place.
  const ends = CITIES.map((c) => `https://k.example/bowling/${c}/`);
  assert.deepEqual(placeGroup(ends[0], 'bowling exempelby', placeIndex(ends)), { before: 'https://k.example/bowling/', after: '/', count: 4 });
  assert.equal(placeGroup(ends[0], 'bowling', placeIndex(ends)), null);
  const articles = ['skor', 'klot', 'regler', 'historia'].map((c) => `https://k.example/blogg/${c}/`);
  assert.equal(placeGroup(articles[0], 'skor storlek', placeIndex(articles)), null);
  const markets = ['se', 'no', 'dk', 'fi'].map((c) => `https://k.example/${c}/bowling/`);
  assert.equal(placeGroup(markets[0], 'bowling', placeIndex(markets)), null);
  assert.equal(placeGroup('not a url', 'x', index), null);
});
