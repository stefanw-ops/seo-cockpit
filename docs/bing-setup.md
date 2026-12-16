# Bing Webmaster Tools: inloggning (en gång)

Cockpiten läser Bing med OAuth och behörigheten `webmaster.read`, som bara ger
läsrätt. API-nyckeln i Bing används inte, eftersom den även ger skrivrätt.

1. Lägg in sajterna med Bing-trafik i Bing Webmaster Tools (Import från
   Search Console går). Bara sajter som finns verifierade där hämtas.
2. Inställningar → API Access → OAuth Client. Redirect URI:
   `https://seo-cockpit.seo-cockpit-517.workers.dev/bing/callback`
3. Kör på din egen dator (Node 20 eller senare):

   ```
   curl -fsSL https://raw.githubusercontent.com/stefanw-ops/seo-cockpit/main/scripts/bing-auth.mjs -o bing-auth.mjs
   node bing-auth.mjs
   ```

   Skriptet frågar efter Client ID och Client Secret, öppnar Bings
   godkännandesida och växlar koden mot en refresh-token. Är GitHub CLI
   inloggad sparas `BING_CLIENT_ID`, `BING_CLIENT_SECRET` och
   `BING_REFRESH_TOKEN` direkt som secrets utan att skrivas ut. Annars skrivs de
   ut en gång för att läggas in för hand.
4. Ta bort `bing-auth.mjs` efteråt.

Refresh-token gäller tills åtkomsten återkallas i Bing Webmaster Tools. Läcker
den: återkalla där, kör skriptet igen.
