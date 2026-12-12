# Feature Specification: Real Assets & Inventory (Vermögensgegenstände)

## 1. Objective
Erweitere Stash um die Verwaltung materieller Vermögensgegenstände (z. B. Klavier, Einbauküche, E-Bike). Diese sollen im Gesamtvermögen (Net Worth) berücksichtigt, realistisch abgeschrieben und optional mit bestehenden Ausgaben-Transaktionen verknüpft werden können.

## 2. Data Model (`Asset` Entity)
Erstelle ein neues Datenmodell/Schema `Asset`:

- `id`: UUID / String (Primary Key)
- `userId`: String (Foreign Key)
- `name`: String (z. B. "Steinway Klavier", "Nobilia Einbauküche")
- `category`: Enum (`HOME_KITCHEN`, `MUSIC_ART`, `MOBILITY`, `ELECTRONICS`, `JEWELRY_WATCHES`, `OTHER`)
- `purchaseDate`: ISO Date String
- `purchasePrice`: Number (Decimal, in Hauptwährung)
- `valuationModel`: Enum (`LINEAR_DEPRECIATION`, `DEGRESSIVE_DEPRECIATION`, `MANUAL_CONSTANT`)
- `usefulLifeYears`: Number | null (Pflicht bei Abschreibung, z. B. `10` für Küche)
- `residualValue`: Number (Standard: `0` oder z. B. 10% des Kaufpreises)
- `manualCurrentValue`: Number | null (Nur aktiv bei `MANUAL_CONSTANT`)
- `linkedTransactionId`: String | null (Optional: Referenz auf bestehende Ausgaben-Transaktion)
- `warrantyEndDate`: ISO Date String | null
- `serialNumber`: String | null
- `notes`: String | null
- `attachments`: Array of `{ id: string, type: 'IMAGE' | 'INVOICE_PDF', url: string }`
- `createdAt`: Timestamp
- `updatedAt`: Timestamp

## 3. Core Business Logic (Valuation Engine)
Implementiere eine pure Utility-Funktion `calculateAssetValue(asset: Asset, targetDate: Date = new Date()): number`:

1. **MANUAL_CONSTANT:**
   - Return `asset.manualCurrentValue ?? asset.purchasePrice`.
2. **LINEAR_DEPRECIATION:**
   - Berechne verstrichene Monate (`monthsElapsed`) zwischen `purchaseDate` und `targetDate`.
   - Gesamtlaufzeit in Monaten: `totalMonths = asset.usefulLifeYears * 12`.
   - Wenn `monthsElapsed >= totalMonths`, return `asset.residualValue`.
   - Monatliche Abschreibung: `monthlyDep = (asset.purchasePrice - asset.residualValue) / totalMonths`.
   - Return `Math.max(asset.residualValue, asset.purchasePrice - (monthlyDep * monthsElapsed))`.
3. **DEGRESSIVE_DEPRECIATION:**
   - Jährlicher Abschreibungssatz (z. B. 20% oder dynamisch `2 / usefulLifeYears`), gedeckelt durch `residualValue`.

## 4. Net-Worth & Cashflow Rules
- **Net Worth Berechnung:**
  - `LiquidNetWorth` = Summe aller Konten/Depots minus Verbindlichkeiten.
  - `TotalNetWorth` = `LiquidNetWorth` + Summe aller aktuellen `Asset`-Werte.
- **Dashboard-Integration:**
  - Füge im Net-Worth-Chart/Header einen globalen Filter-Toggle hinzu: `[Nur liquide Mittel | Gesamtvermögen (inkl. Sachwerte)]`.
- **Anti-Double-Counting (Transaktions-Verknüpfung):**
  - Wird ein Asset mit einer bestehenden Ausgabe (`linkedTransactionId`) verknüpft, bleibt die Ausgabe im Cashflow-Bericht sichtbar, wird aber im Asset-Detail als „Bereits über Transaktion X erfasst“ markiert.

## 5. UI / UX Requirements
- **Navigation:** Neuer Bereich/Tab „Sachwerte“ (oder Unterpunkt unter „Vermögen“).
- **Overview Screen:**
  - KPI-Header: Gesamtwert Sachwerte, Ursprünglicher Kaufwert, Gesamter Wertverlust (in € und %).
  - Gruppierte Liste nach `category`.
  - Jede Asset-Card zeigt: Name, Kategorie-Icon, Aktueller Wert, Progress-Bar (`currentValue / purchasePrice`), Restgarantie-Badge (falls `< 60 Tage`).
- **Create / Edit Form (Drawer oder Modal):**
  - Schritt 1: Basisdaten (Name, Kategorie, Kaufpreis, Kaufdatum).
  - Schritt 2: Bewertungslogik (Toggle: „Wert stabil halten“ vs. „Automatisch abschreiben“ -> Dropdown für Nutzungsdauer: 3, 5, 10, 15 Jahre).
  - Schritt 3 (Optional/Collapsible): Beleg-Upload, Seriennummer, Garantieende, Transaktion verknüpfen.

## 6. Acceptance Criteria & Edge Cases
- [ ] Kaufdatum in der Zukunft wird abgefangen oder mit `0` Monaten Abschreibung berechnet.
- [ ] Negative Werte sind ausgeschlossen (`Math.max(0, ...)`).
- [ ] Bestehende Nutzer ohne Sachwerte sehen keine verzerrten Charts; der Toggle erscheint erst, sobald mindestens 1 Asset angelegt wurde (oder als dezenter Empty-State-Hinweis).
- [ ] Unit-Tests für `calculateAssetValue` decken lineare Abschreibung, Ablauf der Nutzungsdauer und manuelle Werte ab.