// ovpConfig.js – Getrennte Desktop-/Mobile-Konfiguration für die SAP Fiori Overview Page (OVP).
// DOM-frei (UMD/CommonJS): im Browser über window.FinOvpConfig, in Node über require('./ovpConfig.js').
(function (root) {
  'use strict';

  const STORAGE_KEYS = {
    desktop: 'stash_ovp_config_desktop',
    mobile: 'stash_ovp_config_mobile'
  };

  /** Vollständiges Karten-Inventar der OVP mit eindeutiger cardId. */
  const OVP_CARDS = [
    { id: 'net-worth',           title: 'Nettovermögen & Periode',       desc: 'Vermögen, Vormonats-Delta, Einnahmen/Ausgaben/Saldo', target: 'wealth' },
    { id: 'contribution-margin', title: 'Deckungsbeitragsrechnung (DB)', desc: 'Einnahmen, DB I, DB II und Rest / DB III',            target: 'db' },
    { id: 'monthly-flow',        title: 'Einnahmen & Ausgaben',          desc: 'Monatsvergleich inkl. 3M-Mini-Trend',                 target: 'monthly' },
    { id: 'clearing',            title: 'Offene Klärungsposten',         desc: 'Action-Tile für Konto 4990 & 1900 (Ember)',           target: 'clearing' },
    { id: 'orders-costcenters',  title: 'Aufträge & Kostenstellen',      desc: 'Stacked Bars nach Kostenarten-Clustern',              target: 'cost_objects' },
    { id: 'cost-types',          title: 'Kostenarten',                   desc: 'Top-Ausgabenkonten mit Anteil & Betrag',              target: 'more:cat' },
    { id: 'carbon-ledger',       title: 'CO₂e-Fußabdruck',               desc: 'Emissionen nach Sektor aus dem CO₂e-Hauptbuch',       target: 'tab:co2' },
    { id: 'top-merchants',       title: 'Top-Händler',                   desc: 'Wichtigste Zahlungsempfänger im Zeitraum',            target: 'more:merchants' },
    { id: 'income',              title: 'Einnahmen',                     desc: 'Aufschlüsselung nach Ertragskonten (3xxx)',           target: 'more:income' },
    { id: 'equipment-tco',       title: 'Equipment / TCO',               desc: 'Top-Assets mit laufenden Gesamtkosten',               target: 'more:equipment' },
    { id: 'balances',            title: 'Kontostände',                   desc: 'Liquide Konten & Kreditkarte (aktueller Saldo)',      target: 'more:accounts' },
    { id: 'actions-export',      title: 'Export & Aktionen',             desc: 'CSV-Exporte und Schnellzugriff zum Aktualisieren',    target: 'more:export' }
  ];

  const VALID_IDS = OVP_CARDS.map(c => c.id);
  const VALID_SET = new Set(VALID_IDS);

  const DEFAULT_CONFIGS = {
    desktop: { order: [...VALID_IDS], hidden: ['equipment-tco'] },
    mobile:  {
      order: [
        'clearing',
        'net-worth',
        'contribution-margin',
        'monthly-flow',
        'orders-costcenters',
        'cost-types',
        'carbon-ledger',
        'top-merchants',
        'balances',
        'income',
        'equipment-tco',
        'actions-export'
      ],
      hidden: ['equipment-tco']
    }
  };

  function getProfile(isMobile) {
    return isMobile ? 'mobile' : 'desktop';
  }

  /**
   * Normalisiert eine gespeicherte Config vorwärtskompatibel:
   * - Unbekannte/veraltete IDs entfernen
   * - Doppelte IDs entfernen
   * - Neu hinzugekommene Karten-IDs sichtbar ans Ende anhängen
   */
  function normalizeOvpConfig(raw, profile = 'desktop') {
    const def = DEFAULT_CONFIGS[profile] || DEFAULT_CONFIGS.desktop;
    const seen = new Set();
    const order = [];

    if (raw && Array.isArray(raw.order)) {
      for (const id of raw.order) {
        const s = String(id || '');
        if (VALID_SET.has(s) && !seen.has(s)) {
          seen.add(s);
          order.push(s);
        }
      }
    }
    for (const id of def.order) {
      if (!seen.has(id)) {
        seen.add(id);
        order.push(id);
      }
    }

    const hiddenSet = new Set();
    if (raw && Array.isArray(raw.hidden)) {
      for (const id of raw.hidden) {
        const s = String(id || '');
        if (VALID_SET.has(s)) hiddenSet.add(s);
      }
    } else if (Array.isArray(def.hidden)) {
      for (const id of def.hidden) {
        if (VALID_SET.has(id)) hiddenSet.add(id);
      }
    }

    return { order, hidden: [...hiddenSet] };
  }

  function loadOvpConfig(profile = 'desktop', storage = (typeof localStorage !== 'undefined' ? localStorage : null)) {
    const key = STORAGE_KEYS[profile] || STORAGE_KEYS.desktop;
    if (!storage) return normalizeOvpConfig(null, profile);
    try {
      const text = storage.getItem(key);
      if (!text) return normalizeOvpConfig(null, profile);
      return normalizeOvpConfig(JSON.parse(text), profile);
    } catch {
      return normalizeOvpConfig(null, profile);
    }
  }

  function saveOvpConfig(profile, config, storage = (typeof localStorage !== 'undefined' ? localStorage : null)) {
    const key = STORAGE_KEYS[profile] || STORAGE_KEYS.desktop;
    const clean = normalizeOvpConfig(config, profile);
    if (storage) {
      try { storage.setItem(key, JSON.stringify(clean)); } catch {}
    }
    return clean;
  }

  function resetOvpConfig(profile, storage = (typeof localStorage !== 'undefined' ? localStorage : null)) {
    const def = DEFAULT_CONFIGS[profile] || DEFAULT_CONFIGS.desktop;
    const clean = { order: [...def.order], hidden: [...def.hidden] };
    return saveOvpConfig(profile, clean, storage);
  }

  function toggleCardVisibility(config, cardId, visible, profile = 'desktop') {
    const clean = normalizeOvpConfig(config, profile);
    const hidden = new Set(clean.hidden);
    if (visible) hidden.delete(cardId);
    else if (VALID_SET.has(cardId)) hidden.add(cardId);
    return { order: clean.order, hidden: [...hidden] };
  }

  /** Verschiebt draggedId im order-Array an die Position von targetId (vor oder nach). */
  function moveCardOrder(config, draggedId, targetId, insertAfter = false, profile = 'desktop') {
    const clean = normalizeOvpConfig(config, profile);
    if (!draggedId || !targetId || draggedId === targetId) return clean;
    const order = clean.order.filter(id => id !== draggedId);
    const targetIdx = order.indexOf(targetId);
    if (targetIdx === -1) return clean;
    order.splice(insertAfter ? targetIdx + 1 : targetIdx, 0, draggedId);
    return { order, hidden: clean.hidden };
  }

  const api = {
    STORAGE_KEYS,
    OVP_CARDS,
    DEFAULT_CONFIGS,
    getProfile,
    normalizeOvpConfig,
    loadOvpConfig,
    saveOvpConfig,
    resetOvpConfig,
    toggleCardVisibility,
    moveCardOrder
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FinOvpConfig = api;
})(typeof window !== 'undefined' ? window : globalThis);
