// Ausführen: node test/timeLedger.test.js
const assert = require('assert');
const TL = require('../timeLedger.js');
const R = require('../report.js');

// 1. Stammdaten & Default-Sätze
const actCodes = TL.ACTIVITY_TYPES.map(a => a.code);
for (const req of ['PACKEN', 'FAHREN', 'TRAGEN', 'AUFBAU', 'ORGA', 'REINIGUNG']) {
  assert(actCodes.includes(req), `Leistungsart ${req} fehlt`);
}
assert.strictEqual(TL.DEFAULT_RATES.OPPORTUNITY, 35.00);
assert.strictEqual(TL.DEFAULT_RATES.MARKET_HELPER, 20.00);

// 2. Tarif-Konfiguration (simuliertes localStorage) beeinflusst keine historischen Snapshots
const memStore = (() => {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
})();
const customCfg = TL.saveRateConfig({ OPPORTUNITY: 42.5, MARKET_HELPER: 25.0 }, memStore);
assert.strictEqual(customCfg.OPPORTUNITY, 42.5);
assert.strictEqual(TL.loadRateConfig(memStore).MARKET_HELPER, 25.0);

// 3. Test-Innenauftrag IO-UMZUG-HH-2027 mit je einem Eintrag OPPORTUNITY und MARKET_HELPER
const eOpp = TL.normalizeEntry({
  booking_date: '2027-03-01',
  internal_order: 'IO-UMZUG-HH-2027',
  cost_center: '1000',
  activity_type: 'PACKEN',
  rate_profile: 'OPPORTUNITY',
  hours: 6.5,
  // hourly_rate bewusst leer -> Snapshot vom Default (35,00 €)
  note: 'Küche & Bücher'
}, TL.DEFAULT_RATES);
assert.strictEqual(eOpp.ok, true);
assert.strictEqual(eOpp.payload.hourly_rate, 35.00);
assert.strictEqual(TL.computeImputed(eOpp.payload.hours, eOpp.payload.hourly_rate), 227.50);

const eMkt = TL.normalizeEntry({
  booking_date: '2027-03-02',
  internal_order: 'IO-UMZUG-HH-2027',
  cost_center: '1000',
  activity_type: 'TRAGEN',
  rate_profile: 'MARKET_HELPER',
  hours: 4,
  hourly_rate: 22.50, // manuell überschrieben
  note: 'Möbel tragen'
}, TL.DEFAULT_RATES);
assert.strictEqual(eMkt.ok, true);
assert.strictEqual(eMkt.payload.hourly_rate, 22.50);
assert.strictEqual(TL.computeImputed(eMkt.payload.hours, eMkt.payload.hourly_rate), 90.00);

// Snapshot bleibt trotz späterer Tarifänderung unverändert
TL.saveRateConfig({ OPPORTUNITY: 99, MARKET_HELPER: 55 }, memStore);
const storedEntries = [
  { id: 't1', ...eOpp.payload, total_imputed: 227.50 },
  { id: 't2', ...eMkt.payload, total_imputed: 90.00 },
  { id: 't3', booking_date: '2027-03-03', internal_order: 'IO-ANDERES', activity_type: 'ORGA', rate_profile: 'OPPORTUNITY', hours: 2, hourly_rate: 35, total_imputed: 70 }
];
assert.strictEqual(TL.entryTotal(storedEntries[0]), 227.50);
assert.strictEqual(TL.entryTotal(storedEntries[1]), 90.00);

// 4. Validierung
assert.strictEqual(TL.normalizeEntry({ booking_date: '2027-03-01', internal_order: '', activity_type: 'PACKEN', hours: 1 }).ok, false);
assert.strictEqual(TL.normalizeEntry({ booking_date: '2027-03-01', internal_order: 'IO-UMZUG-HH-2027', activity_type: 'PACKEN', hours: 0 }).ok, false);
assert.strictEqual(TL.normalizeEntry({ booking_date: 'ungueltig', internal_order: 'IO-UMZUG-HH-2027', activity_type: 'PACKEN', hours: 1 }).ok, false);

// 5. Total-Cost-Reporting + Strikte Trennung von FI (GuV, Bilanz, Kontensalden)
const accounts = [
  { id: '1010', name: 'DKB Giro', account_class: 'asset' },
  { id: '3000', name: 'Gehalt', account_class: 'income' },
  { id: '4310', name: 'Miete / Wohnen', account_class: 'expense' },
  { id: '4450', name: 'Umzug / Transport', account_class: 'expense' }
];
const umzugOrder = { id: 'co-umzug', code: 'IO-UMZUG-HH-2027', name: 'Umzug Hamburg 2027', type: 'INTERNAL_ORDER', status: 'ACTIVE', total_budget: 2500 };
const emptyOrder = { id: 'co-empty', code: 'IO-LEER', name: 'Ohne Eigenleistung', type: 'INTERNAL_ORDER', status: 'ACTIVE' };

