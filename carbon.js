// Stash: reine CO2e-Berechnungs- und CO-PA-Auswertungslogik (ohne DOM, ohne Netzwerk)
// Im Browser global `FinCarbon`, in Node per require('./carbon.js').
(function (root) {
  'use strict';

  const DE_AVG_TONS = 10.3;
  const TARGET_15C_TONS = 2.0;
  const ICAO_DETOUR_KM = 95;
  const FLIGHT_RFI = 2.0;
  const FLIGHT_BASE_KG_PER_KM = 0.115;

  const CABIN_MULTIPLIERS = {
    economy: 1.0,
    premium_economy: 1.3,
    business: 2.0,
    first: 3.0
  };

  const CABIN_LABELS = {
    economy: 'Economy (1,0×)',
    premium_economy: 'Premium Economy (1,3×)',
    business: 'Business (2,0×)',
    first: 'First (3,0×)'
  };

  const SECTORS = {
    mobility: 'Mobilität',
    housing: 'Wohnen & Energie',
    nutrition: 'Ernährung',
    consumption: 'Konsum'
  };

  const WASTE_CATEGORY = 'waste_scope_3_5';
  const WASTE_FRACTIONS = {
    residual: 'Restmüll',
    organic: 'Biomüll / Verderb',
    recycling: 'Wertstoff / Recycling',
    bulky: 'Sperrmüll'
  };

  const SOURCE_LABELS = {
    amber_inventory: 'Amber (Belege/Tank)',
    finance_import: 'Bank-Import',
    manual_travel: 'Manuell / Reise',
    google_timeline: 'Google Timeline',
    reconciliation: 'Abgleich'
  };

  const ACTIVITY_LABELS = {
    food_beef: 'Rindfleisch',
    food_dairy: 'Milchprodukte',
    food_veg: 'Gemüse & Obst',
    food_drinks: 'Getränke',
    car_petrol: 'Benzin / Pkw',
    car_diesel: 'Diesel / Pkw',
    train_ice: 'Bahn Fernverkehr (ICE)',
    train_regional: 'Bahn Nahverkehr',
    train_ticket: 'Bahn / ÖPNV (Ticket)',
    bus: 'Bus / ÖPNV',
    walking: 'Zu Fuß',
    cycling: 'Fahrrad',
    heating_gas: 'Erdgas (Heizung)',
    electricity_mix: 'Strommix',
    flight_economy: 'Flug (Economy)',
    flight_premium_economy: 'Flug (Premium Eco)',
    flight_business: 'Flug (Business)',
    flight_first: 'Flug (First)',
    waste_residual: 'Restmüll',
    waste_organic: 'Biomüll / Verderb',
    waste_recycling: 'Wertstoff / Recycling',
    waste_bulky: 'Sperrmüll',
    manual_entry: 'Manuelle Buchung'
  };

  const activityLabel = t => ACTIVITY_LABELS[t] || String(t || '–');
  const sourceLabel = s => SOURCE_LABELS[s] || String(s || '–');

  // Fallback-Faktoren, falls emission_factors noch nicht geladen oder ein Eintrag fehlt
  const DEFAULT_FACTORS = {
    'flight_base|km': 0.115,
    'flight_economy|km': 0.23,
    'flight_premium_economy|km': 0.299,
    'flight_business|km': 0.46,
    'flight_first|km': 0.69,
    'car_petrol|liter': 2.37,
    'car_petrol|km': 0.166,
    'car_diesel|liter': 2.65,
    'car_diesel|km': 0.16,
    'train_ice|km': 0.046,
    'train_regional|km': 0.058,
    'train_ticket|eur': 0.18,
    'bus|km': 0.08,
    'walking|km': 0,
    'cycling|km': 0,
    'heating_gas|kwh': 0.201,
    'electricity_mix|kwh': 0.38,
    'food_beef|kg': 13.6,
    'food_dairy|kg': 3.5,
    'food_veg|kg': 0.6,
    'food_drinks|kg': 0.4,
    'waste_residual|kg': 0.35,
    'waste_organic|kg': 0.15,
    'waste_recycling|kg': 0.03,
    'waste_bulky|kg': 0.5
  };

  // Häufige IATA-Flughäfen: [Breitengrad, Längengrad, Stadt]
  const AIRPORTS = {
    HAJ: [52.4611, 9.6850, 'Hannover'],
    FRA: [50.0379, 8.5622, 'Frankfurt'],
    MUC: [48.3537, 11.7750, 'München'],
    BER: [52.3667, 13.5033, 'Berlin'],
    HAM: [53.6304, 9.9882, 'Hamburg'],
    DUS: [51.2895, 6.7668, 'Düsseldorf'],
    CGN: [50.8659, 7.1427, 'Köln/Bonn'],
    STR: [48.6899, 9.2220, 'Stuttgart'],
    NUE: [49.4987, 11.0669, 'Nürnberg'],
    LEJ: [51.4239, 12.2364, 'Leipzig'],
    BRE: [53.0475, 8.7867, 'Bremen'],
    DRS: [51.1328, 13.7672, 'Dresden'],
    FMM: [47.9888, 10.2395, 'Memmingen'],
    ZRH: [47.4647, 8.5492, 'Zürich'],
    GVA: [46.2381, 6.1089, 'Genf'],
    BSL: [47.5900, 7.5292, 'Basel'],
    VIE: [48.1103, 16.5697, 'Wien'],
    LHR: [51.4700, -0.4543, 'London Heathrow'],
    LGW: [51.1537, -0.1821, 'London Gatwick'],
    CDG: [49.0097, 2.5479, 'Paris CDG'],
    ORY: [48.7262, 2.3652, 'Paris Orly'],
    AMS: [52.3105, 4.7683, 'Amsterdam'],
    BRU: [50.9014, 4.4844, 'Brüssel'],
    MAD: [40.4983, -3.5676, 'Madrid'],
    BCN: [41.2974, 2.0833, 'Barcelona'],
    PMI: [39.5517, 2.7388, 'Palma de Mallorca'],
    FUE: [28.4527, -13.8638, 'Fuerteventura'],
    LPA: [27.9319, -15.3866, 'Gran Canaria'],
    TFS: [28.0445, -16.5725, 'Teneriffa Süd'],
    ACE: [28.9455, -13.6052, 'Lanzarote'],
    AGP: [36.6749, -4.4991, 'Málaga'],
    ALC: [38.2822, -0.5582, 'Alicante'],
    LIS: [38.7742, -9.1342, 'Lissabon'],
    OPO: [41.2481, -8.6814, 'Porto'],
    FCO: [41.8003, 12.2389, 'Rom Fiumicino'],
    MXP: [45.6301, 8.7255, 'Mailand Malpensa'],
    ATH: [37.9364, 23.9445, 'Athen'],
    IST: [41.2753, 28.7519, 'Istanbul'],
    DXB: [25.2532, 55.3657, 'Dubai'],
    DOH: [25.2731, 51.6081, 'Doha'],
    JFK: [40.6413, -73.7781, 'New York JFK'],
    EWR: [40.6895, -74.1745, 'Newark'],
    LAX: [33.9416, -118.4085, 'Los Angeles'],
    SFO: [37.6213, -122.3790, 'San Francisco'],
    ORD: [41.9742, -87.9073, 'Chicago'],
    MIA: [25.7959, -80.2870, 'Miami'],
    YYZ: [43.6777, -79.6248, 'Toronto'],
    EZE: [-34.8222, -58.5358, 'Buenos Aires Ezeiza'],
    GRU: [-23.4356, -46.4731, 'São Paulo'],
    SCL: [-33.3930, -70.7858, 'Santiago de Chile'],
    BOG: [4.7016, -74.1469, 'Bogotá'],
    MEX: [19.4363, -99.0721, 'Mexiko-Stadt'],
    BKK: [13.6900, 100.7501, 'Bangkok'],
    SIN: [1.3644, 103.9915, 'Singapur'],
    HND: [35.5494, 139.7798, 'Tokio Haneda'],
    NRT: [35.7720, 140.3929, 'Tokio Narita'],
    ICN: [37.4602, 126.4407, 'Seoul Incheon'],
    SYD: [-33.9399, 151.1753, 'Sydney'],
    CPT: [-33.9715, 18.6021, 'Kapstadt'],
    JNB: [-26.1367, 28.2411, 'Johannesburg'],
    CAI: [30.1219, 31.4056, 'Kairo'],
    RAK: [31.6069, -8.0363, 'Marrakesch'],
    KEF: [63.9850, -22.6056, 'Reykjavík'],
    OSL: [60.1976, 11.1004, 'Oslo'],
    ARN: [59.6498, 17.9238, 'Stockholm'],
    CPH: [55.6180, 12.6508, 'Kopenhagen'],
    HEL: [60.3172, 24.9633, 'Helsinki'],
    WAW: [52.1672, 20.9679, 'Warschau'],
    PRG: [50.1008, 14.2600, 'Prag']
  };

  const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const r4 = n => Math.round((Number(n) + Number.EPSILON) * 10000) / 10000;
  const toRad = deg => (deg * Math.PI) / 180;

  function haversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function findAirport(code) {
    const c = String(code || '').trim().toUpperCase();
    const row = AIRPORTS[c];
    return row ? { code: c, lat: row[0], lon: row[1], city: row[2] } : null;
  }

  /**
   * Historisierten Emissionsfaktor aus emission_factors auflösen (fallback auf DEFAULT_FACTORS).
   */
  function resolveFactor(factors, category, unit, dateStr) {
    const d = dateStr || '9999-12-31';
    if (Array.isArray(factors) && factors.length) {
      const matches = factors
        .filter(f => f.category === category && f.unit === unit && (!f.valid_from || f.valid_from <= d) && (!f.valid_to || f.valid_to >= d))
        .sort((a, b) => String(b.valid_from || '').localeCompare(String(a.valid_from || '')));
      if (matches.length) return Number(matches[0].factor_kg_co2e);
    }
    const key = `${category}|${unit}`;
    return key in DEFAULT_FACTORS ? DEFAULT_FACTORS[key] : null;
  }

  /**
   * Flugberechnung: Haversine + 95 km ICAO-Umweg + RFI (2.0) + Kabinenklasse.
   */
  function calcFlight({
    fromCode = '',
    toCode = '',
    distanceKm = null,
    cabinClass = 'economy',
    roundTrip = false,
    baseFactor = FLIGHT_BASE_KG_PER_KM,
    rfi = FLIGHT_RFI
  }) {
    const from = fromCode ? findAirport(fromCode) : null;
    const to = toCode ? findAirport(toCode) : null;
    let greatCircleKm = Number(distanceKm);
    if (!Number.isFinite(greatCircleKm) || greatCircleKm <= 0) {
      if (!from || !to) {
        const missing = [!from ? fromCode : null, !to ? toCode : null].filter(Boolean).join(', ');
        throw new Error(`Unbekannter IATA-Code (${missing || 'leer'}). Bitte bekannten Code wählen oder Distanz in km angeben.`);
      }
      if (from.code === to.code) throw new Error('Start- und Zielflughafen dürfen nicht identisch sein.');
      greatCircleKm = haversineKm(from.lat, from.lon, to.lat, to.lon);
    }
    const oneWayTotalKm = greatCircleKm + ICAO_DETOUR_KM;
    const legs = roundTrip ? 2 : 1;
    const totalKm = r2(oneWayTotalKm * legs);
    const cabinFactor = CABIN_MULTIPLIERS[cabinClass] ?? 1.0;
    const co2eKg = r2(totalKm * Number(baseFactor) * Number(rfi) * cabinFactor);
    return {
      from,
      to,
      greatCircleKm: r2(greatCircleKm * legs),
      detourKm: ICAO_DETOUR_KM * legs,
      totalKm,
      cabinClass,
      cabinFactor,
      rfi: Number(rfi),
      baseFactor: Number(baseFactor),
      roundTrip: Boolean(roundTrip),
      co2eKg
    };
  }

  function calcActivity({ category, unit, quantity, date, factors = [], isOffset = false }) {
    const q = Number(quantity);
    if (!Number.isFinite(q) || q <= 0) throw new Error('Menge muss größer als 0 sein.');
    const factor = resolveFactor(factors, category, unit, date);
    if (factor == null) throw new Error(`Kein Emissionsfaktor für ${category} (${unit}) gefunden.`);
    const sign = isOffset ? -1 : 1;
    return { factor, co2eKg: r4(q * factor * sign) };
  }

  /**
   * CO-PA-, Sektor-, Status-, Quellen- & Aktivitäts-Aggregation über carbon_ledger-Einträge.
   * Optional mit financeDocs (fin_documents + fin_document_items) für Intensitätskennzahlen.
   */
  function summarizeCarbon(entries, { costObjects = [], financeDocs = [], periodStart = null, periodEnd = null } = {}) {
    const inPeriod = d => (!periodStart || d >= periodStart) && (!periodEnd || d <= periodEnd);
    const coById = new Map((costObjects || []).map(c => [c.id, c]));

    let grossKg = 0;
    let offsetKg = 0;
    let netKg = 0;
    let estimatedCount = 0;
    let entryCount = 0;

    const bySector = {
      mobility: { grossKg: 0, netKg: 0, count: 0, verifiedCount: 0, estimatedCount: 0 },
      housing: { grossKg: 0, netKg: 0, count: 0, verifiedCount: 0, estimatedCount: 0 },
      nutrition: { grossKg: 0, netKg: 0, count: 0, verifiedCount: 0, estimatedCount: 0 },
      consumption: { grossKg: 0, netKg: 0, count: 0, verifiedCount: 0, estimatedCount: 0 }
    };
    const byStatus = {
      verified: { grossKg: 0, offsetKg: 0, netKg: 0, count: 0 },
      estimated: { grossKg: 0, offsetKg: 0, netKg: 0, count: 0 }
    };
    const bySource = {};
    const byActMap = new Map();
    const byObjMap = new Map();

    for (const e of entries || []) {
      if (!inPeriod(e.booking_date)) continue;
      entryCount++;
      const kg = Number(e.co2e_kg || 0);
      const isOffset = Boolean(e.is_offset_or_feedin) || kg < 0;
      const signedKg = isOffset ? -Math.abs(kg) : kg;
      const statusKey = e.status === 'estimated' ? 'estimated' : 'verified';
      const isEst = statusKey === 'estimated';

      netKg += signedKg;
      if (isOffset) offsetKg += Math.abs(kg);
      else grossKg += kg;
      if (isEst) estimatedCount++;

      const st = byStatus[statusKey];
      st.netKg += signedKg;
      if (isOffset) st.offsetKg += Math.abs(kg);
      else st.grossKg += kg;
      st.count++;

      const srcKey = e.source_system || 'manual_travel';
      if (!bySource[srcKey]) {
        bySource[srcKey] = { source: srcKey, label: sourceLabel(srcKey), grossKg: 0, offsetKg: 0, netKg: 0, count: 0, verifiedCount: 0, estimatedCount: 0 };
      }
      const src = bySource[srcKey];
      src.netKg += signedKg;
      if (isOffset) src.offsetKg += Math.abs(kg);
      else src.grossKg += kg;
      src.count++;
      if (isEst) src.estimatedCount++;
      else src.verifiedCount++;

      const sec = bySector[e.sector];
      if (sec) {
        sec.netKg += signedKg;
        if (!isOffset) sec.grossKg += kg;
        sec.count++;
        if (isEst) sec.estimatedCount++;
        else sec.verifiedCount++;
      }

      const actKey = `${e.activity_type || 'unknown'}|${e.unit || 'kg'}`;
      if (!byActMap.has(actKey)) {
        byActMap.set(actKey, {
          activityType: e.activity_type || 'unknown',
          label: activityLabel(e.activity_type),
          sector: e.sector || 'consumption',
          unit: e.unit || 'kg',
          quantity: 0,
          grossKg: 0,
          netKg: 0,
          count: 0,
          verifiedCount: 0,
          estimatedCount: 0
        });
      }
      const act = byActMap.get(actKey);
      act.quantity += Number(e.quantity || 0);
      act.netKg += signedKg;
      if (!isOffset) act.grossKg += kg;
      act.count++;
      if (isEst) act.estimatedCount++;
      else act.verifiedCount++;

      const co = coById.get(e.cost_object_id);
      const key = e.cost_object_id || 'UNASSIGNED';
      if (!byObjMap.has(key)) {
        byObjMap.set(key, {
          costObjectId: e.cost_object_id,
          code: co?.code || 'Ohne Objekt',
          name: co?.name || '',
          type: co?.type || 'COST_CENTER',
          grossKg: 0,
          netKg: 0,
          verifiedKg: 0,
          estimatedKg: 0,
          count: 0,
          verifiedCount: 0,
          estimatedCount: 0,
          spendEur: 0
        });
      }
      const row = byObjMap.get(key);
      row.netKg += signedKg;
      if (!isOffset) row.grossKg += kg;
      if (isEst) {
        row.estimatedKg += signedKg;
        row.estimatedCount++;
      } else {
        row.verifiedKg += signedKg;
        row.verifiedCount++;
      }
      row.count++;
    }

    // Finanz-Ausgaben & Einkommen (PC_*) im selben Zeitraum für Intensitätskennzahlen
    let totalSpendEur = 0;
    let totalIncomeEur = 0;
    for (const doc of financeDocs || []) {
      if (doc.status === 'reversed' || !inPeriod(doc.posting_date)) continue;
      for (const it of doc.fin_document_items || []) {
        const amt = Number(it.amount || 0);
        const acc = String(it.account_id || '');
        if (/^3/.test(acc) && amt < 0) {
          totalIncomeEur += Math.abs(amt);
        } else if (/^[4-9]/.test(acc) && amt > 0) {
          totalSpendEur += amt;
          if (it.cost_object_id && byObjMap.has(it.cost_object_id)) {
            byObjMap.get(it.cost_object_id).spendEur += amt;
          }
        }
      }
    }

    const byCostObject = [...byObjMap.values()]
      .map(r => ({
        ...r,
        grossKg: r2(r.grossKg),
        netKg: r2(r.netKg),
        verifiedKg: r2(r.verifiedKg),
        estimatedKg: r2(r.estimatedKg),
        spendEur: r2(r.spendEur),
        kgPerEur: r.spendEur > 0 ? r2(r.grossKg / r.spendEur) : null
      }))
      .sort((a, b) => b.grossKg - a.grossKg);

    const byActivity = [...byActMap.values()]
      .map(a => ({
        ...a,
        quantity: r2(a.quantity),
        grossKg: r2(a.grossKg),
        netKg: r2(a.netKg)
      }))
      .sort((a, b) => b.grossKg - a.grossKg);

    for (const s of Object.values(bySector)) {
      s.grossKg = r2(s.grossKg);
      s.netKg = r2(s.netKg);
    }
    for (const s of Object.values(byStatus)) {
      s.grossKg = r2(s.grossKg);
      s.offsetKg = r2(s.offsetKg);
      s.netKg = r2(s.netKg);
    }
    for (const s of Object.values(bySource)) {
      s.grossKg = r2(s.grossKg);
      s.offsetKg = r2(s.offsetKg);
      s.netKg = r2(s.netKg);
    }

    const waste = summarizeWaste(entries, { financeDocs, periodStart, periodEnd });

    return {
      entryCount,
      grossKg: r2(grossKg),
      offsetKg: r2(offsetKg),
      netKg: r2(netKg),
      grossTons: r2(grossKg / 1000),
      netTons: r2(netKg / 1000),
      estimatedCount,
      bySector,
      byStatus,
      bySource,
      byActivity,
      byCostObject,
      waste,
      totalSpendEur: r2(totalSpendEur),
      totalIncomeEur: r2(totalIncomeEur),
      kgPerEur: totalSpendEur > 0 ? r2(grossKg / totalSpendEur) : null,
      kgPer1000Income: totalIncomeEur > 0 ? r2((grossKg / totalIncomeEur) * 1000) : null
    };
  }

  function isWasteEntry(e) {
    return Boolean(e && (e.category === WASTE_CATEGORY || String(e.activity_type || '').startsWith('waste_')));
  }

  function getWasteFraction(e) {
    if (!e) return null;
    if (e.fraction) return String(e.fraction);
    const act = String(e.activity_type || '');
    return act.startsWith('waste_') ? act.slice('waste_'.length) : null;
  }

  function isAvoidableLossEntry(e) {
    if (!isWasteEntry(e)) return false;
    if (getWasteFraction(e) === 'organic') return true;
    return /(?:4900|verderb|\b551\b)/i.test(String(e.notes || ''));
  }

  function parsePurchaseCo2eFromNotes(notes) {
    const m = String(notes || '').match(/einkauf\s*:?\s*(\d+(?:[.,]\d+)?)\s*kg/i);
    if (!m) return 0;
    const v = parseFloat(m[1].replace(',', '.'));
    return Number.isFinite(v) && v > 0 ? r4(v) : 0;
  }

  function extractWasteLogId(e) {
    const ref = String(e?.source_ref_id || '');
    return ref.startsWith('amber_waste:') ? ref.slice('amber_waste:'.length) : null;
  }

  function buildWasteFinanceMap(financeDocs) {
    const map = new Map();
    for (const doc of financeDocs || []) {
      if (doc.status === 'reversed') continue;
      const hash = String(doc.raw_hash || '');
      if (!hash.startsWith('ember_w551:')) continue;
      const logId = hash.slice('ember_w551:'.length);
      let eur4900 = 0;
      for (const it of doc.fin_document_items || []) {
        if (String(it.account_id || '') === '4900' && Number(it.amount || 0) > 0) {
          eur4900 += Number(it.amount || 0);
        }
      }
      map.set(logId, { doc, eur4900: r2(eur4900) });
    }
    return map;
  }

  function summarizeWaste(entries, { financeDocs = [], periodStart = null, periodEnd = null } = {}) {
    const inPeriod = d => (!periodStart || (d && d >= periodStart)) && (!periodEnd || (d && d <= periodEnd));
    let wasteCount = 0;
    let wasteMassKg = 0;
    let wasteCo2eKg = 0;
    const byFraction = {
      residual: { fraction: 'residual', label: WASTE_FRACTIONS.residual, count: 0, massKg: 0, co2eKg: 0 },
      organic: { fraction: 'organic', label: WASTE_FRACTIONS.organic, count: 0, massKg: 0, co2eKg: 0 },
      recycling: { fraction: 'recycling', label: WASTE_FRACTIONS.recycling, count: 0, massKg: 0, co2eKg: 0 },
      bulky: { fraction: 'bulky', label: WASTE_FRACTIONS.bulky, count: 0, massKg: 0, co2eKg: 0 }
    };
    let lossCount = 0;
    let lossMassKg = 0;
    let lossDisposalCo2eKg = 0;
    let lossPurchaseCo2eKg = 0;

    for (const e of entries || []) {
      if ((periodStart || periodEnd) && !inPeriod(e.booking_date)) continue;
      if (!isWasteEntry(e)) continue;
      const mass = Number(e.quantity || 0);
      const co2 = Number(e.co2e_kg || 0);
      wasteCount++;
      wasteMassKg += mass;
      wasteCo2eKg += co2;
      const frac = getWasteFraction(e);
      if (frac) {
        if (!byFraction[frac]) {
          byFraction[frac] = { fraction: frac, label: WASTE_FRACTIONS[frac] || frac, count: 0, massKg: 0, co2eKg: 0 };
        }
        byFraction[frac].count++;
        byFraction[frac].massKg += mass;
        byFraction[frac].co2eKg += co2;
      }
      if (isAvoidableLossEntry(e)) {
        lossCount++;
        lossMassKg += mass;
        lossDisposalCo2eKg += co2;
        lossPurchaseCo2eKg += parsePurchaseCo2eFromNotes(e.notes);
      }
    }

    let lossEur = 0;
    let finDocCount = 0;
    for (const doc of financeDocs || []) {
      if (doc.status === 'reversed') continue;
      if ((periodStart || periodEnd) && !inPeriod(doc.posting_date)) continue;
      let has4900 = false;
      for (const it of doc.fin_document_items || []) {
        if (String(it.account_id || '') === '4900' && Number(it.amount || 0) > 0) {
          lossEur += Number(it.amount || 0);
          has4900 = true;
        }
      }
      if (has4900 || doc.source === 'ember_waste_551') finDocCount++;
    }

    for (const f of Object.values(byFraction)) {
      f.massKg = r2(f.massKg);
      f.co2eKg = r2(f.co2eKg);
    }

    return {
      wasteCount,
      wasteMassKg: r2(wasteMassKg),
      wasteCo2eKg: r2(wasteCo2eKg),
      byFraction,
      avoidableLoss: {
        count: lossCount,
        massKg: r2(lossMassKg),
        disposalCo2eKg: r2(lossDisposalCo2eKg),
        purchaseCo2eKg: r2(lossPurchaseCo2eKg),
        totalCo2eKg: r2(lossDisposalCo2eKg + lossPurchaseCo2eKg),
        eur: r2(lossEur),
        finDocCount
      }
    };
  }

  function addMonthsYm(ym, n) {
    const [y, m] = ym.split('-').map(Number);
    const t = y * 12 + (m - 1) + n;
    return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
  }

  /**
   * Monatsverlauf für das CO₂-Cockpit (gestapelt nach Sektor und Status).
   */
  function monthlyCarbonSeries(entries, fromMonth, toMonth) {
    if (!fromMonth || !toMonth || fromMonth > toMonth) return [];
    const map = new Map();
    for (let m = fromMonth; m <= toMonth; m = addMonthsYm(m, 1)) {
      map.set(m, {
        month: m,
        grossKg: 0,
        offsetKg: 0,
        netKg: 0,
        verifiedKg: 0,
        estimatedKg: 0,
        count: 0,
        bySector: { mobility: 0, housing: 0, nutrition: 0, consumption: 0 }
      });
    }
    for (const e of entries || []) {
      const m = String(e.booking_date || '').slice(0, 7);
      const row = map.get(m);
      if (!row) continue;
      const kg = Number(e.co2e_kg || 0);
      const isOffset = Boolean(e.is_offset_or_feedin) || kg < 0;
      const signedKg = isOffset ? -Math.abs(kg) : kg;
      row.netKg += signedKg;
      if (isOffset) row.offsetKg += Math.abs(kg);
      else row.grossKg += kg;
      if (e.status === 'estimated') row.estimatedKg += signedKg;
      else row.verifiedKg += signedKg;
      if (!isOffset && row.bySector[e.sector] != null) row.bySector[e.sector] += kg;
      row.count++;
    }
    return [...map.values()].map(r => ({
      ...r,
      grossKg: r2(r.grossKg),
      offsetKg: r2(r.offsetKg),
      netKg: r2(r.netKg),
      verifiedKg: r2(r.verifiedKg),
      estimatedKg: r2(r.estimatedKg),
      bySector: {
        mobility: r2(r.bySector.mobility),
        housing: r2(r.bySector.housing),
        nutrition: r2(r.bySector.nutrition),
        consumption: r2(r.bySector.consumption)
      }
    }));
  }

  function csvCell(v) {
    const s = String(v ?? '');
    return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function carbonCsv(entries, costObjects = []) {
    const coById = new Map((costObjects || []).map(c => [c.id, c]));
    const header = ['Datum', 'Sektor', 'Kostenträger', 'Aktivität', 'Menge', 'Einheit', 'CO2e (kg)', 'Offset', 'Status', 'Quelle', 'Referenz', 'Notiz'].join(';');
    const rows = (entries || []).map(e => {
      const co = coById.get(e.cost_object_id);
      const coLabel = co ? `${co.code} ${co.name}`.trim() : '';
      return [
        e.booking_date || '',
        SECTORS[e.sector] || e.sector || '',
        coLabel,
        activityLabel(e.activity_type),
        String(Number(e.quantity || 0)).replace('.', ','),
        e.unit || '',
        String(Number(e.co2e_kg || 0)).replace('.', ','),
        e.is_offset_or_feedin ? 'Ja' : 'Nein',
        e.status || '',
        sourceLabel(e.source_system),
        e.source_ref_id || '',
        e.notes || ''
      ].map(csvCell).join(';');
    });
    return [header, ...rows].join('\r\n');
  }

  function carbonJson(entries, costObjects = []) {
    const coById = new Map((costObjects || []).map(c => [c.id, c]));
    const rows = (entries || []).map(e => {
      const co = coById.get(e.cost_object_id);
      return {
        id: e.id || null,
        booking_date: e.booking_date || null,
        sector: e.sector || null,
        sector_label: SECTORS[e.sector] || e.sector || null,
        cost_object_id: e.cost_object_id || null,
        cost_object_code: co?.code || null,
        cost_object_name: co?.name || null,
        activity_type: e.activity_type || null,
        activity_label: activityLabel(e.activity_type),
        category: e.category || null,
        fraction: getWasteFraction(e),
        quantity: Number(e.quantity || 0),
        unit: e.unit || null,
        co2e_kg: Number(e.co2e_kg || 0),
        is_offset_or_feedin: Boolean(e.is_offset_or_feedin),
        status: e.status || null,
        source_system: e.source_system || null,
        source_label: sourceLabel(e.source_system),
        source_ref_id: e.source_ref_id || null,
        notes: e.notes || null,
        created_at: e.created_at || null
      };
    });
    return JSON.stringify(rows, null, 2);
  }

  function describeCarbonSourceRef(sourceSystem, sourceRefId) {
    const ref = String(sourceRefId || '').trim();
    if (!ref) return null;
    if (sourceSystem === 'amber_inventory') {
      if (ref.startsWith('amber_waste:')) {
        return { kind: 'Ember Abfall / Verderb (Scope 3.5)', refId: ref.slice('amber_waste:'.length) };
      }
      if (ref.startsWith('amber_hh:')) {
        return { kind: 'Ember Haushalts-Vorgang', refId: ref.slice('amber_hh:'.length) };
      }
      if (ref.startsWith('amber:')) {
        const parts = ref.split(':');
        return {
          kind: 'Ember Einkauf / Tankquittung',
          purchaseId: parts[1] || null,
          activity: parts.slice(2).join(':') || null
        };
      }
      return { kind: 'Ember / Amber Referenz', refId: ref };
    }
    if (sourceSystem === 'finance_import') {
      return { kind: 'Bank-Import (Beleg-Hash)', refId: ref };
    }
    return { kind: 'Referenz', refId: ref };
  }

  function filterCarbonEntries(entries, {
    from = null,
    to = null,
    sector = 'all',
    source = 'all',
    costObjectId = 'all',
    activityType = 'all',
    status = 'all',
    scope = 'all',
    fraction = 'all',
    query = '',
    costObjects = []
  } = {}) {
    const q = String(query || '').trim().toLowerCase();
    const coById = q ? new Map((costObjects || []).map(c => [c.id, c])) : null;
    return (entries || []).filter(e => {
      if (from && (!e.booking_date || e.booking_date < from)) return false;
      if (to && (!e.booking_date || e.booking_date > to)) return false;
      if (sector !== 'all' && e.sector !== sector) return false;
      if (source !== 'all' && e.source_system !== source) return false;
      if (costObjectId !== 'all' && e.cost_object_id !== costObjectId) return false;
      if (activityType !== 'all' && e.activity_type !== activityType) return false;
      if (status !== 'all' && e.status !== status) return false;
      if (scope === 'waste' && !isWasteEntry(e)) return false;
      if (scope === 'avoidable_loss' && !isAvoidableLossEntry(e)) return false;
      if (fraction !== 'all' && getWasteFraction(e) !== fraction) return false;
      if (q) {
        const co = coById.get(e.cost_object_id);
        const frac = getWasteFraction(e);
        const hay = [
          e.notes,
          e.source_ref_id,
          e.category,
          frac,
          frac ? WASTE_FRACTIONS[frac] : null,
          e.activity_type,
          activityLabel(e.activity_type),
          e.source_system,
          sourceLabel(e.source_system),
          co?.code,
          co?.name
        ].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  const DEFAULT_TARIFFS = {
    gasCtPerKwh: 11.0,
    electricityCtPerKwh: 32.0,
    carRentalEstimatedKm: 250
  };

  function pickCostObjectForSector(costObjects, sector, preferredId = null) {
    const active = (costObjects || []).filter(o => o.status !== 'CLOSED' && o.type !== 'PROFIT_CENTER');
    if (preferredId && active.some(o => o.id === preferredId)) return preferredId;
    const bySector = active.find(o => o.type === 'COST_CENTER' && o.default_sector === sector);
    if (bySector) return bySector.id;
    const fallback = active.find(o => o.type === 'COST_CENTER');
    return fallback ? fallback.id : null;
  }

  /**
   * Regelbasierter Bank-Import-Parser für Phase 2:
   * - DB Vertrieb / Bahn / ÖPNV -> train_ticket (eur, verified)
   * - Energieversorger (Gas/Strom) -> heating_gas / electricity_mix (kwh über Arbeitspreis, estimated)
   * - Mietwagen / Carsharing -> car_petrol (km Schätzung, estimated zur Nachpflege)
   */
  function matchBankTransactionCarbon(tx, { costObjects = [], factors = [], tariffs = {}, preferredCostObjectId = null } = {}) {
    const amount = Number(tx?.amount || 0);
    if (amount >= 0) return null; // Nur Ausgaben

    const absEur = r2(Math.abs(amount));
    const date = tx.postingDate || tx.docDate || new Date().toISOString().slice(0, 10);
    const text = `${tx.counterparty || ''} ${tx.purpose || ''}`.trim();
    const cfg = { ...DEFAULT_TARIFFS, ...tariffs };

    // 1. DB Vertrieb / Bahn / ÖPNV
    if (/(\bdb[\s.\-]*(vertrieb|fernverkehr|regio|bahn|reisezentrum|navigator|mobility|fahrkart)\w*|deutsche\s*bahn|deutschland[\s\-]?ticket|\b(s[\s\-]?bahn|u[\s\-]?bahn|flixtrain|flixbus|westbahn|eurostar|thalys|sncf|öbb|oebb|sbb|metronom|erixx|nordwestbahn|hvv|rmv|mvg|bvg|gvh|üstra|uestra|vbb|vrr|vrs|mvv|kvv|nvv|vbn|vgn|nah\.sh|rheinbahn|kvb|ssb)\b)/i.test(text)) {
      const costObjectId = pickCostObjectForSector(costObjects, 'mobility', preferredCostObjectId);
      if (!costObjectId) return null;
      const factor = resolveFactor(factors, 'train_ticket', 'eur', date) ?? 0.18;
      return {
        booking_date: date,
        sector: 'mobility',
        cost_object_id: costObjectId,
        activity_type: 'train_ticket',
        quantity: absEur,
        unit: 'eur',
        co2e_kg: r4(absEur * factor),
        is_offset_or_feedin: false,
        status: 'verified',
        source_system: 'finance_import',
        source_ref_id: tx.rawHash || null,
        notes: `Auto-Import Bahn/ÖPNV: ${(tx.counterparty || '').trim()}`
      };
    }

    // 2a. Gasabschlag / Erdgas
    if (/(\bgasabschlag\b|\berdgas\b|\bgasversorgung\b|\bgaslieferung\b|(stadtwerke|enercity|vattenfall|e\.on|eon|maingau).*\bgas\b|\bgas\b.*(abschlag|stadtwerke|enercity|vattenfall|e\.on|eon|maingau))/i.test(text)) {
      const costObjectId = pickCostObjectForSector(costObjects, 'housing', preferredCostObjectId);
      if (!costObjectId) return null;
      const eurPerKwh = Math.max(0.01, Number(cfg.gasCtPerKwh) / 100);
      const kwh = r2(absEur / eurPerKwh);
      const factor = resolveFactor(factors, 'heating_gas', 'kwh', date) ?? 0.201;
      return {
        booking_date: date,
        sector: 'housing',
        cost_object_id: costObjectId,
        activity_type: 'heating_gas',
        quantity: kwh,
        unit: 'kwh',
        co2e_kg: r4(kwh * factor),
        is_offset_or_feedin: false,
        status: 'estimated',
        source_system: 'finance_import',
        source_ref_id: tx.rawHash || null,
        notes: `Abschlag Gas (${absEur.toFixed(2)} € @ ${cfg.gasCtPerKwh} ct/kWh)`
      };
    }

    // 2b. Stromabschlag / Stromversorger
    if (/(\bstromabschlag\b|\bstromlieferung\b|\benercity\b|\blichtblick\b|\btibber\b|\bnaturstrom\b|\bvattenfall\b|\be\.on\b|\beon\b|\bstadtwerke\b|\brwe\b|\byello\b|\bmaingau\b|\bstrom\b.*abschlag)/i.test(text)) {
      const costObjectId = pickCostObjectForSector(costObjects, 'housing', preferredCostObjectId);
      if (!costObjectId) return null;
      const eurPerKwh = Math.max(0.01, Number(cfg.electricityCtPerKwh) / 100);
      const kwh = r2(absEur / eurPerKwh);
      const factor = resolveFactor(factors, 'electricity_mix', 'kwh', date) ?? 0.38;
      return {
        booking_date: date,
        sector: 'housing',
        cost_object_id: costObjectId,
        activity_type: 'electricity_mix',
        quantity: kwh,
        unit: 'kwh',
        co2e_kg: r4(kwh * factor),
        is_offset_or_feedin: false,
        status: 'estimated',
        source_system: 'finance_import',
        source_ref_id: tx.rawHash || null,
        notes: `Abschlag Strom (${absEur.toFixed(2)} € @ ${cfg.electricityCtPerKwh} ct/kWh)`
      };
    }

    // 3. Mietwagen / Carsharing
    if (/(\bsixt\b|\beuropcar\b|\bhertz\b|\bavis\b|\bbudget\b|\benterprise\b|\bmiles\b|\bshare\s*now\b|\bflinkster\b|\bcambio\b|\bstadtmobil\b)/i.test(text)) {
      const costObjectId = pickCostObjectForSector(costObjects, 'mobility', preferredCostObjectId);
      if (!costObjectId) return null;
      const km = Math.max(1, Number(cfg.carRentalEstimatedKm) || 250);
      const factor = resolveFactor(factors, 'car_petrol', 'km', date) ?? 0.166;
      return {
        booking_date: date,
        sector: 'mobility',
        cost_object_id: costObjectId,
        activity_type: 'car_petrol',
        quantity: km,
        unit: 'km',
        co2e_kg: r4(km * factor),
        is_offset_or_feedin: false,
        status: 'estimated',
        source_system: 'finance_import',
        source_ref_id: tx.rawHash || null,
        notes: `Mietwagen/Carsharing Schätzung (${(tx.counterparty || '').trim()}) – km pflegen`
      };
    }

    return null;
  }

  /**
   * Reconciliation-Differenz zwischen geschätzten Abschlägen und echtem Zählerstand/km.
   */
  function calcReconciliationDiff({ estimatedEntries = [], actualQuantity, category, unit, date, factors = [] }) {
    const q = Number(actualQuantity);
    if (!Number.isFinite(q) || q < 0) throw new Error('Echte Menge muss >= 0 sein.');
    const factor = resolveFactor(factors, category, unit, date);
    if (factor == null) throw new Error(`Kein Emissionsfaktor für ${category} (${unit}) gefunden.`);
    const estimatedQty = r2(estimatedEntries.reduce((s, e) => s + Number(e.quantity || 0), 0));
    const estimatedCo2eKg = r4(estimatedEntries.reduce((s, e) => s + Number(e.co2e_kg || 0), 0));
    const actualCo2eKg = r4(q * factor);
    const diffKg = r4(actualCo2eKg - estimatedCo2eKg);
    return {
      estimatedQty,
      estimatedCo2eKg,
      actualQuantity: q,
      actualCo2eKg,
      diffQty: r2(q - estimatedQty),
      diffKg,
      factor
    };
  }

  /**
   * Berechnet den jeweiligen CO2e-Durchschnittswert der Netto-Emissionen
   * in Relation zum 1,5-Grad-Ziel pro Person (TARGET_15C_TONS = 2,0 t/Jahr)
   * abhängig von der gewählten Periode ('month' | 'quarter' | 'year' | 'last12' | 'all').
   */
  function calcTargetRelation(netKg, range, { nowDate = null } = {}) {
    const net = Number(netKg || 0);
    const kind = range?.kind || 'year';
    const today = nowDate || new Date().toISOString().slice(0, 10);
    const fromDate = range?.from || `${today.slice(0, 7)}-01`;
    const toDate = range?.to || today;
    const fromMonth = range?.fromMonth || fromDate.slice(0, 7);
    const toMonth = range?.toMonth || toDate.slice(0, 7);

    const isCurrentPeriod = fromDate <= today && toDate > today;
    const effectiveToDate = isCurrentPeriod ? today : toDate;
    const effectiveToMonth = isCurrentPeriod ? today.slice(0, 7) : toMonth;

    const [fy, fm] = fromMonth.split('-').map(Number);
    const [ty, tm] = effectiveToMonth.split('-').map(Number);
    const months = Math.max(1, (ty - fy) * 12 + (tm - fm) + 1);

    const parseUtc = d => {
      const [y, m, day] = String(d).slice(0, 10).split('-').map(Number);
      return Date.UTC(y, (m || 1) - 1, day || 1);
    };
    const days = Math.max(1, Math.floor((parseUtc(effectiveToDate) - parseUtc(fromDate)) / 86400000) + 1);

    const annualTargetKg = TARGET_15C_TONS * 1000;
    const monthlyTargetKg = annualTargetKg / 12;
    const dailyTargetKg = annualTargetKg / 365;

    const avgDailyKg = net / days;
    const avgMonthlyKg = net / months;
    const annualizedKg = avgMonthlyKg * 12;

    const isDailyPrimary = kind === 'month';
    const avgKg = isDailyPrimary ? avgDailyKg : avgMonthlyKg;
    const targetKg = isDailyPrimary ? dailyTargetKg : monthlyTargetKg;
    const unitLabel = isDailyPrimary ? 'Tag' : 'Monat';
    const avgLabel = isDailyPrimary ? 'Ø / Tag' : 'Ø / Monat';
    const pctOfTarget = targetKg > 0 ? Math.round(((avgKg / targetKg) * 100) * 10) / 10 : 0;
    const ratio = targetKg > 0 ? r2(avgKg / targetKg) : 0;
    const deltaKg = r2(avgKg - targetKg);
    const periodTargetKg = r2(monthlyTargetKg * months);
    const periodDeAvgKg = r2(((DE_AVG_TONS * 1000) / 12) * months);

    return {
      kind,
      months,
      days,
      isCurrentPeriod,
      isDailyPrimary,
      unitLabel,
      avgLabel,
      netKg: r2(net),
      avgKg: r2(avgKg),
      targetKg: r2(targetKg),
      avgDailyKg: r2(avgDailyKg),
      avgMonthlyKg: r2(avgMonthlyKg),
      annualizedTons: r2(annualizedKg / 1000),
      dailyTargetKg: r2(dailyTargetKg),
      monthlyTargetKg: r2(monthlyTargetKg),
      annualTargetTons: TARGET_15C_TONS,
      periodTargetKg,
      periodDeAvgKg,
      pctOfTarget,
      ratio,
      deltaKg,
      onTrack: avgKg <= targetKg
    };
  }

  const api = {
    DE_AVG_TONS,
    TARGET_15C_TONS,
    ICAO_DETOUR_KM,
    FLIGHT_RFI,
    FLIGHT_BASE_KG_PER_KM,
    CABIN_MULTIPLIERS,
    CABIN_LABELS,
    SECTORS,
    WASTE_CATEGORY,
    WASTE_FRACTIONS,
    SOURCE_LABELS,
    ACTIVITY_LABELS,
    activityLabel,
    sourceLabel,
    isWasteEntry,
    getWasteFraction,
    isAvoidableLossEntry,
    parsePurchaseCo2eFromNotes,
    extractWasteLogId,
    buildWasteFinanceMap,
    summarizeWaste,
    DEFAULT_FACTORS,
    DEFAULT_TARIFFS,
    AIRPORTS,
    haversineKm,
    findAirport,
    resolveFactor,
    calcFlight,
    calcActivity,
    summarizeCarbon,
    monthlyCarbonSeries,
    carbonCsv,
    carbonJson,
    describeCarbonSourceRef,
    filterCarbonEntries,
    matchBankTransactionCarbon,
    calcReconciliationDiff,
    calcTargetRelation
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FinCarbon = api;
})(typeof window !== 'undefined' ? window : globalThis);
