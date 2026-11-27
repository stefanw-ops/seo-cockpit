// Minimal Cloudflare D1 client over the REST API.
// The token only needs D1 permissions; see docs/setup.md.

import { SafeError } from './log.js';

export function createD1({ accountId, databaseId, token }, fetchImpl = fetch) {
  if (!accountId || !databaseId || !token) {
    throw new SafeError('Secrets CF_ACCOUNT_ID, CF_D1_DATABASE_ID eller CF_D1_TOKEN saknas');
  }
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;

  async function query(sql, params = []) {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ sql, params }),
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = null; }
    if (!res.ok || !data?.success) {
      throw new SafeError(`D1 svarade med fel (HTTP ${res.status})`, text);
    }
    const first = data.result?.[0] ?? {};
    return { rows: first.results ?? [], meta: first.meta ?? {} };
  }

  return { query };
}
