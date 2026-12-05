// Ausführen: node test/carbon.test.js
const assert = require('assert');
const C = require('../carbon.js');

// 1. Haversine + ICAO 95 km + RFI 2.0 + Kabinenklasse (HAJ -> FUE)
const hajFue = C.calcFlight({ fromCode: 'HAJ', toCode: 'FUE', cabinClass: 'economy', roundTrip: false });
assert(hajFue.greatCircleKm > 3100 && hajFue.greatCircleKm < 3350, `HAJ-FUE Großkreis unerwartet: ${hajFue.greatCircleKm}`);
assert.strictEqual(hajFue.detourKm, 95);
assert.strictEqual(hajFue.totalKm, Math.round((hajFue.greatCircleKm + 95) * 100) / 100);
assert.strictEqual(hajFue.cabinFactor, 1.0);
assert.strictEqual(hajFue.rfi, 2.0);

const hajFueBiz = C.calcFlight({ fromCode: 'HAJ', toCode: 'FUE', cabinClass: 'business', roundTrip: true });
assert.strictEqual(hajFueBiz.detourKm, 190);
assert(Math.abs(hajFueBiz.co2eKg - hajFue.co2eKg * 4) < 0.1, 'Hin+Rück + Business (2.0x) muss ~4x Economy One-Way sein');

// 2. Unbekannter IATA-Code wirft klare Meldung; manuelle km funktioniert als Fallback
assert.throws(() => C.calcFlight({ fromCode: 'HAJ', toCode: 'ZZZ' }), /Unbekannter IATA-Code/);
const manualFlight = C.calcFlight({ distanceKm: 1000, cabinClass: 'economy', roundTrip: false });
assert.strictEqual(manualFlight.totalKm, 1095);
assert.strictEqual(manualFlight.co2eKg, Math.round(1095 * 0.115 * 2.0 * 1.0 * 100) / 100);

// 3. Historisierte Emissionsfaktoren
const factors = [
  { category: 'electricity_mix', unit: 'kwh', factor_kg_co2e: 0.434, valid_from: '2022-01-01', valid_to: '2023-12-31' },
  { category: 'electricity_mix', unit: 'kwh', factor_kg_co2e: 0.380, valid_from: '2024-01-01', valid_to: null }
];
assert.strictEqual(C.resolveFactor(factors, 'electricity_mix', 'kwh', '2023-06-01'), 0.434);
assert.strictEqual(C.resolveFactor(factors, 'electricity_mix', 'kwh', '2026-03-01'), 0.380);

// 4. Aktivitätsrechner inkl. Kompensation (negativ)
const fuel = C.calcActivity({ category: 'car_petrol', unit: 'liter', quantity: 40, date: '2026-05-01', factors });
assert.strictEqual(fuel.co2eKg, 94.8);
const offset = C.calcActivity({ category: 'electricity_mix', unit: 'kwh', quantity: 100, date: '2026-05-01', factors, isOffset: true });
assert.strictEqual(offset.co2eKg, -38);

// 5. CO-PA-Aggregation & Intensitätskennzahlen
const cos = [
  { id: 'co1', code: '1200-MOBILITAET', name: 'Mobilität', type: 'COST_CENTER' },
  { id: 'co2', code: 'IO-2027-ARGENTINIEN', name: 'Argentinien', type: 'INTERNAL_ORDER' }
];
const entries = [
  { booking_date: '2026-05-01', sector: 'mobility', cost_object_id: 'co1', co2e_kg: 100, is_offset_or_feedin: false, status: 'verified' },
  { booking_date: '2026-05-02', sector: 'mobility', cost_object_id: 'co2', co2e_kg: 500, is_offset_or_feedin: false, status: 'estimated' },
  { booking_date: '2026-05-03', sector: 'housing', cost_object_id: 'co1', co2e_kg: -50, is_offset_or_feedin: true, status: 'verified' }
];
const financeDocs = [
  { posting_date: '2026-05-01', status: 'cleared', fin_document_items: [{ account_id: '3000', amount: -3000 }, { account_id: '1010', amount: 3000 }] },
  { posting_date: '2026-05-02', status: 'cleared', fin_document_items: [{ account_id: '4500', amount: 200, cost_object_id: 'co2' }, { account_id: '1010', amount: -200 }] }
];
const sum = C.summarizeCarbon(entries, { costObjects: cos, financeDocs, periodStart: '2026-01-01', periodEnd: '2026-12-31' });
assert.strictEqual(sum.grossKg, 600);
assert.strictEqual(sum.offsetKg, 50);
assert.strictEqual(sum.netKg, 550);
assert.strictEqual(sum.estimatedCount, 1);
assert.strictEqual(sum.kgPerEur, 3);
assert.strictEqual(sum.kgPer1000Income, 200);
assert.strictEqual(sum.byCostObject[0].code, 'IO-2027-ARGENTINIEN');
assert.strictEqual(sum.byCostObject[0].kgPerEur, 2.5);

