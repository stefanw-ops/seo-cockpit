// Verifies the Cloudflare Access token on every API request.
//
// Access sits in front of the whole site, but the API checks the token itself
// as well, so data is never served if Access is switched off or misconfigured.
// It fails closed: missing settings, a missing token or any doubt -> refused.

const TEAM_RE = /^[a-z0-9-]+\.cloudflareaccess\.com$/;
let jwksCache = { team: null, keys: null, fetchedAt: 0 };

function b64urlBytes(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function b64urlJson(s) {
  return JSON.parse(new TextDecoder().decode(b64urlBytes(s)));
}

async function getKeys(team, fetchImpl, now) {
  if (jwksCache.team === team && jwksCache.keys && now - jwksCache.fetchedAt < 3600_000) {
    return jwksCache.keys;
  }
  const res = await fetchImpl(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error('certs');
  const { keys } = await res.json();
  jwksCache = { team, keys, fetchedAt: now };
  return keys;
}

// Returns the user's e-mail on success, or null.
export async function verifyAccess(request, env, { fetchImpl = fetch, now = Date.now() } = {}) {
  try {
    const team = env.ACCESS_TEAM_DOMAIN;
    const aud = env.ACCESS_AUD;
    if (!team || !aud || !TEAM_RE.test(team)) return null;

    const token = request.headers.get('cf-access-jwt-assertion');
    if (!token) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [h, p, s] = parts;
    const header = b64urlJson(h);
    const payload = b64urlJson(p);
    if (header.alg !== 'RS256' || !header.kid) return null;

    const jwk = (await getKeys(team, fetchImpl, now)).find((k) => k.kid === header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey(
      'jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'],
    );
    const ok = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5', key, b64urlBytes(s), new TextEncoder().encode(`${h}.${p}`),
    );
    if (!ok) return null;

    const t = Math.floor(now / 1000);
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!auds.includes(aud)) return null;
    if (payload.iss !== `https://${team}`) return null;
    if (typeof payload.exp !== 'number' || payload.exp < t) return null;
    if (typeof payload.nbf === 'number' && payload.nbf > t + 60) return null;
    return payload.email ?? 'okänd';
  } catch {
    return null;
  }
}

// For tests only.
export function _resetKeyCache() {
  jwksCache = { team: null, keys: null, fetchedAt: 0 };
}
