// SEO-cockpit dashboard. Plain JavaScript, no dependencies.
import { buildPrompt } from './prompt.js';
// Everything from the API is written with textContent: queries and URLs come
// from Google and are never treated as HTML.

const nf = new Intl.NumberFormat('sv-SE');
const pf = new Intl.NumberFormat('sv-SE', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
const df = new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const COLORS = { up: 'var(--up)', down: 'var(--down)', flat: 'var(--flat)' };

const state = { followup: null, days: 28, kind: 'pages', site: '', q: '', sort: 'clicks', dir: -1, rows: [], findings: null, showAll: false, actionSort: 'value', actionSite: '' };

const $ = (id) => document.getElementById(id);
function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k === 'style') n.style.cssText = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const c of children) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
}

class AuthError extends Error {}

async function api(path) {
  const res = await fetch(path, { credentials: 'same-origin', headers: { accept: 'application/json' } });
  const body = await res.json().catch(() => ({}));
  if (res.status === 401) throw new AuthError(body.error || 'Inte inloggad');
  if (!res.ok) throw new Error(body.error || `Fel ${res.status}`);
  return body;
}

function showLogin(message = '') {
  document.body.classList.add('logged-out');
  $('app').hidden = true; $('logout').hidden = true; $('login').hidden = false;
  $('login-msg').textContent = message;
  $('password').focus();
}

function showApp() {
  document.body.classList.remove('logged-out');
  $('login').hidden = true; $('app').hidden = false; $('logout').hidden = false;
}

async function submitLogin(e) {
  e.preventDefault();
  const btn = e.submitter ?? document.querySelector('#login-form button');
  btn.disabled = true; $('login-msg').textContent = 'Loggar in…';
  try {
    const res = await fetch('/api/login', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: $('password').value }),
    });
    if (res.status === 204) { $('password').value = ''; await start(); return; }
    const body = await res.json().catch(() => ({}));
    $('login-msg').textContent = body.error || `Fel ${res.status}`;
  } catch {
    $('login-msg').textContent = 'Kunde inte nå servern.';
  } finally {
    btn.disabled = false;
  }
}

async function logout() {
  await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
  showLogin('Du är utloggad.');
}

const fmtDate = (d) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString('sv-SE', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '–');
const fmtPos = (v) => (v == null ? '–' : df.format(v));
const fmtCtr = (v) => (v == null ? '–' : pf.format(v));

// Change vs previous period. For position, lower is better.
const SHORT = { text: 'för kort historik', color: COLORS.flat };

function change(cur, prev, { lowerIsBetter = false, asPoints = false, comparable = true } = {}) {
  if (!comparable) return SHORT;
  if (cur == null || prev == null) return { text: 'ingen jämförelse', color: COLORS.flat };
  if (asPoints) {
    const diff = cur - prev;
    if (Math.abs(diff) < 0.05) return { text: 'oförändrad mot föregående period', color: COLORS.flat };
    const better = lowerIsBetter ? diff < 0 : diff > 0;
    return { text: `${better ? '▲' : '▼'} ${diff > 0 ? '+' : '−'}${df.format(Math.abs(diff))} mot föregående`, color: better ? COLORS.up : COLORS.down };
  }
  if (prev === 0) return cur === 0 ? { text: 'ingen trafik under perioden', color: COLORS.flat } : { text: 'ny mot föregående period', color: COLORS.up };
  const pct = (cur - prev) / prev;
  if (Math.abs(pct) < 0.005) return { text: 'oförändrat mot föregående period', color: COLORS.flat };
  return { text: `${pct > 0 ? '▲ +' : '▼ −'}${Math.round(Math.abs(pct) * 100)} % mot föregående`, color: pct > 0 ? COLORS.up : COLORS.down };
}

function ctrChange(cur, prev, comparable = true) {
  if (!comparable) return SHORT;
  if (cur == null || prev == null) return { text: 'ingen jämförelse', color: COLORS.flat };
  const diff = (cur - prev) * 100;
  if (Math.abs(diff) < 0.05) return { text: 'oförändrad mot föregående period', color: COLORS.flat };
  return { text: `${diff > 0 ? '▲ +' : '▼ −'}${df.format(Math.abs(diff))} p.e.`, color: diff > 0 ? COLORS.up : COLORS.down };
}

function sparkline(values, color, w = 96, h = 34) {
  const max = Math.max(1, ...values);
  const step = values.length > 1 ? (w - 4) / (values.length - 1) : 0;
  const pts = values.map((v, i) => `${(2 + i * step).toFixed(1)},${(h - 3 - (v / max) * (h - 6)).toFixed(1)}`).join(' ');
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', w); svg.setAttribute('height', h); svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('aria-hidden', 'true');
  const line = document.createElementNS(ns, 'polyline');
  line.setAttribute('points', pts); line.setAttribute('fill', 'none'); line.style.stroke = color;
  line.setAttribute('stroke-width', '2'); line.setAttribute('stroke-linecap', 'round'); line.setAttribute('stroke-linejoin', 'round');
  svg.append(line);
  return svg;
}

