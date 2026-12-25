import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createSign } from 'node:crypto';

import { verifyAccess, _resetKeyCache } from '../dashboard/lib/auth.js';
import { overview, table, periods, siteName, TABLE_LIMIT } from '../dashboard/lib/queries.js';
import { parseDays, parseTableParams } from '../dashboard/lib/params.js';
import worker, { handleApi } from '../dashboard/src/worker.js';
import { buildConfig } from '../dashboard/scripts/write-config.mjs';
import { loadMigrations } from '../src/migrate.js';

let sqlite;
try { sqlite = await import('node:sqlite'); } catch { sqlite = null; }
const skip = !sqlite;

// --- a D1 binding look-alike over node:sqlite ------------------------------
function d1Binding(raw) {
  return {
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
}

async function seeded() {
  const raw = new sqlite.DatabaseSync(':memory:');
  for (const s of await loadMigrations()) raw.exec(s);
  raw.exec(`INSERT INTO sites (id, property) VALUES (1, 'sc-domain:golf.example'), (2, 'sc-domain:hund.example'), (3, 'sc-domain:tyst.example')`);
  raw.exec(`INSERT INTO pages (id, site_id, url) VALUES (1, 1, 'https://golf.example/a'), (2, 1, 'https://golf.example/b<script>'), (3, 2, 'https://hund.example/x')`);
  raw.exec(`INSERT INTO queries (id, site_id, query) VALUES (1, 1, 'golf stockholm'), (2, 2, 'hund')`);
  const ins = raw.prepare('INSERT INTO page_day VALUES (?, ?, ?, \'\', \'\', ?, ?, ?)');
  const qins = raw.prepare('INSERT INTO query_page_day VALUES (?, ?, ?, ?, \'\', \'\', ?, ?, ?)');
  const daily = raw.prepare('INSERT INTO site_daily VALUES (?, ?, ?, ?, ?, ?)');
  // 56 days up to 2026-11-24: site 1 doubles in the current 28 days.
  for (let i = 0; i < 56; i++) {
    const date = new Date(Date.parse('2026-11-24T00:00:00Z') - i * 86_400_000).toISOString().slice(0, 10);
    const current = i < 28;
    ins.run(1, date, 1, current ? 2 : 1, 20, 100);
    ins.run(1, date, 2, 0, 5, 50);
    ins.run(2, date, 3, 1, 10, 30);
    qins.run(1, date, 1, 1, current ? 1 : 0, 8, 40);
    qins.run(2, date, 3, 2, 1, 4, 12);
    daily.run(1, date, current ? 2 : 1, 25, 150, 2);
    daily.run(2, date, 1, 10, 30, 1);
  }
  raw.exec(`INSERT INTO meta (key, value) VALUES ('last_sync', '{"finished_at":"2026-11-27T04:20:00Z","days":2,"errors":0,"stopped":"done"}')`);
  return d1Binding(raw);
}

test('periods: current and previous windows of equal length', () => {
  assert.deepEqual(periods('2026-11-24', 28), { curFrom: '2026-10-28', through: '2026-11-24', prevFrom: '2026-09-30', prevTo: '2026-10-27' });
});

test('site names come from the property', () => {
  assert.equal(siteName('sc-domain:paraply.example'), 'paraply.example');
  assert.equal(siteName('https://a.example/'), 'a.example');
});

test('overview: totals, previous period, per-site series, last sync', { skip }, async () => {
  const o = await overview(await seeded(), 28);
  assert.equal(o.through, '2026-11-24');
  assert.equal(o.totals.current.clicks, 28 * 2 + 28 * 1);
  assert.equal(o.totals.previous.clicks, 28 * 1 + 28 * 1);
  assert.equal(o.totals.current.impressions, 28 * 35);
  assert.ok(Math.abs(o.totals.current.position - (28 * 180) / (28 * 35)) < 1e-9);
  assert.equal(o.sites.length, 3);
  const golf = o.sites.find((s) => s.name === 'golf.example');
  assert.equal(golf.clicks, 56); assert.equal(golf.prevClicks, 28);
  assert.equal(golf.daily.length, 28);
  const quiet = o.sites.find((s) => s.name === 'tyst.example');
  assert.equal(quiet.clicks, 0); assert.deepEqual(quiet.daily, Array(28).fill(0));
  assert.equal(o.lastSync.stopped, 'done');
  assert.equal(golf.comparable, true);          // data since 56 days back
  assert.equal(quiet.comparable, false);
  assert.equal(o.totals.comparable, true);      // every site with data has full history
});

test('overview with an empty database', { skip }, async () => {
  const raw = new sqlite.DatabaseSync(':memory:');
  for (const s of await loadMigrations()) raw.exec(s);
  const o = await overview(d1Binding(raw), 28);
  assert.equal(o.through, null); assert.deepEqual(o.sites, []);
});

test('table: pages and queries, site filter, text search', { skip }, async () => {
  const db = await seeded();
  const pages = await table(db, { kind: 'pages', site: null, q: null, days: 28 });
  assert.equal(pages.rows.length, 3);
  assert.equal(pages.rows[0].text, 'https://golf.example/a');
  assert.equal(pages.rows[0].clicks, 56);

  const one = await table(db, { kind: 'pages', site: 2, q: null, days: 28 });
  assert.deepEqual(one.rows.map((r) => r.text), ['https://hund.example/x']);

  const found = await table(db, { kind: 'pages', site: null, q: 'SCRIPT', days: 28 });
  assert.deepEqual(found.rows.map((r) => r.text), ['https://golf.example/b<script>']);

  const queries = await table(db, { kind: 'queries', site: null, q: 'golf', days: 7 });
  assert.equal(queries.rows.length, 1);
  assert.equal(queries.rows[0].clicks, 7); assert.equal(queries.rows[0].pages, 1);

  const none = await table(db, { kind: 'pages', site: 99, q: null, days: 28 });
  assert.deepEqual(none.rows, []);
});

test('table caps the number of rows', { skip }, async () => {
  const raw = new sqlite.DatabaseSync(':memory:');
  for (const s of await loadMigrations()) raw.exec(s);
  raw.exec("INSERT INTO sites (id, property) VALUES (1, 'sc-domain:x.example')");
  raw.exec("INSERT INTO site_daily VALUES (1, '2026-11-24', 1, 1, 1, 1)");
  const p = raw.prepare('INSERT INTO pages (id, site_id, url) VALUES (?, 1, ?)');
  const d = raw.prepare("INSERT INTO page_day VALUES (1, '2026-11-24', ?, '', '', 1, 1, 1)");
  for (let i = 1; i <= TABLE_LIMIT + 5; i++) { p.run(i, `https://x.example/${i}`); d.run(i); }
  const t = await table(d1Binding(raw), { kind: 'pages', site: null, q: null, days: 28 });
  assert.equal(t.rows.length, TABLE_LIMIT); assert.equal(t.truncated, true);
});

test('query string parameters are parsed strictly', () => {
  assert.equal(parseDays('90'), 90); assert.equal(parseDays('365'), 28); assert.equal(parseDays("1; DROP"), 28);
  const p = parseTableParams(new URLSearchParams('kind=evil&site=-3&q=' + 'x'.repeat(300) + '&days=7'));
  assert.deepEqual({ ...p, q: p.q.length }, { kind: 'pages', site: null, q: 100, days: 7 });
  assert.equal(parseTableParams(new URLSearchParams('kind=queries&site=4')).site, 4);
});

// --- Access token checks --------------------------------------------------------
const TEAM = 'stefan.cloudflareaccess.com';
const AUD = 'aud-123';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' };
const certs = async (url) => {
  assert.equal(url, `https://${TEAM}/cdn-cgi/access/certs`);
  return { ok: true, json: async () => ({ keys: [jwk] }) };
};
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(claims, { kid = 'k1', key = privateKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64({ alg: 'RS256', kid, typ: 'JWT' });
  const p = b64({ aud: [AUD], iss: `https://${TEAM}`, exp: now + 600, email: 'stefan@example.com', ...claims });
  const sig = createSign('RSA-SHA256').update(`${h}.${p}`).sign(key).toString('base64url');
  return `${h}.${p}.${sig}`;
}
const req = (t) => new Request('https://seo-cockpit.pages.dev/api/overview', { headers: t ? { 'cf-access-jwt-assertion': t } : {} });
const env = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };

test('a valid Access token is accepted', async () => {
  _resetKeyCache();
  assert.equal(await verifyAccess(req(token({})), env, { fetchImpl: certs }), 'stefan@example.com');
});

test('every kind of bad token is refused', async () => {
  _resetKeyCache();
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const o = { fetchImpl: certs };
  assert.equal(await verifyAccess(req(null), env, o), null, 'no token');
  assert.equal(await verifyAccess(req('a.b.c'), env, o), null, 'garbage');
  assert.equal(await verifyAccess(req(token({}, { key: other })), env, o), null, 'wrong signature');
  assert.equal(await verifyAccess(req(token({ aud: ['other'] })), env, o), null, 'wrong audience');
  assert.equal(await verifyAccess(req(token({ iss: 'https://evil.cloudflareaccess.com' })), env, o), null, 'wrong issuer');
  assert.equal(await verifyAccess(req(token({ exp: 1000 })), env, o), null, 'expired');
  assert.equal(await verifyAccess(req(token({}, { kid: 'nope' })), env, o), null, 'unknown key');
  const h = b64({ alg: 'none', kid: 'k1' }); const p = b64({ aud: [AUD], iss: `https://${TEAM}`, exp: 9e9 });
  assert.equal(await verifyAccess(req(`${h}.${p}.`), env, o), null, 'alg none');
});

test('missing or odd settings fail closed', async () => {
  _resetKeyCache();
  const t = token({});
  assert.equal(await verifyAccess(req(t), {}, { fetchImpl: certs }), null);
  assert.equal(await verifyAccess(req(t), { ACCESS_TEAM_DOMAIN: 'evil.example.com', ACCESS_AUD: AUD }, { fetchImpl: certs }), null);
});

test('API: refuses writes and unauthenticated reads without touching the database', async () => {
  let touched = false;
  const db = { prepare() { touched = true; throw new Error('should not be called'); } };
  const post = await handleApi(new Request('https://x/api/overview', { method: 'POST' }), { ...env, DB: db }, { fetchImpl: certs });
  assert.equal(post.status, 405);
  const r = await handleApi(new Request('https://x/api/overview'), { ...env, DB: db }, { fetchImpl: certs });
  assert.equal(r.status, 401);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(touched, false);
});

test('API: a logged-in request gets data; unknown paths 404; database errors stay generic', { skip }, async () => {
  _resetKeyCache();
  const db = await seeded();
  const ok = await handleApi(req(token({})), { ...env, DB: db }, { fetchImpl: certs });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).through, '2026-11-24');

  const t = new Request('https://x/api/table?kind=queries&q=golf', { headers: { 'cf-access-jwt-assertion': token({}) } });
  const tr = await handleApi(t, { ...env, DB: db }, { fetchImpl: certs });
  assert.equal((await tr.json()).rows[0].text, 'golf stockholm');

  const nf = new Request('https://x/api/secret', { headers: { 'cf-access-jwt-assertion': token({}) } });
  assert.equal((await handleApi(nf, { ...env, DB: db }, { fetchImpl: certs })).status, 404);

  const broken = { prepare() { throw new Error('SELECT secret FROM ... golf.example'); } };
  const err = await handleApi(req(token({})), { ...env, DB: broken }, { fetchImpl: certs });
  assert.equal(err.status, 500);
  assert.doesNotMatch(await err.text(), /golf|secret|SELECT/);
});

