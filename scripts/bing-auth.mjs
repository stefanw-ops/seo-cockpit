// One-time Bing Webmaster Tools sign-in, run on Stefan's own computer.
//
//   node scripts/bing-auth.mjs
//
// Asks for the OAuth client's id and secret (the secret is not shown while
// typed), opens Bing's consent page with read-only access (webmaster.read),
// and exchanges the returned code for a refresh token. If the GitHub CLI is
// signed in, the three values go straight into the repository's secrets
// without being printed. Otherwise they are printed once, for pasting into
// GitHub by hand. Nothing is written to disk.

import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const REDIRECT = 'https://seo-cockpit.seo-cockpit-517.workers.dev/bing/callback';
const AUTHORIZE = 'https://www.bing.com/webmasters/oauth/authorize';
const TOKEN = 'https://www.bing.com/webmasters/oauth/token';
const API = 'https://www.bing.com/webmaster/api.svc/json';
const REPO = 'stefanw-ops/seo-cockpit';

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      rl._writeToOutput = (s) => { if (s.startsWith(question)) rl.output.write(question); };
    }
    rl.question(question, (answer) => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(answer.trim()); });
  });
}

function openInBrowser(url) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  return spawnSync(cmd, args, { stdio: 'ignore' }).status === 0;
}

const clientId = await ask('Client ID: ');
const clientSecret = await ask('Client Secret (syns inte när du skriver): ', { hidden: true });
if (!clientId || !clientSecret) { console.error('Både Client ID och Client Secret behövs.'); process.exit(1); }

const state = randomBytes(16).toString('hex');
const authUrl = `${AUTHORIZE}?${new URLSearchParams({
  response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, scope: 'webmaster.read', state,
})}`;
console.log('\nGodkänn läsåtkomst i webbläsaren.');
if (!openInBrowser(authUrl)) console.log(`Öppna den här adressen:\n${authUrl}\n`);

const back = await ask('\nKlistra in hela adressen du hamnade på: ');
let params;
try { params = new URL(back).searchParams; } catch { console.error('Det där var ingen adress.'); process.exit(1); }
if (params.get('error')) { console.error(`Bing svarade: ${params.get('error')}`); process.exit(1); }
if (params.get('state') && params.get('state') !== state) { console.error('Adressen hör inte till den här inloggningen. Börja om.'); process.exit(1); }
const code = params.get('code');
if (!code) { console.error('Adressen innehöll ingen kod. Börja om.'); process.exit(1); }

const res = await fetch(TOKEN, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: REDIRECT, grant_type: 'authorization_code' }),
});
const tokens = await res.json().catch(() => ({}));
if (!res.ok || !tokens.refresh_token) {
  console.error(`Bytet mot token misslyckades (HTTP ${res.status}${tokens.error ? `, ${tokens.error}` : ''}). Koden gäller bara i 5 minuter: börja om.`);
  process.exit(1);
}

// Check that the token works, and show only a count.
const sites = await fetch(`${API}/GetUserSites`, { headers: { Authorization: `Bearer ${tokens.access_token}` } });
const body = await sites.json().catch(() => ({}));
const list = Array.isArray(body.d) ? body.d : [];
const verified = list.filter((s) => s.IsVerified !== false).length;
console.log(`\nInloggningen fungerar. Kontot har ${list.length} sajter, varav ${verified} verifierade.`);

const values = { BING_CLIENT_ID: clientId, BING_CLIENT_SECRET: clientSecret, BING_REFRESH_TOKEN: tokens.refresh_token };
const gh = spawnSync('gh', ['auth', 'status'], { stdio: 'ignore' });
if (gh.status === 0) {
  for (const [name, value] of Object.entries(values)) {
    const r = spawnSync('gh', ['secret', 'set', name, '--repo', REPO], { input: value, stdio: ['pipe', 'ignore', 'inherit'] });
    if (r.status !== 0) { console.error(`Kunde inte spara ${name}.`); process.exit(1); }
  }
  console.log(`Klart: de tre hemligheterna är sparade i ${REPO}. Inget har skrivits ut.`);
} else {
  console.log('\nGitHub CLI är inte inloggad, så lägg in de här tre som repository secrets');
  console.log(`(github.com/${REPO} → Settings → Secrets and variables → Actions → New repository secret):\n`);
  for (const [name, value] of Object.entries(values)) console.log(`${name}\n${value}\n`);
  console.log('Rensa terminalen efteråt (Cmd+K i Terminal på Mac).');
}