function showNotice(text) {
  const n = $('notice');
  if (!text) { n.hidden = true; n.textContent = ''; return; }
  n.hidden = false; n.textContent = text;
}

const fmtTime = (iso) => new Date(iso).toLocaleString('sv-SE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function nextMonday() {
  const d = new Date(); d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + (((8 - d.getDay()) % 7) || 7));
  return d.toLocaleDateString('sv-SE', { weekday: 'short', day: 'numeric', month: 'short' });
}

function renderStatus(o, stale) {
  const st = o.status ?? {};
  const rows = [
    ['Senaste synk', o.lastSync?.finished_at ? fmtTime(o.lastSync.finished_at) : 'ingen än'],
    ['Data t.o.m.', o.through ? fmtDate(o.through) : '–'],
    ['Sajter med data senaste dagen', `${nf.format(st.sitesWithLatestDay ?? 0)} / ${nf.format(st.activeSites ?? 0)}`],
    ['Dagar kvar att hämta', nf.format(o.lastSync?.days_left ?? 0)],
    ['Nästa analys', nextMonday()],
  ];
  const list = $('status'); list.replaceChildren();
  for (const [k, v] of rows) list.append(el('div', { class: 'status-row' }, el('dt', {}, k), el('dd', {}, v)));
  const used = st.writesToday ?? 0; const budget = st.writeBudget ?? 80000;
  const pctUsed = Math.min(100, Math.round((used / budget) * 100));
  list.append(el('div', {},
    el('div', { class: 'status-row' }, el('dt', {}, 'D1-skrivningar i dag'), el('dd', {}, `${nf.format(used)} / ${nf.format(budget)}`)),
    el('div', { class: 'meter', role: 'img', 'aria-label': `${pctUsed} procent av dagens skrivbudget` }, el('span', { style: `width:${Math.max(pctUsed, 1)}%` }))));
  const ok = !stale && !(o.lastSync?.errors > 0);
  $('status-ok').textContent = ok ? '● allt ok' : '● kontrollera';
  $('status-ok').style.color = ok ? 'var(--up)' : 'var(--down)';
}

function renderMeta(o) {
  $('through').textContent = o.through ? `${o.days}D · T.O.M. ${fmtDate(o.through).toUpperCase()}` : '';
  const pill = $('sync-pill');
  if (o.lastSync?.finished_at) {
    const t = new Date(o.lastSync.finished_at);
    pill.hidden = false;
    pill.textContent = `SYNK ${t.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' })}`;
  }

  // Alarm from the plan: warn when the nightly sync is more than two days old.
  const age = o.lastSync?.finished_at ? Date.now() - Date.parse(o.lastSync.finished_at) : Infinity;
  const stale = age > 2 * 86_400_000;
  pill.classList.toggle('is-warn', stale || o.lastSync?.errors > 0);
  renderStatus(o, stale);
  if (stale) {
    showNotice('Senaste synken är mer än två dygn gammal. GitHub kan ha stängt av det schemalagda jobbet: öppna Actions i repot och kör sync manuellt.');
  } else if (o.lastSync?.errors > 0) {
    showNotice(`Senaste synken hade ${o.lastSync.errors} fel. Detaljerna finns i sync_log i databasen, och dagarna hämtas igen nästa natt.`);
  } else showNotice('');
}

function renderKpis(o) {
  const box = $('kpis'); box.replaceChildren();
  if (!o.totals) { box.append(el('div', { class: 'empty' }, 'Ingen data ännu.')); return; }
  const c = o.totals.current; const p = o.totals.previous; const cmp = o.totals.comparable;
  const sum = (key) => o.sites.reduce((acc, s) => s[key].map((v, i) => (acc[i] ?? 0) + v), []);
  const items = [
    ['Klick', nf.format(c.clicks), change(c.clicks, p.clicks, { comparable: cmp }), sum('daily')],
    ['Visningar', nf.format(c.impressions), change(c.impressions, p.impressions, { comparable: cmp }), sum('dailyImpressions')],
    ['CTR', fmtCtr(c.ctr), ctrChange(c.ctr, p.ctr, cmp)],
    ['Snittposition', fmtPos(c.position), change(c.position, p.position, { lowerIsBetter: true, asPoints: true, comparable: cmp })],
  ];
  if (state.findings?.analysis) {
    const f = state.findings;
    items.push(['Öppna åtgärder', nf.format(f.total), { text: `vecka ${f.analysis.week.split('-W')[1]}`, color: COLORS.flat }]);
    items.push(['Möjliga klick/mån', `+${nf.format(f.totalValue)}`, { text: 'om alla genomförs', color: COLORS.flat }, null, true]);
  }
  for (const [label, value, ch, series, accent] of items) {
    box.append(el('div', { class: 'kpi' },
      el('div', { class: 'kpi-label' }, label),
      el('div', { class: `kpi-value num${accent ? ' is-accent' : ''}` }, value),
      el('div', { class: 'kpi-foot' },
        el('span', { class: 'kpi-note', style: `color:${ch.color}`, title: 'mot föregående period' }, ch.text.replace(' mot föregående', '')),
        ...(series && series.some((v) => v > 0) ? [sparkline(series, 'var(--accent)', 64, 22)] : []))));
  }
}

