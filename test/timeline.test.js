// Ausführen: node test/timeline.test.js
const assert = require('assert');
const T = require('../timeline.js');

// Hilfs-Mock für Supabase Query Builder
function makeMockSb(rows) {
  return {
    from(table) {
      assert.strictEqual(table, 'timeline_visits');
      const state = { filters: [], asc: true, limitVal: null, rangeVal: null };
      const builder = {
        select() { return builder; },
        eq(col, val) { state.filters.push({ op: 'eq', col, val }); return builder; },
        gte(col, val) { state.filters.push({ op: 'gte', col, val }); return builder; },
        lte(col, val) { state.filters.push({ op: 'lte', col, val }); return builder; },
        order(col, opts) { state.orderCol = col; state.asc = !opts || opts.ascending !== false; return builder; },
        limit(n) { state.limitVal = n; return exec(); },
        range(from, to) { state.rangeVal = [from, to]; return exec(); }
      };
      async function exec() {
        let out = rows.filter(r => state.filters.every(f => {
          if (f.op === 'eq') return r[f.col] === f.val;
          if (f.op === 'gte') return r[f.col] >= f.val;
          if (f.op === 'lte') return r[f.col] <= f.val;
          return true;
        }));
        out = out.slice().sort((a, b) => state.asc
          ? String(a[state.orderCol]).localeCompare(String(b[state.orderCol]))
          : String(b[state.orderCol]).localeCompare(String(a[state.orderCol])));
        if (state.rangeVal) out = out.slice(state.rangeVal[0], state.rangeVal[1] + 1);
        else if (state.limitVal !== null) out = out.slice(0, state.limitVal);
        return { data: out, error: null };
      }
      return builder;
    }
  };
}

async function run() {
  const sampleRows = [
    {
      sync_key: 'ember-123',
      date: '2026-12-01',
      visits: [
        { start: '2026-12-01T08:15:00+01:00', end: '2026-12-01T08:50:00+01:00', durMin: 35, name: 'REWE Markt', type: 'supermarket', placeId: 'p1', lat: 52.5, lng: 13.4 },
        { start: '2026-12-01T18:00:00+01:00', end: '2026-12-01T19:10:00+01:00', durMin: 70, name: 'FitX Berlin', type: 'gym', placeId: 'p2', lat: 52.51, lng: 13.41 }
      ]
    },
    {
      sync_key: 'ember-123',
      date: '2026-12-04',
      visits: [
        { start: '09:00', end: '10:30', durMin: 90, name: 'IKEA Tempelhof', type: 'furniture_store', placeId: 'p3', lat: 52.45, lng: 13.38 }
      ]
    },
    {
      sync_key: 'other-key',
      date: '2026-12-04',
      visits: [
        { start: '12:00', end: '13:00', durMin: 60, name: 'REWE Fremd', type: 'supermarket' }
      ]
    }
  ];

  const sb = makeMockSb(sampleRows);

  // 1. Abfrage nach einzelnem Datum
  const dayRes = await T.queryTimelineByDate(sb, 'ember-123', { date: '2026-12-01' });
  assert.strictEqual(dayRes.days.length, 1);
  assert.strictEqual(dayRes.totalVisits, 2);
  assert.strictEqual(dayRes.days[0].visits[0].startTime, '08:15');
  assert.strictEqual(dayRes.days[0].visits[0].endTime, '08:50');
  assert.strictEqual(T.formatVisitLine(dayRes.days[0].visits[0]), '08:15–08:50 (35 min): REWE Markt [supermarket]');

  // 2. Datumsbereich
  const rangeRes = await T.queryTimelineByDate(sb, 'ember-123', { fromDate: '2026-12-01', toDate: '2026-12-05' });
  assert.strictEqual(rangeRes.days.length, 2);
  assert.strictEqual(rangeRes.totalVisits, 3);

  // 3. Ortssuche über sync_key (filtert fremden sync_key sauber aus)
  const placeRes = await T.searchTimelineByPlace(sb, 'ember-123', { query: 'rewe' });
  assert.strictEqual(placeRes.totalMatches, 1);
  assert.strictEqual(placeRes.matches[0].date, '2026-12-01');
  assert.strictEqual(placeRes.matches[0].name, 'REWE Markt');

  // 4. Token-Suche über Name + Typ
  const gymRes = await T.searchTimelineByPlace(sb, 'ember-123', { query: 'berlin gym' });
  assert.strictEqual(gymRes.totalMatches, 1);
  assert.strictEqual(gymRes.matches[0].name, 'FitX Berlin');

  // 5. Fehlender sync_key wirft klaren Fehler
  let errMsg = '';
  try {
    await T.queryTimelineByDate(sb, '', { date: '2026-12-01' });
  } catch (e) {
    errMsg = e.message;
  }
  assert.ok(/sync_key/i.test(errMsg));

  // 6. Reverse Geocoding + Caching
  let fetchCount = 0;
  const mockFetch = async () => {
    fetchCount++;
    return {
      ok: true,
      async json() {
        return {
          name: 'Café Beispiel',
          address: { road: 'Friedrichstraße', house_number: '10', city: 'Berlin' }
        };
      }
    };
  };
  const enriched = await T.queryTimelineByDate(sb, 'ember-123', { date: '2026-12-01', fetchFn: mockFetch });
  assert.strictEqual(enriched.days[0].visits[0].address, 'Café Beispiel, Friedrichstraße 10, Berlin');
  // Zweiter Aufruf nutzt den Cache (fetchCount steigt nicht für gleiche Koordinate)
  const beforeSecond = fetchCount;
  await T.queryTimelineByDate(sb, 'ember-123', { date: '2026-12-01', fetchFn: mockFetch });
  assert.strictEqual(fetchCount, beforeSecond);

  console.log('timeline: alle Tests ok');
}

run().catch(e => {
  console.error(e);
  process.exit(1);
});
