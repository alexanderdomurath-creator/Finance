// Ausführen: node test/bahn.test.js
const assert = require('assert');
const B = require('../bahn.js');

// 1. Auftragsnummer-Erkennung im DB-Kontext
assert.strictEqual(B.extractOrderNumber('DB Vertrieb GmbH Auftragsnummer: A1B2C3D4E5F6'), 'A1B2C3D4E5F6');
assert.strictEqual(B.extractOrderNumber('DB Fernverkehr AG Auftrag 123456789'), '123456789');
assert.strictEqual(B.extractOrderNumber('DB Vertrieb GmbH A-Nr. 724674176891'), '724674176891');
assert.strictEqual(B.extractOrderNumber('DB Vertrieb GmbH A-Nr. 123456789'), '123456789');
assert.strictEqual(B.extractOrderNumber('PAYPAL *DBVERTRIEB 104352849102 München'), '104352849102');
// Kein DB-Kontext → null
assert.strictEqual(B.extractOrderNumber('REWE Markt Auftragsnummer: A1B2C3D4E5F6'), null);
assert.strictEqual(B.extractOrderNumber('REWE Markt A-Nr. 724674176891'), null);
// IBAN/SEPA-Referenz im DB-Text nicht als Auftragsnummer missdeuten
assert.strictEqual(B.extractOrderNumber('DB Vertrieb GmbH IBAN DE1234567890'), null);

// 2. CSV-Export parsen
const csvRows = [
  ['Auftragsnummer', 'Reisedatum', 'Start', 'Ziel', 'Betrag', 'Währung', 'Status'],
  ['A1B2C3D4E5F6', '2026-04-10', 'Berlin Hbf', 'München Hbf', '79,90', 'EUR', 'Gebucht'],
  ['987654321012', '12.04.2026 08:30', 'Hamburg Hbf', 'Köln Hbf', '', 'EUR', 'Gebucht'],
  ['CANCEL000001', '2026-04-15', 'Berlin', 'Dresden', '29,90', 'EUR', 'Storniert'],
  ['CHF000000001', '2026-04-16', 'Basel', 'Zürich', '35,00', 'CHF', 'Gebucht'],
];
assert.strictEqual(B.findHeader(csvRows), 0);
const csvParsed = B.parseRows(csvRows);
assert.strictEqual(csvParsed.skipped, 1);
assert.strictEqual(csvParsed.foreignCurrency, 1);
assert.strictEqual(csvParsed.payments.length, 2);
assert.deepStrictEqual(
  csvParsed.payments.map(p => [p.orderId, p.date, p.amount, p.noAmount]),
  [['A1B2C3D4E5F6', '2026-04-10', -79.9, false], ['987654321012', '2026-04-12', 0, true]]
);
assert.ok(csvParsed.payments[0].description.includes('Berlin Hbf → München Hbf'));

// 3. JSON-Export parsen
const jsonParsed = B.parseJson(JSON.stringify({
  auftraege: [
    {
      auftragsnummer: 'XYZ123456789',
      reisedatum: '2026-05-01T09:15:00Z',
      start: { name: 'Frankfurt(Main)Hbf' },
      ziel: { name: 'Stuttgart Hbf' },
      gesamtpreis: { betrag: 44.5, waehrung: 'EUR' }
    }
  ]
}));
assert.strictEqual(jsonParsed.payments.length, 1);
assert.strictEqual(jsonParsed.payments[0].orderId, 'XYZ123456789');
assert.strictEqual(jsonParsed.payments[0].amount, -44.5);
assert.ok(jsonParsed.payments[0].description.includes('Frankfurt(Main)Hbf → Stuttgart Hbf'));

// 4. Abgleich: primär per Auftragsnummer (auch ohne Betrag!), sekundär per Betrag & Datum
const docs = [
  { id: 'd1', posting_date: '2026-04-11', amount: -79.90, text: 'DB Vertrieb GmbH Ticket' },
  { id: 'd2', posting_date: '2026-04-13', amount: -55.00, text: 'DB Fernverkehr AG 987654321012' },
];
const matched = B.matchPayments(csvParsed.payments, docs);
assert.deepStrictEqual(
  matched.matches.map(m => [m.payment.orderId, m.docId]),
  [['987654321012', 'd2'], ['A1B2C3D4E5F6', 'd1']]
);
assert.strictEqual(matched.unmatched.length, 0);

// 2b. Echter DB-Reisen-CSV-Export mit Wochentag in "Abfahrt" ("So., 31.05.2026, 16:33") + "Datum"
const dbRealRows = [
  ['Datum', 'Abfahrt', 'Von', 'Nach', 'Auftragsnummer', 'Status'],
  ['2026-05-31', 'So., 31.05.2026, 16:33', 'Dellbrück, Köln', 'Celle', '293956828658', ''],
  ['2026-06-08', 'Mo., 08.06.2026, 18:56', 'Berlin Hbf (S-Bahn)', 'Berlin Jannowitzbrücke', '433538715289', ''],
];
const dbRealParsed = B.parseRows(dbRealRows);
assert.strictEqual(dbRealParsed.payments.length, 2);
assert.deepStrictEqual(
  dbRealParsed.payments.map(p => [p.orderId, p.date]),
  [['293956828658', '2026-05-31'], ['433538715289', '2026-06-08']]
);

console.log('bahn: alle Tests ok');
