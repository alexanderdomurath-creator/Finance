# Projektregeln: Stash

## Architektur & Stack
- **Statische Vanilla-JS-PWA ohne Build-Tool** (kein Bundler, kein Transpiler, kein `npm`-Build).
- **Dateien im Projekt-Root:**
  - `index.html` – App-Shell, Boot-Fehleranzeige mit Cache-Notausgang (`resetApp()`), Split-/Kategorisierungs-Modal; lädt Tailwind CSS (`3.4.17`), PapaParse (`5.4.1`) und `@supabase/supabase-js` (`2.45.4`) per CDN.
  - `app.js` (ES-Modul) – Auth, Tab-Routing (`#import`, `#tx`, `#depot`, `#accounts`), CSV-Dropzone & Live-Verbuchungsmonitor, Depot-Ansicht, Kontenrahmen-Verwaltung.
  - `ledger.js` (ES-Modul) – `LedgerService` (Hauptbuch-Buchungen, Storno-&-Neu-Splits, Ember-Clearing, Händler-Batching) sowie `callWithRetry` (Timeout + automatische Retries).
  - `importer.js` (ES-Modul) – `BankImporter` & `BANK_PROFILES` (`dkb_giro`, `dkb_visa`, `tr_csv`), Encoding-Erkennung (`UTF-8` / `windows-1252`), Datenschutz-Bereinigung, Vorab-Hash-Abgleich und parallelisierte Verbuchung.
  - `journalView.js` (ES-Modul) – `JournalController` (Belegliste, Filter `Aktiv` / `Klärung 4990` / `Inkl. Stornos`, automatischer Umbuchungs-Abgleich, Split-Editor-Modal).
  - `confirmDialog.js` (ES-Modul) – `confirmDialog({title, message, confirmLabel, danger})` → `Promise<boolean>`: Bestätigungsdialog im App-Design, ersetzt `window.confirm` (nie `confirm()` verwenden; Import mit `?v=` in `costObjects.js` und `journalView.js` mit hochzählen).
  - `costObjects.js` (ES-Modul) – `CostObjectController` (Tab „Kontierung“, `#co`): Kostenstellen/Innenaufträge anlegen, bearbeiten, Status wechseln (Planned/Active/Closed), Löschen nur ohne Bebuchung.
  - `dashboard.js` (ES-Modul) – `DashboardController` (Tab „Übersicht“, Standard-Tab `#dash`: Zeitraum Monat/Quartal/Jahr/12 Monate/Gesamt, KPIs, Monatschart als Inline-SVG, Ausgaben nach Konto mit Vorperioden-Vergleich, Top-Händler, Kontostände, CSV-Export). Liest nur, bucht nichts; lädt alle aktiven Belege einmal und verwirft den Cache beim Verlassen des Tabs.
  - `report.js` (UMD / CommonJS) – DOM-freie Auswertung (`window.FinReport`, in Node per `require`): `summarize`, `costObjectReport` (Soll/Ist je Kostenstelle/Innenauftrag mit `spreadAmount` für `accrual_months`), `monthlySeries`, `netWorth`, `openClearing`, `monthMatrix`, CSV-Builder. Einnahmen = Ertragskonten (Haben), Ausgaben = Aufwandskonten (Soll, inkl. 4990 als „ungeklärt“); Kontoart aus `account_class`, sonst erste Kontoziffer. Umbuchungen zwischen Zahlungskonten zählen nie als Einnahme/Ausgabe, Stornos nie. DB-Stufe je Konto in `DB_BY_ACCOUNT` (DB I: 3000, 4310, 4320, 4340, 4710; DB III: 4650 und Sparen-Umbuchungen; übrige Aufwandskonten DB II; 4990 „ohne Stufe“), unabhängig von der Hierarchie. Kontenhierarchie nach Ausgabeart (4300 Wohnen, 4400 Mobilität, 4500 Freizeit, 4600 Persönliches, 4700 Versicherungen); Urlaub folgt später als Innenauftrag; Kaskade `cascade`: Einnahmen − DB I, − DB II, − DB III − ohne Stufe = Rest (Saldo). Die Kontenstruktur legt der Konten-Tab an (`seedKostenarten`).
  - `parse.js` (UMD / CommonJS) – DOM-freie Parser- und Transfer-Matching-Helfer (`window.FinParse` im Browser, `require('./parse.js')` in Node-Tests).
  - `paypal.js` (UMD / CommonJS) – DOM-freier PayPal-Aktivitätsbericht (`window.FinPayPal`): `parseRows` (Zahlungen mit Positionen, Warenkorb-Kindzeilen, ohne Umrechnung/Ausstehendes/Fremdwährung) und `matchPayments` (offene 4990-Bankumsätze, Betrag ±0,01 €, ±5 Tage, „PayPal“ im Text bevorzugt). Im Journal per Button „PayPal-Details“: Treffer-Liste, „Aufteilen“ öffnet den Split-Editor mit vorbefüllten Positionen (Konto bewusst leer). Spaltennamen aus dem Gedächtnis – mit echter Datei prüfen.
  - `amazon.js` (UMD / CommonJS) – DOM-freier Amazon-Bestellverlauf (`window.FinAmazon`, Datenexport „Meine Daten anfordern“ → `Retail.OrderHistory.*.csv`): `parseRows` (eine Zahlung je Lieferung = Bestellnummer + Versanddatum, Betrag = Summe „Total Owed“; Storniertes/Fremdwährung übersprungen) und `matchPayments` (wie PayPal, aber ±7 Tage, „Amazon“ bevorzugt; einzeln unzuordenbare Teillieferungen werden je Bestellung zusammengefasst nochmals versucht). Zusätzlich wird das CSV der Browser-Erweiterung „Order History Reporter“ erkannt (Spalten `order id,items,date,total,payments`; eine Zeile je Bestellung, Bankdatum aus `payments`, bei mehreren Artikeln `unsplit` → Beträge leer). Die Journal-Schaltfläche „PayPal-/Amazon-Details“ erkennt die Quelle an der Kopfzeile. Spaltennamen aus dem Gedächtnis – mit echter Datei prüfen.
  - `rules.js` (UMD / CommonJS) – Stichwortregeln (`window.FinRules`): `suggest` (Konto-Vorschlag je PayPal-/Amazon-Position; gelernte Wörter = ganzes Wort ≥ 4 Zeichen, manuelle Regeln = Teilstring mit 10-fachem Gewicht, Gleichstand → kein Vorschlag) und `learn` (Upsert-Zeilen aus bestätigten Splits). Tabelle `fin_category_rules` (Migration `supabase/category-rules.sql`; fehlt sie, bleibt das Konto wie bisher leer und der Button „Regeln“ ist ausgeblendet). Gelernt wird nur beim Buchen einer PayPal-/Amazon-Aufteilung, nie für 4990. Verwaltung im Journal über „Regeln (n)".
  - `sw.js` – Network-First Service Worker mit Offline-Fallback für App-Shell & CDN-Assets (**Supabase-Requests werden niemals gecacht**).
