# Fas 2: dashboarden i Cloudflare

Tre steg, allt i kontot **seo-cockpit** och på gratisplaner. Inga nycklar behövs:
dashboarden når databasen via en bindning, och inloggningen sköts av Cloudflare Access.

## 1. Skapa Pages-projektet från repot

1. Välj kontot **seo-cockpit** och gå till **Workers & Pages → Create → Pages → Import an existing Git repository** (kan heta *Connect to Git*).
2. Koppla GitHub. Ge Cloudflare åtkomst till **bara** repot `stefanw-ops/seo-cockpit` (*Only select repositories*).
3. Välj repot och fyll i:
   - **Project name:** `seo-cockpit` (adressen blir `seo-cockpit.pages.dev`, eller med ett tillägg om namnet är upptaget)
   - **Production branch:** `main`
   - **Framework preset:** None
   - **Build command:** lämna tomt
   - **Build output directory:** `public`
   - **Root directory** (under *Advanced*): `dashboard`
4. Klicka **Save and Deploy**. Första bygget tar någon minut.
5. I projektet: **Settings → Builds → Branch control**: stäng av förhandsversioner för andra grenar
   (*Preview branch: None*). Då skapas inga extra adresser.

## 2. Koppla databasen

1. I Pages-projektet: **Settings → Bindings → Add → D1 database**.
2. **Variable name:** `DB`, **D1 database:** `seo-cockpit`. Spara.

Sidan går inte att använda ännu, och det är meningen: API:et vägrar svara tills inloggningen i steg 3 finns.

## 3. Inloggning med Cloudflare Access

1. Gå till **Zero Trust** i vänstermenyn. Första gången får du välja ett teamnamn och en plan:
   välj **Free**. Om Cloudflare ber om ett betalkort för gratisplanen, säg till innan du lägger in något.
2. **Access → Applications → Add an application → Self-hosted**.
3. **Application name:** `SEO-cockpit`. Lägg till två adresser (*public hostnames*):
   - `seo-cockpit.pages.dev`
   - `*.seo-cockpit.pages.dev`
4. **Policy:** namn `Bara Stefan`, **Action:** Allow, **Include → Emails:** din e-postadress.
5. **Login methods:** One-time PIN räcker. Du får en kod till e-posten när du loggar in.
6. Spara. Öppna sedan applikationen igen och kopiera **Application Audience (AUD) Tag**.
   Notera också teamets adress, `<teamnamn>.cloudflareaccess.com` (under *Settings → Custom Pages* eller överst i Zero Trust).

## 4. Berätta för API:et vem som får logga in

I Pages-projektet: **Settings → Variables and Secrets → Add** (Production), två stycken:

| Namn | Värde |
|---|---|
| `ACCESS_TEAM_DOMAIN` | `<teamnamn>.cloudflareaccess.com` (utan `https://`) |
| `ACCESS_AUD` | AUD-taggen från steg 3 |

Båda är vanliga variabler, inga hemligheter. Gör sedan en ny deploy:
**Deployments → ⋯ på senaste → Retry deployment**.

## 5. Kontroll (klart-kriteriet)

1. Öppna `https://seo-cockpit.pages.dev` i ett privat fönster. Du ska mötas av Cloudflares inloggning, inte av dashboarden.
2. Logga in med koden från e-posten. Dashboarden visar nyckeltal, sajter och tabellen, och uppe till höger *Data t.o.m.* och *senaste synk*.
3. Gör samma sak på telefonen.
4. Kontroll att datan är skyddad: öppna `https://seo-cockpit.pages.dev/api/overview` i ett privat fönster utan att logga in. Du ska få inloggningssidan, aldrig siffror.
