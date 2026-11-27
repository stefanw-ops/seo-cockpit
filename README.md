# SEO-cockpit

Hämtar Search Console-data varje natt till en privat Cloudflare D1-databas och
räknar fram en veckolista med åtgärder värderade i klick per månad.

Koden är publik. Nycklar, data och listan över sajter finns aldrig i repot.

## Status

Fas 0 (uppsättning). Workflowet kan skapa databasschemat, registrera alla
domän-properties som tjänstekontot kan läsa och göra en testinloggning.

## Uppgifter

| Uppgift | Vad den gör |
|---|---|
| `setup` | Skapar eller uppdaterar schemat, lägger in nya domän-properties i `sites`, kör sedan `check` |
| `check` | Loggar in mot Search Console och D1, kontrollerar att behörigheten bara är *Begränsad*, skriver en rad i `sync_log` |

Kör via **Actions → sync → Run workflow**. Schemat kör `check` varje natt 04:17 UTC.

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