- **Cache-Versionierung (ZWINGEND bei jeder Frontend-Änderung):**
  Bei Änderungen an HTML/JS-Dateien immer **alle Versionsstellen synchron hochzählen** (Format `vYYYYMMDD-NNN`, aktuell `v20261213-007`), sonst liefern Browser/PWA veraltete Module aus und der Update-Check im Header bleibt dauerhaft auf `Update`:
  1. `app.js`: `APP_VERSION` (`'v20261213-NNN'`) und `CACHE_VER` (`'20261213-NNN'`) sowie alle `?v=`-Imports
  2. `sw.js`: `SHELL_CACHE = 'finance-shell-v20261213-NNN'` (neue lokale Dateien zusätzlich in `SHELL_ASSETS` eintragen)
  3. `index.html`: `styles.css?v=...` sowie alle `<script src="...?v=...">`
  4. Übrige ES-Module (`*.js`): alle `?v=`-Imports synchron auf `20261213-NNN` setzen
- **UI & Sicherheit:**
  - UI-Texte sind durchgehend auf **Deutsch**, Farbschema ist Tailwind Dark (`zinc-950`/`zinc-900`, Akzent `emerald`, Klärung/Warnung `amber`).
  - Alle dynamischen Werte in HTML-Templates zwingend mit `esc(...)` escapen.
  - Vor jedem Upload werden SEPA-Metatags auf `SVWZ+` reduziert und IBANs im Verwendungszweck maskiert (`[IBAN]`).

