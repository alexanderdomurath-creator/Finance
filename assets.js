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

  /** Standard-Abstimmkonto (15xx) im Hauptbuch je Sachwert-Kategorie. */
  const CATEGORY_TO_ACCOUNT = {
    MOBILITY:        '1510', // Fahrräder & Fahrzeuge
    ELECTRONICS:     '1520', // Elektronik & Geräte
    HOME_KITCHEN:    '1530', // Möbel & Einrichtung
    MUSIC_ART:       '1590', // Sonstige Sachanlagen
    JEWELRY_WATCHES: '1590',
    OTHER:           '1590'
  };

  function defaultAccountForCategory(category) {
    return CATEGORY_TO_ACCOUNT[category] || '1590';
  }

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
      const totalMonths = (usefulLifeYears > 0 ? usefulLifeYears : 1) * 12;
      if (monthsElapsed >= totalMonths) return round2(residualValue);
      const monthlyDep = (purchasePrice - residualValue) / totalMonths;
      return round2(Math.max(0, Math.max(residualValue, purchasePrice - monthlyDep * monthsElapsed)));
    }

    if (model === 'DEGRESSIVE_DEPRECIATION') {
      const years = usefulLifeYears > 0 ? usefulLifeYears : 5;
      const annualRate = Math.min(0.30, 2 / years);
      const val = purchasePrice * Math.pow(1 - annualRate, monthsElapsed / 12);
      return round2(Math.max(0, Math.max(residualValue, val)));
    }

    return round2(purchasePrice);
  }

  /** Summiert calculateAssetValue(asset, targetDate) für alle Einträge in assets. */
  function getTotalAssetsValue(assets, targetDate = new Date()) {
    const list = Array.isArray(assets) ? assets : [];
    let total = 0;
    for (const a of list) total += calculateAssetValue(a, targetDate);
    return round2(total);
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

  const ASSETS_STORAGE_KEY = 'stash_real_assets_v1';

  /** Verbleibende Garantietage bis warrantyEndDate (null ohne Datum, negativ wenn abgelaufen). */
  function warrantyDaysRemaining(asset, targetDate = new Date()) {
    const raw = pick(asset, 'warrantyEndDate', 'warranty_end_date');
    if (!raw) return null;
    const end = toYmd(raw);
    const ref = toYmd(targetDate || new Date());
    if (!end || !ref) return null;
    const endMs = Date.UTC(end.y, end.m - 1, end.d);
    const refMs = Date.UTC(ref.y, ref.m - 1, ref.d);
    return Math.round((endMs - refMs) / 86400000);
  }

  /** Normalisiert ein Asset-Objekt (camelCase/snake_case) mit sicheren Standardwerten. */
  function normalizeAsset(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const category = pick(raw, 'category', 'category');
    const model = pick(raw, 'valuationModel', 'valuation_model');
    const attachments = Array.isArray(raw.attachments) ? raw.attachments : [];
    const useful = pick(raw, 'usefulLifeYears', 'useful_life_years');
    const manual = pick(raw, 'manualCurrentValue', 'manual_current_value');
    return {
      id: raw.id || null,
      user_id: pick(raw, 'userId', 'user_id') || null,
      name: String(raw.name || '').trim(),
      category: ASSET_CATEGORIES[category] ? category : 'OTHER',
      purchase_date: String(pick(raw, 'purchaseDate', 'purchase_date') || '').slice(0, 10),
      purchase_price: Math.max(0, Number(pick(raw, 'purchasePrice', 'purchase_price')) || 0),
      valuation_model: VALUATION_MODELS[model] ? model : 'MANUAL_CONSTANT',
      useful_life_years: useful != null && useful !== '' ? Number(useful) : null,
      residual_value: Math.max(0, Number(pick(raw, 'residualValue', 'residual_value')) || 0),
      manual_current_value: manual != null && manual !== '' ? Math.max(0, Number(manual) || 0) : null,
      linked_transaction_id: pick(raw, 'linkedTransactionId', 'linked_transaction_id') || null,
      warranty_end_date: pick(raw, 'warrantyEndDate', 'warranty_end_date') ? String(pick(raw, 'warrantyEndDate', 'warranty_end_date')).slice(0, 10) : null,
      serial_number: pick(raw, 'serialNumber', 'serial_number') || null,
      notes: raw.notes || null,
      attachments
    };
  }

  /**
   * Migriert bestehende App-State-/localStorage-Objekte ohne `assets`-Array,
   * sodass ältere Stände nicht abstürzen.
   */
  function migrateAssetsState(state) {
    const base = state && typeof state === 'object' && !Array.isArray(state) ? { ...state } : {};
    const list = Array.isArray(base.assets) ? base.assets.map(normalizeAsset).filter(Boolean) : [];
    base.assets = list;
    return base;
  }

  function readAssetsFromStorage(key = ASSETS_STORAGE_KEY) {
    try {
      if (typeof localStorage === 'undefined') return [];
      const raw = localStorage.getItem(key);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map(normalizeAsset).filter(Boolean);
      return migrateAssetsState(parsed).assets;
    } catch {
      return [];
    }
  }

  function writeAssetsToStorage(assets, key = ASSETS_STORAGE_KEY) {
    try {
      if (typeof localStorage === 'undefined') return;
      const clean = migrateAssetsState({ assets }).assets;
      localStorage.setItem(key, JSON.stringify(clean));
    } catch { /* Quota/Privacy-Modus ignorieren */ }
  }

  /**
   * Gleiche das Anlagen-Nebenbuch (`assets`) mit den Hauptbuch-Abstimmkonten (`15xx`) ab.
   * `ledgerInput`: Map<accountId, balance> oder Array von { account_id, amount }.
   */
  function reconcileSubledger(assets, ledgerInput, targetDate = new Date()) {
    const ledgerByAcc = new Map();
    if (ledgerInput instanceof Map) {
      for (const [id, v] of ledgerInput.entries()) {
        if (/^15\d{2}$/.test(String(id))) ledgerByAcc.set(String(id), round2((ledgerByAcc.get(String(id)) || 0) + (Number(v) || 0)));
      }
    } else if (Array.isArray(ledgerInput)) {
      for (const row of ledgerInput) {
        const id = String(row?.account_id || '');
        if (/^15\d{2}$/.test(id)) ledgerByAcc.set(id, round2((ledgerByAcc.get(id) || 0) + (Number(row.amount) || 0)));
      }
    }

    const subByAcc = new Map();
    const list = Array.isArray(assets) ? assets : [];
    let subledgerTotal = 0;
    for (const a of list) {
      const val = calculateAssetValue(a, targetDate);
      subledgerTotal += val;
      const acc = defaultAccountForCategory(a.category);
      subByAcc.set(acc, round2((subByAcc.get(acc) || 0) + val));
    }
    subledgerTotal = round2(subledgerTotal);

    let ledgerTotal = 0;
    for (const v of ledgerByAcc.values()) ledgerTotal += v;
    ledgerTotal = round2(ledgerTotal);

    const diff = round2(ledgerTotal - subledgerTotal);
    const allIds = [...new Set([...ledgerByAcc.keys(), ...subByAcc.keys()])].sort();
    const byAccount = allIds.map(accountId => {
      const ledgerBalance = round2(ledgerByAcc.get(accountId) || 0);
      const subledgerValue = round2(subByAcc.get(accountId) || 0);
      return {
        accountId,
        ledgerBalance,
        subledgerValue,
        diff: round2(ledgerBalance - subledgerValue)
      };
    });

    const status = Math.abs(diff) < 0.01 ? 'balanced' : (diff > 0 ? 'depreciation_due' : 'underbooked');
    return { ledgerTotal, subledgerTotal, diff, status, byAccount };
  }

  /** Gibt den letzten Tag des Monats YYYY-MM als ISO-Datum (YYYY-MM-DD) zurück. */
  function periodEndDate(period) {
    const m = /^(\d{4})-(\d{2})$/.exec(String(period || ''));
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return `${m[1]}-${m[2]}-${String(lastDay).padStart(2, '0')}`;
  }

  /**
   * Berechnet die planmäßige lineare Monats-AfA für alle aktiven Assets im Monat `period` (YYYY-MM).
   * Berücksichtigt Kaufdatum <= Monatsende, laufende Nutzungsdauer und Restwert-Deckelung im letzten Monat.
   */
  function calculateMonthlyAfaForPeriod(assets, period) {
    const monthEnd = periodEndDate(period);
    if (!monthEnd) return { period, monthEnd: null, rows: [], total: 0 };

    const [pYear, pMonth] = period.split('-').map(Number);
    const rows = [];

    for (const raw of Array.isArray(assets) ? assets : []) {
      const status = raw?.status || 'ACTIVE';
      if (status !== 'ACTIVE') continue;

      const purchaseDate = String(raw.purchase_date || raw.purchaseDate || '').slice(0, 10);
      if (!purchaseDate || purchaseDate > monthEnd) continue;

      const lifeMonthsRaw = raw.useful_life_months ?? (raw.useful_life_years != null ? Number(raw.useful_life_years) * 12 : 0);
      const usefulLifeMonths = Math.floor(Number(lifeMonthsRaw) || 0);
      if (usefulLifeMonths <= 0) continue;

      const purchasePrice = Math.max(0, Number(raw.purchase_price ?? raw.purchasePrice) || 0);
      const residualValue = Math.max(0, Number(raw.residual_value ?? raw.residualValue) || 0);
      const depreciableBase = round2(Math.max(0, purchasePrice - residualValue));
      if (depreciableBase <= 0) continue;

      const pYmd = toYmd(purchaseDate);
      if (!pYmd) continue;

      const monthIndex = (pYear - pYmd.y) * 12 + (pMonth - pYmd.m);
      if (monthIndex < 0 || monthIndex >= usefulLifeMonths) continue;

      const regularMonthly = round2(depreciableBase / usefulLifeMonths);
      const accruedBefore = round2(regularMonthly * monthIndex);
      const remaining = round2(Math.max(0, depreciableBase - accruedBefore));
      if (remaining <= 0) continue;

      const isLastMonth = monthIndex === usefulLifeMonths - 1;
      const amount = isLastMonth ? remaining : round2(Math.min(regularMonthly, remaining));
      if (amount <= 0) continue;

      const assetAccount = String(raw.asset_account || defaultAccountForCategory(raw.category) || '1590');
      const depAccount = String(raw.depreciation_account || '4800');

      rows.push({
        assetId: raw.id,
        name: String(raw.name || 'Sachanlage'),
        assetAccount,
        depreciationAccount: depAccount,
        purchaseDate,
        monthNumber: monthIndex + 1,
        usefulLifeMonths,
        amount,
        remainingAfter: round2(Math.max(0, depreciableBase - accruedBefore - amount))
      });
    }

    const total = round2(rows.reduce((s, r) => s + r.amount, 0));
    return { period, monthEnd, rows, total };
  }

  const api = {
    ASSETS_STORAGE_KEY,
    ASSET_CATEGORIES,
    CATEGORY_TO_ACCOUNT,
    VALUATION_MODELS,
    defaultAccountForCategory,
    periodEndDate,
    calculateMonthlyAfaForPeriod,
    monthsBetween,
    calculateAssetValue,
    getTotalAssetsValue,
    summarizeAssets,
    reconcileSubledger,
    warrantyDaysRemaining,
    normalizeAsset,
    migrateAssetsState,
    readAssetsFromStorage,
    writeAssetsToStorage
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FinAssets = api;
})(typeof window !== 'undefined' ? window : globalThis);
