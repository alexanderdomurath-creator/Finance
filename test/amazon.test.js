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

// Format „Order History Reporter“ (Artikel-CSV: order id, order date, quantity, description, unit price, total price, …)
(() => {
  const rows = [
    ['order id','order url','order date','quantity','description','item url','unit price','total price','subscribe & save','ASIN','category'],
    ['302-1111111-1111111','https://x','2026-10-20','1','Handyhülle Schwarz','https://x','€10.98','€10.98','0','B01','Electronics'],
    ['302-1111111-1111111','https://x','2026-10-20','1','Panzerglas 2er','https://x','€8.99','€8.99','0','B02','Electronics'],
    ['D01-2222222-2222222','https://x','2026-09-28','2','Kabel USB-C','https://x','€7.50','€15.00','0','B03','Electronics'],
    ['=SUBTOTAL(103, A2:A4) & " items"','','','','','','','','=SUBTOTAL(109,I2:I4)','',''],
  ];
  assert.strictEqual(A.findHeader(rows), 0);
  const r = A.parseRows(rows);
  assert.strictEqual(r.skipped, 1);
  assert.strictEqual(r.foreignCurrency, 0);
  assert.deepStrictEqual(r.payments.map(p => [p.orderId, p.date, p.amount, p.positions.length]),
    [['D01-2222222-2222222', '2026-09-28', -15, 1], ['302-1111111-1111111', '2026-10-20', -19.97, 2]]);
  assert.deepStrictEqual(r.payments[1].positions.map(p => [p.amount, p.description]),
    [[-10.98, 'Handyhülle Schwarz'], [-8.99, 'Panzerglas 2er']]);
  assert.strictEqual(r.payments[0].positions[0].description, '2× Kabel USB-C');
  console.log('amazon (Reporter-Artikel): alle Tests ok');
})();

// Bestellnummer-Erkennung & Direktlink
(() => {
  assert.strictEqual(A.extractOrderNumber('AMAZON PAYMENTS EUROPE 302-1234567-8901234'), '302-1234567-8901234');
  assert.strictEqual(A.extractOrderNumber('Digital d01-7654321-1234567'), 'D01-7654321-1234567');
  assert.strictEqual(A.extractOrderNumber('AMAZON PAYMENTS EUROPE'), null);
  assert.strictEqual(A.orderUrl('302-1234567-8901234'), 'https://www.amazon.de/gp/your-account/order-details?orderID=302-1234567-8901234');
  assert.strictEqual(A.orderUrl(''), '');
  console.log('amazon (Order-Link): alle Tests ok');
})();

// Direkter Bestellnummer-Abgleich über das 7-Tage-Fenster hinaus
(() => {
  const payments = [
    { orderId: '306-5129070-0377935', date: '2026-04-16', amount: -29.99, description: 'Hair Trimmer', positions: [{ amount: -29.99, description: 'Hair Trimmer' }] },
    { orderId: '306-9999999-9999999', date: '2026-04-16', amount: -19.99, description: 'Anderer Betrag', positions: [{ amount: -19.99, description: 'Anderer Betrag' }] },
    { orderId: '306-1234567-1234567', date: '2026-04-01', amount: -10.00, description: 'Teil 1', positions: [{ amount: -10.00, description: 'Teil 1' }] },
    { orderId: '306-1234567-1234567', date: '2026-04-02', amount: -15.00, description: 'Teil 2', positions: [{ amount: -15.00, description: 'Teil 2' }] },
  ];
  const docs = [
    { id: 'd1', posting_date: '2026-04-27', amount: -29.99, text: 'AMAZON PAYMENTS EUROPE 306-5129070-0377935' },
    { id: 'd2', posting_date: '2026-04-27', amount: -12.34, text: 'AMAZON PAYMENTS EUROPE 306-9999999-9999999' },
    { id: 'd3', posting_date: '2026-04-20', amount: -25.00, text: 'AMAZON PAYMENTS EUROPE 306-1234567-1234567' },
  ];
  const m = A.matchPayments(payments, docs);
  assert.deepStrictEqual(m.matches.map(x => [x.payment.orderId, x.docId]), [
    ['306-1234567-1234567', 'd3'],
    ['306-5129070-0377935', 'd1'],
  ]);
  assert.deepStrictEqual(m.unmatched.map(p => p.orderId), ['306-9999999-9999999']);
  console.log('amazon (Bestellnummer > 7 Tage): alle Tests ok');
})();