const docs = [
  {
    posting_date: '2027-03-01', status: 'cleared', fin_merchants: { name: 'Arbeitgeber' },
    fin_document_items: [{ account_id: '1010', amount: 3000 }, { account_id: '3000', amount: -3000 }]
  },
  {
    posting_date: '2027-03-02', status: 'cleared', fin_merchants: { name: 'Sixt Transporter' },
    fin_document_items: [{ account_id: '4450', amount: 450, cost_object_id: 'co-umzug' }, { account_id: '1010', amount: -450 }]
  },
  {
    posting_date: '2027-03-03', status: 'cleared', fin_merchants: { name: 'Baumarkt Kartons' },
    fin_document_items: [{ account_id: '4450', amount: 150, cost_object_id: 'co-umzug' }, { account_id: '1010', amount: -150 }]
  },
  {
    posting_date: '2027-03-04', status: 'reversed', fin_merchants: { name: 'Storno' },
    fin_document_items: [{ account_id: '4450', amount: 999, cost_object_id: 'co-umzug' }, { account_id: '1010', amount: -999 }]
  }
];

const tcAll = R.internalOrderTotalCost(docs, accounts, umzugOrder, storedEntries, { rateProfile: 'ALL' });
assert.strictEqual(tcAll.primaryCost, 600);           // 450 + 150 (ohne Storno)
assert.strictEqual(tcAll.imputed.totalImputed, 317.50); // 227.50 + 90.00 (ohne IO-ANDERES)
assert.strictEqual(tcAll.imputed.hours, 10.5);
assert.strictEqual(tcAll.totalCost, 917.50);          // 600 + 317.50
assert.strictEqual(tcAll.imputed.byActivity.length, 2);
assert.strictEqual(tcAll.imputed.byActivity[0].activity_type, 'PACKEN');
assert.strictEqual(tcAll.imputed.byActivity[0].total, 227.50);
assert.strictEqual(tcAll.imputed.byActivity[1].activity_type, 'TRAGEN');
assert.strictEqual(tcAll.imputed.byActivity[1].total, 90.00);

// Filterung nach rate_profile
const tcOpp = R.internalOrderTotalCost(docs, accounts, umzugOrder, storedEntries, { rateProfile: 'OPPORTUNITY' });
assert.strictEqual(tcOpp.primaryCost, 600);
assert.strictEqual(tcOpp.imputed.totalImputed, 227.50);
assert.strictEqual(tcOpp.totalCost, 827.50);

const tcMkt = R.internalOrderTotalCost(docs, accounts, umzugOrder, storedEntries, { rateProfile: 'MARKET_HELPER' });
assert.strictEqual(tcMkt.primaryCost, 600);
assert.strictEqual(tcMkt.imputed.totalImputed, 90.00);
assert.strictEqual(tcMkt.totalCost, 690.00);

// Abwärtskompatibilität: Innenauftrag ohne time_ledger-Einträge => 0,00 € Eigenleistung
const tcEmpty = R.internalOrderTotalCost(docs, accounts, emptyOrder, storedEntries);
assert.strictEqual(tcEmpty.primaryCost, 0);
assert.strictEqual(tcEmpty.imputed.totalImputed, 0);
assert.strictEqual(tcEmpty.totalCost, 0);

// GuV, Bilanz und Kontensalden bleiben vollständig unberührt von time_ledger
const range = R.periodRange('month', '2027-03');
const pnl = R.incomeStatement(docs, accounts, range);
const bs = R.balanceSheet(docs, accounts, '2027-03-31');
const bal = R.balances(docs);
assert.strictEqual(pnl.incomeTotal, 3000);
assert.strictEqual(pnl.expenseTotal, 600);      // exakt FI, keine 317,50 € ILV!
assert.strictEqual(pnl.netResult, 2400);
assert.strictEqual(bs.assetsTotal, 2400);
assert.strictEqual(bs.passivaTotal, 2400);
assert.strictEqual(bal.get('1010'), 2400);
assert.strictEqual(bal.get('4450'), 600);

console.log('timeLedger.test.js OK');