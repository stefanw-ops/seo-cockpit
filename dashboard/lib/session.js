// Password login with a signed session cookie.
//
// The password is a Worker secret, LOGIN_PASSWORD, set in the Cloudflare
// dashboard. Sessions are signed with a key derived from that password, so
// changing the password logs every browser out. Nothing is stored server-side.

export const COOKIE = 'cockpit_session';
export const MIN_PASSWORD_LENGTH = 16;
const SESSION_DAYS = 30;
const enc = new TextEncoder();

const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export function loginConfigured(env) {
  return typeof env.LOGIN_PASSWORD === 'string' && env.LOGIN_PASSWORD.length >= MIN_PASSWORD_LENGTH;
}

async function hmacKey(raw) {
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

// Session key = HMAC(password, fixed label): never the password itself.
async function sessionKey(password) {
  const derived = await crypto.subtle.sign('HMAC', await hmacKey(enc.encode(password)), enc.encode('seo-cockpit-session-v1'));
  return hmacKey(derived);
}

// Constant-time comparison of two strings via their HMAC digests.
export async function passwordMatches(env, given) {
  if (!loginConfigured(env) || typeof given !== 'string' || given.length > 1000) return false;
  const k = await hmacKey(crypto.getRandomValues(new Uint8Array(32)));
  const a = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(given)));
  const b = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(env.LOGIN_PASSWORD)));
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function sessionCookie(env, now = Date.now()) {
  const exp = Math.floor(now / 1000) + SESSION_DAYS * 86400;
  const payload = `v1.${exp}`;
  const sig = b64url(await crypto.subtle.sign('HMAC', await sessionKey(env.LOGIN_PASSWORD), enc.encode(payload)));
  return `${COOKIE}=${payload}.${sig}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}`;
}

export const clearCookie = () => `${COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`;

function readCookie(request) {
  const header = request.headers.get('cookie') ?? '';
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === COOKIE) return rest.join('=');
  }
  return null;
}

export async function verifySession(request, env, now = Date.now()) {
  try {
    if (!loginConfigured(env)) return false;
    const value = readCookie(request);
    if (!value) return false;
    const parts = value.split('.');
    if (parts.length !== 3 || parts[0] !== 'v1') return false;
    const exp = Number(parts[1]);
    if (!Number.isInteger(exp) || exp < Math.floor(now / 1000)) return false;
    const sigBytes = Uint8Array.from(atob(parts[2].replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    return await crypto.subtle.verify('HMAC', await sessionKey(env.LOGIN_PASSWORD), sigBytes, enc.encode(`v1.${exp}`));
  } catch {
    return false;
  }
}
