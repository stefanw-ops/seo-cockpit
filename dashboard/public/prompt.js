// Builds a ready-to-paste prompt for one recommended action.
// Pure function: used by the dashboard and tested in Node.

const nf = new Intl.NumberFormat('sv-SE');
const pct = (v) => (v == null ? '–' : `${new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 1, minimumFractionDigits: 1 }).format(v * 100)} %`);
const pos = (v) => (v == null ? '–' : new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 1, minimumFractionDigits: 1 }).format(v));
const day = (d) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString('sv-SE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '–');

function relatedList(related) {
  if (!related?.length) return '- (inga andra sökfrågor med data)';
  return related.map((r) => `- "${r.query}": plats ${pos(r.position)}, ${nf.format(r.impressions)} visningar, ${nf.format(r.clicks)} klick`).join('\n');
}

function facts(ctx) {
  const e = ctx.evidence ?? {};
  return [
    `Sajt: ${ctx.site}`,
    `Sida: ${ctx.page ?? '(okänd)'}`,
    `Sökfråga: "${ctx.query}"`,
    ...(ctx.market ? [`Marknad (URL-mapp): /${ctx.market}/`] : []),
    '',
    `Data från Google Search Console, ${day(e.period?.from)}–${day(e.period?.to)}:`,
    `- Snittposition: ${pos(e.position)}`,
    `- Visningar: ${nf.format(e.impressions ?? 0)}, klick: ${nf.format(e.clicks ?? 0)}, CTR: ${pct(e.ctr)}`,
    ...(e.pages > 1 ? [`- Antal sidor på sajten som visas för sökfrågan: ${e.pages}`] : []),
  ].join('\n');
}

// Data and task for the other place pages (same address, another place).
function placeFacts(places) {
  if (!places) return '';
  const top = places.top.map((p) => `- ${p.page}: plats ${pos(p.position)}, ${nf.format(p.impressions)} visningar, ${nf.format(p.clicks)} klick, största sökfråga "${p.query}"`).join('\n');
  return `

Sidan är en av ${nf.format(places.count)} ortssidor med samma upplägg: ${places.pattern}
Övriga ortssidor med visningar under samma period: ${nf.format(places.shown)}${places.top.length < places.shown ? `, här de ${places.top.length} med flest` : ''}
${top || '- (inga andra ortssidor med data)'}`;
}

const placeStep = (places, n) => (places ? `
${n}. Undersök om även övriga ortssidor (${places.pattern}) ska ändras, inte bara den aktuella:
   - Läs 3–5 av dem, både sådana som rankar bättre och sämre. Har de samma title- och H1-mönster, samma ordval och samma brister? Vad gör de bättre sidorna annorlunda?
   - Dela upp dina ändringar i "Gäller alla ortssidor" (görs i mallen) och "Gäller bara den här orten" (lokalt innehåll och lokala konkurrenter).
   - För det som gäller alla: skriv title och H1 som mönster med [ort], visa nuvarande och rekommenderat mönster, och ge exempel för två andra orter.
   - Varna om en ändring i mallen kan skada ortssidor som redan rankar bra. Lokala uppgifter måste kontrolleras för varje ort och får inte kopieras mellan orter.
   - Avsluta med ett tydligt beslut: ändra alla ortssidor, bara vissa (lista vilka) eller bara den aktuella, och varför.` : '');

const RULES = `Regler:
- Visa alltid nuvarande title och H1 bredvid de nya du rekommenderar, för varje sida där du föreslår ändringar. Använd en tabell med kolumnerna Element, Nuvarande och Rekommenderad, och en rad vardera för title och H1. Ska något behållas, skriv "Behåll".
- Återge nuvarande title och H1 ordagrant från sidans HTML. Kan du inte läsa dem, skriv "Kunde inte läsas" i stället för att gissa. Saknas sidan eller elementet, skriv "Saknas".
- Skriv dina förslag (rubriker, texter, title, metabeskrivning) på samma språk som sidan.
- Hitta inte på uppgifter om verksamheter, priser eller öppettider. Markera med [KONTROLLERA] där något måste verifieras.
- Svara på svenska och börja med en sammanfattning på tre rader av vad som ger mest effekt.`;

export function buildPrompt(ctx) {
  const e = ctx.evidence ?? {};
  if (ctx.type === 'broad' && e.reason === 'no_place') {
    return `Du är en erfaren SEO-specialist. En sökfråga utan ort visas i dag för en av min sajts ortssidor (${e.current_page}). Undersök om sökfrågan behöver en sida utan ort, och vilken sida det i så fall ska vara.

Sajt: ${ctx.site}
Sökfråga: "${ctx.query}"
Sida som visas mest i dag: ${e.current_page}
Tänkt sida utan ort: ${e.hub_url}${e.hub_exists ? ' (finns)' : ' (adressen är ett förslag, sidan finns inte i min data men kan ändå finnas på sajten)'}${e.hub_shown_for_query ? ' (visas redan för sökfrågan)' : ''}

Data från Google Search Console, ${day(e.period?.from)}–${day(e.period?.to)}:
- Snittposition: ${pos(e.position)}
- Visningar: ${nf.format(e.impressions ?? 0)}, klick: ${nf.format(e.clicks ?? 0)}, CTR: ${pct(e.ctr)}
- Antal sidor som visas för sökfrågan: ${nf.format(e.pages ?? 0)}, den största har ${pct(e.main_share)} av visningarna
- Bedömd potential på plats ${e.target_position ?? 3}: cirka +${nf.format(Math.round(ctx.value))} klick per månad

Gör så här:
1. Sök på "${ctx.query}" och läs sidorna på plats 1–3. Vill sökaren ha ett allmänt svar, en jämförelse mellan orter eller något lokalt?
2. Leta efter en sida utan ort om ämnet på sajten, även under andra adresser än den tänkta. Läs den och ortssidan.
3. Välj ett av alternativen och motivera kort:
   A. En sida utan ort finns och räcker: lägg bara till länkar.
   B. En sida utan ort finns men svarar inte på sökfrågan: bygg ut den.
   C. Ingen sida utan ort finns och sökfrågan behöver en: skapa den.
   D. Sökfrågan är lokal eller hör inte till sajten: gör ingenting.
   Välj C bara om ingen befintlig sida kan ta sökfrågan. Skapa inte en sida till om samma ämne.
4. För A–C: beskriv sidans rubriker och innehåll, title och H1. Den ska först svara på det som gäller oavsett ort och sedan leda vidare till ortssidorna.
5. Föreslå hur ortssidorna ska länka dit (placering och länktext) utan att tappa sina egna sökfrågor med ort.

${RULES}`;
  }
  if (ctx.type === 'broad') {
    const ex = (e.examples ?? []).map((u) => `- ${u}`).join('\n') || '- (inga exempel)';
    const intro = e.reason === 'entity'
      ? `Du är en erfaren SEO-specialist. En sökfråga om ${e.entity} sprids över många av min sajts sidor om enskilda ${e.entity}-platser utan att någon av dem tar den. Hjälp mig ta sökfrågan med en samlingssida för ${e.entity}.`
      : e.reason === 'narrow_page'
      ? `Du är en erfaren SEO-specialist. En bred sökfråga visas i dag för en smal undersida (${e.current_page}) som handlar om något mer specifikt än sökfrågan. Hjälp mig rikta sökfrågan mot rätt översiktssida i stället.`
      : 'Du är en erfaren SEO-specialist. En bred sökfråga sprids över många av min sajts undersidor utan att någon av dem tar den. Hjälp mig samla den på rätt översiktssida.';
    return `${intro}

Sajt: ${ctx.site}
Sökfråga: "${ctx.query}"
Föreslagen översiktssida: ${e.hub_url}${e.hub_exists ? '' : ' (finns inte i min data, kanske behöver den skapas)'}${e.hub_shown_for_query ? ' (visas redan för sökfrågan)' : ''}

Data från Google Search Console, ${day(e.period?.from)}–${day(e.period?.to)}:
- Snittposition: ${pos(e.position)}
- Visningar: ${nf.format(e.impressions ?? 0)}, klick: ${nf.format(e.clicks ?? 0)}, CTR: ${pct(e.ctr)}
- Antal sidor som visas för sökfrågan: ${nf.format(e.pages ?? 0)}, den största har ${pct(e.main_share)} av visningarna
- Bedömd potential på plats ${e.target_position ?? 3}: cirka +${nf.format(Math.round(ctx.value))} klick per månad

Undersidor som visas mest för sökfrågan:
${ex}

Gör så här:
1. Läs översiktssidan${e.hub_exists ? '' : ' om den finns'} och ett par av undersidorna.
2. Sök på "${ctx.query}" och läs sidorna på plats 1–3. Vilken typ av sida vinner: översikt, lista, guide?
3. Föreslå hur översiktssidan ska se ut för att ta sökfrågan: rubriker, innehåll, title och H1.${e.reason === 'entity' ? ` Den ska svara på sökfrågan för alla ${e.entity}-platser, till exempel i en tabell, och bedöm om sökfrågan i själva verket är navigerande (folk letar efter ${e.entity}s egen sajt) och hur stor chansen då är.` : ''}
4. Föreslå hur undersidorna ska länka till översiktssidan (placering och länktext), och om något på undersidorna bör ändras så att de inte konkurrerar om den breda sökfrågan.

${RULES}`;
  }
  if (ctx.type === 'low_ctr') {
    return `Du är en erfaren SEO-specialist. Min sida rankar redan högt för en sökfråga men får för få klick. Hjälp mig få fler att klicka.

${facts(ctx)}
- Förväntad CTR på den placeringen enligt min egen data: ${pct(e.expected_ctr)}
- Bedömd potential: cirka +${nf.format(Math.round(ctx.value))} klick per månad

Andra sökfrågor samma sida visas för:
${relatedList(ctx.related)}${placeFacts(ctx.places)}

Gör så här:
1. Läs sidans nuvarande title, H1 och metabeskrivning: ${ctx.page}
2. Sök på "${ctx.query}" och se vad de andra resultaten skriver och vilka sökfunktioner som visas (karta, utdrag, vanliga frågor, bilder).
3. Ge 5 förslag på ny title (högst 60 tecken) och metabeskrivning (högst 155 tecken) som matchar sökfrågan tydligare och sticker ut. Skriv en mening om varför för vart och ett. Rekommendera ett av dem, och en H1 som passar ihop med det.
4. Säg om något på sidan eller i sökresultatet tar klicken (till exempel ett utdrag eller en karta) och vad sidan kan göra åt det, till exempel strukturerad data.${placeStep(ctx.places, 5)}

${RULES}`;
  }
  return `Du är en erfaren SEO-specialist. Hjälp mig få en sida att klättra till topp 3 i Google för en sökfråga där den redan ligger nära.

${facts(ctx)}
- Bedömd potential på plats ${e.target_position ?? 3}: cirka +${nf.format(Math.round(ctx.value))} klick per månad (förväntad CTR där enligt min egen data: ${pct(e.expected_ctr_at_target)})

Andra sökfrågor samma sida visas för:
${relatedList(ctx.related)}${placeFacts(ctx.places)}

Gör så här:
1. Läs sidan: ${ctx.page}
2. Sök på "${ctx.query}" och läs sidorna på plats 1–3.
3. Jämför: vilka frågor, fakta och delar besvarar de som min sida saknar eller gör sämre?
4. Kontrollera först att sökfrågan passar sidans ämne och avgränsning. Är sökfrågan bredare eller smalare än sidan, säg det och föreslå var den hör hemma i stället.
5. Ge konkreta ändringar i prioritetsordning: nya avsnitt med föreslagna rubriker och innehåll, förbättrad title och H1, och 3–5 interna länkar från andra sidor på sajten med föreslagen länktext.${e.pages > 1 ? `
6. ${e.pages} sidor på sajten visas för sökfrågan. Bedöm om de konkurrerar med varandra och i så fall vilken som ska vara huvudsida och hur de andra ska hanteras.` : ''}${placeStep(ctx.places, e.pages > 1 ? 7 : 6)}

${RULES}`;
}
