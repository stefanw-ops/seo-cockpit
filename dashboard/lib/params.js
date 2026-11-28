// Strict parsing of query string parameters. Anything unexpected falls back
// to a safe default; values only ever reach SQL as bound parameters.

export const ALLOWED_DAYS = [7, 28, 90];

export function parseDays(v) {
  const n = Number(v);
  return ALLOWED_DAYS.includes(n) ? n : 28;
}

export function parseTableParams(sp) {
  const kind = sp.get('kind') === 'queries' ? 'queries' : 'pages';
  const siteNum = Number(sp.get('site'));
  const site = Number.isInteger(siteNum) && siteNum > 0 ? siteNum : null;
  const q = (sp.get('q') ?? '').trim().slice(0, 100) || null;
  return { kind, site, q, days: parseDays(sp.get('days')) };
}
