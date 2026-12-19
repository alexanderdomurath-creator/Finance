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

// (a) Exakter Match mit ±2 Tagen Versatz und konfigurierbarem Toleranzfenster maxDays: 3
const mOffset2 = PP.matchPayments(
  [{ code: 'OFF2', date: '2026-04-10', name: 'Buchhandlung', amount: -42.50, amountCents: -4250, positions: [{ amount: -42.50, description: 'Buch' }] }],
  [{ id: 'dOff2', posting_date: '2026-04-12', amount: -42.50, text: 'PayPal (Europe) S.a.r.l.' }],
  { maxDays: 3 }
);
assert.strictEqual(mOffset2.matches.length, 1);
assert.strictEqual(mOffset2.matches[0].docId, 'dOff2');
assert.strictEqual(mOffset2.maxDays, 3);

// (b) Deutsches Zahlenformat (1.234,56), Unicode-Minus, Netto=0,00 mit Brutto gesetzt & Fallback-Token-Match
const rowsDe = [
  H,
  ['01.05.2026','09:00:00','CEST','Elektronik Markt','Zahlung','Abgeschlossen','EUR','-1.234,56','0,00','-1.234,56','DE1','','Monitor','',''],
  ['02.05.2026','10:00:00','CEST','Gross Shop','Zahlung','Abgeschlossen','EUR','−25,00','0,00','0,00','DE2','','Kabel','',''],
  ['03.05.2026','11:00:00','CEST','Gebuehren Shop','Zahlung','Abgeschlossen','EUR','-50,00','1,50','-51,50','DE3','','Service','',''],
  ['04.05.2026','12:00:00','CEST','Storno Shop','Zahlung','Storniert','EUR','-19,00','0,00','-19,00','DE4','','','',''],
  ['05.05.2026','13:00:00','CEST','US Store','Zahlung','Abgeschlossen','USD','-10,00','0,00','-10,00','DE5','','','','']
];
const rDe = PP.parseRows(rowsDe);
assert.strictEqual(rDe.payments.length, 3);
assert.strictEqual(rDe.payments[0].amount, -1234.56);
assert.strictEqual(rDe.payments[0].amountCents, -123456);
assert.strictEqual(rDe.payments[1].amount, -25.00); // Netto 0,00 fällt sauber auf Brutto zurück
assert.strictEqual(rDe.payments[2].feeAmount, 1.50);
// (c) Ausgeschlossene Statuszeilen
assert.strictEqual(rDe.skipped, 1);
assert.strictEqual(rDe.foreignCurrency, 1);
assert.deepStrictEqual(rDe.excluded.map(e => [e.code, e.reason]), [['DE4', 'Storniert'], ['DE5', 'Fremdwährung']]);

// Fallback-Token-Match: kein "PayPal" im Text, aber Händler-Token "elektronik"
const mToken = PP.matchPayments(
  [rDe.payments[0]],
  [{ id: 'el1', posting_date: '2026-05-02', amount: -1234.56, text: 'Elektronik Markt SEPA' }],
  { maxDays: 3 }
);
assert.strictEqual(mToken.matches.length, 1);
assert.strictEqual(mToken.matches[0].matchMode, 'fallback_token');

// (d) Mismatch-Diagnose & reasonCounts für Reason-Chip-Filterung
const diagPayments = [
  { code: 'M1', date: '2026-06-01', name: 'DatumShop', amount: -15.00, amountCents: -1500, positions: [{ amount: -15.00, description: 'A' }] },
  { code: 'M2', date: '2026-06-02', name: 'SignShop', amount: -20.00, amountCents: -2000, positions: [{ amount: -20.00, description: 'B' }] },
  { code: 'M3', date: '2026-06-03', name: 'DoneShop', amount: -30.00, amountCents: -3000, positions: [{ amount: -30.00, description: 'C' }] },
  { code: 'M4', date: '2026-06-04', name: 'MissingShop', amount: -99.99, amountCents: -9999, positions: [{ amount: -99.99, description: 'D' }] }
];
const mDiag = PP.matchPayments(
  diagPayments,
  [
    { id: 'od1', posting_date: '2026-06-10', amount: -15.00, text: 'PayPal DatumShop' },
    { id: 'od2', posting_date: '2026-06-02', amount: 20.00, text: 'PayPal SignShop' }
  ],
  {
    maxDays: 3,
    assignedDocs: [
      { id: 'ad1', posting_date: '2026-06-03', amount: -30.00, account_id: '4310', text: 'PayPal DoneShop' }
    ]
  }
);
assert.strictEqual(mDiag.matches.length, 0);
assert.strictEqual(mDiag.unmatched.length, 4);
assert.deepStrictEqual(mDiag.reasonCounts, {
  'Datum > ±3d': 1,
  'Vorzeichen/Gebühr': 1,
  'Bereits zugeordnet': 1,
  'Kein 4990-Kandidat': 1
});
assert.deepStrictEqual(mDiag.diagnostics.map(d => [d.payment.code, d.shortReason]), [
  ['M1', 'Datum ±9d'],
  ['M2', 'Vorzeichen'],
  ['M3', 'Zugeordnet'],
  ['M4', 'Kein 4990']
]);