// 6. Bank-Import-Regeln (Phase 2)
const bankCos = [
  { id: 'w1', code: '1000-WOHNEN', type: 'COST_CENTER', status: 'ACTIVE', default_sector: 'housing' },
  { id: 'm1', code: '1200-MOBILITAET', type: 'COST_CENTER', status: 'ACTIVE', default_sector: 'mobility' }
];
const dbTx = C.matchBankTransactionCarbon(
  { postingDate: '2026-06-01', amount: -100, counterparty: 'DB Vertrieb GmbH', purpose: 'ICE Ticket', rawHash: 'h1' },
  { costObjects: bankCos }
);
assert.strictEqual(dbTx.activity_type, 'train_ticket');
assert.strictEqual(dbTx.status, 'verified');
assert.strictEqual(dbTx.co2e_kg, 18);
assert.strictEqual(dbTx.cost_object_id, 'm1');
assert.strictEqual(dbTx.source_ref_id, 'h1');

const gasTx = C.matchBankTransactionCarbon(
  { postingDate: '2026-06-02', amount: -110, counterparty: 'Stadtwerke', purpose: 'Gasabschlag Juni', rawHash: 'h2' },
  { costObjects: bankCos, tariffs: { gasCtPerKwh: 11.0 } }
);
assert.strictEqual(gasTx.activity_type, 'heating_gas');
assert.strictEqual(gasTx.quantity, 1000);
assert.strictEqual(gasTx.co2e_kg, 201);
assert.strictEqual(gasTx.status, 'estimated');
assert.strictEqual(gasTx.cost_object_id, 'w1');

const sixtTx = C.matchBankTransactionCarbon(
  { postingDate: '2026-06-03', amount: -180, counterparty: 'Sixt Autovermietung', purpose: 'Mietwagen', rawHash: 'h3' },
  { costObjects: bankCos, tariffs: { carRentalEstimatedKm: 300 } }
);
assert.strictEqual(sixtTx.activity_type, 'car_petrol');
assert.strictEqual(sixtTx.quantity, 300);
assert.strictEqual(sixtTx.status, 'estimated');

assert.strictEqual(
  C.matchBankTransactionCarbon({ postingDate: '2026-06-04', amount: 50, counterparty: 'DB Vertrieb GmbH', purpose: 'Erstattung' }, { costObjects: bankCos }),
  null
);

// 7. Reconciliation-Differenz (Abschläge vs. Zählerstand)
const rec = C.calcReconciliationDiff({
  estimatedEntries: [{ quantity: 1000, co2e_kg: 201 }, { quantity: 1000, co2e_kg: 201 }],
  actualQuantity: 2500,
  category: 'heating_gas',
  unit: 'kwh',
  date: '2026-12-01'
});
assert.strictEqual(rec.estimatedQty, 2000);
assert.strictEqual(rec.actualCo2eKg, 502.5);
assert.strictEqual(rec.diffQty, 500);
assert.strictEqual(rec.diffKg, 100.5);

console.log('carbon.test.js: alle Tests bestanden');
