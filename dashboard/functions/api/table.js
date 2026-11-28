import { table } from '../../lib/queries.js';
import { parseTableParams } from '../../lib/params.js';

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const body = await table(env.DB, parseTableParams(url.searchParams));
  return Response.json(body);
}
