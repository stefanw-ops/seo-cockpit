// Minimal Cloudflare D1 client over the REST API.
// The token only needs D1 permissions; see docs/setup.md.

import { SafeError } from './log.js';

export function createD1({ accountId, databaseId, token }, fetchImpl = fetch) {
  if (!accountId || !databaseId || !token) {
    throw new SafeError('Secrets CF_ACCOUNT_ID, CF_D1_DATABASE_ID eller CF_D1_TOKEN saknas');
  }
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
  const stats = { rowsWritten: 0, rowsRead: 0, queries: 0 };

  async function query(sql, params = []) {
    let res;
    for (let attempt = 0; ; attempt++) {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ sql, params }),
      });
      // Retry brief overloads and the API's request-rate limit (honouring
      // Retry-After). Other 4xx errors, including the daily limit, are final.
      if ((res.status >= 500 || res.status === 429) && attempt < 3) {
        const retryAfter = Number(res.headers?.get?.('retry-after')) || 0;
        await new Promise((r) => setTimeout(r, Math.max(retryAfter * 1000, 5000 * 2 ** attempt)));
        continue;
      }
      break;
    }
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = null; }
    if (!res.ok || !data?.success) {
      const err = new SafeError(`D1 svarade med fel (HTTP ${res.status})`, text);
      err.source = 'd1';
      err.status = res.status;
      throw err;
    }
    const first = data.result?.[0] ?? {};
    const meta = first.meta ?? {};
    stats.rowsWritten += meta.rows_written ?? 0;
    stats.rowsRead += meta.rows_read ?? 0;
    stats.queries += 1;
    return { rows: first.results ?? [], meta };
  }

  return { query, stats };
}