test('Worker: non-API paths go to the static files', async () => {
  let served = null;
  const env2 = { ASSETS: { fetch: async (r) => { served = new URL(r.url).pathname; return new Response('x'); } } };
  await worker.fetch(new Request('https://x/app.js'), env2);
  assert.equal(served, '/app.js');
});

test('build config: ids come from build variables, never from the repo', () => {
  const id = '1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d';
  const full = buildConfig({ D1_DATABASE_ID: id, ACCESS_TEAM_DOMAIN: 'stefan.cloudflareaccess.com', ACCESS_AUD: 'abc' });
  assert.equal(full.config.d1_databases[0].database_id, id);
  assert.equal(full.config.d1_databases[0].binding, 'DB');
  assert.deepEqual(full.config.vars, { ACCESS_TEAM_DOMAIN: 'stefan.cloudflareaccess.com', ACCESS_AUD: 'abc' });
  assert.equal(full.notes.length, 0);
  assert.deepEqual(full.config.assets.run_worker_first, ['/api/*']);

  const empty = buildConfig({ D1_DATABASE_ID: 'nope', ACCESS_TEAM_DOMAIN: 'evil.example.com' });
  assert.equal(empty.config.d1_databases, undefined);
  assert.deepEqual(empty.config.vars, {});
  assert.equal(empty.notes.length, 1);
  assert.equal(full.config.ratelimits[0].name, 'LOGIN_LIMITER');
});

