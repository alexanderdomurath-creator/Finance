// Ausführen: node test/paypal.test.js  (synthetische Beispieldaten, keine echten Zahlungsdaten)
const assert = require('assert');
const PP = require('../paypal.js');

const H = ['Datum','Uhrzeit','Zeitzone','Name','Typ','Status','Währung','Brutto','Entgelt','Netto','Transaktionscode','Zugehöriger Transaktionscode','Artikelbezeichnung','Betreff','Hinweis'];
const rows = [
  ['Konto-Meta'], [],
  H,
  ['05.03.2026','10:00:00','CET','Shop A','Express-Checkout-Zahlung','Abgeschlossen','EUR','-29,98','0,00','-29,98','T1','','','',''],
  ['05.03.2026','10:00:01','CET','Shop A','Warenkorb','Abgeschlossen','EUR','-19,99','0,00','-19,99','T1a','T1','USB-Kabel','',''],
  ['05.03.2026','10:00:01','CET','Shop A','Warenkorb','Abgeschlossen','EUR','-9,99','0,00','-9,99','T1b','T1','Buch Kochen','',''],
  ['07.03.2026','11:00:00','CET','Shop B','Zahlung','Abgeschlossen','EUR','-12,50','0,00','-12,50','T2','','Poster','',''],
  ['08.03.2026','11:00:00','CET','Shop B','Allgemeine Währungsumrechnung','Abgeschlossen','EUR','-12,50','0,00','-12,50','T3','','','',''],
  ['09.03.2026','11:00:00','CET','Shop C','Zahlung','Ausstehend','EUR','-5,00','0,00','-5,00','T4','','','',''],
  ['10.03.2026','11:00:00','CET','Shop D','Zahlung','Abgeschlossen','USD','-8,00','0,00','-8,00','T5','','','',''],
  ['12.03.2026','11:00:00','CET','Shop E','Rückzahlung','Abgeschlossen','EUR','7,00','0,00','7,00','T6','','Retoure','',''],
];
const r = PP.parseRows(rows);
assert.strictEqual(r.payments.length, 3);
assert.strictEqual(r.foreignCurrency, 1);
assert.strictEqual(r.skipped, 2);
assert.deepStrictEqual(r.payments[0].positions.map(p => [p.amount, p.description]), [[-19.99, 'Shop A: USB-Kabel'], [-9.99, 'Shop A: Buch Kochen']]);
assert.strictEqual(r.payments[1].positions.length, 1);
assert.strictEqual(r.payments[1].description, 'Shop B: Poster');

assert.throws(() => PP.parseRows([['a', 'b']]), /PayPal/);

const docs = [
  { id: 'd1', posting_date: '2026-03-06', amount: -29.98, text: 'PayPal (Europe) S.a.r.l.' },
  { id: 'd2', posting_date: '2026-03-06', amount: -29.98, text: 'Rewe' },
  { id: 'd3', posting_date: '2026-03-20', amount: -12.50, text: 'PayPal' },
  { id: 'd4', posting_date: '2026-03-13', amount: 7.00, text: 'PayPal' },
];
const m = PP.matchPayments(r.payments, docs);
assert.deepStrictEqual(m.matches.map(x => [x.payment.code, x.docId, x.ambiguous]), [['T1', 'd1', false], ['T6', 'd4', false]]);
assert.deepStrictEqual(m.unmatched.map(p => p.code), ['T2']); // d3 liegt > 5 Tage entfernt

// Fremder Händler ohne "PayPal" im Text (z. B. McDonald's -4,99 €) darf eine -5,00 € PayPal-Zahlung nicht matchen
const mNoHint = PP.matchPayments(
  [{ code: 'T9', date: '2026-03-24', amount: -5.00, positions: [{ amount: -5.00, description: 'mensa' }] }],
  [{ id: 'mcd', posting_date: '2026-03-24', amount: -4.99, text: "McDonald's" }]
);
assert.strictEqual(mNoHint.matches.length, 0);
assert.strictEqual(mNoHint.unmatched.length, 1);

// Bankgutschrift auf PayPal-Konto (positiv, Status Ausstehend) bei Teilzahlung aus PayPal-Guthaben:
// Zahlung -35,84 € und Bankgutschrift +10,84 € zur selben Uhrzeit → Bankabbuchung -10,84 €
const rowsPartial = [
  ['Datum','Uhrzeit','Zeitzone','Name','Typ','Status','Währung','Brutto','Gebühr','Netto','Absender E-Mail-Adresse','Empfänger E-Mail-Adresse','Transaktionscode'],
  ['15.10.2026','17:17:48','CEST','Anbieter X','Website-Zahlung','Abgeschlossen','EUR','-740,25','0','-740,25','a@example.com','x@example.com','P1'],
  ['15.10.2026','17:17:48','CEST','','Bankgutschrift auf PayPal-Konto ','Ausstehend','EUR','740,25','0','740,25','','a@example.com','B1'],
  ['15.10.2026','20:00:56','CEST','Lieferdienst Y','Zahlung im Einzugsverfahren mit Zahlungsrechnung','Abgeschlossen','EUR','-35,84','0','-35,84','a@example.com','y@example.com','P2'],
  ['15.10.2026','20:00:56','CEST','','Bankgutschrift auf PayPal-Konto ','Ausstehend','EUR','10,84','0','10,84','','a@example.com','B2'],
];
const rp = PP.parseRows(rowsPartial);
assert.strictEqual(rp.payments.length, 2);
assert.strictEqual(rp.payments[0].bankAmount, -740.25);
assert.strictEqual(rp.payments[1].amount, -35.84);
assert.strictEqual(rp.payments[1].bankAmount, -10.84);
assert.strictEqual(rp.payments[1].positions[0].amount, -10.84);

const mp = PP.matchPayments(rp.payments, [
  { id: 'bank1', posting_date: '2026-10-19', amount: -10.84, text: 'PayPal Europe S.a.r.l. et Cie' },
  { id: 'bank2', posting_date: '2026-10-19', amount: -740.25, text: 'PayPal Europe S.a.r.l. et Cie' },
]);
assert.deepStrictEqual(mp.matches.map(x => [x.payment.code, x.docId]), [['P1', 'bank2'], ['P2', 'bank1']]);

console.log('paypal: alle Tests ok');