function renderSites(o) {
  const box = $('sites'); box.replaceChildren();
  const select = $('site');
  const keep = select.value;
  select.replaceChildren(el('option', { value: '' }, 'Alla sajter'));
  for (const s of o.sites) select.append(el('option', { value: String(s.id) }, s.name));
  select.value = keep;

  if (!o.sites.length) { box.append(el('div', { class: 'empty' }, 'Inga sajter ännu.')); return; }
  for (const s of o.sites) {
    const ch = s.impressions === 0 ? change(0, 0) : change(s.clicks, s.prevClicks, { comparable: s.comparable });
    const hasClicks = s.daily.some((v) => v > 0);
    const series = hasClicks ? s.daily : s.dailyImpressions;
    const trend = s.impressions === 0 ? '–' : !s.comparable ? 'ny' : ch.text.split(' mot ')[0];
    const count = openCount(s.id);
    box.append(el('button', {
      type: 'button', class: 'site', 'aria-label': `Visa sidor för ${s.name}`,
      onclick: () => { state.site = String(s.id); $('site').value = state.site; loadTable(); $('utforska').scrollIntoView({ behavior: 'smooth' }); },
    },
    el('span', { class: 'site-name', title: s.name }, s.name),
    ...(count ? [el('span', { class: 'site-count' }, `${count} åtg`)] : []),
    sparkline(series, s.impressions === 0 ? 'var(--flat)' : ch.color, 56, 22),
    el('span', { class: 'site-clicks' }, nf.format(s.clicks)),
    el('span', { class: 'site-trend', style: `color:${s.comparable ? ch.color : 'var(--flat)'}` }, trend)));
  }
}

const typeLabel = (f) => (f.evidence?.reason === 'no_place' ? 'Saknar ort' : TYPE_LABEL[f.type]);
const TYPE_LABEL = { near_top3: 'Nära topp 3', low_ctr: 'Låg CTR', broad: 'Bred sökfråga' };
const openCount = (siteId) => state.findings?.items.filter((f) => f.siteId === siteId).length ?? 0;
const shortDate = (d) => fmtDate(d);

// A place page shares its layout with the others, so they are reviewed too.
const placesNote = (e) => (e.places ? ` Sidan är en av ${nf.format(e.places.count)} ortssidor med samma upplägg: undersök om även de övriga ska ändras.` : '');

