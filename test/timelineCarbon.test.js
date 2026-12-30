// Ausführen: node test/timelineCarbon.test.js
const assert = require('assert');
const TC = require('../timelineCarbon.js');

async function run() {
  const sampleTimeline = {
    semanticSegments: [
      {
        startTime: '2026-12-01T08:00:00.000+01:00',
        endTime: '2026-12-01T08:45:00.000+01:00',
        activity: {
          distanceMeters: 42500,
          topCandidate: { type: 'IN_PASSENGER_VEHICLE', probability: 0.94 }
        }
      },
      {
        startTime: '2026-12-02T09:10:00.000+01:00',
        endTime: '2026-12-02T11:30:00.000+01:00',
        activity: {
          distanceMeters: 210000,
          topCandidate: { type: 'IN_TRAIN' }
        }
      },
      {
        startTime: '2026-12-02T11:40:00.000+01:00',
        endTime: '2026-12-02T11:55:00.000+01:00',
        activity: {
          distanceMeters: 3400,
          topCandidate: { type: 'IN_SUBWAY' }
        }
      },
      {
        startTime: '2026-12-03T14:00:00.000+01:00',
        endTime: '2026-12-03T14:25:00.000+01:00',
        activity: {
          distanceMeters: 8500,
          topCandidate: { type: 'IN_BUS' }
        }
      },
      {
        startTime: '2026-12-04T06:00:00.000+01:00',
        endTime: '2026-12-04T08:10:00.000+01:00',
        activity: {
          distanceMeters: 1200000,
          topCandidate: { type: 'FLYING' }
        }
      },
      {
        startTime: '2026-12-04T10:00:00.000+01:00',
        endTime: '2026-12-04T10:20:00.000+01:00',
        activity: {
          distanceMeters: 1500,
          topCandidate: { type: 'WALKING' }
        }
      },
      {
        startTime: '2026-12-04T11:00:00.000+01:00',
        endTime: '2026-12-04T11:15:00.000+01:00',
        activity: {
          distanceMeters: 4000,
          topCandidate: { type: 'CYCLING' }
        }
      },
      // Edge cases: visit segment (no activity), missing distance, 0 distance, null segment
      {
        startTime: '2026-12-04T12:00:00.000+01:00',
        endTime: '2026-12-04T13:00:00.000+01:00',
        visit: { topCandidate: { placeId: 'ChIJ123' } }
      },
      {
        startTime: '2026-12-04T13:05:00.000+01:00',
        endTime: '2026-12-04T13:15:00.000+01:00',
        activity: { distanceMeters: 0, topCandidate: { type: 'IN_PASSENGER_VEHICLE' } }
      },
      {
        startTime: '2026-12-04T13:20:00.000+01:00',
        endTime: '2026-12-04T13:30:00.000+01:00',
        activity: { topCandidate: { type: 'IN_BUS' } }
      },
      null
    ]
  };

  // 1. Parse from object & JSON string & File-like object
  const res1 = await TC.parseGoogleTimelineJson(sampleTimeline);
  assert.strictEqual(res1.trips.length, 7);
  assert.strictEqual(res1.stats.totalSegments, 11);

  const res2 = await TC.parseGoogleTimelineJson(JSON.stringify(sampleTimeline));
  assert.strictEqual(res2.trips.length, 7);

  const fakeFile = { text: async () => JSON.stringify(sampleTimeline) };
  const res3 = await TC.parseGoogleTimelineJson(fakeFile);
  assert.strictEqual(res3.trips.length, 7);

  // 2. Dedupe key determinism
  assert.strictEqual(res1.trips[0].dedupeKey, res2.trips[0].dedupeKey);
  assert.ok(res1.trips[0].dedupeKey.startsWith('gtl:'));
  assert.notStrictEqual(res1.trips[0].dedupeKey, res1.trips[1].dedupeKey);

  // 3. Mode mapping & distance rounding
  const car = res1.trips[0];
  assert.strictEqual(car.mode, 'car');
  assert.strictEqual(car.occupantsActive, true);
  assert.strictEqual(car.distanceKm, 42.5);
  assert.strictEqual(car.bookingDate, '2026-12-01');
  assert.strictEqual(car.timeRange, '08:00–08:45');

  const ice = res1.trips[1];
  assert.strictEqual(ice.mode, 'train');
  assert.strictEqual(ice.activityType, 'train_ice');

  const subway = res1.trips[2];
  assert.strictEqual(subway.mode, 'train');
  assert.strictEqual(subway.activityType, 'train_regional');

  const bus = res1.trips[3];
  assert.strictEqual(bus.mode, 'bus');
  assert.strictEqual(bus.activityType, 'bus');

  const flight = res1.trips[4];
  assert.strictEqual(flight.mode, 'flight');
  assert.strictEqual(flight.activityType, 'flight_economy');

  const walk = res1.trips[5];
  assert.strictEqual(walk.mode, 'zero');
  assert.strictEqual(walk.isZeroEmission, true);

  // 4. CO2e calculation & occupants divisor
  const factors = [
    { category: 'car_petrol', unit: 'km', factor_kg_co2e: 0.166, valid_from: '2024-01-01', valid_to: null },
    { category: 'train_ice', unit: 'km', factor_kg_co2e: 0.046, valid_from: '2024-01-01', valid_to: null },
    { category: 'train_regional', unit: 'km', factor_kg_co2e: 0.058, valid_from: '2024-01-01', valid_to: null },
    { category: 'flight_economy', unit: 'km', factor_kg_co2e: 0.23, valid_from: '2024-01-01', valid_to: null }
  ];

  const c1 = TC.calcTimelineTripCo2e(car, { factors, occupants: 1 });
  assert.strictEqual(c1.co2eKg, 7.055);
  assert.strictEqual(c1.isFallback, false);

  const c2 = TC.calcTimelineTripCo2e(car, { factors, occupants: 2 });
  assert.strictEqual(c2.co2eKg, 3.5275);
  assert.strictEqual(c2.occupants, 2);

  const c4 = TC.calcTimelineTripCo2e(car, { factors, occupants: 4 });
  assert.strictEqual(c4.co2eKg, 1.7638); // 7.055 / 4 = 1.76375 -> r4 = 1.7638

  // Bus uses fallback 0.08 since not in factors
  const bCalc = TC.calcTimelineTripCo2e(bus, { factors });
  assert.strictEqual(bCalc.factor, 0.08);
  assert.strictEqual(bCalc.isFallback, true);
  assert.strictEqual(bCalc.co2eKg, 0.68); // 8.5 * 0.08

  // Walking is 0
  const wCalc = TC.calcTimelineTripCo2e(walk, { factors });
  assert.strictEqual(wCalc.co2eKg, 0);

  // 5. Cost object selection (1200 default)
  const cos = [
    { id: 'cc-1000', code: '1000-WOHNEN', name: 'Wohnen', type: 'COST_CENTER', status: 'ACTIVE', default_sector: 'housing' },
    { id: 'cc-1200', code: '1200-MOBILITAET', name: 'Mobilität', type: 'COST_CENTER', status: 'ACTIVE', default_sector: 'mobility' },
    { id: 'io-1', code: '10001', name: 'Urlaub 2026', type: 'INTERNAL_ORDER', status: 'ACTIVE' },
    { id: 'io-closed', code: '10002', name: 'Alt', type: 'INTERNAL_ORDER', status: 'CLOSED' }
  ];
  const picked = TC.pickMobilityCostObjects(cos);
  assert.strictEqual(picked.defaultCostCenterId, 'cc-1200');
  assert.strictEqual(picked.costCenters.length, 2);
  assert.strictEqual(picked.internalOrders.length, 1);

  // 6. Build carbon_ledger row
  const row = TC.buildCarbonLedgerRow(car, { costObjectId: 'cc-1200', factors, occupants: 2 });
  assert.strictEqual(row.booking_date, '2026-12-01');
  assert.strictEqual(row.sector, 'mobility');
  assert.strictEqual(row.cost_object_id, 'cc-1200');
  assert.strictEqual(row.activity_type, 'car_petrol');
  assert.strictEqual(row.quantity, 42.5);
  assert.strictEqual(row.unit, 'km');
  assert.strictEqual(row.co2e_kg, 3.5275);
  assert.strictEqual(row.status, 'verified');
  assert.strictEqual(row.source_system, 'google_timeline');
  assert.strictEqual(row.source_ref_id, car.dedupeKey);
  assert.ok(row.notes.includes('2 Pers.'));

  // 6b. sourceSystem override & filterTrips (Zeitraum + Zero-Emission)
  const manualRow = TC.buildCarbonLedgerRow(car, { costObjectId: 'cc-1200', factors, occupants: 1, sourceSystem: 'manual_travel' });
  assert.strictEqual(manualRow.source_system, 'manual_travel');

  const mixed = [
    { bookingDate: '2022-12-31', isZeroEmission: false },
    { bookingDate: '2023-01-01', isZeroEmission: false },
    { bookingDate: '2024-06-15', isZeroEmission: true },
    { bookingDate: '2025-12-31', isZeroEmission: false },
    { bookingDate: '2026-01-01', isZeroEmission: false }
  ];
  assert.strictEqual(TC.filterTrips(mixed, { dateFrom: '2023-01-01', dateTo: '2025-12-31', includeZeroEmission: false }).length, 2);
  assert.strictEqual(TC.filterTrips(mixed, { dateFrom: '2023-01-01', dateTo: '2025-12-31', includeZeroEmission: true }).length, 3);
  assert.strictEqual(TC.filterTrips(mixed, { includeZeroEmission: true }).length, 5);

  // 7. Coordinate & visit-hint parsing for drilldown
  assert.deepStrictEqual(TC.parseLatLng('52.3759°, 9.7320°'), { lat: 52.3759, lng: 9.732 });
  assert.deepStrictEqual(TC.parseLatLng({ latitudeE7: 523759000, longitudeE7: 97320000 }), { lat: 52.3759, lng: 9.732 });
  const routeRes = await TC.parseGoogleTimelineJson({
    semanticSegments: [
      {
        startTime: '2026-12-05T07:30:00.000+01:00',
        endTime: '2026-12-05T08:00:00.000+01:00',
        visit: { topCandidate: { semanticType: 'HOME', placeLocation: { latLng: '52.3759°, 9.7320°' } } }
      },
      {
        startTime: '2026-12-05T08:00:00.000+01:00',
        endTime: '2026-12-05T08:30:00.000+01:00',
        activity: {
          distanceMeters: 15000,
          start: { latLng: '52.3759°, 9.7320°' },
          end: { latLng: '52.4611°, 9.6850°' },
          topCandidate: { type: 'IN_PASSENGER_VEHICLE' }
        }
      },
      {
        startTime: '2026-12-05T08:30:00.000+01:00',
        endTime: '2026-12-05T12:00:00.000+01:00',
        visit: { topCandidate: { semanticType: 'WORK', placeLocation: { latLng: '52.4611°, 9.6850°' } } }
      }
    ]
  });
  assert.strictEqual(routeRes.trips.length, 1);
  assert.deepStrictEqual(routeRes.trips[0].startCoord, { lat: 52.3759, lng: 9.732 });
  assert.deepStrictEqual(routeRes.trips[0].endCoord, { lat: 52.4611, lng: 9.685 });
  assert.strictEqual(routeRes.trips[0].startHint, 'Zuhause');
  assert.strictEqual(routeRes.trips[0].endHint, 'Arbeit');

  // 8. Occupants notes helper
  assert.strictEqual(TC.parseOccupantsFromNotes('Google Timeline: PKW · 42,50 km · 3 Pers. · 08:00–08:45'), 3);
  assert.strictEqual(TC.parseOccupantsFromNotes('Manuelle Fahrt'), 1);
  assert.strictEqual(
    TC.updateNotesOccupants('Google Timeline: PKW · 42,50 km · 1 Pers. · 08:00–08:45', 2),
    'Google Timeline: PKW · 42,50 km · 2 Pers. · 08:00–08:45'
  );
  assert.strictEqual(TC.updateNotesOccupants('PKW Fahrt', 3), 'PKW Fahrt · 3 Pers.');
  assert.strictEqual(TC.updateNotesOccupants('', 2), '2 Pers.');

  // 9. Invalid JSON / missing semanticSegments
  await assert.rejects(() => TC.parseGoogleTimelineJson('{bad json'), /Ungültiges JSON-Format/);
  await assert.rejects(() => TC.parseGoogleTimelineJson({ foo: [] }), /semanticSegments/);

  console.log('timelineCarbon: alle Tests ok');
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