// Multi-Pass Teilabbuchungen pro order id (Repro: 304-5603226-8309122, leere category, identische Beträge, gemischte Preisformate)
(() => {
  const rows = [
    ['order id','order url','order date','quantity','description','item url','unit price','total price','subscribe & save','ASIN','category'],
    ['304-5603226-8309122','https://x','2023-10-03','1','Thermalright Phantom Spirit 120 CPU-Kühler','https://x','€45.90','€45.90','0','B0C4T4CCVP','Computer & Accessories›CPU Fans'],
    ['304-5603226-8309122','https://x','2023-10-03','1','Crucial P5 Plus 1TB PCIe 4.0','https://x','€62.01','€62.01','0','B098WL46RS',''],
    ['304-1111111-2222222','https://x','2023-10-03','1','Artikel A','https://x','10,00 €','10,00 €','0','B01',''],
    ['304-1111111-2222222','https://x','2023-10-03','1','Artikel B','https://x','€10.00','€10.00','0','B02',''],
  ];
  const r = A.parseRows(rows);
  assert.strictEqual(r.skipped, 0);
  assert.strictEqual(r.payments.length, 2);
  const docs = [
    { id: 'BK-2023-0834', posting_date: '2023-10-06', amount: -45.90, text: 'AMAZON PAYMENTS EUROPE 304-5603226-8309122 AMZN Mktp DE 59JN3SPLD4IO00R7' },
    { id: 'BK-2023-0832', posting_date: '2023-10-05', amount: -62.01, text: 'AMAZON PAYMENTS EUROPE 304-5603226-8309122 AMZN Mktp DE 3U9LBCYWBD7DFE5K' },
    { id: 'BK-EQ-1', posting_date: '2023-10-04', amount: -10.00, text: 'AMAZON 304-1111111-2222222 REF1' },
    { id: 'BK-EQ-2', posting_date: '2023-10-05', amount: -10.00, text: 'AMAZON 304-1111111-2222222 REF2' },
  ];
  const m = A.matchPayments(r.payments, docs);
  assert.strictEqual(m.unmatched.length, 0);
  assert.strictEqual(m.matches.length, 4);
  const byDoc = new Map(m.matches.map(x => [x.docId, x]));
  assert.strictEqual(byDoc.get('BK-2023-0834').payment.description, 'Thermalright Phantom Spirit 120 CPU-Kühler');
  assert.strictEqual(byDoc.get('BK-2023-0834').payment.amount, -45.90);
  assert.strictEqual(byDoc.get('BK-2023-0834').matchMode, 'order_id_partial');
  assert.strictEqual(byDoc.get('BK-2023-0832').payment.description, 'Crucial P5 Plus 1TB PCIe 4.0');
  assert.strictEqual(byDoc.get('BK-2023-0832').payment.amount, -62.01);
  assert.notStrictEqual(byDoc.get('BK-EQ-1').payment.description, byDoc.get('BK-EQ-2').payment.description);
  console.log('amazon (Teilabbuchungen pro order id): alle Tests ok');
})();

// Preis-Parsing mit Tausendertrennzeichen (en/de) & Zeitverzug > 7 Tage mit order id
(() => {
  const rows = [
    ['order id','order url','order date','quantity','description','item url','unit price','total price','subscribe & save','ASIN','category'],
    ['304-7777777-8888888','https://x','2023-10-01','1','Notebook','https://x','€1,024.50','€1,024.50','0','B09',''],
    ['304-7777777-8888888','https://x','2023-10-01','1','Maus','https://x','25,50 €','25,50 €','0','B10',''],
  ];
  const r = A.parseRows(rows);
  const docs = [
    { id: 'd-nb', posting_date: '2023-10-15', amount: -1024.50, text: 'AMAZON 304-7777777-8888888' },
  ];
  const m = A.matchPayments(r.payments, docs);
  assert.strictEqual(m.matches.length, 1);
  assert.strictEqual(m.matches[0].docId, 'd-nb');
  assert.strictEqual(m.matches[0].payment.description, 'Notebook');
  assert.strictEqual(m.unmatched.length, 1);
  assert.strictEqual(m.unmatched[0].amount, -25.50);
  console.log('amazon (Teilmatch Rest + Preisformate + 14d Verzug): alle Tests ok');
})();

