// Search Console access with a service account, without third-party packages.
// Read-only scope: the service account can never change anything in Search Console.

import { createSign } from 'node:crypto';
import { SafeError, mask } from './log.js';

const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/webmasters/v3';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function b64url(input) {
  return Buffer.from(input).toString('base64url');
}

// The key is stored base64-encoded in one secret, GSC_SA_KEY_B64.
export function readServiceAccount(b64) {
  if (!b64) throw new SafeError('Secret GSC_SA_KEY_B64 saknas');
  let key;
  try {
    key = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  } catch {
    throw new SafeError('GSC_SA_KEY_B64 gick inte att avkoda som base64-kodad JSON');
  }
  if (key.type !== 'service_account' || !key.client_email || !key.private_key) {
    throw new SafeError('GSC_SA_KEY_B64 är inte en nyckel för ett tjänstekonto');
  }
  mask(key.client_email);
  return key;
}

export function buildJwt(key, now = Math.floor(Date.now() / 1000)) {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({
    iss: key.client_email,
    scope: SCOPE,
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600,
  }));
  const input = `${header}.${claims}`;
  const signature = createSign('RSA-SHA256').update(input).sign(key.private_key).toString('base64url');
  return `${input}.${signature}`;
}

export async function getAccessToken(key, fetchImpl = fetch) {
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion: buildJwt(key),
  });
  const res = await fetchImpl(TOKEN_URL, { method: 'POST', body });
  const text = await res.text();
  if (!res.ok) throw new SafeError(`Inloggning mot Google misslyckades (HTTP ${res.status})`, text);
  const token = JSON.parse(text).access_token;
  if (!token) throw new SafeError('Google svarade utan access token', text);
  mask(token);
  return token;
}

// Google access tokens last one hour. A run can last longer, so the token is
// renewed after 45 minutes, and once more if Google still answers 401.
export function tokenProvider(key, fetchImpl = fetch, now = () => Date.now()) {
  let token = null;
  let fetchedAt = 0;
  return async (force = false) => {
    if (force || !token || now() - fetchedAt > 45 * 60_000) {
      token = await getAccessToken(key, fetchImpl);
      fetchedAt = now();
    }
    return token;
  };
}

// `auth` is a token provider, or a plain token string (tests, short tasks).
export function createGsc(auth, fetchImpl = fetch) {
  const getToken = typeof auth === 'function' ? auth : async () => auth;

  async function call(path, init = {}) {
    let res;
    let renewed = false;
    for (let attempt = 0; ; attempt++) {
      const token = await getToken();
      res = await fetchImpl(`${API}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...init.headers },
      });
      if (res.status === 401 && !renewed && typeof auth === 'function') {
        renewed = true;
        await getToken(true);
        continue;
      }
      // Quota (429) and server errors are usually brief: back off and retry.
      if ((res.status === 429 || res.status >= 500) && attempt < 4) {
        await sleep(2000 * 2 ** attempt);
        continue;
      }
      break;
    }
    const text = await res.text();
    if (!res.ok) {
      const err = new SafeError(`Search Console svarade med fel (HTTP ${res.status})`, text);
      err.source = 'gsc';
      err.status = res.status;
      throw err;
    }
    return text ? JSON.parse(text) : {};
  }

  return {
    // All properties the service account has been added to.
    async listSites() {
      const data = await call('/sites');
      return data.siteEntry ?? [];
    },
    // Used from phase 1. dataState "final" is the API default; set explicitly anyway.
    async query(property, body) {
      return call(`/sites/${encodeURIComponent(property)}/searchAnalytics/query`, {
        method: 'POST',
        body: JSON.stringify({ dataState: 'final', ...body }),
      });
    },
  };
}
