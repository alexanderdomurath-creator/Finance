const assert = require('assert');
const R = require('../report.js');

const accounts = [
  { id: '1010', name: 'DKB Giro', account_class: 'asset', parent_id: '1000' },
  { id: '1900', name: 'Ember Verrechnung', account_class: 'asset', parent_id: null },
  { id: '2110', name: 'DKB Visa', account_class: 'liability', parent_id: '2100' },
  { id: '3000', name: 'Gehalt', account_class: 'income', parent_id: null },
  { id: '4100', name: 'Lebensmittel', account_class: 'expense', parent_id: null },
  { id: '4310', name: 'Miete', account_class: 'expense', parent_id: '4300' },
  { id: '4410', name: 'Bahn', account_class: 'expense', parent_id: '4400' },
  { id: '4510', name: 'Restaurant', account_class: 'expense', parent_id: '4500' },
  { id: '4520', name: 'Kino', account_class: 'expense', parent_id: '4500' },
  { id: '4610', name: 'Shopping', account_class: 'expense', parent_id: '4600' },
  { id: '4650', name: 'Spenden', account_class: 'expense', parent_id: '4600' },
  { id: '4990', name: 'Klärungskonto', account_class: 'expense', parent_id: null }
];

const costObjects = [
  { id: 'cc-travel', code: '5000', name: 'Reisen', type: 'COST_CENTER', status: 'ACTIVE', monthly_budget: 300 },
  { id: 'io-rome', code: '10001', name: 'Rom-Trip', type: 'INTERNAL_ORDER', status: 'ACTIVE', parent_cost_object_id: 'cc-travel', total_budget: 500 }
];

const docs = [
  {
    id: 'd1', posting_date: '2026-11-15', status: 'cleared', fin_merchants: { name: 'Arbeitgeber' },
    fin_document_items: [
      { account_id: '1010', amount: 3000 },
      { account_id: '3000', amount: -3000 }
    ]
  },
  {
    id: 'd2', posting_date: '2026-12-01', status: 'cleared', fin_merchants: { name: 'Vermieter' },
    fin_document_items: [
      { account_id: '4310', amount: 1000 },
      { account_id: '1010', amount: -1000 }
    ]
  },
  {
    id: 'd3', posting_date: '2026-12-10', status: 'cleared', fin_merchants: { name: 'DB' },
    fin_document_items: [
      { account_id: '4410', amount: 120, cost_object_id: 'io-rome', accrual_months: 1 },
      { account_id: '1010', amount: -120 }
    ]
  },
  {
    id: 'd4', posting_date: '2026-12-12', status: 'cleared', fin_merchants: { name: 'Trattoria' },
    fin_document_items: [
      { account_id: '4510', amount: 60, cost_object_id: 'io-rome', accrual_months: 1 },
      { account_id: '1010', amount: -60 }
    ]
  },
  {
    id: 'd5', posting_date: '2026-12-15', status: 'open', fin_merchants: { name: 'Ember' },
    fin_document_items: [
      { account_id: '1900', amount: 25 },
      { account_id: '1010', amount: -25 }
    ]
  },
  {
    id: 'd6', posting_date: '2026-12-16', status: 'open', fin_merchants: { name: 'Unbekannt' },
    fin_document_items: [
      { account_id: '4990', amount: 40 },
      { account_id: '1010', amount: -40 }
    ]
  },
  // Stornierter Beleg darf nirgendwo zählen
  {
    id: 'd7', posting_date: '2026-12-17', status: 'reversed', fin_merchants: { name: 'Storno' },
    fin_document_items: [
      { account_id: '4410', amount: 999, cost_object_id: 'io-rome' },
      { account_id: '1010', amount: -999 }
    ]
  }
];

// 1. Cluster-Zuordnung (4510 muss Lebensmittel/Essen sein, 4520 Freizeit)
assert.strictEqual(R.classifyCostCluster('4310').id, 'housing');
assert.strictEqual(R.classifyCostCluster('4410').id, 'mobility');
assert.strictEqual(R.classifyCostCluster('4100').id, 'food');
assert.strictEqual(R.classifyCostCluster('4510').id, 'food');
assert.strictEqual(R.classifyCostCluster('4520').id, 'leisure');
assert.strictEqual(R.classifyCostCluster('4610').id, 'shopping');

// 2. Ember-Klärung 1900 (abgestimmt: ohne status='cleared' und ohne clearing_id)
const emb = R.openEmberClearing(docs);
assert.strictEqual(emb.count, 1);
assert.strictEqual(emb.sum, 25);

