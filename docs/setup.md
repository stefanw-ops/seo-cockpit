# Fas 0: det du gör själv

Sex steg, cirka en timme. Allt är gratis. Skriv aldrig in en nyckel i chatten,
i en fil i repot eller i ett ärende. Nycklar går bara in under
*Settings → Secrets* i GitHub.

## 1. Google Cloud-projekt och Search Console API

1. Gå till <https://console.cloud.google.com/> och skapa ett nytt projekt, till exempel `seo-cockpit`.
2. Gå till **APIs & Services → Library**, sök på **Google Search Console API** och klicka **Enable**.

## 2. Tjänstekonto och nyckel

1. Gå till **IAM & Admin → Service Accounts → Create service account**.
2. Namn: `seo-cockpit-reader`. Klicka **Create and continue**.
3. Hoppa över steget som ger roller. Kontot ska inte ha några roller i Google Cloud. Klicka **Done**.
4. Öppna kontot, gå till fliken **Keys → Add key → Create new key → JSON**. En fil laddas ner.
5. Kopiera kontots e-postadress (slutar på `iam.gserviceaccount.com`). Du behöver den i steg 3.

Om Google säger att nyckelskapande är avstängt av en organisationspolicy: säg till, så går vi igenom det.

Låt JSON-filen ligga kvar tills steg 6 är klart, och radera den sedan.

## 3. Läsrätt i Search Console

Gör detta för **varje** domän-property:

1. Öppna propertyn i <https://search.google.com/search-console>.
2. **Inställningar → Användare och behörigheter → Lägg till användare**.
3. Klistra in tjänstekontots e-postadress, välj behörighet **Begränsad** och spara.

Cockpiten vägrar köra om någon property har mer än *Begränsad*.
Properties som läggs till senare plockas upp nästa gång `setup` körs.

## 4. Cloudflare: databas och nyckel

**Rekommendation: lägg cockpiten i ett eget, nytt Cloudflare-konto.**
En D1-nyckel ser ut att gälla alla D1-databaser i kontot, inte en enskild.
Ett eget konto (gratis) gör att nyckeln garanterat inte når något som hör till sajterna.

1. Skapa kontot och logga in.
2. Gå till **Storage & Databases → D1 → Create database**. Namn: `seo-cockpit`. Välj plats i Västeuropa om du får frågan.
3. Kopiera **Database ID** från databasens sida.
4. Kopiera **Account ID** (står på kontots översiktssida, eller under databasens API-uppgifter).
5. Gå till **My Profile → API Tokens → Create Token → Create Custom Token**:
   - Namn: `seo-cockpit-d1`
   - Permissions: **Account · D1 · Edit**
   - Account Resources: **Include · det nya kontot**
   - Om du får välja en enskild databas: välj `seo-cockpit`.
   - Inget annat.
6. Klicka **Create Token** och kopiera nyckeln. Den visas bara en gång.

## 5. GitHub-repo

1. Skapa ett nytt **publikt** repo, till exempel `seo-cockpit`. Lägg inte till README, licens eller `.gitignore`. Det ska vara tomt.
2. **Settings → Advanced Security** (eller *Code security*): kontrollera att **Secret scanning** och **Push protection** är påslagna.
3. **Settings → Actions → General**:
   - *Actions permissions*: **Allow [ditt konto], and select non-[ditt konto], actions and reusable workflows**, kryssa bara **Allow actions created by GitHub**.
   - *Approval for running fork pull request workflows*: **Require approval for all external contributors**.
   - *Workflow permissions*: **Read repository contents and packages permissions**.
4. Ge Claude åtkomst till repot (via GitHub-kopplingen i Claude) och säg vad repot heter. Claude pushar koden och lägger sedan till grenskyddet med dig.

## 6. Secrets

**Settings → Secrets and variables → Actions → New repository secret**, fyra stycken:

| Namn | Värde |
|---|---|
| `GSC_SA_KEY_B64` | JSON-filen base64-kodad, se nedan |
| `CF_ACCOUNT_ID` | Account ID från steg 4 |
| `CF_D1_DATABASE_ID` | Database ID från steg 4 |
| `CF_D1_TOKEN` | Nyckeln från steg 4 |

Base64-koda JSON-filen direkt till urklipp:

- **Mac** (Terminal): `base64 -i ~/Downloads/FILNAMN.json | pbcopy`
- **Windows** (PowerShell): `[Convert]::ToBase64String([IO.File]::ReadAllBytes("$HOME\Downloads\FILNAMN.json")) | Set-Clipboard`

Klistra in som värde för `GSC_SA_KEY_B64`. **Radera sedan JSON-filen och töm papperskorgen.**

## 7. Testkörning (klart-kriteriet för fas 0)

1. **Actions → sync → Run workflow**, välj uppgift **setup**, klicka **Run workflow**.
2. Loggen ska bara visa rader av den här typen, med dina antal:

   ```
   Startar task=setup
   Schema klart statements=15
   Sajtlista uppdaterad domain_properties=N new_sites=N active_sites=N skipped_url_prefix=0
   Search Console nås properties=N restricted=N too_much_access=0 lost_access=0
   Rad skriven i sync_log
   Klart task=setup
   ```

3. Kontrollera i Cloudflare under **D1 → seo-cockpit → Console**:

   ```sql
   SELECT task, status, rows, finished_at FROM sync_log ORDER BY id DESC LIMIT 5;
   ```

   Det ska finnas en rad med `check` och `ok`.

## Om något går fel

- Loggen visar bara en kort felrad, till exempel `Fel: Search Console svarade med fel (HTTP 403)`.
  Hela felmeddelandet finns i `sync_log.error` i D1.
- Om en nyckel kan ha läckt: spärra den hos Google eller Cloudflare, skapa en ny,
  uppdatera secreten och granska `sync_log` för oväntade skrivningar.