## Hosting, Git & Prüfung
- **GitHub-Repository:** `alexanderdomurath-creator/Finance`, Branch `main`
- **Deployment:** GitHub Pages (automatisches Deployment von `main`)
- **Commit & Push nach jeder Anforderung:** Nach jeder vollständig umgesetzten und geprüften Anforderung direkt committen und auf `main` pushen (ohne auf eine gesonderte Aufforderung zu warten).
- **Versionsangabe nach Commit & Push:** Nach jedem abgeschlossenen Commit und Push in der Abschlussantwort **immer die aktuellste Versionsnummer** (`APP_VERSION`, z. B. `v20261213-007`) explizit nennen, damit sie direkt mit der Anzeige im Header verglichen werden kann.
- **Pflicht-Check vor jedem Commit:**
  ```powershell
  node --check app.js; node --check ledger.js; node --check importer.js; node --check journalView.js; node --check dashboard.js; node --check sw.js; node test/parse.test.js; node --check paypal.js; node --check amazon.js; node --check rules.js; node test/report.test.js; node test/paypal.test.js; node test/amazon.test.js; node test/rules.test.js
  ```

## Shell & Umgebung
- **Betriebssystem / Shell:** Windows PowerShell 5.1
- **Befehlsketten:** Befehle immer mit `;` verketten, **niemals** `&&` oder `||` verwenden.

## Supabase & Hauptbuch-Datenmodell (Doppelte Buchführung)
- **Supabase-Projekt:** `https://odaxtofsxgzptrmwmpge.supabase.co` (identisches Projekt wie *Ember / Fuel & Flow*; strikte RLS über `user_id = auth.uid()`).
- **Auth-Lock & Netzwerk-Schutz:**
  - `createClient` nutzt einen No-Op-Auth-Lock (`lock: async (_n, _t, fn) => await fn()`), da `navigator.locks` bei installierter PWA + offenem Tab hängen bleiben kann.
  - Alle kritischen Datenbank-/RPC-Aufrufe laufen über `callWithRetry` (`12–15 s` Timeout + Retries), damit mobile Verbindungsabbrüche nie endlos blockieren.
- **Kern-Tabellen & Kontenlogik im Hauptbuch:**
  - `fin_accounts`: Kontenrahmen mit Text-ID (`id` z. B. `'1010'`, `name`, `account_class`, `parent_id`, `is_active` – **keine** `created_at`-Spalte; Abfragen immer nach `id` sortieren).
    - Sammel-/Oberkonten (`1000`, `1100`, `2000`, `2100`): nicht direkt bebuchen.
    - Zahlungskonten: `1010` (DKB Giro), `1110` (Trade Republic Verrechnung), `2110` (DKB Visa) bzw. aktive Konten mit `/^(10|11|12|21)\d{2}$/` (außer `1900`).
    - `1900`: Verrechnungskonto für vorerfasste Kassenbons aus *Ember*.
    - `4990`: Klärungskonto für noch nicht kategorisierte Bankumsätze (`status = 'open'`).
  - `fin_merchants`: Händlerstamm (`id`, `user_id`, `name`, `default_account_id`, Unique `user_id,name`). Ist `default_account_id` gesetzt, bucht der Import direkt darauf (`status = 'cleared'`) statt auf `4990`.
  - `fin_documents` & `fin_document_items`: Ausgeglichene Belege (Summe aller Positionen je Beleg = `0.00`; **Soll = positiv, Haben = negativ**).
    - Bankeingang (`+100 €`): Bankkonto `+100`, Ertrags-/Gegenkonto `-100`.
    - Bankausgang (`-50 €`): Aufwands-/Klärungskonto `+50`, Bankkonto `-50`.
  - **Unveränderbarkeit / Storno-Prinzip:** Gebuchte Belege werden nie überschrieben oder gelöscht. Umklassifizierungen und Splits laufen immer über `reclassifyOrSplitDocument`:
    1. Ursprungsbeleg per RPC `fin_reverse_document(p_doc_id)` stornieren (`status = 'reversed'`; dessen `raw_hash` bleibt als Duplikatsperre für künftige CSV-Importe erhalten!).
    2. Neuen ausgeglichenen Beleg per RPC `fin_post_document(...)` mit `p_raw_hash: null` und `p_status: 'cleared'` anlegen.
- **Hinweis zu Alt-/Depot-Schema:** `supabase/schema.sql` enthält noch Definitionen der ursprünglichen Tabellen inkl. Depot (`fin_depot_events`, `fin_instruments`, `fin_prices`). `renderDepot()` behandelt fehlende Depot-Tabellen im Hauptbuch-Schema defensiv ohne Absturz.

