// Ausführen: node test/booking.test.js  (synthetische Beispieldaten)
const assert = require('assert');
const B = require('../booking.js');

const sampleJson = [
  {
    trip: 'Corralejo13 Nov - 16 Nov1 booking',
    tripDate: '',
    url: 'https://secure.booking.com/mytrips.en-gb.html?tid=1&tab=bookings',
    rawText: 'Bookings & TripsCorralejo13 Nov – 16 Nov•1 adultBookingsFind a bookingSurfers Retreat13 Nov – 16 NovCorralejoCompleted€ 72.90Request invoiceRate your stay'
  },
  {
    trip: 'Argentina22 Jan - 2 Feb4 bookings',
    tripDate: '',
    url: 'https://secure.booking.com/mytrips.en-gb.html?tid=2&tab=bookings',
    rawText: 'Bookings & TripsArgentina22 Jan – 2 Feb•2 adultsBookingsFind a bookingLo de Trivi31 Jan – 2 FebEl ChaltenCompleted€ 218Hostel House 64Bigüa28 Jan – 31 JanEl CalafateCompleted€ 131Lo de Trivi2 Feb – 5 Feb2 roomsEl ChaltenCancelled€ 158'
  },
  {
    trip: 'Oviedo and El Arenal26 Aug 2022 - 2 Sept 20222 bookings',
    tripDate: '',
    url: 'https://secure.booking.com/mytrips.en-gb.html?tid=3&tab=bookings',
    rawText: 'Bookings & TripsOviedo and El Arenal26 Aug 2022 – 2 Sept 2022•2 adultsBookingsFind a bookingPlanet Hotels BLUE - Adults Only 16 years26 Aug 2022 – 29 Aug 2022El ArenalCompleted€ 486'
  },
  {
    trip: 'Bangkok28 Sept 2024 - 30 Sept 20241 booking',
    tripDate: '',
    url: 'https://secure.booking.com/mytrips.en-gb.html?tid=4&tab=bookings',
    rawText: 'Bookings & TripsBangkok28 Sept 2024 – 30 Sept 2024•2 adultsBookingsFind a bookingLamphuhouse Bangkok28 Sept 2024 – 30 Sept 2024BangkokCompleted$ 28'
  },
  {
    trip: 'Booking.com for Business',
    tripDate: '',
    url: 'https://business.booking.com/',
    rawText: 'FEHLER BEIM LADEN'
  }
];

assert.strictEqual(B.isBookingJson(sampleJson), true);
assert.strictEqual(B.isBookingJson([{ auftrag: 'ABC123' }]), false);

const resJson = B.parseJson(sampleJson, { defaultYear: 2026 });
assert.strictEqual(resJson.payments.length, 4, '4 gültige EUR-Buchungen erwartet');
assert.strictEqual(resJson.foreignCurrency, 1, '1 USD-Buchung als Fremdwährung');
assert.strictEqual(resJson.skipped, 3, '1 Cancelled + 1 Fremdwährung + 1 Fehlerzeile');

const arena = resJson.payments.find(p => p.hotel.includes('Planet Hotels'));
assert.strictEqual(arena.date, '2022-08-26');
assert.strictEqual(arena.checkout, '2022-08-29');
assert.strictEqual(arena.amount, -486);
assert.strictEqual(arena.city, 'El Arenal');

const surf = resJson.payments.find(p => p.hotel === 'Surfers Retreat');
assert.strictEqual(surf.date, '2026-11-13');
assert.strictEqual(surf.amount, -72.9);
assert(surf.description.includes('Surfers Retreat · Corralejo'));

const house = resJson.payments.find(p => p.hotel === 'Hostel House 64Bigüa');
assert(house, 'Buchung mit Ziffer im Hotelnamen erkannt');
assert.strictEqual(house.amount, -131);
assert.strictEqual(house.date, '2026-01-28');

// CSV-Erkennung & Parsing
const csvRows = [
  ['Reise', 'Zeitraum', 'Link', 'Buchungsdetails'],
  ['Essen25 Nov 2025 - 26 Nov 20251 booking', '', 'https://secure.booking.com/mytrips.en-gb.html?tid=5', 'Bookings & TripsEssen25 Nov 2025 – 26 Nov 2025•1 adultBookingsFind a bookingB&B Hotel Essen-Hbf25 Nov 2025 – 26 Nov 2025EssenCompleted€ 66.68']
];
assert.strictEqual(B.findHeader(csvRows), 0);
const resCsv = B.parseRows(csvRows, { defaultYear: 2026 });
assert.strictEqual(resCsv.payments.length, 1);
assert.strictEqual(resCsv.payments[0].amount, -66.68);
assert.strictEqual(resCsv.payments[0].date, '2025-11-25');

// Matching: Booking.com Vorauszahlung (40 Tage vor Check-in) + Direktzahlung im Hotel (±2 Tage)
const docs = [
  { id: 'd1', posting_date: '2026-10-04', amount: -72.90, text: 'BOOKING.COM AMSTERDAM' },
  { id: 'd2', posting_date: '2025-11-26', amount: -66.68, text: 'B&B HOTEL ESSEN' },
  { id: 'd3', posting_date: '2026-01-28', amount: -99.00, text: 'ANDERER HAENDLER' }
];
const m = B.matchPayments([surf, resCsv.payments[0], house], docs);
assert.strictEqual(m.matches.length, 2);
assert.strictEqual(m.matches.find(x => x.payment.hotel === 'Surfers Retreat').docId, 'd1');
assert.strictEqual(m.matches.find(x => x.payment.hotel === 'B&B Hotel Essen-Hbf').docId, 'd2');
assert.strictEqual(m.unmatched.length, 1);
assert.strictEqual(m.unmatched[0].hotel, 'Hostel House 64Bigüa');

console.log('booking: alle Tests ok');
