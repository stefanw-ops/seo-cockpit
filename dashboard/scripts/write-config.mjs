// Build step: writes wrangler.json from build variables set in Cloudflare.
//
// The database id and the Access settings live in the Worker's build
// settings, not in this public repo. The generated file is git-ignored.
//
// Build variables (Settings -> Build -> Variables and secrets):
//   D1_DATABASE_ID      the D1 database id
//   ACCESS_TEAM_DOMAIN  optional: <team>.cloudflareaccess.com, if Cloudflare Access is used
//   ACCESS_AUD          optional: Application Audience (AUD) tag of the Access app
//
// The login password is not a build variable: it is a Worker secret,
// LOGIN_PASSWORD, set under Settings -> Variables and secrets.

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const env = process.env;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEAM = /^[a-z0-9-]+\.cloudflareaccess\.com$/;

export function buildConfig(e) {
  const config = {
    $schema: 'node_modules/wrangler/config-schema.json',
    name: 'seo-cockpit',
    main: 'src/worker.js',
    compatibility_date: '2026-11-01',
    workers_dev: true,
    preview_urls: false,
    assets: { directory: './public', binding: 'ASSETS', run_worker_first: ['/api/*'] },
    observability: { enabled: false },
    // At most 5 login attempts per minute per address.
    ratelimits: [{ name: 'LOGIN_LIMITER', namespace_id: '1001', simple: { limit: 5, period: 60 } }],
    vars: {},
  };
  const notes = [];

  if (UUID.test(e.D1_DATABASE_ID ?? '')) {
    config.d1_databases = [{ binding: 'DB', database_name: 'seo-cockpit', database_id: e.D1_DATABASE_ID }];
  } else notes.push('D1_DATABASE_ID saknas eller har fel format: dashboarden byggs utan databas.');

  if (TEAM.test(e.ACCESS_TEAM_DOMAIN ?? '') && e.ACCESS_AUD) {
    config.vars.ACCESS_TEAM_DOMAIN = e.ACCESS_TEAM_DOMAIN;
    config.vars.ACCESS_AUD = e.ACCESS_AUD;
  }

  return { config, notes };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { config, notes } = buildConfig(env);
  const out = fileURLToPath(new URL('../wrangler.json', import.meta.url));
  writeFileSync(out, `${JSON.stringify(config, null, 2)}\n`);
  // Only fixed texts are printed; the build log never shows ids or tags.
  console.log(`wrangler.json skriven. Databas kopplad: ${config.d1_databases ? 'ja' : 'nej'}. Cloudflare Access: ${config.vars.ACCESS_AUD ? 'ja' : 'nej (inloggning med lösenord)'}.`);
  for (const n of notes) console.log(`Obs: ${n}`);
}
