# Finance

Statische Vanilla-JS-PWA-Basis (kein Build-Tool, Tailwind/PapaParse/supabase-js per CDN), gleiches Supabase-Projekt wie Fuel & Flow.

## Einrichten
1. `supabase/schema.sql` im Supabase-SQL-Editor ausführen.
2. Auth: E-Mail/Passwort aktivieren (Registrierung danach ggf. wieder sperren – Single-User).
3. Lokal testen: `node test/parse.test.js`; App über einen statischen Server öffnen (z. B. `npx serve .`).
4. Deployment: GitHub Pages, Branch `main`. **Bei jeder Änderung an `app.js`, `parse.js` oder `index.html` beide Versionsstände hochzählen:** die `?v=`-Parameter in `index.html` und `SHELL_CACHE` in `sw.js` – sonst liefert der Browser die alte Datei weiter aus.
5. Als App installieren: URL im Handy-Browser öffnen → „Zum Startbildschirm hinzufügen“ (Chrome/Android: „App installieren“; iOS Safari: Teilen → „Zum Home-Bildschirm“).

## Aufbau
- `parse.js` – Profile (DKB Giro, DKB Visa, Trade Republic), Bereinigung (IBAN/Mandatsreferenzen), Hash, Umbuchungs- und Depotübertrag-Paarung. Ohne DOM, per Node testbar.
- `app.js` – Login, Konten, Import-Vorschau, Buchungsliste, Depotbestände.
- Duplikatschutz: `unique(user_id, raw_hash)` + Upsert mit `ignoreDuplicates`.

## Offen / Annahmen
- Trade-Republic-Spaltennamen sind nicht an einer echten Datei geprüft; DKB-Depot-Profil fehlt noch.
- Bon-Matching liest später `fuel_sync.payload.purchases` (enthält `splitTotals` je Bon) – keine Änderung an Fuel & Flow nötig.
- Kategorien/Regeln/KI-Fallback, Splits-UI und Dashboards sind im Schema vorbereitet, aber noch nicht in der UI.
