// Entry point: node src/cli.js <task>
//
// Tasks in phase 0:
//   setup  Create or update the database schema, register every domain property
//          the service account can read, then run `check`.
//   check  Log in to Search Console and D1, verify read-only access, write one
//          row to sync_log.

import { log, SafeError } from './log.js';
import { readServiceAccount, getAccessToken, createGsc } from './gsc.js';
import { createD1 } from './d1.js';
import { loadMigrations } from './migrate.js';

const TASKS = new Set(['setup', 'check']);
const RUN_ID = process.env.GITHUB_RUN_ID ?? `local-${Date.now()}`;

function env() {
  return {
    gscKey: process.env.GSC_SA_KEY_B64,
    d1: {
      accountId: process.env.CF_ACCOUNT_ID,
      databaseId: process.env.CF_D1_DATABASE_ID,
      token: process.env.CF_D1_TOKEN,
    },
  };
}

async function writeLog(db, entry) {
  await db.query(
    `INSERT INTO sync_log (run_id, task, site_id, date, rows, status, error, started_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [RUN_ID, entry.task, entry.siteId ?? null, entry.date ?? null, entry.rows ?? null,
      entry.status, entry.error ?? null, entry.startedAt],
  );
}

export async function migrate(db) {
  const statements = await loadMigrations();
  for (const sql of statements) await db.query(sql);
  log('Schema klart', { statements: statements.length });
}

// Only domain properties are collected; URL-prefix properties would double count.
export async function discover(db, entries) {
  const readable = entries.filter((e) => e.permissionLevel !== 'siteUnverifiedUser');
  const domains = readable.filter((e) => e.siteUrl.startsWith('sc-domain:'));
  let added = 0;
  for (const e of domains) {
    const { meta } = await db.query(
      'INSERT INTO sites (property) VALUES (?) ON CONFLICT (property) DO NOTHING',
      [e.siteUrl],
    );
    added += meta.changes ?? 0;
  }
  const { rows } = await db.query('SELECT COUNT(*) AS n FROM sites WHERE active = 1');
  log('Sajtlista uppdaterad', {
    domain_properties: domains.length,
    new_sites: added,
    active_sites: rows[0]?.n ?? 0,
    skipped_url_prefix: readable.length - domains.length,
  });
}

export async function check(db, entries, startedAt) {
  const readable = entries.filter((e) => e.permissionLevel !== 'siteUnverifiedUser');
  const tooMuch = readable.filter((e) => e.permissionLevel !== 'siteRestrictedUser');

  const { rows } = await db.query('SELECT property FROM sites WHERE active = 1');
  const visible = new Set(readable.map((e) => e.siteUrl));
  const lost = rows.filter((r) => !visible.has(r.property)).length;

  log('Search Console nås', {
    properties: readable.length,
    restricted: readable.length - tooMuch.length,
    too_much_access: tooMuch.length,
    lost_access: lost,
  });

  if (tooMuch.length > 0) {
    throw new SafeError(
      'Tjänstekontot har mer än begränsad behörighet på minst en property. Ändra till Begränsad i Search Console.',
      `count=${tooMuch.length}`,
    );
  }

  await writeLog(db, { task: 'check', rows: readable.length, status: 'ok', startedAt });
  log('Rad skriven i sync_log');
}

async function main() {
  const task = process.argv[2];
  if (!TASKS.has(task)) throw new SafeError('Okänd uppgift. Använd setup eller check.');

  const startedAt = new Date().toISOString();
  const cfg = env();
  const db = createD1(cfg.d1);
  log('Startar', { task });

  try {
    if (task === 'setup') await migrate(db);

    const key = readServiceAccount(cfg.gscKey);
    const gsc = createGsc(await getAccessToken(key));
    const entries = await gsc.listSites();

    if (task === 'setup') await discover(db, entries);
    await check(db, entries, startedAt);
    log('Klart', { task });
  } catch (err) {
    // Store the full detail in the private database if it is reachable.
    try {
      await writeLog(db, {
        task, status: 'error', startedAt,
        error: `${err.safeMessage ?? err.name}: ${err.detail ?? err.message ?? ''}`.slice(0, 1000),
      });
    } catch { /* D1 itself may be the problem */ }
    throw err;
  }
}

// Run only when executed directly, not when imported by tests.
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    // Never print err.message or a stack: they can contain response bodies.
    console.log(`Fel: ${err.safeMessage ?? 'oväntat fel (detaljer i sync_log om D1 nåddes)'}`);
    process.exit(1);
  });
}
