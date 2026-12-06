// Ausführen: node test/myprotein.test.js  (synthetische Beispieldaten)
const assert = require('assert');
const M = require('../myprotein.js');

const rows = [
  ['Bestellnummer', 'Datum', 'Status', 'Gesamtbetrag', 'Artikel'],
  ['100000001', '28.6.2026', '', '65,48 €',
    'Artikel in deiner Bestellung | Whey Protein - 1kg | Marken: Myprotein | Menge: 1 | Status: 1 Versendet | 30,00 € | Trainings-Shorts - Schwarz | Marken: Myprotein | Bereich: Clothing | Menge: 2 | Status: 1 Versendet | 30,49 €'],
  ['100000002', '4.8.2025', 'Storniert', '20,00 €', 'Artikel in deiner Bestellung | Kreatin | Marken: Myprotein | Menge: 1 | 20,00 €'],
  ['100000003', '24.6.2024', '', '41,28 €',
    'Artikel in deiner Bestellung | Erdnussbutter 1kg | Marken: Myprotein | Menge: 1 | Status: 1 Versendet | 11,15 € | Sojaprotein 2.5kg | Marken: MyVegan | Menge: 1 | Status: 1 Versendet | 30,13 €']
];

assert.strictEqual(M.findHeader(rows), 0);
assert.strictEqual(M.findHeader([['Order ID', 'Items', 'Total']]), -1);

const res = M.parseRows(rows);
assert.strictEqual(res.skipped, 1);
assert.strictEqual(res.payments.length, 2);

// Ältere Bestellung zuerst (2024-06-24), exakt ohne Versanddifferenz
assert.strictEqual(res.payments[0].orderId, '100000003');
assert.strictEqual(res.payments[0].date, '2024-06-24');
assert.strictEqual(res.payments[0].amount, -41.28);
assert.deepStrictEqual(res.payments[0].positions, [
  { amount: -11.15, description: 'Erdnussbutter 1kg' },
  { amount: -30.13, description: 'Sojaprotein 2.5kg' }
]);

// Bestellung mit Versandkosten-Differenz (4,99 €) und Menge > 1
assert.strictEqual(res.payments[1].orderId, '100000001');
assert.strictEqual(res.payments[1].date, '2026-06-28');
assert.strictEqual(res.payments[1].amount, -65.48);
assert.deepStrictEqual(res.payments[1].positions, [
  { amount: -30, description: 'Whey Protein - 1kg' },
  { amount: -30.49, description: '2× Trainings-Shorts - Schwarz' },
  { amount: -4.99, description: 'Versandkosten' }
]);

// Matching mit Bankumsätzen (inkl. PayPal *MYPROTEIN)
const docs = [
  { id: 'd1', posting_date: '2026-06-29', amount: -65.48, text: 'PAYPAL *MYPROTEIN' },
  { id: 'd2', posting_date: '2024-06-25', amount: -41.28, text: 'THG MYPROTEIN' }
];
const m = M.matchPayments(res.payments, docs);
assert.deepStrictEqual(m.matches.map(x => [x.payment.orderId, x.docId]), [
  ['100000003', 'd2'],
  ['100000001', 'd1']
]);

console.log('myprotein: alle Tests ok');
