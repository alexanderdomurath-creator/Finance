// timelineCarbon.js – DOM-freier Google-Timeline-JSON-Parser & CO2e-Rechner (UMD/CommonJS)
// Im Browser global `FinTimelineCarbon`, in Node per require('./timelineCarbon.js').
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FinTimelineCarbon = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var FALLBACK_FACTORS = {
    car: 0.166,
    car_petrol: 0.166,
    car_diesel: 0.160,
    train_ice: 0.046,
    train_regional: 0.058,
    bus: 0.080,
    flight_economy: 0.230,
    flight_base: 0.115,
    walking: 0,
    cycling: 0
  };

  var FACTOR_CANDIDATES = {
    car: ['car', 'car_petrol', 'car_diesel'],
    train_ice: ['train_ice', 'train_regional'],
    train_regional: ['train_regional', 'train_ice'],
    bus: ['bus', 'bus_local', 'bus_coach'],
    flight_economy: ['flight_economy', 'flight_base']
  };

  var MODE_LABELS = {
    car: 'PKW',
    train: 'Bahn / ÖPNV',
    bus: 'Bus',
    flight: 'Flug',
    zero: 'Zu Fuß / Rad'
  };

  function r2(n) {
    return Math.round(Number(n || 0) * 100) / 100;
  }

  function r4(n) {
    return Math.round(Number(n || 0) * 10000) / 10000;
  }

  /**
   * Deterministischer 64-Bit-FNV-1a-Hash als kompakter Deduplizierungs-Schlüssel.
   */
  function fnv1aHex(str, seed) {
    var h = (seed >>> 0) || 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ('00000000' + h.toString(16)).slice(-8);
  }

  function buildTimelineDedupeKey(seg) {
    var startTime = String(seg && seg.startTime || '').trim();
    var endTime = String(seg && seg.endTime || '').trim();
    var rawType = String(seg && seg.rawType || '').trim().toUpperCase();
    var dist = Math.round(Number(seg && seg.distanceMeters || 0));
    var payload = startTime + '|' + endTime + '|' + rawType + '|' + dist;
    return 'gtl:' + fnv1aHex(payload, 0x811c9dc5) + fnv1aHex(payload, 0x9e3779b9);
  }

  function mapTimelineActivityType(rawType, distanceKmExact) {
    var t = String(rawType || '').trim().toUpperCase();
    if (t === 'IN_PASSENGER_VEHICLE') {
      return { mode: 'car', modeLabel: 'PKW', activityType: 'car_petrol', occupantsActive: true, isZeroEmission: false };
    }
    if (t === 'IN_TRAIN') {
      var act = distanceKmExact >= 100 ? 'train_ice' : 'train_regional';
      return { mode: 'train', modeLabel: 'Bahn', activityType: act, occupantsActive: false, isZeroEmission: false };
    }
    if (t === 'IN_SUBWAY' || t === 'TRAM' || t === 'IN_TRAM') {
      return { mode: 'train', modeLabel: 'Bahn / ÖPNV', activityType: 'train_regional', occupantsActive: false, isZeroEmission: false };
    }
    if (t === 'IN_BUS') {
      return { mode: 'bus', modeLabel: 'Bus', activityType: 'bus', occupantsActive: false, isZeroEmission: false };
    }
    if (t === 'FLYING') {
      return { mode: 'flight', modeLabel: 'Flug', activityType: 'flight_economy', occupantsActive: false, isZeroEmission: false };
    }
    if (t === 'WALKING') {
      return { mode: 'zero', modeLabel: 'Zu Fuß', activityType: 'walking', occupantsActive: false, isZeroEmission: true };
    }
    if (t === 'CYCLING' || t === 'ON_BICYCLE') {
      return { mode: 'zero', modeLabel: 'Fahrrad', activityType: 'cycling', occupantsActive: false, isZeroEmission: true };
    }
    return null;
  }

  function extractBookingDate(isoStr) {
    var s = String(isoStr || '').trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    var d = new Date(s);
    if (!Number.isFinite(d.getTime())) return '';
    return d.toISOString().slice(0, 10);
  }

  function extractTimeHm(isoStr) {
    var s = String(isoStr || '').trim();
    var m = s.match(/T(\d{2}:\d{2})/);
    if (m) return m[1];
    var d = new Date(s);
    if (!Number.isFinite(d.getTime())) return '';
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function parseLatLng(val) {
    if (!val) return null;
    if (typeof val === 'string') {
      var m = val.match(/(-?\d+(?:\.\d+)?)\s*°?\s*,\s*(-?\d+(?:\.\d+)?)\s*°?/);
      if (m) {
        var lat = Number(m[1]);
        var lng = Number(m[2]);
        if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
          return { lat: lat, lng: lng };
        }
      }
      return null;
    }
    if (typeof val === 'object') {
      if (val.latLng) return parseLatLng(val.latLng);
      if (val.point) return parseLatLng(val.point);
      if (Number.isFinite(Number(val.latitudeE7)) && Number.isFinite(Number(val.longitudeE7))) {
        return { lat: Number(val.latitudeE7) / 1e7, lng: Number(val.longitudeE7) / 1e7 };
      }
      if (Number.isFinite(Number(val.lat)) && Number.isFinite(Number(val.lng))) {
        return { lat: Number(val.lat), lng: Number(val.lng) };
      }
      if (Number.isFinite(Number(val.latitude)) && Number.isFinite(Number(val.longitude))) {
        return { lat: Number(val.latitude), lng: Number(val.longitude) };
      }
    }
    return null;
  }

  function semanticVisitHint(seg) {
    if (!seg || typeof seg !== 'object' || !seg.visit || typeof seg.visit !== 'object') return '';
    var tc = seg.visit.topCandidate || {};
    var st = String(tc.semanticType || '').toUpperCase();
    if (st === 'HOME' || st === 'INFERRED_HOME') return 'Zuhause';
    if (st === 'WORK' || st === 'INFERRED_WORK') return 'Arbeit';
    return '';
  }

  function visitCoord(seg) {
    if (!seg || typeof seg !== 'object' || !seg.visit || typeof seg.visit !== 'object') return null;
    var tc = seg.visit.topCandidate || {};
    return parseLatLng(tc.placeLocation) || parseLatLng(seg.visit.placeLocation) || null;
  }

  /**
   * Parst eine Google-Timeline-JSON-Datei (File/Blob, JSON-String oder bereits geparstes Objekt).
   */
  async function parseGoogleTimelineJson(fileOrJson) {
    var data = fileOrJson;
    if (fileOrJson && typeof fileOrJson.text === 'function') {
      var text = await fileOrJson.text();
      try {
        data = JSON.parse(text);
      } catch (e) {
        throw new Error('Ungültige JSON-Datei: ' + (e && e.message ? e.message : 'Syntaxfehler'));
      }
    } else if (typeof fileOrJson === 'string') {
      try {
        data = JSON.parse(fileOrJson);
      } catch (e) {
        throw new Error('Ungültiges JSON-Format: ' + (e && e.message ? e.message : 'Syntaxfehler'));
      }
    }

    if (!data || typeof data !== 'object' || !Array.isArray(data.semanticSegments)) {
      throw new Error('Ungültiges Google-Timeline-Format: „semanticSegments“ fehlt oder ist kein Array.');
    }

    var segments = data.semanticSegments;
    var trips = [];
    var stats = {
      totalSegments: segments.length,
      parsedCount: 0,
      skippedNoActivity: 0,
      skippedNoDistance: 0,
      skippedOther: 0
    };

    for (var i = 0; i < segments.length; i++) {
      var seg = segments[i];
      if (!seg || typeof seg !== 'object' || !seg.activity || typeof seg.activity !== 'object') {
        stats.skippedNoActivity++;
        continue;
      }

      var distMeters = Number(seg.activity.distanceMeters);
      if (!Number.isFinite(distMeters) || distMeters <= 0) {
        stats.skippedNoDistance++;
        continue;
      }

      var startTime = String(seg.startTime || '').trim();
      var endTime = String(seg.endTime || '').trim();
      var bookingDate = extractBookingDate(startTime);
      if (!startTime || !endTime || !bookingDate) {
        stats.skippedNoActivity++;
        continue;
      }

      var rawType = String(
        (seg.activity.topCandidate && seg.activity.topCandidate.type) || ''
      ).trim().toUpperCase();

      var distKmExact = distMeters / 1000;
      var mapped = mapTimelineActivityType(rawType, distKmExact);
      if (!mapped) {
        stats.skippedOther++;
        continue;
      }

      var distKm = r2(distKmExact);
      var dedupeKey = buildTimelineDedupeKey({
        startTime: startTime,
        endTime: endTime,
        rawType: rawType,
        distanceMeters: distMeters
      });

      var prevSeg = i > 0 ? segments[i - 1] : null;
      var nextSeg = i + 1 < segments.length ? segments[i + 1] : null;
      var startCoord = parseLatLng(seg.activity.start) || visitCoord(prevSeg);
      var endCoord = parseLatLng(seg.activity.end) || visitCoord(nextSeg);
      var startHint = semanticVisitHint(prevSeg);
      var endHint = semanticVisitHint(nextSeg);

      trips.push({
        id: dedupeKey + '_' + i,
        dedupeKey: dedupeKey,
        startTime: startTime,
        endTime: endTime,
        bookingDate: bookingDate,
        timeRange: extractTimeHm(startTime) + '–' + extractTimeHm(endTime),
        rawType: rawType,
        mode: mapped.mode,
        modeLabel: mapped.modeLabel,
        activityType: mapped.activityType,
        occupantsActive: mapped.occupantsActive,
        isZeroEmission: mapped.isZeroEmission,
        occupants: 1,
        distanceMeters: distMeters,
        distanceKmExact: distKmExact,
        distanceKm: distKm,
        startCoord: startCoord,
        endCoord: endCoord,
        startHint: startHint,
        endHint: endHint
      });
      stats.parsedCount++;
    }

    return { trips: trips, stats: stats };
  }

  /**
   * Löst den Emissionsfaktor (kg CO2e / km bzw. pkm) aus emission_factors auf, mit Fallback.
   */
  function resolveMobilityFactor(mode, activityType, dateStr, factors) {
    if (mode === 'zero' || activityType === 'walking' || activityType === 'cycling') return 0;

    var candidates = FACTOR_CANDIDATES[activityType] || FACTOR_CANDIDATES[mode] || [activityType];
    var d = dateStr || '9999-12-31';

    if (Array.isArray(factors) && factors.length) {
      for (var c = 0; c < candidates.length; c++) {
        var cat = candidates[c];
        var matches = [];
        for (var i = 0; i < factors.length; i++) {
          var f = factors[i];
          if (!f || f.category !== cat || f.unit !== 'km') continue;
          if (f.valid_from && String(f.valid_from) > d) continue;
          if (f.valid_to && String(f.valid_to) < d) continue;
          matches.push(f);
        }
        if (matches.length) {
          matches.sort(function (a, b) {
            return String(b.valid_from || '').localeCompare(String(a.valid_from || ''));
          });
          var val = Number(matches[0].factor_kg_co2e);
          if (Number.isFinite(val) && val >= 0) {
            return { factor: val, sourceCategory: cat, isFallback: false };
          }
        }
      }
    }

    for (var j = 0; j < candidates.length; j++) {
      var fbCat = candidates[j];
      if (Object.prototype.hasOwnProperty.call(FALLBACK_FACTORS, fbCat)) {
        return { factor: FALLBACK_FACTORS[fbCat], sourceCategory: fbCat, isFallback: true };
      }
    }
    return { factor: FALLBACK_FACTORS[mode] || 0, sourceCategory: activityType, isFallback: true };
  }

  /**
   * Berechnet den persönlichen CO2e-Ausstoß einer Fahrt inkl. Personen-Teiler bei PKW.
   */
  function calcTimelineTripCo2e(trip, opts) {
    var options = opts || {};
    var factors = options.factors || [];
    var occ = 1;
    if (trip && trip.occupantsActive) {
      var rawOcc = options.occupants != null ? options.occupants : trip.occupants;
      occ = Math.max(1, Math.floor(Number(rawOcc) || 1));
    }

    if (!trip || trip.isZeroEmission) {
      return { factor: 0, sourceCategory: trip ? trip.activityType : 'walking', isFallback: false, occupants: 1, co2eKg: 0 };
    }

    var resolved = resolveMobilityFactor(trip.mode, trip.activityType, trip.bookingDate, factors);
    var distKmExact = Number(trip.distanceKmExact != null ? trip.distanceKmExact : (Number(trip.distanceMeters || 0) / 1000));
    if (!Number.isFinite(distKmExact) || distKmExact <= 0) distKmExact = 0;

    var rawCo2 = trip.occupantsActive
      ? (distKmExact * resolved.factor) / occ
      : (distKmExact * resolved.factor);

    return {
      factor: resolved.factor,
      sourceCategory: resolved.sourceCategory,
      isFallback: resolved.isFallback,
      occupants: occ,
      co2eKg: r4(rawCo2)
    };
  }

  /**
   * Wählt Standard-Kostenstelle (1200 Mobilität) und aktive Kostenstellen / Innenaufträge aus fin_cost_objects.
   */
  function pickMobilityCostObjects(costObjects) {
    var active = (costObjects || []).filter(function (o) {
      return o && o.status !== 'CLOSED' && o.type !== 'PROFIT_CENTER';
    });
    var costCenters = active.filter(function (o) { return o.type === 'COST_CENTER'; });
    var internalOrders = active.filter(function (o) { return o.type === 'INTERNAL_ORDER'; });

    var defaultCc = costCenters.find(function (o) { return /^1200\b/i.test(String(o.code || '')); })
      || costCenters.find(function (o) { return o.default_sector === 'mobility'; })
      || costCenters[0]
      || active[0]
      || null;

    return {
      defaultCostCenterId: defaultCc ? defaultCc.id : null,
      costCenters: costCenters,
      internalOrders: internalOrders
    };
  }

  function filterTrips(trips, opts) {
    var options = opts || {};
    var from = String(options.dateFrom || '').trim();
    var to = String(options.dateTo || '').trim();
    var includeZero = Boolean(options.includeZeroEmission);
    return (trips || []).filter(function (t) {
      if (!t) return false;
      if (!includeZero && t.isZeroEmission) return false;
      if (from && String(t.bookingDate || '') < from) return false;
      if (to && String(t.bookingDate || '') > to) return false;
      return true;
    });
  }

  /**
   * Erstellt einen einfügefertigen Datensatz für public.carbon_ledger.
   */
  function buildCarbonLedgerRow(trip, opts) {
    var options = opts || {};
    if (!options.costObjectId) {
      throw new Error('Kein Kontierungsobjekt (Kostenstelle / Innenauftrag) angegeben.');
    }
    var calc = calcTimelineTripCo2e(trip, { factors: options.factors || [], occupants: options.occupants });
    var distLabel = trip.distanceKm.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' km';
    var parts = ['Google Timeline: ' + trip.modeLabel, distLabel];
    if (trip.occupantsActive) {
      parts.push(calc.occupants + ' Pers.');
    }
    if (trip.timeRange) {
      parts.push(trip.timeRange);
    }

    return {
      booking_date: trip.bookingDate,
      sector: 'mobility',
      cost_object_id: options.costObjectId,
      activity_type: trip.activityType,
      quantity: r4(trip.distanceKmExact),
      unit: 'km',
      co2e_kg: calc.co2eKg,
      is_offset_or_feedin: false,
      status: 'verified',
      source_system: options.sourceSystem || 'google_timeline',
      source_ref_id: trip.dedupeKey,
      notes: parts.join(' · ')
    };
  }

  function parseOccupantsFromNotes(notes) {
    var m = String(notes || '').match(/(?:^|\b)(\d+)\s*Pers\./i);
    if (!m) return 1;
    var n = Math.floor(Number(m[1]) || 1);
    return n >= 1 ? n : 1;
  }

  function updateNotesOccupants(notes, occupants) {
    var occ = Math.max(1, Math.floor(Number(occupants) || 1));
    var s = String(notes || '').trim();
    if (!s) return occ > 1 ? occ + ' Pers.' : '';
    if (/(?:^|\b)\d+\s*Pers\./i.test(s)) {
      return s.replace(/(?:^|\b)\d+\s*Pers\./i, function (match) {
        var prefix = /^\s/.test(match) ? match.charAt(0) : '';
        return prefix + occ + ' Pers.';
      });
    }
    return occ > 1 ? s + ' · ' + occ + ' Pers.' : s;
  }

  return {
    FALLBACK_FACTORS: FALLBACK_FACTORS,
    MODE_LABELS: MODE_LABELS,
    parseLatLng: parseLatLng,
    parseOccupantsFromNotes: parseOccupantsFromNotes,
    updateNotesOccupants: updateNotesOccupants,
    buildTimelineDedupeKey: buildTimelineDedupeKey,
    mapTimelineActivityType: mapTimelineActivityType,
    parseGoogleTimelineJson: parseGoogleTimelineJson,
    filterTrips: filterTrips,
    resolveMobilityFactor: resolveMobilityFactor,
    calcTimelineTripCo2e: calcTimelineTripCo2e,
    pickMobilityCostObjects: pickMobilityCostObjects,
    buildCarbonLedgerRow: buildCarbonLedgerRow
  };
});
