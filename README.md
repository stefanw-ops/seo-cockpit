# SEO-cockpit

Hämtar Search Console-data varje natt till en privat Cloudflare D1-databas och
räknar fram en veckolista med åtgärder värderade i klick per månad.

Koden är publik. Nycklar, data och listan över sajter finns aldrig i repot.

## Status

Fas 1 (insamling). Varje natt hämtas saknade dagar för alla sajter, och
historiken fylls på äldst först tills 16 månader bakåt finns.

## Uppgifter

| Uppgift | Vad den gör |
|---|---|
| `sync` | Nattkörningen: uppdaterar schemat, plockar upp nya properties, kontrollerar behörigheten och hämtar saknade dagar inom dagens skrivbudget |
| `setup` | Uppdaterar schemat, lägger in nya domän-properties i `sites`, kör sedan `check` |
| `check` | Loggar in mot Search Console och D1, kontrollerar att behörigheten bara är *Begränsad*, skriver en rad i `sync_log` |
| `redo` | Hämtar ett datum igen för alla sajter. Används för att visa att en omkörning inte ger dubbletter |
| `probe` | Diagnos: hämtar en sajt och dag med olika dimensioner och sparar totalerna i tabellen `probe` |

Kör via **Actions → sync → Run workflow**. Schemat kör `sync` varje natt 04:17 UTC.

## Insamlingen

- Två nivåer per sajt och dag: per sida (`page_day`, sanna totaler, samma som
  Search Console visar) och per sökfråga och sida (`query_page_day`, detaljer).
- Land och enhet hämtas inte: med dem som extra dimensioner tappade Google ungefär
  halva datan för små sajter (mätt med `probe` den 28 november 2026).
  Kolumnerna finns kvar och är tomma, vilket betyder "alla".
- Bara slutgiltig data. En dag lagras genom att först radera det som finns för
  sajten och dagen, så en omkörning ger aldrig dubbletter. Dagen markeras klar
  i `site_days` först när allt är skrivet.
- Ordning: senaste veckans saknade dagar först, sedan historiken äldst först,
  eftersom Google tar bort en dag i taget i andra änden.
- Körningen stannar innan D1:s gratisgräns (100 000 skrivna rader per dygn).
  Budgeten är 80 000 och mäts med D1:s egna siffror i `d1_usage`.

## Dashboard

`dashboard/` är en Cloudflare Worker med statiska filer: gränssnittet i `public/`
och ett läs-API i `src/worker.js` som når D1 via bindningen `DB`, utan nyckel.
Konfigurationen (`wrangler.json`) skapas vid bygget av `scripts/write-config.mjs`
från byggvariabler hos Cloudflare, så databasens id aldrig hamnar i repot.

- Inloggning med lösenord (Worker-hemligheten `LOGIN_PASSWORD`, minst 16 tecken)
  och en signerad sessionskaka. Max 5 försök per minut och adress.
  Cloudflare Access godtas också om byggvariablerna för det finns.
- Utan giltig inloggning svarar API:et 401 och rör inte databasen.
- API:et läser, med två undantag: *markera klar* och *ångra* (`/api/finding-done`,
  `/api/finding-undo`). De kräver POST, inloggning och anrop från dashboardens egen
  adress, och tar bara ett åtgärdsnummer. Markera klar sparar en baslinje
  (sidans och sökfrågans siffror de senaste 28 dagarna) för effektmätningen.
- Parametrar tolkas strikt och når SQL endast som bundna värden.
- Dashboarden läser dagssummor (`site_daily`), inte rådata.

Uppsättning steg för steg: [docs/dashboard-setup.md](docs/dashboard-setup.md).

## Secrets

| Namn | Innehåll |
|---|---|
| `GSC_SA_KEY_B64` | Tjänstekontots JSON-nyckel, base64-kodad |
| `CF_ACCOUNT_ID` | Cloudflare-kontots id |
| `CF_D1_DATABASE_ID` | D1-databasens id |
| `CF_D1_TOKEN` | Cloudflare-nyckel med bara D1-behörighet |

Uppsättningen steg för steg: [docs/setup.md](docs/setup.md).

## Säkerhetsregler

- Nycklar bara som GitHub Secrets.
- Workflowet startar bara via schema eller manuellt, med `permissions: contents: read`.
- Bara GitHubs egna actions, låsta till commit.
- Loggen tar bara fasta meddelanden och antal. `src/log.js` kastar fel om något
  annat skickas in, och felsvar från Google och Cloudflare sparas i `sync_log`,
  aldrig i loggen.
- Inga npm-beroenden.

## Tester

```
npm test
```

Testerna använder påhittade data och en SQLite-databas i minnet.
