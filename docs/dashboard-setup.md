# Fas 2: dashboarden i Cloudflare

Dashboarden är en Cloudflare Worker med statiska filer, i kontot **seo-cockpit**
och på gratisplanen. Den når databasen via en koppling (bindning) utan nyckel,
och inloggningen sköts av Cloudflare Access. Databasens id och Access-uppgifterna
läggs in som byggvariabler hos Cloudflare, inte i det publika repot.

## 1. Skapa Workern från repot

I formuläret *Set up your application* (Workers & Pages → Create app → GitHub → `stefanw-ops/seo-cockpit`):

| Fält | Värde |
|---|---|
| **Project name** | `seo-cockpit` |
| **Build command** | `node scripts/write-config.mjs` |
| **Deploy command** | `npx wrangler deploy` (står redan där) |
| **Preview command** | spelar ingen roll, förhandsbyggen stängs av nedan |
| **Enable Preview builds** | **av** |
| **Protect with Cloudflare Access** | **på** |

Öppna **Advanced settings**:

- **Root directory** (kan heta *Path*): `dashboard`
- **Build variables**: lägg till `D1_DATABASE_ID` med databasens id (samma värde som secreten i GitHub).
  Finns inget fält för byggvariabler här, gör det efter skapandet under
  **Settings → Build → Variables and secrets**.

Klicka **Deploy**. I bygg-loggen ska det stå
`wrangler.json skriven. Databas kopplad: ja. Access-kontroll: nej.` Att Access-kontrollen
är *nej* är väntat än så länge.

Om Cloudflare frågar efter ett teamnamn för Zero Trust när Access slås på: välj ett
kort namn, till exempel `stefanw`, och planen **Free**. Om du blir ombedd att lägga
in ett betalkort, avbryt och säg till.

## 2. Kontrollera inloggningsregeln

1. Gå till **Zero Trust → Access → Applications** och öppna applikationen som skapades för `seo-cockpit`.
2. Kontrollera **Policies**: bara din egen e-postadress ska vara tillåten. Ta bort allt annat.
3. Kontrollera att den skyddar adressen `seo-cockpit.<ditt-konto>.workers.dev`.
4. Kopiera **Application Audience (AUD) Tag** (under *Basic information* eller *Additional settings*).
5. Notera teamets adress: `<teamnamn>.cloudflareaccess.com`.

## 3. Lägg in Access-uppgifterna och bygg om

I Workern: **Settings → Build → Variables and secrets**, lägg till:

| Namn | Värde |
|---|---|
| `ACCESS_TEAM_DOMAIN` | `<teamnamn>.cloudflareaccess.com` (utan `https://`) |
| `ACCESS_AUD` | AUD-taggen från steg 2 |

Bygg om: **Deployments → View build → Retry build**, eller gör en ny commit.
Bygg-loggen ska nu visa `Databas kopplad: ja. Access-kontroll: ja.`

## 4. Kontroll (klart-kriteriet)

1. Öppna `https://seo-cockpit.<ditt-konto>.workers.dev` i ett privat fönster. Du ska först mötas av Cloudflares inloggning.
2. Logga in med koden från e-posten. Dashboarden visar nyckeltal, sajter och tabellen, och uppe till höger *Data t.o.m.* och *senaste synk*.
3. Gör samma sak på telefonen.
4. Öppna `https://seo-cockpit.<ditt-konto>.workers.dev/api/overview` i ett privat fönster utan att logga in. Du ska få inloggningssidan, aldrig siffror.