// --- password login ------------------------------------------------------------
const PW = 'korrekt-hast-batteri-haftstift-42';
const loginReq = (password, { origin = 'https://x', ip = '1.2.3.4' } = {}) => new Request('https://x/api/login', {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}), 'cf-connecting-ip': ip },
  body: JSON.stringify({ password }),
});
const withCookie = (cookie, path = '/api/overview') => new Request(`https://x${path}`, { headers: { cookie: cookie.split(';')[0] } });

test('login: right password gives a cookie that opens the API', { skip }, async () => {
  const db = await seeded();
  const env2 = { LOGIN_PASSWORD: PW, DB: db };
  const res = await handleApi(loginReq(PW), env2);
  assert.equal(res.status, 204);
  const cookie = res.headers.get('set-cookie');
  assert.match(cookie, /^cockpit_session=v1\.\d+\.[\w-]+; HttpOnly; Secure; SameSite=Strict; Path=\/; Max-Age=2592000$/);
  const ok = await handleApi(withCookie(cookie), env2);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).through, '2026-11-24');
});

test('login: refused without the right origin, password or configuration', async () => {
  const env2 = { LOGIN_PASSWORD: PW };
  assert.equal((await handleApi(loginReq(PW, { origin: 'https://evil.example' }), env2)).status, 403);
  assert.equal((await handleApi(loginReq(PW, { origin: null }), env2)).status, 403);
  assert.equal((await handleApi(loginReq('fel'), env2)).status, 401);
  assert.equal((await handleApi(loginReq(PW), {})).status, 503, 'no password set');
  assert.equal((await handleApi(loginReq('kort'), { LOGIN_PASSWORD: 'kort' })).status, 503, 'too short to be allowed');
  assert.equal((await handleApi(new Request('https://x/api/login'), env2)).status, 405);
});

