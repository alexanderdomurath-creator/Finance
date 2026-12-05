// Ausführen: node test/amazon.test.js  (synthetische Beispieldaten, keine echten Bestelldaten)
const assert = require('assert');
const A = require('../amazon.js');

const H = ['Website','Order ID','Order Date','Currency','Unit Price','Total Owed','Ship Date','Product Name','Quantity','Order Status'];
const rows = [
  H,
  ['Amazon.de','111-1','2026-03-01T10:00:00Z','EUR','19,99','19,99','2026-03-02T08:00:00Z','USB-Kabel','1','Closed'],
  ['Amazon.de','111-1','2026-03-01T10:00:00Z','EUR','9,99','9,99','2026-03-02T08:00:00Z','Buch Kochen','1','Closed'],
  ['Amazon.de','111-1','2026-03-01T10:00:00Z','EUR','5,00','10,00','2026-03-04T08:00:00Z','Socken','2','Closed'],
  ['Amazon.de','222-2','2026-03-05T10:00:00Z','EUR','7,00','7,00','Not Available','Stornierter Artikel','1','Cancelled'],
  ['Amazon.de','333-3','2026-03-10T10:00:00Z','USD','8,00','8,00','2026-03-11T08:00:00Z','Fremdwährung','1','Closed'],
  ['Amazon.de','444-4','2026-03-12T10:00:00Z','EUR','12,00','12,00','Not Available','Noch nicht versendet','1','Open'],
];
const r = A.parseRows(rows);
assert.strictEqual(r.skipped, 1);
assert.strictEqual(r.foreignCurrency, 1);
assert.deepStrictEqual(r.payments.map(p => [p.orderId, p.date, p.amount, p.positions.length]),
  [['111-1', '2026-03-02', -29.98, 2], ['111-1', '2026-03-04', -10, 1], ['444-4', '2026-03-12', -12, 1]]);
assert.strictEqual(r.payments[1].positions[0].description, '2× Socken');
assert.throws(() => A.parseRows([['a']]), /Amazon/);

// Lieferung 1 einzeln gebucht, Lieferung 2 + 444-4 ohne Treffer
let docs = [
  { id: 'a', posting_date: '2026-03-03', amount: -29.98, text: 'AMAZON PAYMENTS EUROPE' },
  { id: 'x', posting_date: '2026-03-03', amount: -29.98, text: 'Rewe' },
];
let m = A.matchPayments(r.payments, docs);
assert.deepStrictEqual(m.matches.map(x => [x.payment.orderId, x.docId]), [['111-1', 'a']]);
assert.deepStrictEqual(m.unmatched.map(p => p.orderId), ['111-1', '444-4']);

// Teillieferungen als eine Summe abgebucht (39,98 €) → Zusammenfassung je Bestellung
docs = [{ id: 'b', posting_date: '2026-03-05', amount: -39.98, text: 'Amazon' }];
m = A.matchPayments(r.payments, docs);
assert.strictEqual(m.matches.length, 1);
assert.strictEqual(m.matches[0].payment.shipments, 2);
assert.strictEqual(m.matches[0].payment.positions.length, 3);
assert.deepStrictEqual(m.unmatched.map(p => p.orderId), ['444-4']);

console.log('amazon: alle Tests ok');

// Format der Browser-Erweiterung „Order History Reporter“ (eine Zeile je Bestellung)
(() => {
  const rows = [
    ['order id','order url','items','to','date','total','shipping','shipping_refund','gift','VAT','refund','payments','invoice'],
    ['306-0000001-0000001','https://x','Gesichtscreme 52 ml; ','Max','2025-12-13','15.80','0','','','2.52','','Visa •••• 1234: 2025-12-15: €15.80; ',''],
    ['306-0000002-0000002','https://x','Reiniger 460 ml; Creme SPF 30; ','Max','2025-11-26','27.41','0','','','4.37','','',''],
    ['306-0000003-0000003','https://x','Nichts; ','Max','2025-11-20','0','0','','','0','','',''],
  ];
  assert.ok(A.findHeader(rows) === 0);
  const r = A.parseRows(rows);
  assert.strictEqual(r.skipped, 1);
  assert.deepStrictEqual(r.payments.map(p => [p.orderId, p.date, p.amount, p.unsplit]),
    [['306-0000002-0000002', '2025-11-26', -27.41, true], ['306-0000001-0000001', '2025-12-15', -15.8, false]]);
  assert.deepStrictEqual(r.payments[0].positions.map(p => [p.amount, p.description]), [[0, 'Reiniger 460 ml'], [0, 'Creme SPF 30']]);
  assert.strictEqual(r.payments[1].positions[0].amount, -15.8);
  const docs = [
    { id: 'a', posting_date: '2025-12-16', amount: -15.8, text: 'AMAZON PAYMENTS EUROPE' },
    { id: 'b', posting_date: '2025-11-27', amount: -27.41, text: 'Amazon' },
  ];
  const m = A.matchPayments(r.payments, docs);
  assert.deepStrictEqual(m.matches.map(x => [x.payment.orderId, x.docId]), [['306-0000002-0000002', 'b'], ['306-0000001-0000001', 'a']]);
  console.log('amazon (Reporter): alle Tests ok');
})();