// Keine doppelte Zuordnung: 1 Bankumsatz darf nur 1 PayPal-Zahlung bedienen
const mNoDup = PP.matchPayments(
  [
    { code: 'DUP1', date: '2026-07-01', name: 'Cafe', amount: -5.00, amountCents: -500, positions: [{ amount: -5.00, description: 'Kaffee' }] },
    { code: 'DUP2', date: '2026-07-01', name: 'Cafe', amount: -5.00, amountCents: -500, positions: [{ amount: -5.00, description: 'Kaffee' }] }
  ],
  [{ id: 'only1', posting_date: '2026-07-01', amount: -5.00, text: 'PayPal Cafe' }],
  { maxDays: 3 }
);
assert.strictEqual(mNoDup.matches.length, 1);
assert.strictEqual(mNoDup.unmatched.length, 1);

// Juli 2025 Fixtures inkl. Bankgutschrift auf PayPal-Konto (Ausstehend) & ±5 Tage Toleranz
const rowsJuly2025 = [
  ['Datum','Uhrzeit','Zeitzone','Name','Typ','Status','Währung','Brutto','Gebühr','Netto','Transaktionscode','Zugehöriger Transaktionscode'],
  ['04.07.2025','18:00:00','CEST','Dienstleister Z','Zahlung','Abgeschlossen','EUR','-38,00','0,00','-38,00','J04',''],
  ['04.07.2025','18:00:00','CEST','','Bankgutschrift auf PayPal-Konto','Ausstehend','EUR','38,00','0,00','38,00','J04B','J04'],
  ['07.07.2025','12:15:00','CEST','Händler Y','Zahlung','Abgeschlossen','EUR','-44,98','0,00','-44,98','J07',''],
  ['07.07.2025','12:15:00','CEST','','Bankgutschrift auf PayPal-Konto','Ausstehend','EUR','44,98','0,00','44,98','J07B','J07'],
  ['09.07.2025','09:30:00','CEST','Shop X','Zahlung','Abgeschlossen','EUR','-49,49','0,00','-49,49','J09',''],
  ['09.07.2025','09:30:00','CEST','','Bankgutschrift auf PayPal-Konto','Ausstehend','EUR','49,49','0,00','49,49','J09B','J09']
];
const rJuly = PP.parseRows(rowsJuly2025);
assert.strictEqual(rJuly.payments.length, 3);
const julyDocs = [
  { id: 'b08', posting_date: '2025-07-08', amount: -38.00, text: 'PayPal Europe S.a.r.l.' },
  { id: 'b09', posting_date: '2025-07-09', amount: -44.98, text: 'PayPal Europe S.a.r.l.' },
  { id: 'b11', posting_date: '2025-07-11', amount: -49.49, text: 'PayPal Europe S.a.r.l.' }
];
const mJuly5 = PP.matchPayments(rJuly.payments, julyDocs, { maxDays: 5 });
assert.strictEqual(mJuly5.maxDays, 5);
assert.deepStrictEqual(
  mJuly5.matches.map(x => [x.payment.code, x.docId]),
  [['J04', 'b08'], ['J07', 'b09'], ['J09', 'b11']]
);
assert.strictEqual(mJuly5.unmatched.length, 0);

// Bei ±3 Tagen fällt J04 (-38,00 €, 4 Tage Versatz) sauber in die Diagnose "Datum ±4d"
const mJuly3 = PP.matchPayments(rJuly.payments, julyDocs, { maxDays: 3 });
assert.strictEqual(mJuly3.matches.length, 2);
assert.strictEqual(mJuly3.diagnostics.length, 1);
assert.strictEqual(mJuly3.diagnostics[0].payment.code, 'J04');
assert.strictEqual(mJuly3.diagnostics[0].shortReason, 'Datum ±4d');
assert.strictEqual(mJuly3.reasonCounts['Datum > ±3d'], 1);

// NaN-Toleranz fällt sauber auf 5 Tage zurück
const mJulyNaN = PP.matchPayments(rJuly.payments, julyDocs, { maxDays: NaN });
assert.strictEqual(mJulyNaN.maxDays, 5);
assert.strictEqual(mJulyNaN.matches.length, 3);

// Händler-Abweichung: offener 4990-Beleg mit gleichem Betrag & Datum ohne PayPal-/Händler-Treffer
const mMerchMismatch = PP.matchPayments(
  [{ code: 'HM1', date: '2025-07-10', name: 'OptikStore', amount: -29.00, amountCents: -2900, positions: [{ amount: -29.00, description: 'Brille' }] }],
  [{ id: 'fx1', posting_date: '2025-07-10', amount: -29.00, text: 'REWE Markt' }],
  { maxDays: 5 }
);
assert.strictEqual(mMerchMismatch.matches.length, 0);
assert.strictEqual(mMerchMismatch.diagnostics[0].reasonLabel, 'Händler-Abweichung');
assert.strictEqual(mMerchMismatch.diagnostics[0].shortReason, 'Händler');

console.log('paypal: alle Tests ok');
