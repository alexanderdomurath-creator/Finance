// Ausführen: node test/suggest.test.js
const assert = require('assert');
const S = require('../suggest.js');

const isPay = id => ['1010', '2110'].includes(String(id));
const summaryIds = new Set(['4000']);

const historyDocs = [
  {
    id: 'd1',
    status: 'cleared',
    merchant_id: 'm_rewe_1',
    fin_merchants: { name: 'REWE Markt GmbH' },
    fin_document_items: [
      { account_id: '1010', amount: -42.50, description: 'REWE Markt GmbH – Einkauf' },
      { account_id: '4100', amount: 42.50, description: 'Einkauf', cost_object_id: 'co_alltag', accrual_months: 1 }
    ]
  },
  {
    id: 'd2',
    status: 'cleared',
    merchant_id: 'm_strom',
    fin_merchants: { name: 'Stadtwerke' },
    fin_document_items: [
      { account_id: '1010', amount: -89.00, description: 'Stadtwerke – Abschlag Strom' },
      { account_id: '4340', amount: 89.00, description: 'Abschlag Strom', cost_object_id: 'co_wohnen', accrual_months: 1 }
    ]
  },
  {
    id: 'd3',
    status: 'cleared',
    merchant_id: 'm_strom',
    fin_merchants: { name: 'Stadtwerke' },
    fin_document_items: [
      { account_id: '1010', amount: -89.00, description: 'Stadtwerke – Abschlag Strom' },
      { account_id: '4340', amount: 89.00, description: 'Abschlag Strom', cost_object_id: 'co_wohnen', accrual_months: 1 }
    ]
  },
  {
    id: 'd4',
    status: 'cleared',
    merchant_id: 'm_arbeit',
    fin_merchants: { name: 'Arbeitgeber AG' },
    fin_document_items: [
      { account_id: '1010', amount: 2500.00, description: 'Arbeitgeber AG – Gehalt' },
      { account_id: '3000', amount: -2500.00, description: 'Gehalt', cost_object_id: '', accrual_months: 1 }
    ]
  }
];

const index = S.buildIndex(historyDocs, { summaryIds, isPaymentAccount: isPay });

// 1. Exakter Händler + CO-Übernahme
const s1 = S.suggest({ merchantId: 'm_strom', merchantName: 'Stadtwerke', purpose: 'Abschlag Strom', amount: 89.00 }, index);
assert.strictEqual(s1.account_id, '4340');
assert.strictEqual(s1.cost_object_id, 'co_wohnen');
assert.strictEqual(s1.confidence, 'hoch');

// 2. Ähnlicher Händlername (Filiale „REWE City“ → „REWE Markt GmbH“)
const s2 = S.suggest({ merchantId: 'm_rewe_neu', merchantName: 'REWE City', purpose: 'Kartenzahlung', amount: 15.20 }, index);
assert.strictEqual(s2.account_id, '4100');
assert.strictEqual(s2.cost_object_id, 'co_alltag');

// 3. Manuelle Regel schlägt vor
const s3 = S.suggest({
  merchantId: 'm_unbekannt',
  merchantName: 'Vermieter',
  purpose: 'Miete Januar',
  amount: 950.00,
  rules: [{ keyword: 'miete', account_id: '4310', hits: 1, source: 'manual' }]
}, index);
assert.strictEqual(s3.account_id, '4310');
assert.strictEqual(s3.confidence, 'hoch');

// 4. Richtung (Einnahme vs. Ausgabe) wird beachtet
const s4 = S.suggest({ merchantId: 'm_arbeit', merchantName: 'Arbeitgeber AG', purpose: 'Gehalt', amount: -2500.00 }, index);
assert.strictEqual(s4.account_id, '3000');

// 5. Abgeschlossene Kostenstelle wird nicht vorgeschlagen
const s5 = S.suggest({
  merchantId: 'm_strom',
  merchantName: 'Stadtwerke',
  purpose: 'Abschlag Strom',
  amount: 89.00,
  closedCoIds: new Set(['co_wohnen'])
}, index);
assert.strictEqual(s5.account_id, '4340');
assert.strictEqual(s5.cost_object_id, '');

// 6. Völlig unbekannter Umsatz → null
const s6 = S.suggest({ merchantId: 'm_x', merchantName: 'Unbekannt XYZ', purpose: 'Rechnung 12345', amount: 17.33 }, index);
assert.strictEqual(s6, null);

// 7. Manuelle Regel mit manual_cost_object unterdrückt CO-Vorschlag aus Historie
const s7 = S.suggest({
  merchantId: 'm_strom',
  merchantName: 'Stadtwerke',
  purpose: 'Abschlag Strom',
  amount: 89.00,
  rules: [{ keyword: 'stadtwerke', account_id: '4340', hits: 1, source: 'manual', manual_cost_object: true }]
}, index);
assert.strictEqual(s7.account_id, '4340');
assert.strictEqual(s7.cost_object_id, '');

console.log('suggest: alle Tests ok');
