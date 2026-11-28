# Fas 2: dashboarden i Cloudflare

Dashboarden är en Cloudflare Worker med statiska filer, i kontot **seo-cockpit**
och på gratisplanen. Den når databasen via en koppling (bindning) utan nyckel.
Inloggningen sker med ett lösenord som bara finns som krypterad hemlighet i
Cloudflare. Zero Trust/Access används inte, eftersom det kräver ett betalkort.

## 1. Skapa Workern från repot (klart 28 november)

Workern skapades från repot med:

| Fält | Värde |
|---|---|
| Path / Root directory | `/dashboard` |
| Build command | `node scripts/write-config.mjs` |
| Deploy command | `npx wrangler deploy` |
| Preview builds | av |
| Byggvariabel `D1_DATABASE_ID` | databasens id |

Varje push till `main` bygger om Workern automatiskt.

## 2. Sätt lösenordet

1. Skapa ett långt, slumpat lösenord i din lösenordshanterare, minst 20 tecken.
   Under 16 tecken vägrar dashboarden använda det. Skicka det aldrig i chatten.
2. Gå till Workern **seo-cockpit → Settings → Variables and secrets**.
   Det är de vanliga variablerna för Workern, **inte** byggvariablerna under *Build*.
3. **Add** → **Type: Secret** → **Variable name:** `LOGIN_PASSWORD` → klistra in lösenordet → **Deploy** (eller **Save**).

Hemligheten ligger kvar vid varje ny deploy. Byter du lösenordet loggas alla webbläsare ut.

## 3. Kontroll (klart-kriteriet)

1. Öppna `https://seo-cockpit.seo-cockpit-517.workers.dev`. Du ska se en inloggningsruta, inga siffror.
2. Logga in. Dashboarden visar nyckeltal, sajter och tabellen, och uppe till höger *Data t.o.m.* och *senaste synk*.
3. Gör samma sak på telefonen. Sessionen gäller i 30 dagar per webbläsare.
4. Öppna `https://seo-cockpit.seo-cockpit-517.workers.dev/api/overview` i ett privat fönster.
   Svaret ska vara `{"error":"Inte inloggad"}`, aldrig siffror.

## Skydd

- Lösenordet jämförs i konstant tid. Max 5 försök per minut och adress.
- Sessionen är en signerad kaka (`HttpOnly`, `Secure`, `SameSite=Strict`) som sidans
  skript inte kan läsa och som aldrig skickas från andra sajter.
- In- och utloggning godtas bara från dashboardens egen adress.
- API:et läser bara. Utan giltig session svarar det 401 och rör inte databasen.
- Vill du senare använda Cloudflare Access i stället: lägg in byggvariablerna
  `ACCESS_TEAM_DOMAIN` och `ACCESS_AUD`, så godtas även en Access-inloggning.