function describe(f) {
  const e = f.evidence;
  const q = `”${f.query}”`;
  if (f.type === 'broad' && e.reason === 'no_place') {
    const hub = pathOf(e.hub_url ?? '');
    const current = pathOf(e.current_page ?? '');
    return {
      title: `${q} nämner ingen ort men visas för ${current}`,
      text: e.hub_exists
        ? `Undersök: ${hub} finns redan utan ort. Kontrollera om den svarar på sökfrågan, stärk den i så fall och länka dit från ortssidorna.`
        : `Undersök: behövs en sida utan ort, till exempel ${hub}? Kontrollera först om en sådan redan finns på sajten och vad Google visar för sökfrågan.`,
      evidence: `${nf.format(e.pages)} ${e.pages === 1 ? 'sida' : 'sidor'} visas för sökfrågan, snittplats ${fmtPos(e.position)}, ${nf.format(e.impressions)} visningar och ${nf.format(e.clicks)} klick. På plats ${e.target_position} väntas ${fmtCtr(e.expected_ctr_at_target)} CTR enligt din kurva.`,
    };
  }
  if (f.type === 'broad' && e.reason === 'narrow_page') {
    const hub = pathOf(e.hub_url ?? '');
    const current = pathOf(e.current_page ?? '');
    return {
      title: `${q} är bredare än ${current}: rikta den mot ${hub}`,
      text: e.hub_exists
        ? `Förslag: gör ${hub} till sidan för sökfrågan. Bygg ut den så att den svarar på den breda frågan, och länka dit från ${current} och syskonsidorna.`
        : `Förslag: skapa en översiktssida på ${hub} som svarar på den breda frågan och länkar vidare till undersidorna.`,
      evidence: `Sökfrågan nämner inte det som gör ${current} specifik. I dag visas den sidan på plats ${fmtPos(e.position)} med ${nf.format(e.impressions)} visningar och ${nf.format(e.clicks)} klick. På plats ${e.target_position} väntas ${fmtCtr(e.expected_ctr_at_target)} CTR enligt din kurva.`,
    };
  }
  if (f.type === 'broad' && e.reason === 'entity') {
    const hub = pathOf(e.hub_url ?? '');
    const examples = (e.examples ?? []).map(pathOf).join(', ');
    return {
      title: `${q} visas för ${nf.format(e.pages)} sidor om ${e.entity}, snittplats ${fmtPos(e.position)}`,
      text: e.hub_exists
        ? `Förslag: gör ${hub} till samlingssidan för ${e.entity} och låt den svara på sökfrågan för alla platser, och länka dit från de enskilda sidorna.`
        : `Förslag: skapa en samlingssida för ${e.entity} på ${hub} som svarar på sökfrågan för alla platser (till exempel i en tabell), och länka dit från de enskilda sidorna.`,
      evidence: `${nf.format(e.impressions)} visningar, ${nf.format(e.clicks)} klick. Ingen enskild sida har hälften av visningarna (största: ${fmtCtr(e.main_share)}). Till exempel ${examples}. På plats ${e.target_position} väntas ${fmtCtr(e.expected_ctr_at_target)} CTR enligt din kurva.`,
    };
  }
  if (f.type === 'broad') {
    const hub = pathOf(e.hub_url ?? '');
    const examples = (e.examples ?? []).map(pathOf).join(', ');
    return {
      title: `${q} visas för ${nf.format(e.pages)} sidor, flest under ${hub}, snittplats ${fmtPos(e.position)}`,
      text: e.hub_exists
        ? `Förslag: gör ${hub} till sidan för sökfrågan. Bygg ut den så att den svarar på den breda frågan, och länka dit från undersidorna med en länktext som matchar sökfrågan.`
        : `Förslag: skapa en översiktssida på ${hub} som svarar på den breda frågan och länkar vidare till undersidorna, och länka dit från dem.`,
      evidence: `${nf.format(e.impressions)} visningar, ${nf.format(e.clicks)} klick. Ingen sida har hälften av visningarna (största: ${fmtCtr(e.main_share)}). Till exempel ${examples}. På plats ${e.target_position} väntas ${fmtCtr(e.expected_ctr_at_target)} CTR enligt din kurva.`,
    };
  }
  if (f.type === 'near_top3') {
    const shared = e.pages > 1 && e.pages <= 3 ? ` ${e.pages} sidor delar på sökfrågan, vilket kan hålla nere placeringen: överväg att samla innehållet på huvudsidan.` : '';
    return {
      title: `${q} ligger på plats ${fmtPos(e.position)} med ${nf.format(e.impressions)} visningar`,
      text: `Förslag: stärk sidan för sökfrågan. Jämför med sidorna på plats 1–3, täck det de svarar på som sidan saknar, och länka hit från närliggande sidor på sajten.${shared}${placesNote(e)}`,
      evidence: `På plats ${e.target_position} väntas ${fmtCtr(e.expected_ctr_at_target)} CTR enligt din kurva, i dag ${fmtCtr(e.ctr)} (${nf.format(e.clicks)} klick).`,
    };
  }
  return {
    title: `${q}: plats ${fmtPos(e.position)} men bara ${fmtCtr(e.ctr)} CTR (väntat cirka ${fmtCtr(e.expected_ctr)})`,
    text: `Förslag: skriv om titel och metabeskrivning så att de tydligare matchar ${q} och lockar till klick, till exempel med pris, antal eller ort.${placesNote(e)}`,
    evidence: `${nf.format(e.impressions)} visningar och ${nf.format(e.clicks)} klick. På plats ${fmtPos(e.position)} väntas ${fmtCtr(e.expected_ctr)} CTR enligt din kurva.`,
  };
}

// "Skapa prompt": fetches the page's other queries, builds the prompt and
// shows it in a text box with a copy button. Nothing is sent anywhere else.
function promptControls(item) {
  const box = el('div', { class: 'prompt-box', hidden: '' });
  const status = el('span', { class: 'muted small', role: 'status' });
  const area = el('textarea', { class: 'prompt-text', readonly: '', rows: '14', 'aria-label': 'Prompt' });
  const copy = el('button', { type: 'button', class: 'secondary' }, 'Kopiera prompt');
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(area.value); status.textContent = 'Kopierad.'; } catch {
      area.focus(); area.select(); status.textContent = 'Markerad: kopiera med Cmd+C eller Ctrl+C.';
    }
  });
  box.append(area, el('div', { class: 'prompt-actions' }, copy, status));

  const open = el('button', { type: 'button', class: 'secondary' }, 'Skapa prompt');
  open.addEventListener('click', async () => {
    if (!box.hidden) { box.hidden = true; open.textContent = 'Skapa prompt'; return; }
    open.disabled = true; open.textContent = 'Skapar…';
    try {
      const ctx = await api(`/api/finding-context?id=${item.id}`);
      if (ctx.error) throw new Error(ctx.error);
      area.value = buildPrompt(ctx);
      box.hidden = false; open.textContent = 'Dölj prompt'; status.textContent = '';
    } catch (e) {
      if (e instanceof AuthError) { showLogin(); return; }
      open.textContent = 'Skapa prompt'; status.textContent = `Kunde inte skapa prompten: ${e.message}`;
      box.hidden = false; area.value = '';
    } finally { open.disabled = false; }
  });
  return el('div', { class: 'prompt' }, el('div', { class: 'prompt-actions' }, open, doneButton(item), dismissButton(item)), box);
}