const docs1900Edge = [
  {
    id: 'e-open', doc_number: 'EM-1', posting_date: '2026-12-10', status: 'open', source: 'ember_receipt',
    fin_document_items: [{ account_id: '1900', amount: -20 }, { account_id: '4100', amount: 20 }]
  },
  {
    id: 'e-cleared-status', doc_number: 'EM-2', posting_date: '2026-12-11', status: 'cleared', source: 'ember_receipt',
    fin_document_items: [{ account_id: '1900', amount: -15 }, { account_id: '4100', amount: 15 }]
  },
  {
    id: 'e-augbl', doc_number: 'BK-3', posting_date: '2026-12-12', status: 'open', source: 'bank_import',
    fin_document_items: [{ account_id: '1900', amount: 15, clearing_id: 'augbl-uuid-1' }, { account_id: '1010', amount: -15 }]
  },
  {
    id: 'e-diff', doc_number: 'DF-4', posting_date: '2026-12-13', status: 'cleared', source: 'manual_clearing_diff',
    fin_document_items: [{ account_id: '1900', amount: 3 }, { account_id: '4510', amount: -3 }]
  }
];
assert.deepStrictEqual(R.openEmberClearing(docs1900Edge), { count: 2, sum: -17 });
const audit1900 = R.auditEmberClearing1900(docs1900Edge);
assert.strictEqual(audit1900.legacy.count, 4);
assert.strictEqual(audit1900.open.count, 2);
assert.strictEqual(audit1900.byClearingNull.isNull, 3);
assert.strictEqual(audit1900.byClearingNull.notNull, 1);
assert.strictEqual(audit1900.byStatus.open, 2);
assert.strictEqual(audit1900.byStatus.cleared, 2);
assert.strictEqual(audit1900.bySource.ember_receipt, 2);
assert.strictEqual(audit1900.bySource.bank_import, 1);
assert.strictEqual(audit1900.bySource.manual_clearing_diff, 1);

// 3. Stichtags-Nettovermögen (Vormonat Ende November = 3000)
const nwNov = R.netWorthAtDate(docs, accounts, '2026-11-30');
assert.strictEqual(nwNov.net, 3000);
const nwDec = R.netWorthAtDate(docs, accounts, '2026-12-31');
assert.strictEqual(nwDec.net, 1780); // 3000 - 1000 - 120 - 60 - 40 (1900 ist Aktiv-Umbuchung = 0 netto)

// 4. DB-Durchschnitt (nur 2 aktive Monate im 6M-Fenster)
const avg = R.dbAverages(docs, accounts, '2026-12', 6);
assert.strictEqual(avg.monthsUsed, 2);
assert.strictEqual(avg.income, 1500);
assert.strictEqual(avg.db[1], 500);

// 5. Kostenstellen- vs. Innenauftrags-Cluster ohne Doppelzählung
const range = R.periodRange('month', '2026-12');
const coRep = R.costObjectReport(docs, accounts, costObjects, range);
const ccRow = coRep.rows.find(r => r.id === 'cc-travel');
const ioRow = coRep.rows.find(r => r.id === 'io-rome');
assert.strictEqual(ioRow.ist, 180);
assert.strictEqual(ccRow.ist, 180);
const ccClusters = R.costObjectClusters(ccRow);
const ccSum = ccClusters.reduce((s, c) => s + c.amount, 0);
assert.strictEqual(ccSum, 180, 'Keine Doppelzählung zwischen Kostenstelle und Innenauftrag');

// 6. Object-Page Breakdown (Matrix + Line Items)
const bd = R.costObjectBreakdown(docs, accounts, costObjects, 'cc-travel', range);
assert.strictEqual(bd.total, 180);
assert.strictEqual(bd.lineItems.length, 2);
assert.strictEqual(bd.matrix.length, 2);
assert.deepStrictEqual(bd.months, ['2026-12']);

// 7. Leere Zustände (kein NaN)
const emptyAvg = R.dbAverages([], accounts, '2026-12', 6);
assert.strictEqual(emptyAvg.monthsUsed, 0);
assert.strictEqual(emptyAvg.income, 0);
assert.strictEqual(R.openEmberClearing([]).count, 0);
assert.strictEqual(R.netWorthAtDate([], accounts, '2026-12-31').net, 0);

console.log('launchpad: alle Tests ok');
