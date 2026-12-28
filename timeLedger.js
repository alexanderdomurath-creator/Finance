// Stash: reine Logik & Stammdaten für die kalkulatorische Eigenleistungsverrechnung (ILV / CO).
// Strikt getrennt vom Hauptbuch (FI) – keine Buchungen in fin_documents / fin_document_items.
// Im Browser global `FinTimeLedger`, in Node per require('./timeLedger.js').
(function (root) {
  'use strict';

  const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const RATE_CONFIG_KEY = 'stash.timeLedger.rates.v1';

  /** Initiale Leistungsarten (mit optionalem Freitext-Fallback im UI). */
  const ACTIVITY_TYPES = [
    { code: 'PACKEN',    label: 'Packen',    description: 'Kartons packen, sortieren, beschriften' },
    { code: 'FAHREN',    label: 'Fahren',    description: 'Transporter-/PKW-Fahrt, Be- und Entladen unterwegs' },
    { code: 'TRAGEN',    label: 'Tragen',    description: 'Schleppen, Ein- und Ausladen vor Ort' },
    { code: 'AUFBAU',    label: 'Aufbau',    description: 'Möbelmontage, Dübeln, Einrichtung, Übergabe' },
    { code: 'ORGA',      label: 'Orga',      description: 'Planung, Verträge, Behördengänge, Kleinanzeigen/Verkauf' },
    { code: 'REINIGUNG', label: 'Reinigung', description: 'Endreinigung, Renovierung, Ausbesserungen' }
  ];

  const ACTIVITY_MAP = new Map(ACTIVITY_TYPES.map(a => [a.code, a]));

  /** Konfigurierbare Default-Verrechnungssätze (Schnellauswahl). */
  const DEFAULT_RATES = {
    OPPORTUNITY: 35.00,   // Eigener Netto-Stundenlohn (Wert der eigenen Lebenszeit)
    MARKET_HELPER: 20.00  // Marktsatz für Fremdvergabe (Make-vs.-Buy)
  };

  const RATE_PROFILES = [
    {
      code: 'OPPORTUNITY',
      label: 'Opportunitätskosten',
      shortLabel: 'Opportunität',
      description: 'Eigener Netto-Stundenlohn (Wert der eigenen Lebenszeit)'
    },
    {
      code: 'MARKET_HELPER',
      label: 'Helfer-Tarif',
      shortLabel: 'Helfer-Tarif',
      description: 'Marktsatz für Fremdvergabe (Make-vs.-Buy-Vergleich)'
    }
  ];

  const PROFILE_MAP = new Map(RATE_PROFILES.map(p => [p.code, p]));

  function sanitizeRate(value, fallback) {
    const n = parseFloat(String(value ?? '').replace(',', '.'));
    return Number.isFinite(n) && n >= 0 ? r2(n) : fallback;
  }

  function loadRateConfig(storage) {
    const base = { ...DEFAULT_RATES };
    const st = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!st) return base;
    try {
      const raw = JSON.parse(st.getItem(RATE_CONFIG_KEY) || '{}');
      if (raw && typeof raw === 'object') {
        base.OPPORTUNITY = sanitizeRate(raw.OPPORTUNITY, DEFAULT_RATES.OPPORTUNITY);
        base.MARKET_HELPER = sanitizeRate(raw.MARKET_HELPER, DEFAULT_RATES.MARKET_HELPER);
      }
    } catch {
      // Fallback auf Defaults
    }
    return base;
  }

  function saveRateConfig(next, storage) {
    const cur = loadRateConfig(storage);
    const merged = {
      OPPORTUNITY: sanitizeRate(next?.OPPORTUNITY, cur.OPPORTUNITY),
      MARKET_HELPER: sanitizeRate(next?.MARKET_HELPER, cur.MARKET_HELPER)
    };
    const st = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (st) {
      try { st.setItem(RATE_CONFIG_KEY, JSON.stringify(merged)); } catch {}
    }
    return merged;
  }

  function getDefaultRate(profile, config) {
    const cfg = config || loadRateConfig();
    const key = PROFILE_MAP.has(profile) ? profile : 'OPPORTUNITY';
    return sanitizeRate(cfg[key], DEFAULT_RATES[key]);
  }

  function activityMeta(code) {
    const c = String(code || '').trim().toUpperCase();
    return ACTIVITY_MAP.get(c) || null;
  }

  function activityLabel(code) {
    const meta = activityMeta(code);
    return meta ? `${meta.code} – ${meta.description}` : String(code || 'Sonstiges').trim();
  }

  function profileLabel(code) {
    return PROFILE_MAP.get(String(code || '').toUpperCase())?.label || String(code || '');
  }

  function profileShortLabel(code) {
    return PROFILE_MAP.get(String(code || '').toUpperCase())?.shortLabel || String(code || '');
  }

  function computeImputed(hours, hourlyRate) {
    const h = Number(hours);
    const r = Number(hourlyRate);
    if (!Number.isFinite(h) || !Number.isFinite(r)) return 0;
    return r2(h * r);
  }

  /**
   * Normalisiert & validiert einen Eintrag für Insert/Update.
   * Speichert hourly_rate und rate_profile immer als Snapshot am Eintrag.
   */
  function normalizeEntry(raw, rateConfig) {
    const booking_date = String(raw?.booking_date || '').trim();
    const internal_order = String(raw?.internal_order || '').trim();
    const cost_center = String(raw?.cost_center || '1000').trim() || '1000';
    const activity_type = String(raw?.activity_type || '').trim().toUpperCase();
    const rate_profile = PROFILE_MAP.has(String(raw?.rate_profile || '').toUpperCase())
      ? String(raw.rate_profile).toUpperCase()
      : 'OPPORTUNITY';
    const hours = parseFloat(String(raw?.hours ?? '').replace(',', '.'));
    const hasExplicitRate = raw?.hourly_rate !== undefined && raw?.hourly_rate !== null && String(raw.hourly_rate).trim() !== '';
    const hourly_rate = hasExplicitRate
      ? parseFloat(String(raw.hourly_rate).replace(',', '.'))
      : getDefaultRate(rate_profile, rateConfig);
    const note = raw?.note != null && String(raw.note).trim() ? String(raw.note).trim() : null;

    if (!/^\d{4}-\d{2}-\d{2}$/.test(booking_date)) return { ok: false, error: 'Bitte ein gültiges Datum (JJJJ-MM-TT) angeben.' };
    if (!internal_order) return { ok: false, error: 'Bitte einen Innenauftrag angeben.' };
    if (!activity_type) return { ok: false, error: 'Bitte eine Leistungsart wählen oder eingeben.' };
    if (!Number.isFinite(hours) || hours <= 0) return { ok: false, error: 'Stunden müssen größer als 0 sein.' };
    if (!Number.isFinite(hourly_rate) || hourly_rate < 0) return { ok: false, error: 'Verrechnungssatz darf nicht negativ sein.' };

    return {
      ok: true,
      payload: {
        booking_date,
        internal_order,
        cost_center,
        activity_type,
        rate_profile,
        hours: r2(hours),
        hourly_rate: r2(hourly_rate),
        note
      }
    };
  }

  /** Betrag eines gespeicherten Eintrags: bevorzugt GENERATED-Spalte total_imputed. */
  function entryTotal(e) {
    if (e && e.total_imputed !== undefined && e.total_imputed !== null && Number.isFinite(Number(e.total_imputed))) {
      return r2(Number(e.total_imputed));
    }
    return computeImputed(e?.hours, e?.hourly_rate);
  }

  /**
   * Aggregiert time_ledger-Einträge für einen Innenauftrag (optional nach rate_profile gefiltert).
   * Matcht exakt auf internal_order (case-insensitive trimmed).
   */
  function summarizeByOrder(entries, internalOrder, opts = {}) {
    const target = String(internalOrder || '').trim().toUpperCase();
    const profileFilter = opts.rateProfile && opts.rateProfile !== 'ALL'
      ? String(opts.rateProfile).toUpperCase()
      : null;

    const matchedAll = [];
    const byProfile = {
      OPPORTUNITY: { hours: 0, total: 0, count: 0 },
      MARKET_HELPER: { hours: 0, total: 0, count: 0 }
    };

    for (const e of entries || []) {
      if (!e) continue;
      if (target && String(e.internal_order || '').trim().toUpperCase() !== target) continue;
      const prof = String(e.rate_profile || '').toUpperCase();
      const hrs = Number(e.hours) || 0;
      const tot = entryTotal(e);
      if (byProfile[prof]) {
        byProfile[prof].hours = r2(byProfile[prof].hours + hrs);
        byProfile[prof].total = r2(byProfile[prof].total + tot);
        byProfile[prof].count += 1;
      }
      if (!profileFilter || prof === profileFilter) matchedAll.push(e);
    }

    const byActivityMap = new Map();
    let hours = 0;
    let totalImputed = 0;
    for (const e of matchedAll) {
      const act = String(e.activity_type || 'SONSTIGES').trim().toUpperCase();
      const hrs = Number(e.hours) || 0;
      const tot = entryTotal(e);
      hours = r2(hours + hrs);
      totalImputed = r2(totalImputed + tot);
      const cur = byActivityMap.get(act) || { activity_type: act, label: activityLabel(act), hours: 0, total: 0, count: 0 };
      cur.hours = r2(cur.hours + hrs);
      cur.total = r2(cur.total + tot);
      cur.count += 1;
      byActivityMap.set(act, cur);
    }

    const byActivity = [...byActivityMap.values()].sort((a, b) => b.total - a.total || a.activity_type.localeCompare(b.activity_type));

    return {
      internalOrder: String(internalOrder || '').trim(),
      rateProfile: profileFilter || 'ALL',
      hours,
      totalImputed,
      count: matchedAll.length,
      byActivity,
      byProfile,
      entries: matchedAll.slice().sort((a, b) => String(b.booking_date || '').localeCompare(String(a.booking_date || '')))
    };
  }

  /**
   * Kombinierte Total-Cost-Auswertung für einen Innenauftrag.
   * Trennt strikt zwischen Primärkosten (FI / cash-wirksam) und kalkulatorischer Eigenleistung (ILV / CO).
   */
  function totalCostReport(primaryCost, timeEntries, internalOrder, opts = {}) {
    const fiCost = r2(Number(primaryCost) || 0);
    const ilv = summarizeByOrder(timeEntries, internalOrder, opts);
    return {
      internalOrder: ilv.internalOrder,
      rateProfile: ilv.rateProfile,
      primaryCost: fiCost,
      imputed: ilv,
      totalCost: r2(fiCost + ilv.totalImputed)
    };
  }

  const api = {
    RATE_CONFIG_KEY,
    ACTIVITY_TYPES,
    DEFAULT_RATES,
    RATE_PROFILES,
    loadRateConfig,
    saveRateConfig,
    getDefaultRate,
    activityMeta,
    activityLabel,
    profileLabel,
    profileShortLabel,
    computeImputed,
    entryTotal,
    normalizeEntry,
    summarizeByOrder,
    totalCostReport
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FinTimeLedger = api;
})(typeof window !== 'undefined' ? window : globalThis);