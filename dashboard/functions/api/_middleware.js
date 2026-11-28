// Runs before every /api/* request.
import { verifyAccess } from '../../lib/auth.js';

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method !== 'GET') return json(405, { error: 'Bara läsning är tillåten' });

  const user = await verifyAccess(request, env);
  if (!user) return json(401, { error: 'Inte inloggad' });
  if (!env.DB) return json(500, { error: 'Databasen är inte kopplad (bindning DB saknas)' });

  try {
    const res = await context.next();
    const out = new Response(res.body, res);
    out.headers.set('cache-control', 'no-store');
    return out;
  } catch {
    // Never return internal details; they could include data.
    return json(500, { error: 'Något gick fel i databasfrågan' });
  }
}
