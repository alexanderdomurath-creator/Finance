// Ausführen: node test/assets.test.js
const assert = require('assert');
const A = require('../assets.js');

// 1. MANUAL_CONSTANT: manueller Wert oder Fallback auf Kaufpreis
assert.strictEqual(
  A.calculateAssetValue({
    purchasePrice: 12000,
    valuationModel: 'MANUAL_CONSTANT',
    manualCurrentValue: 13500
  }),
  13500
);
assert.strictEqual(
  A.calculateAssetValue({
    purchasePrice: 12000,
    valuationModel: 'MANUAL_CONSTANT',
    manualCurrentValue: null
  }),
  12000
);
assert.strictEqual(
  A.calculateAssetValue({
    purchasePrice: 1000,
    valuationModel: 'MANUAL_CONSTANT',
    manualCurrentValue: -50
  }),
  0
);

// 2. LINEAR_DEPRECIATION: Start, Mitte, Ende, nach Ablauf
const kitchen = {
  purchaseDate: '2020-01-15',
  purchasePrice: 10000,
  valuationModel: 'LINEAR_DEPRECIATION',
  usefulLifeYears: 10,
  residualValue: 1000
};
// Tag des Kaufs -> 0 Monate -> 10.000
assert.strictEqual(A.calculateAssetValue(kitchen, new Date('2020-01-15T12:00:00Z')), 10000);
// Nach exakt 5 Jahren (60 von 120 Monaten): 10000 - (9000 / 120) * 60 = 5500
assert.strictEqual(A.calculateAssetValue(kitchen, new Date('2025-01-15T12:00:00Z')), 5500);
// Einen Tag vor vollem Monat: 2020-02-14 -> 0 volle Monate -> 10000
assert.strictEqual(A.calculateAssetValue(kitchen, new Date('2020-02-14T12:00:00Z')), 10000);
// Exakt 10 Jahre -> Restwert 1000
assert.strictEqual(A.calculateAssetValue(kitchen, new Date('2030-01-15T12:00:00Z')), 1000);
// Nach Ablauf (15 Jahre) -> bleibt auf Restwert 1000
assert.strictEqual(A.calculateAssetValue(kitchen, new Date('2035-06-01T12:00:00Z')), 1000);

// 3. Kaufdatum in der Zukunft -> 0 Monate Abschreibung
assert.strictEqual(A.calculateAssetValue(kitchen, new Date('2019-12-01T12:00:00Z')), 10000);

// 4. DEGRESSIVE_DEPRECIATION: 10 Jahre -> 20% p.a. (bei 5 Jahren gedeckelt auf 30% p.a.), gedeckelt durch residualValue
const bike = {
  purchaseDate: '2024-01-01',
  purchasePrice: 4000,
  valuationModel: 'DEGRESSIVE_DEPRECIATION',
  usefulLifeYears: 10,
  residualValue: 500
};
assert.strictEqual(A.calculateAssetValue(bike, new Date('2024-01-01T12:00:00Z')), 4000);
assert.strictEqual(A.calculateAssetValue(bike, new Date('2025-01-01T12:00:00Z')), 3200); // 4000 * 0.8
assert.strictEqual(A.calculateAssetValue(bike, new Date('2026-01-01T12:00:00Z')), 2560); // 4000 * 0.64
// 5 Jahre: 2 / 5 = 0.40 -> auf 0.30 (30%) gedeckelt
assert.strictEqual(
  A.calculateAssetValue({
    purchaseDate: '2024-01-01',
    purchasePrice: 1000,
    valuationModel: 'DEGRESSIVE_DEPRECIATION',
    usefulLifeYears: 5,
    residualValue: 0
  }, new Date('2025-01-01T12:00:00Z')),
  700
);
// Sehr lange Laufzeit -> durch residualValue gedeckelt
assert.strictEqual(A.calculateAssetValue(bike, new Date('2050-01-01T12:00:00Z')), 500);

// 5. Snake-case Supabase-Zeilen & fehlende/negative Werte
assert.strictEqual(
  A.calculateAssetValue({
    purchase_date: '2025-01-01',
    purchase_price: 1200,
    valuation_model: 'LINEAR_DEPRECIATION',
    useful_life_years: 2,
    residual_value: 0
  }, new Date('2026-01-01T12:00:00Z')),
  600
);
assert.strictEqual(
  A.calculateAssetValue({
    purchase_date: '2025-01-01',
    purchase_price: -100,
    valuation_model: 'LINEAR_DEPRECIATION',
    useful_life_years: 5,
    residual_value: -20
  }, new Date('2026-01-01T12:00:00Z')),
  0
);

// 6. getTotalAssetsValue & summarizeAssets
assert.strictEqual(A.getTotalAssetsValue([kitchen, bike], new Date('2025-01-15T12:00:00Z')), 8700);
assert.strictEqual(A.getTotalAssetsValue([]), 0);
const summary = A.summarizeAssets([kitchen, bike], new Date('2025-01-15T12:00:00Z'));
assert.strictEqual(summary.count, 2);
assert.strictEqual(summary.purchaseTotal, 14000);
assert.strictEqual(summary.currentTotal, 8700); // 5500 + 3200
assert.strictEqual(summary.depreciationTotal, 5300);
assert.strictEqual(summary.depreciationPct, 37.86);