test('session: tampered, expired or old-password cookies are refused', async () => {
  const env2 = { LOGIN_PASSWORD: PW, DB: {} };
  const cookie = (await handleApi(loginReq(PW), env2)).headers.get('set-cookie').split(';')[0];
  const [name, value] = cookie.split('=');
  const [v, exp, sig] = value.split('.');
  const later = `${name}=${v}.${Number(exp) + 999999}.${sig}`;
  assert.equal((await handleApi(withCookie(later), env2)).status, 401, 'extended expiry');
  assert.equal((await handleApi(withCookie(`${name}=${v}.${exp}.${sig.slice(0, -2)}xx`), env2)).status, 401, 'bad signature');
  const expired = (await import('../dashboard/lib/session.js')).sessionCookie(env2, Date.now() - 31 * 86400_000);
  assert.equal((await handleApi(withCookie(await expired), env2)).status, 401, 'expired');
  assert.equal((await handleApi(withCookie(cookie), { LOGIN_PASSWORD: `${PW}-nytt`, DB: {} })).status, 401, 'password changed');
});

test('login: the rate limiter blocks repeated attempts', async () => {
  let calls = 0;
  const env2 = { LOGIN_PASSWORD: PW, LOGIN_LIMITER: { limit: async ({ key }) => { calls += 1; assert.equal(key, 'login:9.9.9.9'); return { success: calls <= 5 }; } } };
  for (let i = 0; i < 5; i++) assert.equal((await handleApi(loginReq('fel', { ip: '9.9.9.9' }), env2)).status, 401);
  assert.equal((await handleApi(loginReq(PW, { ip: '9.9.9.9' }), env2)).status, 429);
});

