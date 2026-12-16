// Entry point: node src/cli.js <task>
//
//   sync   Nightly run: update the schema, pick up new properties, check access,
//          then collect missing days within today's write budget, measure the
//          effect of actions marked done four weeks ago, and analyse weekly.
//   setup  Update the schema, pick up new properties, check access.
//   check  Log in to Search Console and D1, verify read-only access.
//   redo   Fetch one day again for every site (REDO_DATE=YYYY-MM-DD).
//          Used to prove that a re-run creates no duplicates.
//   analyze  Measure due actions and compute this week's findings now
//          (normally done by each sync and the first sync of each week).
//   bing   Collect Bing Webmaster Tools weeks now (normally part of sync).
//          With REDO_DATE=<week date> that week is stored again.
//   probe  Diagnostics for one site and day (PROBE_SITE, REDO_DATE): stores
//          per-page totals for several dimension sets in the probe table.

import { log, SafeError } from './log.js';
import { readServiceAccount, tokenProvider, createGsc } from './gsc.js';
import { createD1 } from './d1.js';
import { loadMigrations } from './migrate.js';
import { runSync } from './sync.js';
import { fetchDay, storeDay } from './collect.js';
import { isValidDate } from './dates.js';
import { probe } from './probe.js';
import { runAnalysis, maybeAnalyze } from './analyze.js';
import { measureActions } from './measure.js';
import { today } from './dates.js';
import { bingConfigured, bingTokenProvider, createBing, collectBing } from './bing.js';

const TASKS = new Set(['sync', 'setup', 'check', 'redo', 'probe', 'analyze', 'bing']);
const RUN_ID = process.env.GITHUB_RUN_ID ?? `local-${Date.now()}`;

function env() {
  return {
    gscKey: process.env.GSC_SA_KEY_B64,
    d1: {
      accountId: process.env.CF_ACCOUNT_ID,
      databaseId: process.env.CF_D1_DATABASE_ID,
      token: process.env.CF_D1_TOKEN,
    },
    budget: Number(process.env.D1_WRITE_BUDGET) || 80000,
    maxMinutes: Number(process.env.MAX_MINUTES) || 150,
    redoDate: process.env.REDO_DATE,
    probeSite: Number(process.env.PROBE_SITE),
    bing: {
      clientId: process.env.BING_CLIENT_ID,
      clientSecret: process.env.BING_CLIENT_SECRET,
      refreshToken: process.env.BING_REFRESH_TOKEN,
    },
  };
}

export function makeWriteLog(db) {
  return async (entry) => {
    await db.query(
      `INSERT INTO sync_log (run_id, task, site_id, date, rows, status, error, started_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [RUN_ID, entry.task, entry.siteId ?? null, entry.date ?? null, entry.rows ?? null,
        entry.status, entry.error ? String(entry.error).slice(0, 1000) : null,
        entry.startedAt, new Date().toISOString()],
    );
  };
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

export async function check(db, entries, startedAt, writeLog = makeWriteLog(db)) {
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

  await writeLog({ task: 'check', rows: readable.length, status: 'ok', startedAt });
  log('Rad skriven i sync_log');
}

export async function redo(db, gsc, date, writeLog) {
  if (!isValidDate(date)) throw new SafeError('REDO_DATE måste vara ett datum, ÅÅÅÅ-MM-DD');
  const { rows: sites } = await db.query('SELECT id, property FROM sites WHERE active = 1 ORDER BY id');
  let total = 0;
  for (const site of sites) {
    const startedAt = new Date().toISOString();
    const day = await fetchDay(gsc, site.property, date);
    await storeDay(db, site.id, date, day, new Date().toISOString());
    await writeLog({ task: 'redo', siteId: site.id, date, rows: day.pages.length + day.queries.length,
      status: 'ok', startedAt });
    total += day.pages.length + day.queries.length;
  }
  log('Omkörning klar', { sites: sites.length, rows: total, rows_written: db.stats.rowsWritten });
}

// Bing is optional: without its secrets it is skipped, and a Bing failure is
// logged without failing the Google collection. With `strict` (the bing task)
// a failure fails the run, so it shows in Actions.
export async function runBing(db, cfg, writeLog, { strict = false, redoWeek = null } = {}) {
  if (!bingConfigured()) {
    if (strict) throw new SafeError('Secrets BING_CLIENT_ID, BING_CLIENT_SECRET eller BING_REFRESH_TOKEN saknas');
    log('Bing hoppades över, inga secrets');
    return null;
  }
  const startedAt = new Date().toISOString();
  try {
    const bing = createBing(bingTokenProvider(cfg.bing));
    return await collectBing(db, bing, { budget: cfg.budget, writeLog, redoWeek });
  } catch (err) {
    log('Bing misslyckades');
    await writeLog({ task: 'bing', status: 'error', startedAt,
      error: `${err.safeMessage ?? err.name}: ${err.detail ?? err.message ?? ''}` });
    if (strict) throw err;
    return null;
  }
}

async function main() {
  const task = process.argv[2];
  if (!TASKS.has(task)) throw new SafeError('Okänd uppgift. Använd sync, setup, check, redo, probe, analyze eller bing.');

  const startedAt = new Date().toISOString();
  const cfg = env();
  const db = createD1(cfg.d1);
  const writeLog = makeWriteLog(db);
  log('Startar', { task });

  try {
    if (['sync', 'setup', 'probe', 'analyze', 'bing'].includes(task)) await migrate(db);

    const key = readServiceAccount(cfg.gscKey);
    const auth = tokenProvider(key);
    await auth();   // fail early if the login does not work
    const gsc = createGsc(auth);
    const entries = await gsc.listSites();

    if (task === 'sync' || task === 'setup') await discover(db, entries);
    await check(db, entries, startedAt, writeLog);

    if (task === 'sync') {
      await runSync(db, gsc, { budget: cfg.budget, maxMinutes: cfg.maxMinutes, writeLog });
      await runBing(db, cfg, writeLog);
      await measureActions(db);
      await maybeAnalyze(db, today());
    }
    if (task === 'analyze') { await measureActions(db); await runAnalysis(db); }
    if (task === 'redo') await redo(db, gsc, cfg.redoDate, writeLog);
    if (task === 'bing') {
      if (cfg.redoDate && !isValidDate(cfg.redoDate)) throw new SafeError('REDO_DATE måste vara ett datum, ÅÅÅÅ-MM-DD');
      await runBing(db, cfg, writeLog, { strict: true, redoWeek: cfg.redoDate || null });
    }
    if (task === 'probe') await probe(db, gsc, cfg.probeSite, cfg.redoDate, RUN_ID);
    log('Klart', { task });
  } catch (err) {
    // Store the full detail in the private database if it is reachable.
    try {
      await writeLog({
        task, status: 'error', startedAt,
        error: `${err.safeMessage ?? err.name}: ${err.detail ?? err.message ?? ''}`,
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
