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

for (const sample of [
  { counterparty: 'DB-Vertrieb GmbH', purpose: 'Ticket' },
  { counterparty: 'PayPal', purpose: 'Deutschland-Ticket Abo' },
  { counterparty: 'FlixTrain GmbH', purpose: 'Fahrt Berlin-Köln' },
  { counterparty: 'S-Bahn Berlin', purpose: 'Einzelfahrschein' },
  { counterparty: 'VBB Verkehrsverbund', purpose: 'Monatskarte' }
]) {
  const m = C.matchBankTransactionCarbon(
    { postingDate: '2026-06-05', amount: -49, ...sample, rawHash: `h_${sample.counterparty}` },
    { costObjects: bankCos }
  );
  assert(m && m.activity_type === 'train_ticket' && m.unit === 'eur', `Bahn-Match fehlgeschlagen für ${sample.counterparty}`);
}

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

// 8. Phase 4 Cockpit: Status, Quelle (inkl. Amber), Aktivitäten, Monatsverlauf & CSV
const cockpitEntries = [
  { booking_date: '2026-04-10', sector: 'nutrition', cost_object_id: 'co1', activity_type: 'food_beef', quantity: 2, unit: 'kg', co2e_kg: 27.2, is_offset_or_feedin: false, status: 'verified', source_system: 'amber_inventory', source_ref_id: 'amber:101:food_beef', notes: 'Edeka' },
  { booking_date: '2026-04-12', sector: 'mobility', cost_object_id: 'co1', activity_type: 'car_petrol', quantity: 30, unit: 'liter', co2e_kg: 71.1, is_offset_or_feedin: false, status: 'verified', source_system: 'amber_inventory', source_ref_id: 'amber:102:car_petrol', notes: 'Aral' },
  { booking_date: '2026-05-02', sector: 'housing', cost_object_id: 'co2', activity_type: 'heating_gas', quantity: 500, unit: 'kwh', co2e_kg: 100.5, is_offset_or_feedin: false, status: 'estimated', source_system: 'finance_import', source_ref_id: 'h_gas', notes: 'Abschlag; Mai' },
  { booking_date: '2026-05-05', sector: 'housing', cost_object_id: 'co2', activity_type: 'pv_feedin', quantity: 20, unit: 'kg', co2e_kg: -20, is_offset_or_feedin: true, status: 'verified', source_system: 'manual_travel', source_ref_id: null, notes: 'PV' }
];
const cs = C.summarizeCarbon(cockpitEntries, { costObjects: cos, periodStart: '2026-01-01', periodEnd: '2026-12-31' });
assert.strictEqual(cs.entryCount, 4);
assert.strictEqual(cs.byStatus.verified.count, 3);
assert.strictEqual(cs.byStatus.verified.grossKg, 98.3);
assert.strictEqual(cs.byStatus.verified.offsetKg, 20);
assert.strictEqual(cs.byStatus.estimated.count, 1);
assert.strictEqual(cs.byStatus.estimated.grossKg, 100.5);
assert.strictEqual(cs.bySource.amber_inventory.count, 2);
assert.strictEqual(cs.bySource.amber_inventory.grossKg, 98.3);
assert.strictEqual(cs.bySource.finance_import.estimatedCount, 1);
assert.strictEqual(cs.byActivity[0].activityType, 'heating_gas');
assert.strictEqual(cs.byActivity[1].label, 'Benzin / Pkw');
assert.strictEqual(C.activityLabel('food_beef'), 'Rindfleisch');
assert.strictEqual(C.sourceLabel('amber_inventory'), 'Amber (Belege/Tank)');

const series = C.monthlyCarbonSeries(cockpitEntries, '2026-04', '2026-06');
assert.strictEqual(series.length, 3);
assert.strictEqual(series[0].month, '2026-04');
assert.strictEqual(series[0].grossKg, 98.3);
assert.strictEqual(series[0].bySector.nutrition, 27.2);
assert.strictEqual(series[0].bySector.mobility, 71.1);
assert.strictEqual(series[1].month, '2026-05');
assert.strictEqual(series[1].estimatedKg, 100.5);
assert.strictEqual(series[1].offsetKg, 20);
assert.strictEqual(series[1].netKg, 80.5);
assert.strictEqual(series[2].month, '2026-06');
assert.strictEqual(series[2].count, 0);

const csv = C.carbonCsv(cockpitEntries, cos);
const csvLines = csv.split('\r\n');
assert.strictEqual(csvLines.length, 5);
assert(csvLines[1].includes('Amber (Belege/Tank)'));
assert(csvLines[1].includes('27,2'));
assert(csvLines[3].includes('"Abschlag; Mai"'));

// 9. Journal-Filter, Volltextsuche, JSON-Export & Amber-Referenz-Parser
assert.strictEqual(
  C.filterCarbonEntries(cockpitEntries, { activityType: 'car_petrol' }).length,
  1
);
assert.strictEqual(
  C.filterCarbonEntries(cockpitEntries, { query: 'amber:101', costObjects: cos }).length,
  1
);
assert.strictEqual(
  C.filterCarbonEntries(cockpitEntries, { query: 'edeka', costObjects: cos }).length,
  1
);
assert.strictEqual(
  C.filterCarbonEntries(cockpitEntries, { query: 'argentinien', costObjects: cos }).length,
  2
);
assert.strictEqual(
  C.filterCarbonEntries(cockpitEntries, { from: '2026-05-01', to: '2026-05-31', status: 'estimated' }).length,
  1
);

const jsonOut = JSON.parse(C.carbonJson(cockpitEntries.slice(0, 1), cos));
assert.strictEqual(jsonOut.length, 1);
assert.strictEqual(jsonOut[0].cost_object_code, '1200-MOBILITAET');
assert.strictEqual(jsonOut[0].activity_label, 'Rindfleisch');
assert.strictEqual(jsonOut[0].source_ref_id, 'amber:101:food_beef');

const refPurchase = C.describeCarbonSourceRef('amber_inventory', 'amber:101:food_beef');
assert.strictEqual(refPurchase.kind, 'Ember Einkauf / Tankquittung');
assert.strictEqual(refPurchase.purchaseId, '101');
assert.strictEqual(refPurchase.activity, 'food_beef');

const refHh = C.describeCarbonSourceRef('amber_inventory', 'amber_hh:log_42');
assert.strictEqual(refHh.kind, 'Ember Haushalts-Vorgang');
assert.strictEqual(refHh.refId, 'log_42');

console.log('carbon.test.js: alle Tests bestanden');
