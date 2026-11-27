// Dates are plain YYYY-MM-DD strings in UTC throughout.

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function today() {
  return new Date().toISOString().slice(0, 10);
}

export function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Inclusive list of dates from `from` to `to`.
export function dateRange(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export function isValidDate(s) {
  return typeof s === 'string' && DATE_RE.test(s) && addDays(s, 0) === s;
}
