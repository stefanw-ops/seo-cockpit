// SEO-cockpit dashboard as a Cloudflare Worker with static assets.
//
// Static files in public/ are served by Cloudflare directly. Requests to
// /api/* reach this Worker, which checks the Access login itself and then
// reads from D1 through the DB binding. Nothing here writes to the database.

import { verifyAccess } from '../lib/auth.js';
import { overview, table } from '../lib/queries.js';
import { parseDays, parseTableParams } from '../lib/params.js';

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

const ROUTES = {
  '/api/overview': (db, url) => overview(db, parseDays(url.searchParams.get('days'))),
  '/api/table': (db, url) => table(db, parseTableParams(url.searchParams)),
};

export async function handleApi(request, env, deps = {}) {
  if (request.method !== 'GET') return json(405, { error: 'Bara läsning är tillåten' });

  const user = await verifyAccess(request, env, deps);
  if (!user) return json(401, { error: 'Inte inloggad' });

  const url = new URL(request.url);
  const route = ROUTES[url.pathname];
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