## CSV-Import & Ember-Integration
- **Import-Pipeline (`BankImporter.importCsvFile`):**
  1. CSV strikt prüfen (`.csv`), Profil & Headerzeile automatisch erkennen, `0,00 €`- und `Vorgemerkt`-Zeilen ausfiltern.
  2. Deterministischen `raw_hash` je Zeile lokal berechnen (`tx.ref` oder `bankAccountId|postingDate|amount|counterparty|purpose#tageszähler`).
  3. Bereits gebuchte `raw_hash`-Werte im Datumsbereich vorab gesammelt aus `fin_documents` laden (bekannte Umsätze werden lokal in `0 ms` übersprungen).
  4. Offene *Ember*-Bons (`source = 'ember_receipt'`, `status = 'open'`) laden und neue Händlernamen in 100er-Paketen (`preloadMerchants`) vorab anlegen/cachen.
  5. Mit 4 parallelen Workern, Screen-WakeLock und `AbortController` verbuchen (Pausieren/Fortsetzen ist jederzeit duplikatsicher möglich).
- **Ember-Kassenbon-Clearing (`1900`):** Passt eine Bankabbuchung zu einem offenen `ember_receipt`-Beleg (`±0,05 €` Betragstoleranz, `±4 Tage` Valuta-Differenz), bucht `clearEmberReceiptWithBank` automatisch `Soll 1900 / Haben Bankkonto` und setzt den Ember-Beleg auf `'cleared'`.
- **Umbuchungs-Abgleich (`JournalController.reconcileTransfers`):** Findet gegenläufige offene `4990`-Belege auf verschiedenen Zahlungskonten (`±0,01 €`, `±4 Tage`) und bucht sie entweder gegen ein aktives Geldtransit-Konto oder direkt Bank A → Bank B (mit Storno des zweiten Belegs).

## CO-Modul (Controlling)
- **Kontierungsobjekte:** Tabelle `fin_cost_objects` (Kostenstellen `COST_CENTER` + Innenaufträge `INTERNAL_ORDER`, Status `PLANNED`/`ACTIVE`/`CLOSED`), Migration `supabase/co-cost-objects.sql`. Positionen tragen optional `fin_document_items.cost_object_id` und `accrual_months` (Default 1).
- **Buchen:** `fin_post_document` bleibt unverändert; `LedgerService.applyCostObjects` setzt die Kontierung nach dem Buchen per UPDATE (Reihenfolge Bankzeile, dann Splits). Fehlt die Migration, blendet `JournalController` die CO-Felder automatisch aus. Abgeschlossene Objekte sind im Split-Editor nicht mehr wählbar. **Händler-Standardkontierung:** `fin_merchants.default_cost_object_id` (gesetzt per „Konto und Kontierung als Standard merken“ im Split-Editor oder in der Massenzuordnung); `LedgerService.postBankTransaction` kontiert neue Importbelege damit automatisch (nicht auf 4990, nie auf abgeschlossene Objekte, Fehler brechen den Import nicht ab). Massenzuordnung (Button „Massenzuordnung“ in der Belegliste): alle Aufwandspositionen eines Händlers per UPDATE einem Objekt zuordnen (optional `accrual_months`, überschreiben nur auf Wunsch; Beträge/Konten bleiben unverändert, kein Storno). Neue Objekte lassen sich direkt im Split-Editor über „+ Neu“ anlegen (`JournalController.createCostObject`, Status ACTIVE, wird sofort gewählt); die CO-Felder erscheinen auch bei noch leerer Tabelle.
- **Innenaufträge (statistischer Drilldown):** Migration `supabase/co-internal-order-numbers.sql` (Sequenz ab `10001`, Trigger setzt `code` neuer Innenaufträge; Kostenstelle `parent_cost_object_id` ist Pflicht). UI zeigt `10001 · Name`. Split-Editor: je Position zwei Auswahlfelder (`.split-cc` Kostenstelle, `.split-io` Innenauftrag); Innenauftrag-Liste filtert auf die gewählte Kostenstelle (Auto-Filter), Innenauftrag-Wahl setzt die Kostenstelle (Auto-Fill). Gespeichert wird weiter ein `cost_object_id` je Position (Innenauftrag, sonst Kostenstelle). Auswertung: `costObjectReport` liefert je Kostenstelle `children[]` mit Gesamtsumme und `accounts[]` (Kostenarten), das Dashboard zeigt sie als Drilldown.