// --- Marking done and removing --------------------------------------------------
async function post(path, body) {
  const res = await fetch(path, {
    method: 'POST', credentials: 'same-origin',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) throw new AuthError('Inte inloggad');
  if (!res.ok || !data.ok) throw new Error(data.error || `Fel ${res.status}`);
  return data;
}

function refreshAfterChange() {
  const f = state.findings;
  f.total = f.items.length;
  f.totalValue = Math.round(f.items.reduce((a, i) => a + i.value, 0));
  renderFindings();
  if (state.overview) { renderKpis(state.overview); renderSites(state.overview); }
  loadFollowup();
}

let toastTimer;
function toast(text, undo) {
  let t = $('toast');
  if (!t) { t = el('div', { id: 'toast', class: 'toast', role: 'status' }); document.body.append(t); }
  t.replaceChildren(el('span', {}, text));
  if (undo) t.append(el('button', { type: 'button', class: 'link-btn', onclick: undo }, 'Ångra'));
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 10_000);
}

// Shared by "Markera klar" and "Ta bort": the finding leaves the list at once
// and the toast offers to undo it for ten seconds.
function handleButton(item, { label, path, undoPath, message, failure }) {
  const b = el('button', { type: 'button', class: 'ghost' }, label);
  b.addEventListener('click', async () => {
    b.disabled = true; b.textContent = 'Sparar…';
    try {
      await post(path, { id: item.id });
      const items = state.findings.items;
      const at = items.findIndex((i) => i.id === item.id);
      if (at >= 0) items.splice(at, 1);
      refreshAfterChange();
      toast(message, async () => {
        try {
          await post(undoPath, { id: item.id });
          state.findings.items.splice(Math.min(at, state.findings.items.length), 0, item);
          refreshAfterChange();
          toast(`Ångrat: ”${item.query}” är tillbaka i listan.`);
        } catch (e) { toast(`Kunde inte ångra: ${e.message}`); }
      });
    } catch (e) {
      if (e instanceof AuthError) { showLogin(); return; }
      b.disabled = false; b.textContent = label;
      toast(`${failure}: ${e.message}`);
    }
  });
  return b;
}

function doneButton(item) {
  return handleButton(item, {
    label: 'Markera klar', path: '/api/finding-done', undoPath: '/api/finding-undo',
    message: `Klar: ”${item.query}” på ${item.site}. Läget före ändringen är sparat.`,
    failure: 'Kunde inte markera',
  });
}

function dismissButton(item) {
  return handleButton(item, {
    label: 'Ta bort', path: '/api/finding-dismiss', undoPath: '/api/finding-undismiss',
    message: `Borttagen: ”${item.query}” på ${item.site} föreslås inte igen.`,
    failure: 'Kunde inte ta bort',
  });
}

function renderFindings() {
  const box = $('actions'); box.replaceChildren();
  const f = state.findings;
  const more = $('actions-more');
  if (!f?.analysis) {
    $('actions-note').textContent = '';
    box.append(el('div', { class: 'empty' }, 'Ingen analys än. Den körs vid veckans första synk.'));
    more.hidden = true; return;
  }
  $('actions-note').textContent = `Vecka ${f.analysis.week.split('-W')[1]} · underlag ${shortDate(f.analysis.from)}–${shortDate(f.analysis.to)} · ${state.actionSort === 'site' ? 'grupperade per sajt' : 'sorterade efter möjliga extra klick per månad'}`;
  // Site filter options from this week's findings.
  const sel = $('action-site');
  const sitesWith = [...new Map(f.items.map((i) => [i.siteId, i.site])).entries()].sort((a, b) => a[1].localeCompare(b[1], 'sv'));
  sel.replaceChildren(el('option', { value: '' }, 'Alla sajter'), ...sitesWith.map(([id, name]) => el('option', { value: String(id) }, name)));
  sel.value = state.actionSite;

  const items = state.actionSite ? f.items.filter((i) => String(i.siteId) === state.actionSite) : f.items;
  if (!items.length) { box.append(el('div', { class: 'empty' }, 'Inga åtgärder den här veckan.')); more.hidden = true; return; }

  if (state.actionSort === 'site') {
    // Grouped per site (alphabetical), most valuable first within each site.
    const groups = new Map();
    for (const i of items) { if (!groups.has(i.site)) groups.set(i.site, []); groups.get(i.site).push(i); }
    for (const [site, list] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0], 'sv'))) {
      const total = Math.round(list.reduce((a, i) => a + i.value, 0));
      box.append(el('div', { class: 'group-head' },
        el('h3', {}, site),
        el('span', {}, `${list.length} åtgärder · `, el('span', { class: 'accent' }, `+${nf.format(total)}`), ' klick/mån')));
      for (const item of list.sort((a, b) => b.value - a.value)) box.append(actionCard(item));
    }
    more.hidden = true;
    return;
  }

  const sorted = [...items].sort((a, b) => b.value - a.value);
  const shown = state.showAll || state.actionSite ? sorted : sorted.slice(0, 10);
  for (const item of shown) box.append(actionCard(item));
  more.hidden = state.actionSite || items.length <= 10;
  more.textContent = state.showAll ? 'Visa färre' : `Visa alla ${nf.format(items.length)}`;
}

