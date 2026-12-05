// Stash: Sachwerte & Inventar (Real Assets) – reine Bewertungslogik ohne DOM-/Netzwerkabhängigkeit.
// Im Browser global als `FinAssets`, in Node-Tests per `require('./assets.js')`.
(function (root) {
  'use strict';

  const ASSET_CATEGORIES = {
    HOME_KITCHEN:    { id: 'HOME_KITCHEN',    label: 'Wohnen & Küche',        icon: '🏠' },
    MUSIC_ART:       { id: 'MUSIC_ART',       label: 'Musik & Kunst',         icon: '🎹' },
    MOBILITY:        { id: 'MOBILITY',        label: 'Mobilität',             icon: '🚲' },
    ELECTRONICS:     { id: 'ELECTRONICS',     label: 'Elektronik',            icon: '💻' },
    JEWELRY_WATCHES: { id: 'JEWELRY_WATCHES', label: 'Schmuck & Uhren',       icon: '⌚' },
    OTHER:           { id: 'OTHER',           label: 'Sonstiges',             icon: '📦' }
  };

  const VALUATION_MODELS = {
    LINEAR_DEPRECIATION:     { id: 'LINEAR_DEPRECIATION',     label: 'Linear abschreiben' },
    DEGRESSIVE_DEPRECIATION: { id: 'DEGRESSIVE_DEPRECIATION', label: 'Degressiv abschreiben' },
    MANUAL_CONSTANT:         { id: 'MANUAL_CONSTANT',         label: 'Wert stabil / manuell' }
  };

  const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

  const pick = (obj, camel, snake) =>
    obj && obj[camel] !== undefined ? obj[camel] : (obj ? obj[snake] : undefined);

  /** Parst ISO-Datum (YYYY-MM-DD) oder Date-Objekt in { y, m, d } ohne Zeitzonen-Versatz. */
  function toYmd(input) {
    if (input instanceof Date) {
      if (Number.isNaN(input.getTime())) return null;
      return { y: input.getFullYear(), m: input.getMonth() + 1, d: input.getDate() };
    }
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(input || '').trim());
    if (m) return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
    const parsed = new Date(input);
    if (Number.isNaN(parsed.getTime())) return null;
    return { y: parsed.getFullYear(), m: parsed.getMonth() + 1, d: parsed.getDate() };
  }

  /** Verstrichene volle Monate zwischen purchaseDate und targetDate (>= 0). */
  function monthsBetween(purchaseInput, targetInput) {
    const p = toYmd(purchaseInput);
    const t = toYmd(targetInput || new Date());
    if (!p || !t) return 0;
    let months = (t.y - p.y) * 12 + (t.m - p.m);
    if (t.d < p.d) months -= 1;
    return Math.max(0, months);
  }

  /**
   * Berechnet den aktuellen Buch-/Zeitwert eines Sachwerts zum targetDate.
   * Akzeptiert sowohl camelCase- als auch snake_case-Felder (Supabase-Zeilen).
   */
  function calculateAssetValue(asset, targetDate = new Date()) {
    if (!asset) return 0;
    const purchasePrice = Math.max(0, Number(pick(asset, 'purchasePrice', 'purchase_price')) || 0);
    const model = pick(asset, 'valuationModel', 'valuation_model') || 'MANUAL_CONSTANT';
    const residualRaw = pick(asset, 'residualValue', 'residual_value');
    const residualValue = Math.max(0, residualRaw != null ? Number(residualRaw) || 0 : 0);

    if (model === 'MANUAL_CONSTANT') {
      const manual = pick(asset, 'manualCurrentValue', 'manual_current_value');
      const val = manual != null && manual !== '' ? Number(manual) : purchasePrice;
      return round2(Math.max(0, Number.isFinite(val) ? val : purchasePrice));
    }

    const usefulLifeYears = Number(pick(asset, 'usefulLifeYears', 'useful_life_years')) || 0;
    const monthsElapsed = monthsBetween(pick(asset, 'purchaseDate', 'purchase_date'), targetDate);

    if (model === 'LINEAR_DEPRECIATION') {
      if (usefulLifeYears <= 0) return round2(purchasePrice);
      const totalMonths = usefulLifeYears * 12;
      if (monthsElapsed >= totalMonths) return round2(residualValue);
      const monthlyDep = (purchasePrice - residualValue) / totalMonths;
      return round2(Math.max(0, Math.max(residualValue, purchasePrice - monthlyDep * monthsElapsed)));
    }

    if (model === 'DEGRESSIVE_DEPRECIATION') {
      const annualRate = usefulLifeYears > 0 ? Math.min(0.5, 2 / usefulLifeYears) : 0.2;
      const val = purchasePrice * Math.pow(1 - annualRate, monthsElapsed / 12);
      return round2(Math.max(0, Math.max(residualValue, val)));
    }

    return round2(purchasePrice);
  }

  /** Aggregiert Gesamtwert, Kaufwert und Wertverlust über eine Liste von Sachwerten. */
  function summarizeAssets(assets, targetDate = new Date()) {
    let currentTotal = 0;
    let purchaseTotal = 0;
    const list = Array.isArray(assets) ? assets : [];
    for (const a of list) {
      currentTotal += calculateAssetValue(a, targetDate);
      purchaseTotal += Math.max(0, Number(pick(a, 'purchasePrice', 'purchase_price')) || 0);
    }
    currentTotal = round2(currentTotal);
    purchaseTotal = round2(purchaseTotal);
    const depreciationTotal = round2(purchaseTotal - currentTotal);
    const depreciationPct = purchaseTotal > 0 ? round2((depreciationTotal / purchaseTotal) * 100) : 0;
    return {
      count: list.length,
      currentTotal,
      purchaseTotal,
      depreciationTotal,
      depreciationPct
    };
  }

  const api = {
    ASSET_CATEGORIES,
    VALUATION_MODELS,
    monthsBetween,
    calculateAssetValue,
    summarizeAssets
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FinAssets = api;
})(typeof window !== 'undefined' ? window : globalThis);