test('logout clears the cookie and needs the same origin', async () => {
  const ok = await handleApi(new Request('https://x/api/logout', { method: 'POST', headers: { origin: 'https://x' } }), {});
  assert.equal(ok.status, 204);
  assert.match(ok.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await handleApi(new Request('https://x/api/logout', { method: 'POST' }), {})).status, 405);
});

test('overview: a site younger than the previous period is not compared', { skip }, async () => {
  const raw = new sqlite.DatabaseSync(':memory:');
  for (const s of await loadMigrations()) raw.exec(s);
  raw.exec("INSERT INTO sites (id, property) VALUES (1, 'sc-domain:ny.example')");
  raw.exec("INSERT INTO site_daily VALUES (1, '2026-11-20', 5, 50, 100, 1), (1, '2026-10-20', 1, 10, 20, 1)");
  const o = await overview(d1Binding(raw), 28);
  assert.equal(o.sites[0].comparable, false);   // first data 20 Oct, previous period starts 30 Sep
  assert.equal(o.totals.comparable, false);
});

test('findings API: this week\'s open findings with names, most valuable first', { skip }, async () => {
  const { findings } = await import('../dashboard/lib/queries.js');
  const raw = new sqlite.DatabaseSync(':memory:');
  for (const s of await loadMigrations()) raw.exec(s);
  raw.exec("INSERT INTO sites (id, property) VALUES (1, 'sc-domain:golf.example')");
  raw.exec("INSERT INTO pages (id, site_id, url) VALUES (1, 1, 'https://golf.example/a')");
  raw.exec("INSERT INTO queries (id, site_id, query) VALUES (1, 1, 'golf <b>')");
  raw.exec(`INSERT INTO meta (key, value) VALUES ('analysis', '{"week":"2026-W48","from":"2026-10-29","to":"2026-11-25"}')`);
  raw.exec(`INSERT INTO findings (site_id, week, type, page_id, query_id, value_clicks, evidence, status) VALUES
    (1, '2026-W48', 'near_top3', 1, 1, 12.5, '{"position":7}', 'open'),
    (1, '2026-W48', 'low_ctr', 1, 1, 30, '{"position":2}', 'open'),
    (1, '2026-W48', 'low_ctr', 1, 1, 99, '{}', 'done'),
    (1, '2026-W47', 'near_top3', 1, 1, 50, '{}', 'open')`);
  const f = await findings(d1Binding(raw));
  assert.deepEqual(f.items.map((i) => i.value), [30, 12.5]);
  assert.equal(f.total, 2); assert.equal(f.totalValue, 43);
  assert.equal(f.items[0].site, 'golf.example'); assert.equal(f.items[0].query, 'golf <b>');
  assert.equal(f.analysis.week, '2026-W48');
});

test('finding context: the finding plus the other queries of its page', { skip }, async () => {
  const { findingContext } = await import('../dashboard/lib/queries.js');
  const db = await seeded();
  const raw = { exec: async (sql) => db.prepare(sql).bind().all() };
  await raw.exec(`INSERT INTO findings (id, site_id, week, type, page_id, query_id, value_clicks, evidence) VALUES
    (7, 1, '2026-W48', 'near_top3', 1, 1, 9.5, '{"position":7,"period":{"from":"2026-10-28","to":"2026-11-24"}}')`);
  await raw.exec("INSERT INTO queries (id, site_id, query) VALUES (3, 1, 'golf nära mig')");
  await raw.exec("INSERT INTO query_page_day VALUES (1, '2026-11-20', 1, 3, '', '', 0, 30, 270)");
  const ctx = await findingContext(db, 7);
  assert.equal(ctx.query, 'golf stockholm'); assert.equal(ctx.page, 'https://golf.example/a');
  assert.deepEqual(ctx.related.map((r) => r.query), ['golf nära mig']);
  assert.equal(ctx.related[0].position, 9);
  assert.equal(await findingContext(db, 999), null);
});

