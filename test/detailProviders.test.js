const assert = require('assert');
const DP = require('../detailProviders.js');

const fakePapa = (rows) => ({
  parse: () => ({ data: rows })
});

// 1. Registry enthält alle 5 Provider
{
  const ids = DP.getProviders().map(p => p.id);
  assert.deepStrictEqual(ids, ['booking', 'bahn', 'paypal', 'myprotein', 'amazon']);
}

// 2. PayPal CSV erkennen
{
  const rows = [
    ['Datum', 'Uhrzeit', 'Zeitzone', 'Name', 'Typ', 'Status', 'Währung', 'Brutto', 'Gebühr', 'Netto', 'Transaktionscode'],
    ['01.03.2026', '10:00:00', 'CET', 'Rewe', 'Express-Kauf', 'Abgeschlossen', 'EUR', '-12,34', '0,00', '-12,34', 'TX1']
  ];
  const res = DP.detectAndParse('ignored', 'paypal.csv', fakePapa(rows));
  assert.strictEqual(res.providerId, 'paypal');
  assert.strictEqual(res.label, 'PayPal');
  assert.strictEqual(res.parsed.payments.length, 1);
}

// 3. Amazon CSV erkennen
{
  const rows = [
    ['Order ID', 'Order Date', 'Total Owed', 'Product Name', 'Shipment Date', 'Currency', 'Order Status'],
    ['302-1234567-8901234', '2026-03-01', '19.99', 'Kabel', '2026-03-02', 'EUR', 'Closed']
  ];
  const res = DP.detectAndParse('ignored', 'Retail.OrderHistory.csv', fakePapa(rows));
  assert.strictEqual(res.providerId, 'amazon');
  assert.strictEqual(res.label, 'Amazon');
  assert.strictEqual(res.parsed.payments.length, 1);
}

// 4. Booking.com JSON erkennen
{
  const json = JSON.stringify([
    { trip: 'Berlin', url: 'https://www.booking.com/hotel/de/test.html', rawText: 'Hotel Test\n1 May - 3 May\nEUR 120.00\nConfirmed' }
  ]);
  const res = DP.detectAndParse(json, 'bookings.json');
  assert.strictEqual(res.providerId, 'booking');
  assert.strictEqual(res.label, 'Booking.com');
}

// 5. Unbekannte CSV wirft klare Fehlermeldung
{
  assert.throws(
    () => DP.detectAndParse('a,b\n1,2', 'unknown.csv', fakePapa([['Foo', 'Bar'], ['1', '2']])),
    /Weder PayPal-, Amazon-, Myprotein-, DB- noch Booking\.com-Export erkannt/
  );
}

console.log('detailProviders: alle Tests ok');