// Pass 3: Versandkosten-Differenz auf 4615 (konfigurierbarer Schwellwert, Soll = Haben, Pass 1/2 vor Pass 3)
(() => {
  const rows = [
    ['order id','order url','order date','quantity','description','item url','unit price','total price','subscribe & save','ASIN','category'],
    ['304-9000001-1111111','https://x','2023-11-01','1','Buch A','https://x','€12.00','€12.00','0','B20','Books'],
    ['304-9000002-2222222','https://x','2023-11-02','1','Lampe','https://x','€20.00','€20.00','0','B21','Home'],
    ['304-9000002-2222222','https://x','2023-11-02','1','Glühbirne','https://x','€5.00','€5.00','0','B22','Home'],
    ['304-9000003-3333333','https://x','2023-11-03','1','Teuer über Limit','https://x','€10.00','€10.00','0','B23',''],
  ];
  const r = A.parseRows(rows);
  const docs = [
    { id: 'd-ship-1', posting_date: '2023-11-04', amount: -15.99, text: 'AMAZON 304-9000001-1111111' },
    { id: 'd-ship-2', posting_date: '2023-11-05', amount: -29.99, text: 'AMAZON 304-9000002-2222222' },
    { id: 'd-over', posting_date: '2023-11-05', amount: -30.00, text: 'AMAZON 304-9000003-3333333' },
  ];
  const m = A.matchPayments(r.payments, docs);
  const byDoc = new Map(m.matches.map(x => [x.docId, x]));
  assert.strictEqual(m.matches.length, 2);
  assert.strictEqual(m.unmatched.length, 1);
  assert.strictEqual(m.unmatched[0].orderId, '304-9000003-3333333');

  const m1 = byDoc.get('d-ship-1');
  assert.strictEqual(m1.matchMode, 'order_id_shipping');
  assert.strictEqual(m1.payment.shippingDiff, 3.99);
  assert.strictEqual(m1.payment.amount, -15.99);
  assert.strictEqual(m1.payment.positions.length, 2);
  assert.deepStrictEqual(m1.payment.positions[1], {
    amount: -3.99,
    description: 'Versandkosten (Amazon-Differenz)',
    account_id: '4615',
    isShippingDiff: true
  });
  const sum1 = Math.round(m1.payment.positions.reduce((s, x) => s + x.amount * 100, 0));
  assert.strictEqual(sum1, -1599);

  const m2 = byDoc.get('d-ship-2');
  assert.strictEqual(m2.matchMode, 'order_id_shipping');
  assert.strictEqual(m2.payment.shippingDiff, 4.99);
  assert.strictEqual(m2.payment.positions.length, 3);
  const sum2 = Math.round(m2.payment.positions.reduce((s, x) => s + x.amount * 100, 0));
  assert.strictEqual(sum2, -2999);

  // Konfigurierbarer Schwellwert: bei maxShippingDiff = 20.00 matcht auch die 20-€-Differenz
  const mCustom = A.matchPayments(r.payments, docs, 7, { maxShippingDiff: 20.00 });
  assert.strictEqual(mCustom.matches.length, 3);
  assert.strictEqual(mCustom.unmatched.length, 0);
  console.log('amazon (Pass 3 Versandkosten-Differenz 4615): alle Tests ok');
})();

// Pass 3 Fall B: Rabatt / Promotion (Bankbetrag < CSV-Summe, anteilig auf Cent-Basis, Rundungsrest auf größte Position)
(() => {
  const rows = [
    ['order id','order url','order date','quantity','description','item url','unit price','total price','subscribe & save','ASIN','category'],
    ['304-3446574-0239540','https://x','2023-08-17','1','Alvinlite Bewurzelungspulver','https://x','€9.49','€9.49','0','B09BZH6NPL',''],
    ['304-8888888-1111111','https://x','2023-08-18','1','Artikel Groß','https://x','€30.00','€30.00','0','B30','Home'],
    ['304-8888888-1111111','https://x','2023-08-18','1','Artikel Klein','https://x','€10.00','€10.00','0','B31','Home'],
    ['304-7777777-0000000','https://x','2023-08-19','1','Zu große Differenz','https://x','€10.00','€10.00','0','B32','Home'],
  ];
  const r = A.parseRows(rows);
  const docs = [
    { id: 'd-disc-1', posting_date: '2023-08-19', amount: -9.30, text: 'AMAZON 304-3446574-0239540' },
    { id: 'd-disc-2', posting_date: '2023-08-20', amount: -36.00, text: 'AMAZON 304-8888888-1111111' },
    { id: 'd-disc-bad', posting_date: '2023-08-20', amount: -2.00, text: 'AMAZON 304-7777777-0000000' },
  ];
  const m = A.matchPayments(r.payments, docs);
  const byDoc = new Map(m.matches.map(x => [x.docId, x]));
  assert.strictEqual(m.matches.length, 2);
  assert.strictEqual(m.unmatched.length, 1);
  assert.strictEqual(m.unmatched[0].orderId, '304-7777777-0000000');

  const m1 = byDoc.get('d-disc-1');
  assert.strictEqual(m1.matchMode, 'order_id_discount');
  assert.strictEqual(m1.payment.discountDiff, 0.19);
  assert.strictEqual(m1.payment.amount, -9.30);
  assert.strictEqual(m1.payment.positions.length, 1);
  assert.strictEqual(m1.payment.positions[0].amount, -9.30);
  assert.ok(m1.payment.positions[0].description.includes('(inkl. -0,19 € Rabatt/Promotion)'));

  const m2 = byDoc.get('d-disc-2');
  assert.strictEqual(m2.matchMode, 'order_id_discount');
  assert.strictEqual(m2.payment.discountDiff, 4.00);
  assert.strictEqual(m2.payment.positions.length, 2);
  assert.strictEqual(m2.payment.positions[0].amount, -27.00);
  assert.strictEqual(m2.payment.positions[1].amount, -9.00);
  assert.ok(m2.payment.positions[0].description.includes('(inkl. -3,00 € Rabatt/Promotion)'));
  assert.ok(m2.payment.positions[1].description.includes('(inkl. -1,00 € Rabatt/Promotion)'));
  const sum2 = Math.round(m2.payment.positions.reduce((s, x) => s + x.amount * 100, 0));
  assert.strictEqual(sum2, -3600);
  console.log('amazon (Pass 3 Rabatt/Promotion): alle Tests ok');
})();