test('finding context: a place page brings the numbers of the other place pages', { skip }, async () => {
  const { findingContext } = await import('../dashboard/lib/queries.js');
  const db = await seeded();
  const exec = (sql) => db.prepare(sql).bind().all();
  const u = (x) => `https://golf.example/stad/${x}`;
  await exec(`INSERT INTO pages (id, site_id, url) VALUES (11, 1, '${u('aby/range/')}'), (12, 1, '${u('beby/range/')}'), (13, 1, '${u('ceby/range/')}'),
    (14, 1, '${u('aby/bana/')}'), (15, 1, '${u('aby/norr/range/')}')`);
  await exec("INSERT INTO queries (id, site_id, query) VALUES (4, 1, 'range beby'), (5, 1, 'golf beby'), (6, 1, 'range ceby')");
  await exec(`INSERT INTO query_page_day VALUES (1, '2026-11-20', 12, 4, '', '', 1, 30, 150), (1, '2026-11-20', 12, 5, '', '', 0, 10, 130),
    (1, '2026-11-20', 13, 6, '', '', 2, 60, 240), (1, '2026-11-20', 14, 4, '', '', 0, 99, 99), (1, '2026-11-20', 15, 4, '', '', 0, 99, 99),
    (1, '2026-11-20', 11, 1, '', '', 0, 99, 99), (1, '2026-09-01', 12, 4, '', '', 0, 500, 500)`);
  const evidence = { places: { before: u(''), after: '/range/', count: 3 }, period: { from: '2026-10-28', to: '2026-11-24' } };
  await exec(`INSERT INTO findings (id, site_id, week, type, page_id, query_id, value_clicks, evidence) VALUES (8, 1, '2026-W48', 'near_top3', 11, 1, 2, '${JSON.stringify(evidence)}')`);
  const { places } = await findingContext(db, 8);
  assert.deepEqual(places, { pattern: u('[ort]/range/'), count: 3, shown: 2, top: [
    { page: u('ceby/range/'), clicks: 2, impressions: 60, query: 'range ceby', position: 4 },
    { page: u('beby/range/'), clicks: 1, impressions: 40, query: 'range beby', position: 7 }] });
  // The place can also end the address, without a slash after it.
  await exec(`UPDATE findings SET evidence = '${JSON.stringify({ ...evidence, places: { before: 'https://golf.example/', after: '', count: 2 } })}' WHERE id = 8`);
  assert.deepEqual((await findingContext(db, 8)).places.top.map((p) => p.page), ['https://golf.example/a', 'https://golf.example/b<script>'].slice(0, 1));
});

test('finding context route rejects bad ids', { skip }, async () => {
  _resetKeyCache();
  const db = await seeded();
  const r = await handleApi(new Request('https://x/api/finding-context?id=abc', { headers: { 'cf-access-jwt-assertion': token({}) } }), { ...env, DB: db }, { fetchImpl: certs });
  assert.deepEqual(await r.json(), { error: 'Ogiltigt id' });
});

// --- marking actions done ---------------------------------------------------------
async function withFinding() {
  const db = await seeded();
  await db.prepare(`INSERT INTO findings (id, site_id, week, type, page_id, query_id, value_clicks, evidence) VALUES
    (5, 1, '2026-W48', 'near_top3', 1, 1, 9.5, '{}')`).bind().run();
  return db;
}