// 7. State-Migration für alte localStorage-Stände ohne assets-Array
assert.deepStrictEqual(A.migrateAssetsState(null), { assets: [] });
assert.deepStrictEqual(A.migrateAssetsState({ version: 1 }), { version: 1, assets: [] });
assert.deepStrictEqual(A.migrateAssetsState({ assets: 'broken' }), { assets: [] });
const migrated = A.migrateAssetsState({
  version: 2,
  assets: [{ name: 'Klavier', category: 'MUSIC_ART', purchaseDate: '2022-05-01', purchasePrice: 8000, valuationModel: 'MANUAL_CONSTANT' }]
});
assert.strictEqual(migrated.version, 2);
assert.strictEqual(migrated.assets.length, 1);
assert.strictEqual(migrated.assets[0].purchase_price, 8000);
assert.deepStrictEqual(migrated.assets[0].attachments, []);

// 8. Restgarantie-Tage
assert.strictEqual(A.warrantyDaysRemaining({ warrantyEndDate: '2026-12-20' }, new Date('2026-12-05T12:00:00Z')), 15);
assert.strictEqual(A.warrantyDaysRemaining({ warrantyEndDate: null }), null);

// 9. Anlagen-Nebenbuch: Kategorie-Konto & Abstimmung mit Hauptbuch (15xx)
assert.strictEqual(A.defaultAccountForCategory('MOBILITY'), '1510');
assert.strictEqual(A.defaultAccountForCategory('ELECTRONICS'), '1520');
assert.strictEqual(A.defaultAccountForCategory('HOME_KITCHEN'), '1530');
assert.strictEqual(A.defaultAccountForCategory('OTHER'), '1590');

const bikeMob = { ...bike, category: 'MOBILITY' };
const reconDue = A.reconcileSubledger(
  [bikeMob],
  [{ account_id: '1510', amount: 4000 }, { account_id: '1010', amount: 5000 }],
  new Date('2025-01-15T12:00:00Z')
);
assert.strictEqual(reconDue.ledgerTotal, 4000);
assert.strictEqual(reconDue.subledgerTotal, 3200);
assert.strictEqual(reconDue.diff, 800);
assert.strictEqual(reconDue.status, 'depreciation_due');
assert.deepStrictEqual(reconDue.byAccount, [{ accountId: '1510', ledgerBalance: 4000, subledgerValue: 3200, diff: 800 }]);

const reconOk = A.reconcileSubledger(
  [bikeMob],
  new Map([['1510', 3200]]),
  new Date('2025-01-15T12:00:00Z')
);
assert.strictEqual(reconOk.diff, 0);
assert.strictEqual(reconOk.status, 'balanced');

// Monatliche AfA-Berechnung (FI-AA)
assert.strictEqual(A.periodEndDate('2026-02'), '2026-02-28');
assert.strictEqual(A.periodEndDate('2024-02'), '2024-02-29');

const afaAssets = [
  {
    id: 'a1',
    name: 'E-Bike',
    asset_account: '1510',
    depreciation_account: '4800',
    purchase_date: '2026-01-15',
    purchase_price: 1000,
    residual_value: 100,
    useful_life_months: 10,
    status: 'ACTIVE'
  },
  {
    id: 'a2',
    name: 'Schreibtisch (Rundung)',
    asset_account: '1530',
    depreciation_account: '4800',
    purchase_date: '2026-01-01',
    purchase_price: 100,
    residual_value: 0,
    useful_life_months: 3,
    status: 'ACTIVE'
  },
  {
    id: 'a3',
    name: 'Abgang',
    asset_account: '1520',
    purchase_date: '2026-01-01',
    purchase_price: 500,
    residual_value: 0,
    useful_life_months: 10,
    status: 'RETIRED'
  },
  {
    id: 'a4',
    name: 'Zukunftskauf',
    asset_account: '1520',
    purchase_date: '2026-12-01',
    purchase_price: 600,
    residual_value: 0,
    useful_life_months: 12,
    status: 'ACTIVE'
  }
];

const afaJan = A.calculateMonthlyAfaForPeriod(afaAssets, '2026-01');
assert.strictEqual(afaJan.monthEnd, '2026-01-31');
assert.strictEqual(afaJan.rows.length, 2);
assert.strictEqual(afaJan.rows[0].amount, 90);
assert.strictEqual(afaJan.rows[1].amount, 33.33);
assert.strictEqual(afaJan.total, 123.33);

// Im 3. Monat (2026-03) schließt Schreibtisch exakt auf Restwert 0 ab (33.34 statt 33.33)
const afaMar = A.calculateMonthlyAfaForPeriod(afaAssets, '2026-03');
assert.strictEqual(afaMar.rows[1].amount, 33.34);
assert.strictEqual(afaMar.rows[1].remainingAfter, 0);

// Im 4. Monat (2026-04) ist Schreibtisch abgelaufen, nur E-Bike bleibt aktiv
const afaApr = A.calculateMonthlyAfaForPeriod(afaAssets, '2026-04');
assert.strictEqual(afaApr.rows.length, 1);
assert.strictEqual(afaApr.rows[0].assetId, 'a1');
assert.strictEqual(afaApr.total, 90);

console.log('assets.test.js: alle Tests bestanden');