function actionCard(item) {
  const d = describe(item);
  return el('article', { class: 'action' },
    el('div', { class: 'action-gain' },
      el('span', { class: 'num' }, `+${nf.format(Math.round(item.value))}`),
      el('span', { class: 'muted small' }, 'klick/mån')),
    el('div', { class: 'action-body' },
      el('div', { class: 'action-tags' },
        el('span', { class: 'chip' }, typeLabel(item) ?? item.type),
        el('span', { class: 'action-site' }, item.site),
        el('span', { class: 'action-page', title: item.page ?? '' }, item.page ? pathOf(item.page) : '')),
      el('div', { class: 'action-title' }, d.title),
      el('div', { class: 'action-text' }, d.text),
      el('div', { class: 'action-evidence' }, `Underlag: ${d.evidence}`),
      promptControls(item)));
}


// --- Follow-up ---------------------------------------------------------------
const VERDICT = {
  up: { label: 'Bättre', cls: 'is-up' },
  flat: { label: 'Ingen tydlig effekt', cls: 'is-flat' },
  down: { label: 'Sämre', cls: 'is-down' },
  unknown: { label: 'Kan inte bedömas', cls: 'is-flat' },
};
const signed = (v) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${nf.format(Math.abs(Math.round(v)))}`;
const pctSigned = (v) => `${v >= 0 ? '+' : '−'}${Math.round(Math.abs(v) * 100)} %`;
const fmtDay = (iso) => fmtDate(String(iso).slice(0, 10));

function compareTable(baseline, effect) {
  const rows = [['Sökfrågan', baseline?.query, effect?.query], ['Sidan', baseline?.page, effect?.page]]
    .filter(([, b, a]) => b || a);
  if (!rows.length) return null;
  const arrow = (b, a, f) => `${b == null ? '–' : f(b)} → ${a == null ? '–' : f(a)}`;
  const n = (v) => nf.format(v);
  return el('div', { class: 'compare-box' }, el('table', { class: 'compare' },
    el('thead', {}, el('tr', {}, el('th', {}, ''), el('th', {}, 'Klick'), el('th', {}, 'Visningar'), el('th', {}, 'Position'))),
    el('tbody', {}, ...rows.map(([label, b, a]) => el('tr', {},
      el('td', {}, label),
      el('td', {}, arrow(b?.clicks, a?.clicks, n)),
      el('td', {}, arrow(b?.impressions, a?.impressions, n)),
      el('td', {}, arrow(b?.position, a?.position, fmtPos)))))));
}

function followupCard(i) {
  const r = i.result;
  const v = r ? VERDICT[r.verdict] : { label: `Mäts ${fmtDate(i.measureFrom)}`, cls: 'is-wait' };
  const target = i.query ? `”${i.query}”` : (i.page ? pathOf(i.page) : 'Åtgärd');
  const before = i.baseline?.period;
  const estimate = i.value != null ? ` Analysen uppskattade +${nf.format(Math.round(i.value))} klick/mån.` : '';

  let gain; let text; let extra = [];
  if (r && r.level) {
    gain = el('span', { class: `num ${v.cls}` }, signed(r.netPerMonth));
    const what = r.level === 'query' ? 'Sökfrågan' : 'Sidan';
    const site = r.siteChange == null
      ? 'Resten av sajten har för lite trafik för att rensa bort säsong, så jämförelsen är rak.'
      : `Resten av sajten ändrades ${pctSigned(r.siteChange)}, så utan åtgärden hade cirka ${nf.format(Math.round(r.expected))} klick väntats.`;
    text = `${what} fick ${nf.format(r.after.clicks)} klick de fyra veckorna efter mot ${nf.format(r.before.clicks)} före. ${site}${estimate}`;
    extra = [compareTable(i.baseline, i.effect),
      el('div', { class: 'action-evidence' }, `Före ${fmtDate(before?.from)}–${fmtDate(before?.to)}, efter ${fmtDate(i.effect.period.from)}–${fmtDate(i.effect.period.to)}. Mätt ${fmtDay(i.measuredAt)}.`)];
  } else if (r) {
    gain = el('span', { class: 'num is-flat' }, '–');
    text = 'Ingen baslinje sparades när åtgärden markerades klar, så effekten kan inte räknas.';
    extra = [compareTable(i.baseline, i.effect)];
  } else {
    gain = el('span', { class: 'num is-wait' }, 'väntar');
    text = `Mäts omkring ${fmtDate(i.measureFrom)}, när det finns slutgiltig data för ${fmtDate(i.after.from)}–${fmtDate(i.after.to)}.${estimate}`;
    extra = [compareTable(i.baseline, null)];
    if (i.findingId) extra.push(el('div', { class: 'prompt-actions' }, undoFollowupButton(i)));
  }

  return el('article', { class: 'action' },
    el('div', { class: 'action-gain' }, gain, el('span', { class: 'muted small' }, r?.level ? 'klick/mån' : '')),
    el('div', { class: 'action-body' },
      el('div', { class: 'action-tags' },
        el('span', { class: `chip ${v.cls}` }, v.label),
        el('span', { class: 'action-site' }, `${typeLabel(i) ?? 'Åtgärd'} · ${i.site}`),
        el('span', { class: 'action-page', title: i.page ?? '' }, i.page ? pathOf(i.page) : ''),
        el('span', { class: 'action-page' }, `klar ${fmtDay(i.doneAt)}`)),
      el('div', { class: 'action-title' }, target),
      el('div', { class: 'action-text' }, text),
      ...extra.filter(Boolean)));
}

function undoFollowupButton(i) {
  const b = el('button', { type: 'button', class: 'ghost' }, 'Ångra klar');
  b.addEventListener('click', async () => {
    b.disabled = true; b.textContent = 'Ångrar…';
    try {
      await post('/api/finding-undo', { id: i.findingId });
      toast(`Ångrat: ”${i.query ?? ''}” är tillbaka i åtgärdslistan.`);
      await loadFindings(); loadFollowup();
      if (state.overview) { renderKpis(state.overview); renderSites(state.overview); }
    } catch (e) {
      if (e instanceof AuthError) { showLogin(); return; }
      b.disabled = false; b.textContent = 'Ångra klar';
      toast(`Kunde inte ångra: ${e.message}`);
    }
  });
  return b;
}

function renderFollowup() {
  const box = $('followup'); const sum = $('followup-summary');
  box.replaceChildren(); sum.replaceChildren();
  const f = state.followup;
  if (!f) { box.append(el('div', { class: 'empty' }, 'Kunde inte hämta uppföljningen.')); return; }
  if (!f.items.length) {
    box.append(el('div', { class: 'empty' }, 'Inga åtgärder är markerade klara än. Markera en åtgärd som klar när ändringen är publicerad, så mäts effekten fyra veckor senare.'));
    return;
  }
  const s = f.summary;
  const kpis = [
    ['Genomförda', nf.format(s.done), `${nf.format(s.waiting)} väntar på mätning`],
    ['Bättre / oklar / sämre', `${s.up} / ${s.flat} / ${s.down}`, `av ${nf.format(s.measured)} mätta`],
    ['Effekt klick/mån', s.measured ? signed(s.netPerMonth) : '–', s.measured ? `uppskattat +${nf.format(s.estimatedPerMonth)}` : 'ingen mätt än', true],
  ];
  for (const [label, value, note, accent] of kpis) {
    sum.append(el('div', { class: 'kpi' },
      el('div', { class: 'kpi-label' }, label),
      el('div', { class: `kpi-value num${accent && s.netPerMonth > 0 ? ' is-accent' : ''}` }, value),
      el('div', { class: 'kpi-foot' }, el('span', { class: 'kpi-note', style: 'color:var(--flat)' }, note))));
  }
  // Measured first (newest measurement first), then waiting (soonest first).
  const measured = f.items.filter((i) => i.result).sort((a, b) => String(b.measuredAt).localeCompare(String(a.measuredAt)));
  const waiting = f.items.filter((i) => !i.result).sort((a, b) => a.measureFrom.localeCompare(b.measureFrom));
  for (const i of [...measured, ...waiting]) box.append(followupCard(i));
}

async function loadFollowup() {
  try { state.followup = await api('/api/followup'); } catch (e) {
    if (e instanceof AuthError) { showLogin(); return; }
    state.followup = null;
  }
  renderFollowup();
}

const COLUMNS = {
  pages: [['site', 'Sajt'], ['text', 'Sida'], ['clicks', 'Klick', 'r'], ['impressions', 'Visningar', 'r'], ['ctr', 'CTR', 'r'], ['position', 'Position', 'r']],
  queries: [['site', 'Sajt'], ['text', 'Sökfråga'], ['clicks', 'Klick', 'r'], ['impressions', 'Visningar', 'r'], ['ctr', 'CTR', 'r'], ['position', 'Position', 'r'], ['pages', 'Sidor', 'r']],
};

function renderTable() {
  const cols = COLUMNS[state.kind];
  const head = $('thead'); head.replaceChildren();
  for (const [key, label, cls] of cols) {
    const active = state.sort === key;
    const arrow = active ? (state.dir < 0 ? ' ↓' : ' ↑') : '';
    head.append(el('th', { class: [cls, key === 'site' ? 'col-site' : ''].filter(Boolean).join(' '), 'aria-sort': active ? (state.dir < 0 ? 'descending' : 'ascending') : 'none' },
      el('button', { type: 'button', onclick: () => sortBy(key) }, label + arrow)));
  }
  const rows = [...state.rows].sort((a, b) => {
    const x = a[state.sort]; const y = b[state.sort];
    if (x == null) return 1; if (y == null) return -1;
    return (typeof x === 'string' ? x.localeCompare(y, 'sv') : x - y) * state.dir;
  });
  const body = $('tbody'); body.replaceChildren();
  if (!rows.length) {
    body.append(el('tr', {}, el('td', { colspan: String(cols.length), class: 'empty' }, state.q ? 'Inga träffar.' : 'Ingen data för perioden.')));
    return;
  }
  for (const r of rows) {
    const shown = state.kind === 'pages' ? pathOf(r.text) : r.text;
    body.append(el('tr', {},
      el('td', { class: 'site-cell col-site' }, r.site ?? ''),
      el('td', { class: 'text', title: r.text },
        el('div', {}, shown),
        el('div', { class: 'sub muted small' }, r.site ?? '')),
      el('td', { class: 'r' }, nf.format(r.clicks)),
      el('td', { class: 'r' }, nf.format(r.impressions)),
      el('td', { class: 'r' }, fmtCtr(r.ctr)),
      el('td', { class: 'r' }, fmtPos(r.position)),
      ...(state.kind === 'queries' ? [el('td', { class: 'r' }, nf.format(r.pages))] : [])));
  }
}

// Pages are shown as their path; the full address is in the title.
function pathOf(url) {
  try { const u = new URL(url); return (u.pathname + u.search + u.hash) || '/'; } catch { return url; }
}

function sortBy(key) {
  if (state.sort === key) state.dir *= -1;
  else { state.sort = key; state.dir = key === 'position' || key === 'text' || key === 'site' ? 1 : -1; }
  renderTable();
}

let tableSeq = 0;
async function loadTable() {
  const seq = ++tableSeq;
  const params = new URLSearchParams({ kind: state.kind, days: String(state.days) });
  if (state.site) params.set('site', state.site);
  if (state.q) params.set('q', state.q);
  $('table-foot').textContent = 'Hämtar…';
  try {
    const t = await api(`/api/table?${params}`);
    if (seq !== tableSeq) return;
    state.rows = t.rows;
    renderTable();
    $('table-note').textContent = state.kind === 'queries' ? 'Sökfrågor som Google anonymiserar saknas.' : '';
    $('table-foot').textContent = t.truncated
      ? `Visar de ${nf.format(t.rows.length)} med flest klick. Sök eller välj en sajt för att se fler.`
      : `${nf.format(t.rows.length)} rader.`;
  } catch (e) {
    if (seq !== tableSeq) return;
    if (e instanceof AuthError) { showLogin(); return; }
    state.rows = []; renderTable();
    $('table-foot').textContent = e.message;
  }
}

async function loadOverview() {
  try {
    const o = await api(`/api/overview?days=${state.days}`);
    state.overview = o;
    showApp();
    renderMeta(o); renderKpis(o); renderSites(o);
    return true;
  } catch (e) {
    if (e instanceof AuthError) { showLogin(); return false; }
    showApp();
    showNotice(`Kunde inte hämta data: ${e.message}`);
    $('kpis').replaceChildren();
    return true;
  }
}

async function loadFindings() {
  try { state.findings = await api('/api/findings'); } catch (e) {
    if (e instanceof AuthError) throw e;
    state.findings = null;
  }
  renderFindings();
}

async function start() {
  try { await loadFindings(); } catch { showLogin(); return; }
  if (await loadOverview()) { loadTable(); loadFollowup(); }
}

function init() {
  $('days').addEventListener('change', (e) => { state.days = Number(e.target.value); start(); });
  $('site').addEventListener('change', (e) => { state.site = e.target.value; loadTable(); });
  let timer;
  $('q').addEventListener('input', (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => { state.q = e.target.value.trim(); loadTable(); }, 300);
  });
  for (const tab of document.querySelectorAll('.tab[data-kind]')) {
    tab.addEventListener('click', () => {
      for (const t of document.querySelectorAll('.tab[data-kind]')) { t.classList.toggle('is-active', t === tab); t.setAttribute('aria-selected', String(t === tab)); }
      state.kind = tab.dataset.kind; state.sort = 'clicks'; state.dir = -1; loadTable();
    });
  }
  $('login-form').addEventListener('submit', submitLogin);
  $('logout').addEventListener('click', logout);
  $('actions-more').addEventListener('click', () => { state.showAll = !state.showAll; renderFindings(); });
  $('action-site').addEventListener('change', (e) => { state.actionSite = e.target.value; renderFindings(); });
  for (const b of document.querySelectorAll('[data-action-sort]')) {
    b.addEventListener('click', () => {
      state.actionSort = b.dataset.actionSort;
      for (const x of document.querySelectorAll('[data-action-sort]')) { x.classList.toggle('is-active', x === b); x.setAttribute('aria-pressed', String(x === b)); }
      renderFindings();
    });
  }
  start();
}

init();