test('mark done: status done, baseline for page and query over 28 days, undo restores', { skip }, async () => {
  const { markDone, undoDone } = await import('../dashboard/lib/queries.js');
  const db = await withFinding();
  const r = await markDone(db, 5, new Date('2026-11-29T08:00:00Z'));
  assert.equal(r.ok, true);
  const f = await db.prepare('SELECT status FROM findings WHERE id = 5').first();
  assert.equal(f.status, 'done');
  const a = await db.prepare('SELECT * FROM actions WHERE finding_id = 5').first();
  const b = JSON.parse(a.baseline);
  assert.deepEqual(b.period, { from: '2026-10-28', to: '2026-11-24' });
  assert.equal(b.page.clicks, 56); assert.equal(b.page.impressions, 28 * 20); assert.equal(b.page.position, 5);
  assert.equal(b.query.impressions, 28 * 8);
  assert.equal(a.done_at, '2026-11-29T08:00:00.000Z');

  assert.equal((await markDone(db, 5)).ok, false, 'twice');
  assert.equal((await undoDone(db, 5)).ok, true);
  assert.equal((await db.prepare('SELECT status FROM findings WHERE id = 5').first()).status, 'open');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM actions').first()).n, 0);
  assert.equal((await undoDone(db, 5)).ok, false, 'nothing to undo');
});

test('write routes: POST only, same origin, signed in, numeric id', { skip }, async () => {
  const db = await withFinding();
  const env2 = { LOGIN_PASSWORD: PW, DB: db };
  const cookie = (await handleApi(loginReq(PW), env2)).headers.get('set-cookie').split(';')[0];
  const post = (body, { origin = 'https://x', withCookie: c = true, method = 'POST' } = {}) => handleApi(new Request('https://x/api/finding-done', {
    method, headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}), ...(c ? { cookie } : {}) },
    ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
  }), env2);
  assert.equal((await post({ id: 5 }, { method: 'GET' })).status, 405);
  assert.equal((await post({ id: 5 }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post({ id: 5 }, { origin: null })).status, 403);
  assert.equal((await post({ id: 5 }, { withCookie: false })).status, 401);
  assert.equal((await post({ id: 'x' })).status, 400);
  assert.equal((await post({ id: 999 })).status, 409);
  const ok = await post({ id: 5 });
  assert.equal(ok.status, 200);
  assert.equal((await db.prepare('SELECT status FROM findings WHERE id = 5').first()).status, 'done');
});

// --- removing suggestions ---------------------------------------------------------
test('dismiss: status dismissed, nothing to measure, undo restores', { skip }, async () => {
  const { dismiss, undoDismiss, findings } = await import('../dashboard/lib/queries.js');
  const db = await withFinding();
  await db.prepare(`INSERT INTO meta (key, value) VALUES ('analysis', '{"week":"2026-W48"}')`).bind().run();
  assert.equal((await dismiss(db, 5)).ok, true);
  assert.equal((await db.prepare('SELECT status FROM findings WHERE id = 5').first()).status, 'dismissed');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM actions').first()).n, 0);
  assert.equal((await findings(db)).items.length, 0);
  assert.equal((await dismiss(db, 5)).ok, false, 'twice');
  assert.equal((await undoDismiss(db, 5)).ok, true);
  assert.equal((await db.prepare('SELECT status FROM findings WHERE id = 5').first()).status, 'open');
  assert.equal((await undoDismiss(db, 5)).ok, false, 'nothing to undo');
});

test('dismiss route: same rules as the other writes', { skip }, async () => {
  const db = await withFinding();
  const env2 = { LOGIN_PASSWORD: PW, DB: db };
  const cookie = (await handleApi(loginReq(PW), env2)).headers.get('set-cookie').split(';')[0];
  const post = (path, { origin = 'https://x', withCookie: c = true } = {}) => handleApi(new Request(`https://x${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}), ...(c ? { cookie } : {}) },
    body: JSON.stringify({ id: 5 }),
  }), env2);
  assert.equal((await post('/api/finding-dismiss', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('/api/finding-dismiss', { withCookie: false })).status, 401);
  assert.equal((await post('/api/finding-dismiss')).status, 200);
  assert.equal((await post('/api/finding-dismiss')).status, 409);
  assert.equal((await post('/api/finding-undismiss')).status, 200);
  assert.equal((await db.prepare('SELECT status FROM findings WHERE id = 5').first()).status, 'open');
});
