import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt } from '../dashboard/public/prompt.js';

const base = {
  site: 'golf.example', page: 'https://golf.example/se/stockholm/', market: 'se', query: 'golf stockholm', value: 12.4,
  related: [{ query: 'golfbana stockholm', clicks: 2, impressions: 140, position: 8.25 }],
};

test('near top 3 prompt carries the data, the related queries and the task', () => {
  const p = buildPrompt({ ...base, type: 'near_top3', evidence: {
    position: 6.4, impressions: 568, clicks: 3, ctr: 0.0053, target_position: 3, expected_ctr_at_target: 0.031, pages: 2,
    period: { from: '2026-10-29', to: '2026-11-25' } } });
  for (const s of ['golf.example', 'https://golf.example/se/stockholm/', '"golf stockholm"', 'Snittposition: 6,4', 'Visningar: 568',
    'CTR: 0,5 %', '+12 klick per månad', '3,1 %', '"golfbana stockholm": plats 8,3, 140 visningar', 'plats 1–3',
    '2 sidor på sajten visas för sökfrågan', '/se/', '29 oktober 2026', '[KONTROLLERA]']) {
    assert.ok(p.includes(s), `missing: ${s}`);
  }
});

test('low CTR prompt asks for titles and descriptions within length limits', () => {
  const p = buildPrompt({ ...base, type: 'low_ctr', related: [], evidence: {
    position: 2.1, impressions: 300, clicks: 4, ctr: 0.0133, expected_ctr: 0.12, pages: 1, period: { from: '2026-10-29', to: '2026-11-25' } } });
  for (const s of ['får för få klick', 'högst 60 tecken', 'högst 155 tecken', '12,0 %', 'inga andra sökfrågor']) {
    assert.ok(p.includes(s), `missing: ${s}`);
  }
  assert.ok(!p.includes('sidor på sajten visas för sökfrågan'));
});

test('a prompt is plain text: odd characters in queries pass through unchanged', () => {
  const p = buildPrompt({ ...base, type: 'near_top3', query: '<script>alert(1)</script>', evidence: {} });
  assert.ok(p.includes('"<script>alert(1)</script>"'));   // shown via textarea.value, never as HTML
});

test('broad query prompt points at the overview page', () => {
  const p = buildPrompt({ ...base, type: 'broad', query: 'golf range', page: 'https://r.example/driving-ranges/', evidence: {
    position: 12.2, impressions: 207, clicks: 0, ctr: 0, pages: 19, main_share: 0.2, hub_url: 'https://r.example/driving-ranges/', hub_exists: true,
    examples: ['https://r.example/driving-ranges/los-angeles-ca/'], target_position: 3, period: { from: '2026-10-29', to: '2026-11-25' } } });
  for (const s of ['Föreslagen översiktssida: https://r.example/driving-ranges/', '19', '20,0 %', 'los-angeles-ca', 'undersidorna ska länka']) {
    assert.ok(p.includes(s), `missing: ${s}`);
  }
});

test('rule B prompt explains that the current page is too narrow', () => {
  const p = buildPrompt({ ...base, type: 'broad', query: 'driving range', evidence: {
    reason: 'narrow_page', current_page: 'https://r.example/driving-ranges/los-angeles-ca/', hub_url: 'https://r.example/driving-ranges/', hub_exists: false,
    position: 9.8, impressions: 291, clicks: 1, ctr: 0.003, pages: 1, main_share: 1, target_position: 3, period: { from: '2026-10-29', to: '2026-11-25' } } });
  assert.ok(p.includes('smal undersida (https://r.example/driving-ranges/los-angeles-ca/)'));
  assert.ok(p.includes('kanske behöver den skapas'));
});

test('every prompt type asks for the current title and H1 next to the recommended ones', () => {
  for (const type of ['near_top3', 'low_ctr', 'broad']) {
    const p = buildPrompt({ ...base, type, evidence: {} });
    for (const s of ['nuvarande title och H1', 'Element, Nuvarande och Rekommenderad', 'Kunde inte läsas']) {
      assert.ok(p.includes(s), `${type} missing: ${s}`);
    }
  }
});

test('a query without a place: the prompt investigates before suggesting a new page', () => {
  const evidence = { reason: 'no_place', current_page: 'https://k.example/stad/exempelby/bowling/', hub_url: 'https://k.example/bowling/', hub_exists: true };
  const p = buildPrompt({ ...base, type: 'broad', query: 'bowling', evidence });
  for (const s of [evidence.current_page, `${evidence.hub_url} (finns)`, 'Välj C bara om ingen befintlig sida', 'nuvarande title och H1']) assert.ok(p.includes(s), `missing: ${s}`);
  assert.ok(buildPrompt({ ...base, type: 'broad', evidence: { ...evidence, hub_exists: false } }).includes('kan ändå finnas på sajten'));
});

test('a place page: the prompt also investigates the other place pages', () => {
  const places = { pattern: 'https://k.example/stad/[ort]/bowling/', count: 40, shown: 12,
    top: [{ page: 'https://k.example/stad/provstad/bowling/', position: 5.25, impressions: 90, clicks: 3, query: 'bowling provstad' }] };
  for (const [type, pages, step] of [['near_top3', 2, 7], ['near_top3', 1, 6], ['low_ctr', 1, 5]]) {
    const p = buildPrompt({ ...base, type, places, evidence: { pages } });
    for (const s of [`\n${step}. Undersök om även övriga ortssidor`, 'en av 40 ortssidor', places.pattern, '"bowling provstad"', 'här de 1 med flest', 'Gäller bara den här orten']) {
      assert.ok(p.includes(s), `${type} missing: ${s}`);
    }
    assert.ok(!buildPrompt({ ...base, type, evidence: { pages } }).includes('ortssidor'));
  }
});
