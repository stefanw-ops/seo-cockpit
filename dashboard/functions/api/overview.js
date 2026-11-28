import { overview } from '../../lib/queries.js';
import { parseDays } from '../../lib/params.js';

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const body = await overview(env.DB, parseDays(url.searchParams.get('days')));
  return Response.json(body);
}
