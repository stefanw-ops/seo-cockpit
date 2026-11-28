// SEO-cockpit dashboard as a Cloudflare Worker with static assets.
//
// Static files in public/ are served by Cloudflare directly. Requests to
// /api/* reach this Worker. Data is only served to a signed-in browser:
// either a password session (LOGIN_PASSWORD) or, if configured later, a
// Cloudflare Access login. The database is only read, never written.

import { verifyAccess } from '../lib/auth.js';
import { verifySession, passwordMatches, sessionCookie, clearCookie, loginConfigured } from '../lib/session.js';
import { overview, table, findings, findingContext } from '../lib/queries.js';
import { parseDays, parseTableParams } from '../lib/params.js';

const json = (status, body, extra = {}) => new Response(body === null ? null : JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
});

const READ_ROUTES = {
  '/api/overview': (db, url) => overview(db, parseDays(url.searchParams.get('days'))),
  '/api/table': (db, url) => table(db, parseTableParams(url.searchParams)),
  '/api/findings': (db) => findings(db),
  '/api/finding-context': async (db, url) => {
    const id = Number(url.searchParams.get('id'));
    if (!Number.isInteger(id) || id < 1) return { error: 'Ogiltigt id' };
    return (await findingContext(db, id)) ?? { error: 'Finns inte' };
  },
};

// Requests that change state must come from this site itself.
function sameOrigin(request) {
  const origin = request.headers.get('origin');
  return origin !== null && origin === new URL(request.url).origin;
}

async function isSignedIn(request, env, deps) {
  if (await verifySession(request, env, deps.now)) return true;
  return Boolean(await verifyAccess(request, env, deps));
}

async function login(request, env) {
  if (!sameOrigin(request)) return json(403, { error: 'Fel ursprung' });
  if (!loginConfigured(env)) return json(503, { error: 'Inloggningen är inte inställd ännu (LOGIN_PASSWORD saknas eller är kortare än 16 tecken).' });

  // At most 5 attempts per minute per address (Cloudflare's rate limiter).
  if (env.LOGIN_LIMITER) {
    const ip = request.headers.get('cf-connecting-ip') ?? 'okänd';
    const { success } = await env.LOGIN_LIMITER.limit({ key: `login:${ip}` });
    if (!success) return json(429, { error: 'För många försök. Vänta en minut.' });
  }

  let body;
  try {
    const text = await request.text();
    if (text.length > 2000) return json(400, { error: 'Felaktig begäran' });
    body = JSON.parse(text);
  } catch {
    return json(400, { error: 'Felaktig begäran' });
  }

  if (!(await passwordMatches(env, body?.password))) {
    await new Promise((r) => setTimeout(r, 400));
    return json(401, { error: 'Fel lösenord' });
  }
  return json(204, null, { 'set-cookie': await sessionCookie(env) });
}

export async function handleApi(request, env, deps = {}) {
  const url = new URL(request.url);

  if (url.pathname === '/api/login') {
    return request.method === 'POST' ? login(request, env) : json(405, { error: 'Fel metod' });
  }
  if (url.pathname === '/api/logout') {
    if (request.method !== 'POST' || !sameOrigin(request)) return json(405, { error: 'Fel metod' });
    return json(204, null, { 'set-cookie': clearCookie() });
  }

  if (request.method !== 'GET') return json(405, { error: 'Bara läsning är tillåten' });
  if (!(await isSignedIn(request, env, deps))) return json(401, { error: 'Inte inloggad' });

  const route = READ_ROUTES[url.pathname];
  if (!route) return json(404, { error: 'Finns inte' });
  if (!env.DB) return json(500, { error: 'Databasen är inte kopplad (bindning DB saknas)' });

  try {
    return json(200, await route(env.DB, url));
  } catch {
    // Never return internal details; they could include data.
    return json(500, { error: 'Något gick fel i databasfrågan' });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return handleApi(request, env);
    return env.ASSETS.fetch(request);
  },
};
