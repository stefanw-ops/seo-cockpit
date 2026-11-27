import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { log, SafeError } from '../src/log.js';
import { buildJwt, readServiceAccount } from '../src/gsc.js';
import { createD1 } from '../src/d1.js';
import { loadMigrations } from '../src/migrate.js';
import { discover, check } from '../src/cli.js';

// --- logging guard -------------------------------------------------------

test('log accepts counts and safe words', () => {
  log('Test', { rows: 3, ok: true, task: 'check' });
});

test('log refuses anything that could be a domain, URL or query', () => {
  assert.throws(() => log('Hämtar example.com'));
  assert.throws(() => log('Test', { site: 'sc-domain:example.com' }));
  assert.throws(() => log('Test', { query: 'golfbanor stockholm' }));
  assert.throws(() => log('Test', { url: '/se/golf' }));
  assert.throws(() => log('Test', { n: NaN }));
});

// --- service account and JWT ----------------------------------------------

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const fakeKey = {
  type: 'service_account',
  client_email: 'test@test-project.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
};

test('JWT is RS256-signed with read-only scope', () => {
  const jwt = buildJwt(fakeKey, 1_000_000);
  const [h, c, s] = jwt.split('.');
  const claims = JSON.parse(Buffer.from(c, 'base64url'));
  assert.equal(claims.scope, 'https://www.googleapis.com/auth/webmasters.readonly');
  assert.equal(claims.exp - claims.iat, 3600);
  const ok = createVerify('RSA-SHA256').update(`${h}.${c}`).verify(publicKey, Buffer.from(s, 'base64url'));
  assert.ok(ok);
});

test('service account secret must be base64 JSON of a service account', () => {
  const b64 = Buffer.from(JSON.stringify(fakeKey)).toString('base64');
  assert.equal(readServiceAccount(b64).client_email, fakeKey.client_email);
  assert.throws(() => readServiceAccount(''), SafeError);
  assert.throws(() => readServiceAccount('not base64 json'), SafeError);
  assert.throws(() => readServiceAccount(Buffer.from('{"type":"user"}').toString('base64')), SafeError);
});

// --- schema runs on real SQLite -------------------------------------------

let sqlite;
try { sqlite = await import('node:sqlite'); } catch { sqlite = null; }

// A fake D1 backed by in-memory SQLite, same shape as the REST client.
function memoryD1() {
  const db = new sqlite.DatabaseSync(':memory:');
  return {
    raw: db,
    async query(sql, params = []) {
      const stmt = db.prepare(sql);
      if (/^\s*(SELECT|WITH)/i.test(sql)) return { rows: stmt.all(...params), meta: {} };
      const r = stmt.run(...params);
      return { rows: [], meta: { changes: Number(r.changes) } };
    },
  };
}

test('schema applies twice without errors', { skip: !sqlite }, async () => {
  const db = memoryD1();
  const statements = await loadMigrations();
  assert.ok(statements.length >= 15);
  for (const s of statements) await db.query(s);
  for (const s of statements) await db.query(s); // idempotent
  const tables = db.raw.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((r) => r.name);
  for (const t of ['sites', 'page_day', 'query_page_day', 'index_status', 'findings', 'actions', 'annotations', 'sync_log']) {
    assert.ok(tables.includes(t), `missing table ${t}`);
  }
});

test('discover adds domain properties once and skips URL prefixes', { skip: !sqlite }, async () => {
  const db = memoryD1();
  for (const s of await loadMigrations()) await db.query(s);
  const entries = [
    { siteUrl: 'sc-domain:a.example', permissionLevel: 'siteRestrictedUser' },
    { siteUrl: 'sc-domain:b.example', permissionLevel: 'siteRestrictedUser' },
    { siteUrl: 'https://a.example/', permissionLevel: 'siteRestrictedUser' },
    { siteUrl: 'sc-domain:c.example', permissionLevel: 'siteUnverifiedUser' },
  ];
  await discover(db, entries);
  await discover(db, entries);
  const n = db.raw.prepare('SELECT COUNT(*) AS n FROM sites').get().n;
  assert.equal(n, 2);
});

test('check writes sync_log and refuses more than restricted access', { skip: !sqlite }, async () => {
  const db = memoryD1();
  for (const s of await loadMigrations()) await db.query(s);
  await check(db, [{ siteUrl: 'sc-domain:a.example', permissionLevel: 'siteRestrictedUser' }], new Date().toISOString());
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM sync_log WHERE status='ok'").get().n, 1);
  await assert.rejects(
    check(db, [{ siteUrl: 'sc-domain:a.example', permissionLevel: 'siteFullUser' }], new Date().toISOString()),
    SafeError,
  );
});

// --- D1 client -------------------------------------------------------------

test('D1 errors keep the response body out of the message', async () => {
  const db = createD1({ accountId: 'a', databaseId: 'b', token: 'c' }, async () => ({
    ok: false, status: 403, text: async () => '{"success":false,"errors":[{"message":"secret detail"}]}',
  }));
  const err = await db.query('SELECT 1').catch((e) => e);
  assert.equal(err.safeMessage, 'D1 svarade med fel (HTTP 403)');
  assert.ok(!err.safeMessage.includes('secret detail'));
});

// --- the CLI never prints details --------------------------------------------

test('CLI with missing secrets fails with a safe message only', () => {
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const r = spawnSync(process.execPath, [cli, 'check'], { env: { PATH: process.env.PATH }, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^Fel: Secrets CF_ACCOUNT_ID/m);
  assert.equal(r.stderr, '');
});

test('CLI refuses unknown tasks', () => {
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const r = spawnSync(process.execPath, [cli, 'rm -rf'], { env: { PATH: process.env.PATH }, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Okänd uppgift/);
});
