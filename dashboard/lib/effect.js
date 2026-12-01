// How a measured action is judged. Pure functions, used by the API.
//
// The main number is the query's clicks (the action was aimed at a query),
// or the page's when there is no query. A raw before/after difference mixes
// the action with everything else that changed: season, Google updates, the
// site growing. So the "before" clicks are first scaled by how the rest of
// the site changed (the site minus the page), and the effect is what is left:
//
//   expected = before × (rest of site after / rest of site before)
//   net      = after − expected            (per 28 days, shown per month)
//
// When the rest of the site is too small to say anything (under
// MIN_CONTROL_CLICKS in the before period) no adjustment is made.

export const MIN_CONTROL_CLICKS = 20;
export const MIN_NET_CLICKS = 3;     // per 28 days: smaller changes are noise
export const MIN_NET_SHARE = 0.2;    // and the change must be 20 % of the expected
export const MEASURE_DELAY_DAYS = 3; // Search Console data is final after about this long

const MONTH = 30 / 28;
const DAY = 86_400_000;
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

export function afterPeriod(doneAt) {
  const from = addDays(String(doneAt).slice(0, 10), 1);
  return { from, to: addDays(from, 27) };
}

export function judge(baseline, effect) {
  const level = baseline?.query && effect?.query ? 'query' : baseline?.page && effect?.page ? 'page' : null;
  if (!level) return { level: null, verdict: 'unknown' };
  const before = baseline[level];
  const after = effect[level];

  // Rest of the site: whole site minus the page (when known), both periods.
  let siteRatio = null;
  const sb = effect.site?.before; const sa = effect.site?.after;
  if (sb && sa) {
    const restBefore = sb.clicks - (baseline.page?.clicks ?? 0);
    const restAfter = sa.clicks - (effect.page?.clicks ?? 0);
    if (restBefore >= MIN_CONTROL_CLICKS && restAfter >= 0) siteRatio = restAfter / restBefore;
  }

  const expected = before.clicks * (siteRatio ?? 1);
  const net = after.clicks - expected;
  let verdict = 'flat';
  if (Math.abs(net) >= MIN_NET_CLICKS && Math.abs(net) >= MIN_NET_SHARE * Math.max(expected, 1)) {
    verdict = net > 0 ? 'up' : 'down';
  }
  return {
    level,
    verdict,
    before,
    after,
    expected,
    netPerMonth: net * MONTH,
    siteChange: siteRatio == null ? null : siteRatio - 1,
    positionChange: before.position != null && after.position != null ? after.position - before.position : null,
  };
}
