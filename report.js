// Stash: reine Auswertungslogik für Dashboard & Reporting (ohne DOM, ohne Netzwerk) – im Browser global `FinReport`, in Node per require().
// Eingabe: Hauptbuch-Belege { posting_date, status, fin_merchants:{name}, fin_document_items:[{account_id, amount}] }
// (Soll = positiv, Haben = negativ). Stornierte Belege (status 'reversed') zählen nie.
(function (root) {
  'use strict';

  const CLEARING_ACCOUNT = '4990';   // Klärungskonto: noch nicht kategorisierte Umsätze
  const EMBER_ACCOUNT = '1900';      // Verrechnung vorerfasster Kassenbons

  const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const pad = n => String(n).padStart(2, '0');

  // ---------- Konten ----------
  /** Kontoart aus account_class, sonst aus der ersten Ziffer (1 Aktiva, 2 Passiva, 3 Ertrag, 4+ Aufwand). */
  function classify(acc) {
    // Eigenkapital / Eröffnungsbilanz (2000) ist Gegenbuchung der Anfangsbestände, kein Fremdkapital: nie ins Nettovermögen einrechnen
    if (String(acc?.id) === '2000' || String(acc?.id) === '2010' || /eigenkapital|eröffnungsbilanz|ergebnisvortrag/i.test(String(acc?.name || ''))) return 'equity';
    const c = String(acc?.account_class || '').toLowerCase();
    if (/income|revenue|ertrag|erlös/.test(c)) return 'income';
    if (/expense|aufwand/.test(c)) return 'expense';
    if (/liab|passiv|verbindl/.test(c)) return 'liability';
    if (/asset|aktiv|vermög/.test(c)) return 'asset';
    if (/equity|eigenkap/.test(c)) return 'equity';
    const d = String(acc?.id || '')[0];
    if (d === '1') return 'asset';
    if (d === '2') return 'liability';
    if (d === '3') return 'income';
    if (d >= '4' && d <= '9') return 'expense';
    return 'other';
  }

  function accountMap(accounts) {
    const m = new Map();
    for (const a of accounts || []) m.set(String(a.id), { id: String(a.id), name: a.name || String(a.id), cls: classify(a), parent: a.parent_id || null });
    return m;
  }

  /** IDs aller Sammelkonten (= Konten, auf die mindestens ein anderes Konto per parent_id zeigt). */
  function summaryAccountIds(accounts) {
    const s = new Set();
    for (const a of accounts || []) if (a.parent_id) s.add(String(a.parent_id));
    return s;
  }

  // DB-Stufen (Deckungsbeitragsrechnung): reine Auswertungsdimension je Konto, unabhängig von der Hierarchie.
  // Nicht aufgeführte Aufwandskonten = DB II; Klärungskonto/Ertragskonten ohne Eintrag = 0.
  const DB_BY_ACCOUNT = {
    '3000': 1, '4310': 1, '4320': 1, '4340': 1, '4710': 1,   // Gehalt, Miete, Strom/Gas, GEZ, Versicherungen
    '4650': 3, '1020': 3, '1110': 3, '1120': 3                // Spenden; Sparen = Umbuchung auf Tagesgeld/Depots
  };
  const DB_NAMES = { 1: 'DB I – Fixe Lebenshaltung', 2: 'DB II – Variable Ausgaben', 3: 'DB III – Sparen & Spenden', 0: 'Ohne DB-Stufe' };
  /** DB-Stufe (1–3) eines Kontos (eigene Zuordnung, sonst die des Oberkontos, sonst DB II für Aufwand), sonst 0. */
  function dbLevel(map, id) {
    const a = map.get(String(id));
    if (!a) return 0;
    if (DB_BY_ACCOUNT[a.id]) return DB_BY_ACCOUNT[a.id];
    if (a.parent && DB_BY_ACCOUNT[a.parent]) return DB_BY_ACCOUNT[a.parent];
    return a.cls === 'expense' && a.id !== '4990' ? 2 : 0;
  }

  function accInfo(map, id) {
    id = String(id);
    return map.get(id) || { id, name: id, cls: classify({ id }), parent: null };
  }

  // ---------- Zeiträume (alles als 'YYYY-MM-DD' / 'YYYY-MM', keine Zeitzonen-Fallen) ----------
  const monthKey = d => String(d).slice(0, 7);

  function addMonths(ym, n) {
    const [y, m] = ym.split('-').map(Number);
    const t = y * 12 + (m - 1) + n;
    return `${Math.floor(t / 12)}-${pad((t % 12) + 1)}`;
  }

  function monthEnd(ym) {
    const [y, m] = ym.split('-').map(Number);
    return `${ym}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
  }

  function monthRange(from, to) { // beide inklusive
    const out = [];
    for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
    return out;
  }

  const MONTH_NAMES = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  const monthLabel = ym => `${MONTH_NAMES[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
  const monthShort = ym => `${MONTH_NAMES[Number(ym.slice(5, 7)) - 1].slice(0, 3)}`;

  /**
   * kind: 'month' | 'quarter' | 'year' | 'last12' | 'all'; anchor: 'YYYY-MM' (bei last12 = letzter Monat).
   * Liefert { kind, anchor, from, to, label, fromMonth, toMonth } (from/to inklusive) – bei 'all' ohne feste Grenzen.
   */
  function periodRange(kind, anchor, minDate) {
    const y = anchor.slice(0, 4);
    if (kind === 'month') return { kind, anchor, from: `${anchor}-01`, to: monthEnd(anchor), label: monthLabel(anchor), fromMonth: anchor, toMonth: anchor };
    if (kind === 'quarter') {
      const q = Math.floor((Number(anchor.slice(5, 7)) - 1) / 3);
      const fm = `${y}-${pad(q * 3 + 1)}`, tm = addMonths(fm, 2);
      return { kind, anchor, from: `${fm}-01`, to: monthEnd(tm), label: `Q${q + 1} ${y}`, fromMonth: fm, toMonth: tm };
    }
    if (kind === 'year') return { kind, anchor, from: `${y}-01-01`, to: `${y}-12-31`, label: y, fromMonth: `${y}-01`, toMonth: `${y}-12` };
    if (kind === 'last12') {
      const fm = addMonths(anchor, -11);
      return { kind, anchor, from: `${fm}-01`, to: monthEnd(anchor), label: `Letzte 12 Monate (bis ${monthLabel(anchor)})`, fromMonth: fm, toMonth: anchor };
    }
    const fm = minDate ? monthKey(minDate) : anchor;
    return { kind: 'all', anchor, from: minDate || `${anchor}-01`, to: monthEnd(anchor), label: 'Gesamter Zeitraum', fromMonth: fm, toMonth: anchor };
  }

  /** Vergleichszeitraum gleicher Länge direkt davor (für „Gesamt“ nicht sinnvoll → null). */
  function previousRange(range) {
    if (range.kind === 'all') return null;
    const len = monthRange(range.fromMonth, range.toMonth).length;
    return periodRange(range.kind === 'last12' ? 'last12' : range.kind, addMonths(range.kind === 'month' || range.kind === 'last12' ? range.anchor : range.fromMonth, -len));
  }

  /** Verschiebt den Anker (für ‹ ›). */
  function shiftAnchor(kind, anchor, dir) {
    const step = { month: 1, quarter: 3, year: 12 }[kind];
    return step ? addMonths(anchor, dir * step) : anchor;
  }

  // ---------- Auswertung ----------
  const isClosingEntry = d => Boolean(d && (d.source === 'year_end_closing' || String(d.doc_type || '').toUpperCase() === 'SV' || String(d.raw_hash || '').startsWith('sv:')));
  const live = docs => (docs || []).filter(d => d && d.status !== 'reversed' && !d.reversed_by_doc_id);
  const operative = docs => live(docs).filter(d => !isClosingEntry(d));
  const inRange = (d, range) => d.posting_date >= range.from && d.posting_date <= range.to;

  /**
   * Normalisiert bekannte Händler-Schreibweisen für die Anzeige & Aggregation
   * (insb. PayPal Europe Rechtsform-Varianten).
   */
  function normalizeMerchantName(name) {
    const raw = String(name ?? '').trim();
    if (!raw) return '(ohne Händler)';
    if (/^paypal\s*(?:\(\s*europe\s*\)|europe(?:\b|$))/i.test(raw)) {
      return 'PayPal (Europe)';
    }
    return raw;
  }

  /**
   * Kennzahlen eines Zeitraums: Einnahmen (Ertragskonten, Haben), Ausgaben (Aufwandskonten, Soll, inkl. Klärungskonto),
   * davon ungeklärt, Saldo, Sparquote, Verteilung nach Konto und Händler.
   */
  function summarize(docs, accounts, range) {
    const map = accounts instanceof Map ? accounts : accountMap(accounts);
    let income = 0, expense = 0, unclear = 0, unclearCount = 0;
    const cat = new Map(), inc = new Map(), mer = new Map();
    const db = { 0: 0, 1: 0, 2: 0, 3: 0 };
    let count = 0;
    for (const d of operative(docs)) {
      if (!inRange(d, range)) continue;
      count++;
      const merchant = normalizeMerchantName(d.fin_merchants?.name);
      let docUnclear = false;
      for (const it of d.fin_document_items || []) {
        const a = accInfo(map, it.account_id), amt = Number(it.amount) || 0;
        if (a.cls === 'expense') {
          expense += amt;
          const lvl = a.id === CLEARING_ACCOUNT ? 0 : dbLevel(map, a.id);
          db[lvl] += amt;
          const c = cat.get(a.id) || { id: a.id, name: a.name, amount: 0, count: 0, db: lvl };
          c.amount += amt; c.count++; cat.set(a.id, c);
          const m = mer.get(merchant) || { name: merchant, amount: 0, count: 0 };
          m.amount += amt; m.count++; mer.set(merchant, m);
          if (a.id === CLEARING_ACCOUNT) { unclear += amt; docUnclear = true; }
        } else if (a.cls === 'income') {
          income -= amt;
          const c = inc.get(a.id) || { id: a.id, name: a.name, amount: 0, count: 0 };
          c.amount -= amt; c.count++; inc.set(a.id, c);
        }
      }
      if (docUnclear) unclearCount++;
    }
    const sortDesc = m => [...m.values()].map(x => ({ ...x, amount: r2(x.amount) })).filter(x => Math.abs(x.amount) >= 0.005).sort((a, b) => b.amount - a.amount);
    income = r2(income); expense = r2(expense);
    const net = r2(income - expense);
    for (const k of Object.keys(db)) db[k] = r2(db[k]);
    // Kaskade: Einnahmen − DB I = DB I, − DB II = DB II, − DB III − ohne Stufe = Rest (= Saldo)
    const cascade = { db1: r2(income - db[1]), db2: r2(income - db[1] - db[2]), rest: net };
    return {
      income, expense, net, docCount: count, db, cascade,
      unclear: r2(unclear), unclearCount,
      savingsRate: income > 0 ? net / income : null,
      byCategory: sortDesc(cat), incomeByCategory: sortDesc(inc), byMerchant: sortDesc(mer)
    };
  }

  /** Einnahmen/Ausgaben je Monat von `fromMonth` bis `toMonth` (inklusive, lückenlos). */
  function monthlySeries(docs, accounts, fromMonth, toMonth) {
    const map = accounts instanceof Map ? accounts : accountMap(accounts);
    const rows = new Map(monthRange(fromMonth, toMonth).map(m => [m, { month: m, income: 0, expense: 0 }]));
    for (const d of operative(docs)) {
      const row = rows.get(monthKey(d.posting_date));
      if (!row) continue;
      for (const it of d.fin_document_items || []) {
        const a = accInfo(map, it.account_id), amt = Number(it.amount) || 0;
        if (a.cls === 'expense') row.expense += amt; else if (a.cls === 'income') row.income -= amt;
      }
    }
    return [...rows.values()].map(r => ({ ...r, income: r2(r.income), expense: r2(r.expense), net: r2(r.income - r.expense) }));
  }

  /** Kontensalden über alle aktiven Belege: { id → Summe }. */
  function balances(docs) {
    const b = new Map();
    for (const d of live(docs)) for (const it of d.fin_document_items || []) {
      b.set(String(it.account_id), (b.get(String(it.account_id)) || 0) + (Number(it.amount) || 0));
    }
    for (const [k, v] of b) b.set(k, r2(v));
    return b;
  }

  const FIXED_ASSET_ID = /^15\d{2}$/;

  /**
   * Nettovermögen aus dem Hauptbuch: Summe der Aktiv- und Passivkonten (Kartenschuld ist negativ).
   * Offene, noch nicht von der Bank abgebuchte Kassenbons (1900, negativ) zählen als Verbindlichkeit mit.
   * Optional: `realAssets` (Array aus fin_assets oder vorab berechneter Gesamtwert) für totalNet.
   * Sachanlagen-Konten (15xx) werden bei `realAssets != null` als Abstimmkonten vom liquiden Vermögen getrennt
   * und nicht doppelt zum Nebenbuch-Zeitwert addiert.
   */
  function netWorth(docs, accounts, realAssets = null) {
    const map = accounts instanceof Map ? accounts : accountMap(accounts);
    let assets = 0, fixedAssets = 0, liabilities = 0;
    for (const [id, v] of balances(docs)) {
      const a = accInfo(map, id);
      if (a.cls === 'asset') {
        assets += v;
        if (FIXED_ASSET_ID.test(String(id))) fixedAssets += v;
      } else if (a.cls === 'liability') liabilities += v;
    }
    if (realAssets == null) {
      return { assets: r2(assets), liabilities: r2(liabilities), net: r2(assets + liabilities) };
    }
    const liquidAssets = r2(assets - fixedAssets);
    const liquidNet = r2(liquidAssets + liabilities);
    let realTotal = 0;
    if (typeof realAssets === 'number' && Number.isFinite(realAssets)) {
      realTotal = r2(Math.max(0, realAssets));
    } else if (Array.isArray(realAssets) && realAssets.length) {
      const FA = root.FinAssets || (typeof require === 'function' ? (() => { try { return require('./assets.js'); } catch { return null; } })() : null);
      if (FA && typeof FA.getTotalAssetsValue === 'function') {
        realTotal = r2(FA.getTotalAssetsValue(realAssets));
      } else if (FA && typeof FA.calculateAssetValue === 'function') {
        realTotal = r2(realAssets.reduce((s, a) => s + FA.calculateAssetValue(a), 0));
      }
    }
    const effectiveReal = realTotal > 0 ? realTotal : r2(fixedAssets);
    return {
      assets: r2(assets),
      liquidAssets,
      fixedAssets: r2(fixedAssets),
      liabilities: r2(liabilities),
      net: liquidNet,
      liquidNet,
      realAssets: realTotal,
      totalNet: r2(liquidNet + effectiveReal)
    };
  }

  const NW_DEFAULT_GROUPS = {
    '1000': 'Bankkonten',
    '1100': 'Depots & Wertpapiere',
    '1200': 'Bargeld',
    '1300': 'Forderungen & Pfandguthaben',
    '1400': 'Vorräte & Sonstiges',
    '1500': 'Sachanlagen',
    '1900': 'Verrechnungskonto / Interim',
    '2100': 'Verbindlichkeiten / Kreditkarte'
  };

  function resolveNwGroupId(acc, map) {
    const id = String(acc.id || '');
    if (acc.parent) return String(acc.parent);
    if (NW_DEFAULT_GROUPS[id]) return id;
    if (/^10\d{2}$/.test(id)) return '1000';
    if (/^11\d{2}$/.test(id)) return '1100';
    if (/^12\d{2}$/.test(id)) return '1200';
    if (/^13\d{2}$/.test(id)) return '1300';
    if (/^14\d{2}$/.test(id)) return '1400';
    if (/^15\d{2}$/.test(id)) return '1500';
    if (id === EMBER_ACCOUNT || /^19\d{2}$/.test(id)) return '1900';
    if (/^21\d{2}$/.test(id)) return '2100';
    return id;
  }

  /**
   * Vollständige Überleitungsrechnung & Konten-Aufschlüsselung für die Kachel „Gesamtvermögen“ / „Nettovermögen“.
   * Nutzt `netWorth(...)` als Single Source of Truth (exakt gleiche Summen, keine Doppelzählung von Sammelkonten).
   */
  function netWorthBreakdown(docs, accounts, realAssets = null, opts = {}) {
    const map = accounts instanceof Map ? accounts : accountMap(accounts);
    const sumIds = summaryAccountIds(accounts instanceof Map ? [...accounts.values()] : (accounts || []));
    const nw = netWorth(docs, map, realAssets);
    const clearing = openClearing(docs);
    const includeReal = opts.includeRealAssets !== undefined
      ? Boolean(opts.includeRealAssets)
      : (realAssets != null && ((nw.realAssets || 0) > 0 || Math.abs(nw.fixedAssets || 0) >= 0.005));

    const stats = new Map(); // id -> { amount, count, lastDate }
    let lastPostingDate = null;
    for (const d of live(docs)) {
      if (d.posting_date && (!lastPostingDate || d.posting_date > lastPostingDate)) lastPostingDate = d.posting_date;
      for (const it of d.fin_document_items || []) {
        const id = String(it.account_id);
        const cur = stats.get(id) || { amount: 0, count: 0, lastDate: null };
        cur.amount += Number(it.amount) || 0;
        cur.count += 1;
        if (d.posting_date && (!cur.lastDate || d.posting_date > cur.lastDate)) cur.lastDate = d.posting_date;
        stats.set(id, cur);
      }
    }
    for (const cur of stats.values()) cur.amount = r2(cur.amount);

    const refDate = opts.asOfDate || lastPostingDate || '';
    const daysBetween = (d1, d2) => {
      if (!d1 || !d2) return 0;
      const t1 = Date.parse(d1 + 'T00:00:00Z'), t2 = Date.parse(d2 + 'T00:00:00Z');
      if (Number.isNaN(t1) || Number.isNaN(t2)) return 0;
      return Math.round((t2 - t1) / 86400000);
    };

    const assetGroupMap = new Map();
    const liabilityGroupMap = new Map();
    const equityRows = [];
    const warnings = [];
    const seenWarn = new Set();
    const pushWarn = (code, severity, accountId, text) => {
      const key = `${code}:${accountId || ''}`;
      if (seenWarn.has(key)) return;
      seenWarn.add(key);
      warnings.push({ code, severity, accountId: accountId || null, text });
    };

    const addToGroup = (targetMap, gId, item) => {
      if (!targetMap.has(gId)) {
        const gAcc = map.get(gId);
        targetMap.set(gId, {
          id: gId,
          name: gAcc?.name || NW_DEFAULT_GROUPS[gId] || gId,
          amount: 0,
          isSynthetic: false,
          children: [],
          warnings: []
        });
      }
      const g = targetMap.get(gId);
      g.amount = r2(g.amount + item.amount);
      g.children.push(item);
      if (item.warnings.length) g.warnings.push(...item.warnings);
    };

    const useRealLedger = realAssets != null && (nw.realAssets || 0) > 0;
    const effectiveReal = realAssets == null
      ? r2(nw.fixedAssets || 0)
      : ((nw.realAssets || 0) > 0 ? nw.realAssets : r2(nw.fixedAssets || 0));

    for (const [id, st] of stats.entries()) {
      const a = accInfo(map, id);
      if (Math.abs(st.amount) < 0.005) continue;
      const isDirectOnSummary = sumIds.has(id);
      const staleDays = refDate && st.lastDate ? daysBetween(st.lastDate, refDate) : 0;
      const itemWarnings = [];

      if (isDirectOnSummary && (a.cls === 'asset' || a.cls === 'liability')) {
        itemWarnings.push('Direktbuchung auf Sammelkonto');
        pushWarn('direct_summary', 'amber', id, `Konto ${id} (${a.name}) ist ein Sammelkonto, enthält aber direkte Buchungen (${st.amount.toFixed(2).replace('.', ',')} €).`);
      }

      if (a.cls === 'equity') {
        equityRows.push({ id, name: a.name, amount: st.amount, count: st.count, lastDate: st.lastDate });
        continue;
      }

      if (a.cls === 'asset') {
        const isFixed = FIXED_ASSET_ID.test(id);
        if (isFixed && (!includeReal || useRealLedger)) {
          continue; // Im Liquiditätsmodus ausgeblendet; bei aktivem Nebenbuch getrennt als Abstimmkonto gezeigt
        }
        if (id === EMBER_ACCOUNT) {
          itemWarnings.push('Interim/Clearing offen');
          pushWarn('clearing_1900', 'amber', id, `Verrechnungskonto ${EMBER_ACCOUNT} (${a.name}) weist einen offenen Saldo auf.`);
        } else if (st.amount < 0) {
          itemWarnings.push('Negativer Aktivsaldo');
          pushWarn('negative_asset', 'amber', id, `Aktivkonto ${id} (${a.name}) ist negativ.`);
        }
        if (staleDays > 90) {
          itemWarnings.push(`Letzte Buchung vor ${staleDays} Tagen`);
        }
        const gId = resolveNwGroupId(a, map);
        addToGroup(assetGroupMap, gId, {
          id,
          name: a.name,
          amount: st.amount,
          count: st.count,
          lastDate: st.lastDate,
          staleDays,
          isDirectOnSummary,
          warnings: itemWarnings
        });
      } else if (a.cls === 'liability') {
        if (st.amount > 0) {
          itemWarnings.push('Positiver Passivsaldo');
          pushWarn('positive_liability', 'amber', id, `Passivkonto ${id} (${a.name}) weist ein Guthaben (positiven Saldo) auf.`);
        }
        if (staleDays > 90) {
          itemWarnings.push(`Letzte Buchung vor ${staleDays} Tagen`);
        }
        const gId = resolveNwGroupId(a, map);
        addToGroup(liabilityGroupMap, gId, {
          id,
          name: a.name,
          amount: st.amount,
          count: st.count,
          lastDate: st.lastDate,
          staleDays,
          isDirectOnSummary,
          warnings: itemWarnings
        });
      }
    }

    if (includeReal && useRealLedger) {
      const realList = Array.isArray(realAssets) ? realAssets : [];
      const diffReal = r2(nw.realAssets - (nw.fixedAssets || 0));
      const realItemWarnings = [];
      if (Math.abs(nw.fixedAssets || 0) >= 0.005 && Math.abs(diffReal) >= 0.01) {
        realItemWarnings.push('Abweichung zum Buchkonto 15xx');
        pushWarn('real_diff', 'info', '1500', `Sachwerte-Nebenbuch weicht um ${diffReal.toFixed(2).replace('.', ',')} € vom Buchkonto 15xx ab.`);
      }
      assetGroupMap.set('1500', {
        id: '1500',
        name: 'Sachwerte (Nebenbuch Zeitwert)',
        amount: r2(nw.realAssets),
        isSynthetic: true,
        fixedBookBalance: r2(nw.fixedAssets || 0),
        valuationDiff: Math.abs(nw.fixedAssets || 0) >= 0.005 ? diffReal : 0,
        children: [{
          id: '1599',
          name: realList.length ? `Sachwerte-Inventar (${realList.length} Position${realList.length === 1 ? '' : 'en'})` : 'Sachwerte-Zeitwert',
          amount: r2(nw.realAssets),
          count: realList.length,
          lastDate: null,
          staleDays: 0,
          isDirectOnSummary: false,
          isRealAssetSummary: true,
          warnings: realItemWarnings
        }],
        warnings: realItemWarnings
      });
    }

    if (clearing.count > 0) {
      pushWarn('clearing_4990', 'amber', CLEARING_ACCOUNT, `${clearing.count} offene Buchung${clearing.count === 1 ? '' : 'en'} auf Klärungskonto ${CLEARING_ACCOUNT} (beeinflussen die GuV-Zuordnung, nicht die Aktiva/Passiva-Bilanz).`);
    }

    const displayAssets = includeReal
      ? r2((realAssets == null ? nw.assets : nw.liquidAssets) + (realAssets == null ? 0 : effectiveReal))
      : r2(realAssets == null ? nw.assets : nw.liquidAssets);
    const displayNet = includeReal
      ? r2(realAssets == null ? nw.net : nw.totalNet)
      : r2(realAssets == null ? nw.net : nw.liquidNet);

    const sortGroups = m => [...m.values()]
      .map(g => ({
        ...g,
        children: [...g.children].sort((a, b) => a.id.localeCompare(b.id)),
        share: displayAssets > 0 ? g.amount / displayAssets : null
      }))
      .sort((a, b) => a.id.localeCompare(b.id));

    const assetGroups = sortGroups(assetGroupMap).map(g => ({
      ...g,
      children: g.children.map(c => ({ ...c, share: displayAssets > 0 ? c.amount / displayAssets : null }))
    }));
    const liabilityGroups = sortGroups(liabilityGroupMap).map(g => ({
      ...g,
      share: displayAssets > 0 ? g.amount / displayAssets : null,
      children: g.children.map(c => ({ ...c, share: displayAssets > 0 ? c.amount / displayAssets : null }))
    }));

    const checkAssets = r2(assetGroups.reduce((s, g) => s + g.amount, 0));
    const checkLiab = r2(liabilityGroups.reduce((s, g) => s + g.amount, 0));
    const subRoundedAssets = Math.round(displayAssets);
    const subRoundedLiab = Math.round(nw.liabilities);
    const subRoundedNet = includeReal && realAssets != null
      ? Math.round(nw.liquidAssets) + Math.round(effectiveReal) + subRoundedLiab
      : Math.round(realAssets == null ? nw.assets : nw.liquidAssets) + subRoundedLiab;
    const roundingDiffSubline = r2(displayNet - subRoundedNet);

    return {
      includeRealAssets: includeReal,
      lastPostingDate,
      clearing,
      reconciliation: {
        assetsTotal: displayAssets,
        liquidAssets: realAssets == null ? nw.assets : nw.liquidAssets,
        fixedAssets: r2(nw.fixedAssets || 0),
        realAssets: r2(nw.realAssets || 0),
        effectiveReal,
        liabilities: nw.liabilities,
        net: displayNet,
        liquidNet: realAssets == null ? nw.net : nw.liquidNet,
        totalNet: realAssets == null ? nw.net : nw.totalNet,
        checkAssets,
        checkLiab,
        diff: r2(displayNet - (checkAssets + checkLiab)),
        subRoundedAssets,
        subRoundedLiab,
        roundingDiffSubline
      },
      assetGroups,
      liabilityGroups,
      equityRows: equityRows.sort((a, b) => a.id.localeCompare(b.id)),
      warnings
    };
  }

  /** Offene Klärungsfälle (alle Zeiträume): Anzahl Belege und Summe auf 4990 (ohne geklärte/ausgeglichene). */
  function openClearing(docs) {
    let count = 0, sum = 0;
    for (const d of live(docs)) {
      if (d.status !== 'open' && d.status !== 'partially_cleared') continue;
      let s = 0, hit = false;
      for (const it of d.fin_document_items || []) {
        if (String(it.account_id) === CLEARING_ACCOUNT && !it.clearing_id) {
          s += Number(it.amount) || 0;
          hit = true;
        }
      }
      if (hit) { count++; sum += s; }
    }
    return { count, sum: r2(sum) };
  }

  /** Konto × Monat-Matrix (Aufwand positiv, Ertrag positiv) für den Monatsbericht. */
  function monthMatrix(docs, accounts, range) {
    const map = accounts instanceof Map ? accounts : accountMap(accounts);
    const months = monthRange(range.fromMonth, range.toMonth);
    const rows = new Map();
    for (const d of operative(docs)) {
      if (!inRange(d, range)) continue;
      const m = monthKey(d.posting_date);
      for (const it of d.fin_document_items || []) {
        const a = accInfo(map, it.account_id);
        if (a.cls !== 'expense' && a.cls !== 'income') continue;
        const amt = (Number(it.amount) || 0) * (a.cls === 'income' ? -1 : 1);
        const r = rows.get(a.id) || { id: a.id, name: a.name, cls: a.cls, db: a.cls === 'expense' && a.id !== CLEARING_ACCOUNT ? dbLevel(map, a.id) : 0, byMonth: {}, total: 0 };
        r.byMonth[m] = (r.byMonth[m] || 0) + amt; r.total += amt; rows.set(a.id, r);
      }
    }
    const list = [...rows.values()].map(r => {
      for (const k of Object.keys(r.byMonth)) r.byMonth[k] = r2(r.byMonth[k]);
      r.total = r2(r.total); return r;
    }).sort((a, b) => (a.cls !== b.cls ? (a.cls === 'income' ? -1 : 1) : (a.db || 9) - (b.db || 9) || a.id.localeCompare(b.id)));
    return { months, rows: list };
  }

  // ---------- Export ----------
  const csvCell = v => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s) && isNaN(Number(s.replace(',', '.')))) s = "'" + s; // Formel-Injektion in Excel verhindern
    return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const num = n => String(r2(n)).replace('.', ',');

  /** Deutsches CSV (Semikolon, Dezimalkomma) – öffnet direkt in Excel. */
  function toCsv(rows) {
    return '﻿' + rows.map(r => r.map(csvCell).join(';')).join('\r\n');
  }

  function monthMatrixCsv(matrix) {
    const head = ['Konto', 'Bezeichnung', 'Art', 'DB-Stufe', ...matrix.months, 'Summe'];
    const dbCol = r => (r.cls === 'income' ? '' : DB_NAMES[r.db].split(' –')[0]);
    const body = matrix.rows.map(r => [r.id, r.name, r.cls === 'income' ? 'Ertrag' : 'Aufwand', dbCol(r), ...matrix.months.map(m => num(r.byMonth[m] || 0)), num(r.total)]);
    const sum = cls => matrix.months.map(m => matrix.rows.filter(r => r.cls === cls).reduce((s, r) => s + (r.byMonth[m] || 0), 0));
    const inc = sum('income'), exp = sum('expense');
    return toCsv([
      head, ...body,
      ['', 'Einnahmen gesamt', '', '', ...inc.map(num), num(inc.reduce((a, b) => a + b, 0))],
      ...[1, 2, 3, 0].filter(l => matrix.rows.some(r => r.cls === 'expense' && r.db === l)).map(l => {
        const v = matrix.months.map(m => matrix.rows.filter(r => r.cls === 'expense' && r.db === l).reduce((s, r) => s + (r.byMonth[m] || 0), 0));
        return ['', 'Summe ' + DB_NAMES[l], '', l ? 'DB ' + 'I'.repeat(l) : '', ...v.map(num), num(v.reduce((a, b) => a + b, 0))];
      }),
      ['', 'Ausgaben gesamt', '', '', ...exp.map(num), num(exp.reduce((a, b) => a + b, 0))],
      ['', 'Saldo', '', '', ...inc.map((v, i) => num(v - exp[i])), num(inc.reduce((a, b) => a + b, 0) - exp.reduce((a, b) => a + b, 0))]
    ]);
  }

  /** Belegliste des Zeitraums: eine Zeile je Beleg mit Händler, Betrag und Gegenkonten. */
  function documentsCsv(docs, accounts, range) {
    const map = accounts instanceof Map ? accounts : accountMap(accounts);
    const rows = [['Buchungsdatum', 'Händler', 'Betrag', 'Status', 'Quelle', 'Konten (Betrag)']];
    const list = live(docs).filter(d => inRange(d, range)).sort((a, b) => a.posting_date.localeCompare(b.posting_date));
    for (const d of list) {
      const pnl = (d.fin_document_items || []).filter(i => ['expense', 'income'].includes(accInfo(map, i.account_id).cls));
      const sign = pnl.reduce((s, i) => s + (accInfo(map, i.account_id).cls === 'income' ? -i.amount : i.amount), 0);
      rows.push([
        d.posting_date, d.fin_merchants?.name || '', num(pnl.length ? sign : d.total_amount || 0), d.status || '', d.source || '',
        (d.fin_document_items || []).map(i => `${i.account_id} ${accInfo(map, i.account_id).name}: ${num(i.amount)}`).join(' | ')
      ]);
    }
    return toCsv(rows);
  }

  // ---------- CO: Soll/Ist je Kontierungsobjekt ----------
  /** Verteilt einen Betrag centgenau auf n Monate (Rest-Cents in die ersten Monate). */
  function spreadAmount(amount, n) {
    n = Math.max(1, Math.floor(Number(n)) || 1);
    const cents = Math.round(Number(amount) * 100), sign = cents < 0 ? -1 : 1, abs = Math.abs(cents);
    const base = Math.floor(abs / n), rest = abs - base * n;
    return Array.from({ length: n }, (_, i) => sign * (base + (i < rest ? 1 : 0)) / 100);
  }

  /**
   * Soll/Ist je Kontierungsobjekt (Kostenstelle / Innenauftrag) für einen Zeitraum.
   * Ist = Aufwandspositionen (Soll positiv), per accrual_months periodengerecht auf Monate verteilt (ab Buchungsmonat).
   * Kostenstelle: Soll = Monatsbudget × Monate des Zeitraums innerhalb der Gültigkeit.
   * Innenauftrag: Vergleich des Gesamt-Ist (alle Zeiten, inkl. noch nicht erreichter Verteilmonate) mit dem Gesamtbudget.
   * Liefert { rows, uncoded } – uncoded = Aufwand im Zeitraum ohne Kontierung.
   */
  function costObjectReport(docs, accounts, objects, range) {
    const map = accounts instanceof Map ? accounts : accountMap(accounts);
    const months = monthRange(range.fromMonth, range.toMonth);
    const inPeriod = new Set(months);
    const byObj = new Map((objects || []).map(o => [o.id, { total: 0, period: 0, byMonth: {}, all: {}, byAcc: {}, count: 0, lastBookingDate: '' }]));
    let uncoded = 0;
    for (const d of operative(docs)) {
      for (const it of d.fin_document_items || []) {
        if (accInfo(map, it.account_id).cls !== 'expense') continue;
        const parts = spreadAmount(it.amount, it.accrual_months);
        const start = monthKey(d.posting_date);
        const agg = it.cost_object_id ? byObj.get(it.cost_object_id) : null;
        if (it.cost_object_id && !agg) continue; // unbekanntes Objekt (gelöscht): ignorieren
        if (agg) { agg.count++; if (d.posting_date && (!agg.lastBookingDate || String(d.posting_date) > agg.lastBookingDate)) agg.lastBookingDate = String(d.posting_date); }
        parts.forEach((p, i) => {
          const m = addMonths(start, i);
          if (agg) {
            agg.total += p;
            agg.byAcc[it.account_id] = r2((agg.byAcc[it.account_id] || 0) + p);
            agg.all[m] = r2((agg.all[m] || 0) + p);
            if (inPeriod.has(m)) { agg.period += p; agg.byMonth[m] = r2((agg.byMonth[m] || 0) + p); }
          } else if (inPeriod.has(m)) uncoded += p;
        });
      }
    }
    // Drilldown: Innenaufträge mit parent_cost_object_id fließen in die Kostenstelle ein (Buchung bleibt einfach, keine Doppelzählung).
    const children = new Map();
    for (const o of objects || []) {
      if (o.type === 'INTERNAL_ORDER' && o.parent_cost_object_id && byObj.has(o.parent_cost_object_id)) {
        if (!children.has(o.parent_cost_object_id)) children.set(o.parent_cost_object_id, []);
        children.get(o.parent_cost_object_id).push(o);
      }
    }
    const rows = (objects || []).map(o => {
      const a = byObj.get(o.id);
      const validMonths = months.filter(m => (!o.valid_from || m >= monthKey(o.valid_from)) && (!o.valid_to || m <= monthKey(o.valid_to)));
      const isCC = o.type === 'COST_CENTER';
      const budget = isCC ? (o.monthly_budget == null ? null : r2(Number(o.monthly_budget) * validMonths.length))
                          : (o.total_budget == null ? null : r2(Number(o.total_budget)));
      // Kostenarten (Gesamt, absteigend) je Objekt – für den Drilldown Kostenstelle -> Innenauftrag -> Kostenart
      const accountsOf = agg => Object.entries(agg.byAcc).map(([id, v]) => ({ id, name: accInfo(map, id).name, ist: r2(v) }))
        .filter(x => Math.abs(x.ist) >= 0.005).sort((x, y) => y.ist - x.ist);
      const kids = (children.get(o.id) || []).map(k => ({ id: k.id, code: k.code, name: k.name, status: k.status, istPeriod: r2(byObj.get(k.id).period), ist: r2(byObj.get(k.id).total), accounts: accountsOf(byObj.get(k.id)) }));
      const byMonth = { ...a.byMonth };
      for (const k of children.get(o.id) || []) for (const [m, v] of Object.entries(byObj.get(k.id).byMonth)) byMonth[m] = r2((byMonth[m] || 0) + v);
      // Jahresbudget (nur Kostenstelle): Ist = Kalenderjahr bis Ende des Zeitraums (inkl. Innenaufträge) gegen das volle Jahresbudget
      const annual = isCC && o.annual_budget != null && o.annual_budget !== '' ? r2(Number(o.annual_budget)) : null;
      let yearIst = null;
      if (annual != null) {
        const yr = range.toMonth.slice(0, 4);
        const sumYear = agg => Object.entries(agg.all).reduce((s, [m, v]) => (m.slice(0, 4) === yr && m <= range.toMonth ? s + v : s), 0);
        yearIst = r2(sumYear(a) + (children.get(o.id) || []).reduce((s, k) => s + sumYear(byObj.get(k.id)), 0));
      }
      const ownPeriod = r2(a.period), childPeriod = r2(kids.reduce((s, k) => s + k.istPeriod, 0));
      const istPeriod = r2(ownPeriod + childPeriod);
      const ist = annual != null ? yearIst : isCC ? istPeriod : r2(a.total);   // Innenauftrag: Gesamt-Ist gegen Gesamtbudget
      const bud = annual != null ? annual : budget;
      return {
        id: o.id, code: o.code, name: o.name, type: o.type, status: o.status, parentId: o.parent_cost_object_id || null,
        ist, istPeriod, ownPeriod, childPeriod, children: kids, accounts: accountsOf(a), budget: bud, diff: bud == null ? null : r2(bud - ist),
        ratio: bud ? ist / bud : null, annual: annual != null, year: range.toMonth.slice(0, 4), count: a.count, lastBookingDate: a.lastBookingDate || '', byMonth
      };
    }).filter(r => r.status !== 'CLOSED' || r.ist !== 0 || r.istPeriod !== 0)
      .sort((a, b) => (a.type === b.type ? a.code.localeCompare(b.code) : a.type === 'COST_CENTER' ? -1 : 1));
    return { rows, uncoded: r2(uncoded) };
  }

  /**
   * Aggregiert importierte Kontoauszugs-Belege nach Jahr, Monat und Zahlungskonto.
   * Ignoriert stornierte Belege (status === 'reversed') und Nicht-Bankimporte (falls source gesetzt und != 'bank_import').
   */
  function importCoverage(docs, paymentAccountIds = []) {
    const paySet = new Set((paymentAccountIds || []).map(String));
    const months = {};        // 'YYYY-MM' -> { total, byAccount: { accId: count } }
    const accountTotals = {}; // accId -> count
    let totalDocs = 0;
    let minYear = null;
    let maxYear = null;

    for (const d of docs || []) {
      if (!d || d.status === 'reversed') continue;
      if (d.source && d.source !== 'bank_import') continue;
      const ym = monthKey(d.posting_date || '');
      if (!/^\d{4}-\d{2}$/.test(ym)) continue;
      const yr = Number(ym.slice(0, 4));
      if (minYear === null || yr < minYear) minYear = yr;
      if (maxYear === null || yr > maxYear) maxYear = yr;

      if (!months[ym]) months[ym] = { total: 0, byAccount: {} };
      months[ym].total += 1;
      totalDocs += 1;

      const docAccs = new Set();
      for (const it of d.fin_document_items || []) {
        const aid = String(it.account_id || '');
        if (!aid) continue;
        if (!paySet.size || paySet.has(aid)) docAccs.add(aid);
      }
      for (const aid of docAccs) {
        months[ym].byAccount[aid] = (months[ym].byAccount[aid] || 0) + 1;
        accountTotals[aid] = (accountTotals[aid] || 0) + 1;
      }
    }

    const years = [];
    if (minYear !== null && maxYear !== null) {
      for (let y = maxYear; y >= minYear; y--) years.push(String(y));
    }
    return { years, months, accountTotals, totalDocs };
  }

  // ---------- CO: Innenaufträge nach Monat/Jahr & Nähe zum Buchungsdatum ----------
  function parseYearMonth(dateStr) {
    const m = /^(\d{4})-(\d{2})/.exec(String(dateStr || '').trim());
    if (!m) return null;
    const year = Number(m[1]), month = Number(m[2]);
    if (month < 1 || month > 12) return null;
    return { year, month, ym: year * 12 + (month - 1), label: `${pad(month)}/${year}` };
  }

  function formatOrderPeriod(co, { numeric = false } = {}) {
    const y = Number(co?.period_year) || 0;
    const m = Number(co?.period_month) || 0;
    if (!y) return '';
    if (m >= 1 && m <= 12) {
      return numeric ? `${pad(m)}/${y}` : `${MONTH_NAMES[m - 1].slice(0, 3)} ${y}`;
    }
    return String(y);
  }

  function orderDateDistance(co, refDate) {
    const ref = parseYearMonth(refDate);
    const hasExplicit = Boolean(co?.period_year);
    const hasValid = Boolean(co?.valid_from || co?.valid_to);
    if (!ref) {
      return { absMonths: Infinity, diffMonths: Infinity, exact: false, near: false, sameYear: false, hasDate: hasExplicit || hasValid };
    }
    if (co?.period_year && co?.period_month) {
      const y = Number(co.period_year), m = Number(co.period_month);
      const coYm = y * 12 + (m - 1);
      const diffMonths = coYm - ref.ym;
      const absMonths = Math.abs(diffMonths);
      return { absMonths, diffMonths, exact: absMonths === 0, near: absMonths <= 2, sameYear: y === ref.year, hasDate: true };
    }
    if (co?.period_year) {
      const y = Number(co.period_year);
      const sameYear = y === ref.year;
      return { absMonths: sameYear ? 6 : Math.abs(y - ref.year) * 12, diffMonths: (y - ref.year) * 12, exact: false, near: false, sameYear, hasDate: true };
    }
    if (hasValid) {
      const from = parseYearMonth(co.valid_from), to = parseYearMonth(co.valid_to);
      if (from && to && ref.ym >= from.ym && ref.ym <= to.ym) {
        return { absMonths: 0, diffMonths: 0, exact: true, near: true, sameYear: true, hasDate: true };
      }
      const distFrom = from ? from.ym - ref.ym : Infinity;
      const distTo = to ? to.ym - ref.ym : Infinity;
      const diffMonths = Math.abs(distFrom) <= Math.abs(distTo) ? distFrom : distTo;
      const absMonths = Math.abs(diffMonths);
      return { absMonths, diffMonths, exact: absMonths === 0, near: absMonths <= 2, sameYear: (from?.year === ref.year || to?.year === ref.year), hasDate: true };
    }
    return { absMonths: Infinity, diffMonths: Infinity, exact: false, near: false, sameYear: false, hasDate: false };
  }

  function sortInternalOrdersByProximity(orders, refDate) {
    const ref = parseYearMonth(refDate);
    return [...(orders || [])].sort((a, b) => {
      if (ref) {
        const da = orderDateDistance(a, refDate);
        const db = orderDateDistance(b, refDate);
        if (da.absMonths !== db.absMonths) return da.absMonths - db.absMonths;
        if (da.hasDate !== db.hasDate) return da.hasDate ? -1 : 1;
      }
      const ya = Number(a.period_year) || 0, yb = Number(b.period_year) || 0;
      if (ya !== yb) return yb - ya;
      const ma = Number(a.period_month) || 0, mb = Number(b.period_month) || 0;
      if (ma !== mb) return mb - ma;
      return String(a.code || '').localeCompare(String(b.code || ''));
    });
  }

  function buildInternalOrderOptions(costObjects, { selectedId = '', parentCcId = '', refDate = '', emptyLabel = 'Kein Innenauftrag', includeAllCc = false, includeClosed = false } = {}) {
    const list = costObjects || [];
    const ccById = new Map(list.filter(c => c.type === 'COST_CENTER').map(c => [c.id, c]));
    const ref = parseYearMonth(refDate);
    const filtered = list.filter(c =>
      c.type === 'INTERNAL_ORDER' &&
      (includeClosed || c.status !== 'CLOSED' || c.id === selectedId) &&
      (includeAllCc || !parentCcId || c.parent_cost_object_id === parentCcId || c.id === selectedId)
    );
    const sorted = sortInternalOrdersByProximity(filtered, refDate);
    const opts = sorted.map(c => {
      const periodShort = formatOrderPeriod(c);
      const periodNum = formatOrderPeriod(c, { numeric: true });
      const d = orderDateDistance(c, refDate);
      const p = orderPeriodYM(c);
      const parent = c.parent_cost_object_id ? ccById.get(c.parent_cost_object_id) : null;
      const isClosed = c.status === 'CLOSED';
      const subParts = [];
      if (periodShort) subParts.push(periodShort);
      if (ref && d.exact && c.period_month) subParts.push('Passender Monat');
      else if (ref && d.near && c.period_month) subParts.push(d.diffMonths < 0 ? `${Math.abs(d.diffMonths)} Mon. vorher` : `${d.diffMonths} Mon. danach`);
      if ((includeAllCc || !parentCcId) && parent) subParts.push(parent.code);
      const group = ref
        ? (d.near ? `In der Nähe (${ref.label})` : d.hasDate ? 'Weitere Aufträge' : 'Ohne Monatsbezug')
        : (c.period_year ? `Jahr ${c.period_year}` : 'Ohne Monatsbezug');
      const statusKey = c.status || 'ACTIVE';
      const statusLabel = statusKey === 'CLOSED' ? 'Abgeschlossen' : statusKey === 'PLANNED' ? 'Geplant' : 'Aktiv';
      return {
        value: c.id,
        label: `${c.code} · ${c.name}${isClosed ? ' (abgeschlossen)' : ''}`,
        sub: subParts.join(' · '),
        search: [periodNum, c.period_year ? `${c.period_year}${c.period_month ? `-${pad(c.period_month)}` : ''}` : '', parent?.name || ''].filter(Boolean).join(' '),
        group,
        ...(isClosed && c.id !== selectedId ? { disabled: true } : {}),
        facets: {
          month: (p.year && p.month)
            ? { value: `${p.year}-${pad(p.month)}`, label: `${MONTH_NAMES[p.month - 1].slice(0, 3)} ${p.year}` }
            : { value: '__none__', label: 'Ohne Monatsbezug' },
          cc: parent
            ? { value: String(parent.id), label: `${parent.code} · ${parent.name}` }
            : { value: '__none__', label: 'Ohne Kostenstelle' },
          year: p.year
            ? { value: String(p.year), label: String(p.year) }
            : { value: '__none__', label: 'Ohne Jahr' },
          status: { value: statusKey, label: statusLabel }
        }
      };
    });
    return [{ value: '', label: emptyLabel }, ...opts];
  }

  function suggestNearbyInternalOrders(costObjects, { refDate = '', parentCcId = '', limit = 3 } = {}) {
    const ref = parseYearMonth(refDate);
    if (!ref) return [];
    const open = (costObjects || []).filter(c =>
      c.type === 'INTERNAL_ORDER' &&
      c.status !== 'CLOSED' &&
      (!parentCcId || c.parent_cost_object_id === parentCcId) &&
      orderDateDistance(c, refDate).near
    );
    return sortInternalOrdersByProximity(open, refDate).slice(0, limit);
  }

  /**
   * Liefert zuletzt genutzte offene Innenaufträge in MRU-Reihenfolge, ohne bereits anderweitig vorgeschlagene IDs.
   */
  function suggestRecentInternalOrders(costObjects, recentIds, { parentCcId = '', excludeIds = [], limit = 3 } = {}) {
    if (!Array.isArray(recentIds) || !recentIds.length) return [];
    const excluded = new Set(excludeIds || []);
    const byId = new Map((costObjects || []).map(c => [c.id, c]));
    const out = [];
    for (const id of recentIds) {
      if (excluded.has(id)) continue;
      const c = byId.get(id);
      if (!c || c.type !== 'INTERNAL_ORDER' || c.status === 'CLOSED') continue;
      if (parentCcId && c.parent_cost_object_id !== parentCcId) continue;
      out.push(c);
      excluded.add(id);
      if (out.length >= limit) break;
    }
    return out;
  }

  function orderPeriodYM(co) {
    const py = Number(co?.period_year) || 0;
    const pm = Number(co?.period_month) || 0;
    if (py >= 1900) {
      return { year: py, month: (pm >= 1 && pm <= 12) ? pm : null, source: 'period' };
    }
    const parsed = parseYearMonth(co?.valid_to || co?.valid_from);
    if (parsed) return { year: parsed.year, month: parsed.month, source: 'valid' };
    return { year: null, month: null, source: 'none' };
  }

  function filterOrdersForBulkClose(costObjects, { year = '', month = '', mode = 'exact', refDate = '', onlyBooked = false, usageMap = null } = {}) {
    const open = (costObjects || []).filter(c => c.type === 'INTERNAL_ORDER' && c.status !== 'CLOSED');
    const ref = parseYearMonth(refDate);
    const getUsage = id => (usageMap instanceof Map ? (usageMap.get(id) || 0) : Number(usageMap?.[id] || 0));
    const filtered = open.filter(co => {
      if (onlyBooked && usageMap && getUsage(co.id) <= 0) return false;
      const p = orderPeriodYM(co);
      if (mode === 'before') {
        if (!ref || p.year == null) return false;
        if (p.month != null) return (p.year * 12 + (p.month - 1)) < ref.ym;
        return p.year < ref.year;
      }
      if (mode === 'expired') {
        return Boolean(co.valid_to && refDate && String(co.valid_to).slice(0, 10) < String(refDate).slice(0, 10));
      }
      if (year === 'none') {
        if (p.year != null) return false;
      } else if (year !== '' && year != null) {
        if (p.year !== Number(year)) return false;
      }
      if (month === 'none') {
        if (p.month != null) return false;
      } else if (month !== '' && month != null) {
        if (p.month !== Number(month)) return false;
      }
      return true;
    });
    return sortInternalOrdersByProximity(filtered, refDate || '');
  }

  function buildBulkCloseSuggestions(costObjects, { refDate = '' } = {}) {
    const ref = parseYearMonth(refDate);
    if (!ref) return [];
    const prevMonth = ref.month === 1 ? 12 : ref.month - 1;
    const prevYear = ref.month === 1 ? ref.year - 1 : ref.year;
    const specs = [
      { id: 'before', mode: 'before', label: 'Abgelaufene Monate', hint: `vor ${MONTH_NAMES[ref.month - 1].slice(0, 3)} ${ref.year}`, year: '', month: '' },
      { id: 'prev_month', mode: 'exact', label: `${MONTH_NAMES[prevMonth - 1].slice(0, 3)} ${prevYear}`, hint: 'Letzter Monat', year: String(prevYear), month: String(prevMonth) },
      { id: 'cur_month', mode: 'exact', label: `${MONTH_NAMES[ref.month - 1].slice(0, 3)} ${ref.year}`, hint: 'Aktueller Monat', year: String(ref.year), month: String(ref.month) },
      { id: 'prev_year', mode: 'exact', label: `Jahr ${ref.year - 1}`, hint: 'Vorjahr', year: String(ref.year - 1), month: '' },
      { id: 'expired', mode: 'expired', label: 'Gültigkeit abgelaufen', hint: 'Gültig bis < heute', year: '', month: '' }
    ];
    return specs.map(s => {
      const matches = filterOrdersForBulkClose(costObjects, { year: s.year, month: s.month, mode: s.mode, refDate });
      return { ...s, ids: matches.map(m => m.id), count: matches.length };
    }).filter(s => s.count > 0);
  }

  /**
   * Gesamtreport nach Kostenarten für einen Zeitraum (inkl. Drilldown auf Kostenstellen & Innenaufträge).
   * Verwendet periodengerechte Verteilung (`spreadAmount`) wie `costObjectReport`.
   */
  function costElementReport(docs, accounts, objects, range) {
    const map = accounts instanceof Map ? accounts : accountMap(accounts);
    const objMap = new Map((objects || []).map(o => [o.id, o]));
    const inPeriod = new Set(monthRange(range.fromMonth, range.toMonth));
    const byAcc = new Map();
    for (const d of operative(docs)) {
      const start = monthKey(d.posting_date);
      for (const it of d.fin_document_items || []) {
        const info = accInfo(map, it.account_id);
        if (info.cls !== 'expense') continue;
        const parts = spreadAmount(it.amount, it.accrual_months);
        let share = 0;
        for (let i = 0; i < parts.length; i++) {
          if (inPeriod.has(addMonths(start, i))) share += parts[i];
        }
        share = r2(share);
        if (Math.abs(share) < 0.005) continue;
        let entry = byAcc.get(info.id);
        if (!entry) {
          const lvl = info.id === CLEARING_ACCOUNT ? 0 : dbLevel(map, info.id);
          entry = { id: info.id, name: info.name, db: lvl, total: 0, coded: 0, uncoded: 0, byObj: new Map() };
          byAcc.set(info.id, entry);
        }
        entry.total = r2(entry.total + share);
        const obj = it.cost_object_id ? objMap.get(it.cost_object_id) : null;
        if (obj) {
          entry.coded = r2(entry.coded + share);
          entry.byObj.set(obj.id, r2((entry.byObj.get(obj.id) || 0) + share));
        } else {
          entry.uncoded = r2(entry.uncoded + share);
        }
      }
    }
    const rows = [...byAcc.values()]
      .filter(e => Math.abs(e.total) >= 0.005)
      .map(e => {
        const objs = [...e.byObj.entries()]
          .map(([id, ist]) => {
            const o = objMap.get(id);
            return { id, code: o.code, name: o.name, type: o.type, parentId: o.parent_cost_object_id || null, ist: r2(ist) };
          })
          .filter(x => Math.abs(x.ist) >= 0.005)
          .sort((a, b) => b.ist - a.ist);
        return { id: e.id, name: e.name, db: e.db, total: e.total, coded: e.coded, uncoded: e.uncoded, objects: objs };
      })
      .sort((a, b) => b.total - a.total);
    return { rows, total: r2(rows.reduce((s, r) => s + r.total, 0)) };
  }

  /**
   * Gewinn- und Verlustrechnung (GuV) für einen Zeitraum `range`:
   * Erträge (Haben positiv) und Aufwendungen (Soll positiv), gruppiert nach Oberkonto (`parent_id`).
   */
  function incomeStatement(docs, accounts, range) {
    const map = accounts instanceof Map ? accounts : accountMap(accounts);
    const sums = new Map();
    let unclear = 0;
    for (const d of operative(docs)) {
      if (range && !inRange(d, range)) continue;
      for (const it of d.fin_document_items || []) {
        const a = accInfo(map, it.account_id);
        const amt = Number(it.amount) || 0;
        if (a.cls !== 'income' && a.cls !== 'expense') continue;
        const val = a.cls === 'income' ? -amt : amt;
        const cur = sums.get(a.id) || { id: a.id, name: a.name, cls: a.cls, parent: a.parent, amount: 0, count: 0 };
        cur.amount += val;
        cur.count++;
        sums.set(a.id, cur);
        if (a.id === CLEARING_ACCOUNT) unclear += amt;
      }
    }
    const buildGroups = (cls) => {
      const rows = [...sums.values()]
        .filter(x => x.cls === cls)
        .map(x => ({ ...x, amount: r2(x.amount) }))
        .filter(x => Math.abs(x.amount) >= 0.005)
        .sort((a, b) => a.id.localeCompare(b.id));
      const groups = new Map();
      for (const r of rows) {
        const pInfo = r.parent ? accInfo(map, r.parent) : null;
        const gId = pInfo ? pInfo.id : r.id;
        const gName = pInfo ? pInfo.name : r.name;
        if (!groups.has(gId)) groups.set(gId, { id: gId, name: gName, amount: 0, children: [] });
        const g = groups.get(gId);
        g.amount = r2(g.amount + r.amount);
        g.children.push(r);
      }
      const list = [...groups.values()].sort((a, b) => a.id.localeCompare(b.id));
      const total = r2(list.reduce((s, g) => s + g.amount, 0));
      return { groups: list, rows, total };
    };
    const inc = buildGroups('income');
    const exp = buildGroups('expense');
    return {
      incomeGroups: inc.groups,
      incomeRows: inc.rows,
      incomeTotal: inc.total,
      expenseGroups: exp.groups,
      expenseRows: exp.rows,
      expenseTotal: exp.total,
      netResult: r2(inc.total - exp.total),
      unclear: r2(unclear)
    };
  }

  /**
   * Bilanz zum Stichtag `asOfDate` ('YYYY-MM-DD', inklusive).
   * Aktiva (Soll positiv), Fremdkapital (Haben positiv), Eigenkapital (2000/equity Haben positiv + kumuliertes Ergebnis).
   * Im Hauptbuch gilt exakt: assetsTotal === passivaTotal (diff === 0).
   */
  function balanceSheet(docs, accounts, asOfDate, realAssets = null) {
    const map = accounts instanceof Map ? accounts : accountMap(accounts);
    const bal = new Map();
    let cumIncome = 0, cumExpense = 0, yearIncome = 0, yearExpense = 0;
    const yearStart = asOfDate ? `${String(asOfDate).slice(0, 4)}-01-01` : '';
    for (const d of live(docs)) {
      if (asOfDate && d.posting_date > asOfDate) continue;
      const inCurYear = !yearStart || d.posting_date >= yearStart;
      for (const it of d.fin_document_items || []) {
        const a = accInfo(map, it.account_id);
        const amt = Number(it.amount) || 0;
        if (a.cls === 'income') {
          cumIncome -= amt;
          if (inCurYear) yearIncome -= amt;
        } else if (a.cls === 'expense') {
          cumExpense += amt;
          if (inCurYear) yearExpense += amt;
        } else if (a.cls === 'asset' || a.cls === 'liability' || a.cls === 'equity') {
          const cur = bal.get(a.id) || { id: a.id, name: a.name, cls: a.cls, parent: a.parent, amount: 0, count: 0 };
          cur.amount += a.cls === 'asset' ? amt : -amt;
          cur.count++;
          bal.set(a.id, cur);
        }
      }
    }
    const buildGroups = (cls, extraRows = []) => {
      const rows = [...bal.values()]
        .filter(x => x.cls === cls)
        .concat(extraRows)
        .map(x => ({ ...x, amount: r2(x.amount) }))
        .filter(x => Math.abs(x.amount) >= 0.005)
        .sort((a, b) => a.id.localeCompare(b.id));
      const groups = new Map();
      for (const r of rows) {
        const pInfo = r.parent ? accInfo(map, r.parent) : null;
        const gId = pInfo ? pInfo.id : r.id;
        const gName = pInfo ? pInfo.name : r.name;
        if (!groups.has(gId)) groups.set(gId, { id: gId, name: gName, amount: 0, children: [] });
        const g = groups.get(gId);
        g.amount = r2(g.amount + r.amount);
        g.children.push(r);
      }
      const list = [...groups.values()].sort((a, b) => a.id.localeCompare(b.id));
      const total = r2(list.reduce((s, g) => s + g.amount, 0));
      return { groups: list, rows, total };
    };

    let revaluationReserve = 0;
    if (realAssets != null) {
      let fixedBook = 0;
      for (const [id, v] of bal) if (v.cls === 'asset' && FIXED_ASSET_ID.test(id)) fixedBook += v.amount;
      let realTotal = 0;
      if (typeof realAssets === 'number' && Number.isFinite(realAssets)) {
        realTotal = r2(Math.max(0, realAssets));
      } else if (Array.isArray(realAssets) && realAssets.length) {
        const FA = root.FinAssets || (typeof require === 'function' ? (() => { try { return require('./assets.js'); } catch { return null; } })() : null);
        if (FA && typeof FA.getTotalAssetsValue === 'function') realTotal = r2(FA.getTotalAssetsValue(realAssets));
        else if (FA && typeof FA.calculateAssetValue === 'function') realTotal = r2(realAssets.reduce((s, a) => s + FA.calculateAssetValue(a), 0));
      }
      if (realTotal > 0) {
        revaluationReserve = r2(realTotal - fixedBook);
        for (const id of [...bal.keys()]) if (bal.get(id).cls === 'asset' && FIXED_ASSET_ID.test(id)) bal.delete(id);
        bal.set('1599', { id: '1599', name: 'Sachwerte (Zeitwert Nebenbuch)', cls: 'asset', parent: null, amount: realTotal, count: 1 });
      }
    }

    const assets = buildGroups('asset');
    const liabilities = buildGroups('liability');
    const equityBase = buildGroups('equity');
    const cumResult = r2(cumIncome - cumExpense);
    const currentYearResult = r2(yearIncome - yearExpense);
    const priorYearsResult = r2(cumResult - currentYearResult);
    const equityTotal = r2(equityBase.total + cumResult + revaluationReserve);
    const passivaTotal = r2(liabilities.total + equityTotal);

    return {
      asOfDate: asOfDate || '',
      assetGroups: assets.groups,
      assetRows: assets.rows,
      assetsTotal: assets.total,
      liabilityGroups: liabilities.groups,
      liabilityRows: liabilities.rows,
      liabilitiesTotal: liabilities.total,
      equityRows: equityBase.rows,
      equityBaseTotal: equityBase.total,
      priorYearsResult,
      currentYearResult,
      cumResult,
      revaluationReserve,
      equityTotal,
      passivaTotal,
      diff: r2(assets.total - passivaTotal)
    };
  }

  /**
   * Kombinierte Total-Cost-Auswertung für einen Innenauftrag (FI-Primärkosten + kalkulatorische Eigenleistung aus time_ledger).
   * Strikt getrennt: Primärkosten stammen ausschließlich aus fin_document_items (Aufwand, Soll positiv, ohne Stornos).
   * Kalkulatorische Eigenleistungen berühren weder GuV, Bilanz noch Cash-Flow.
   * Bestehende Innenaufträge ohne time_ledger-Einträge liefern 0,00 € Eigenleistung.
   */
  function internalOrderTotalCost(docs, accounts, costObject, timeEntries, opts = {}) {
    const map = accounts instanceof Map ? accounts : accountMap(accounts);
    const objId = typeof costObject === 'string' ? null : (costObject?.id || null);
    const orderCode = typeof costObject === 'string' ? costObject : String(costObject?.code || '');
    let primaryCost = 0;
    const byAccountMap = new Map();
    let fiCount = 0;

    if (objId) {
      for (const d of live(docs)) {
        for (const it of d.fin_document_items || []) {
          if (it.cost_object_id !== objId) continue;
          if (accInfo(map, it.account_id).cls !== 'expense') continue;
          const amt = Number(it.amount) || 0;
          primaryCost += amt;
          fiCount += 1;
          const cur = byAccountMap.get(it.account_id) || { id: it.account_id, name: accInfo(map, it.account_id).name, amount: 0 };
          cur.amount = r2(cur.amount + amt);
          byAccountMap.set(it.account_id, cur);
        }
      }
    }
    primaryCost = r2(primaryCost);

    const TL = root.FinTimeLedger || (typeof require === 'function' ? (() => { try { return require('./timeLedger.js'); } catch { return null; } })() : null);
    let imputed;
    if (TL && typeof TL.summarizeByOrder === 'function') {
      imputed = TL.summarizeByOrder(timeEntries || [], orderCode, opts);
    } else {
      const target = String(orderCode || '').trim().toUpperCase();
      const profileFilter = opts.rateProfile && opts.rateProfile !== 'ALL' ? String(opts.rateProfile).toUpperCase() : null;
      const byActivityMap = new Map();
      const byProfile = { OPPORTUNITY: { hours: 0, total: 0, count: 0 }, MARKET_HELPER: { hours: 0, total: 0, count: 0 } };
      const matched = [];
      let hours = 0, totalImputed = 0;
      for (const e of timeEntries || []) {
        if (!e || (target && String(e.internal_order || '').trim().toUpperCase() !== target)) continue;
        const prof = String(e.rate_profile || '').toUpperCase();
        const hrs = Number(e.hours) || 0;
        const tot = e.total_imputed != null && Number.isFinite(Number(e.total_imputed)) ? r2(Number(e.total_imputed)) : r2(hrs * (Number(e.hourly_rate) || 0));
        if (byProfile[prof]) { byProfile[prof].hours = r2(byProfile[prof].hours + hrs); byProfile[prof].total = r2(byProfile[prof].total + tot); byProfile[prof].count += 1; }
        if (profileFilter && prof !== profileFilter) continue;
        matched.push(e);
        hours = r2(hours + hrs);
        totalImputed = r2(totalImputed + tot);
        const act = String(e.activity_type || 'SONSTIGES').trim().toUpperCase();
        const cur = byActivityMap.get(act) || { activity_type: act, label: act, hours: 0, total: 0, count: 0 };
        cur.hours = r2(cur.hours + hrs);
        cur.total = r2(cur.total + tot);
        cur.count += 1;
        byActivityMap.set(act, cur);
      }
      imputed = {
        internalOrder: orderCode,
        rateProfile: profileFilter || 'ALL',
        hours,
        totalImputed,
        count: matched.length,
        byActivity: [...byActivityMap.values()].sort((a, b) => b.total - a.total),
        byProfile,
        entries: matched
      };
    }

    return {
      orderId: objId,
      internalOrder: orderCode,
      rateProfile: imputed.rateProfile,
      primaryCost,
      primaryCount: fiCount,
      primaryByAccount: [...byAccountMap.values()].sort((a, b) => b.amount - a.amount),
      imputed,
      totalCost: r2(primaryCost + imputed.totalImputed)
    };
  }

  // ---------- Launchpad-Helfer: Kostenarten-Cluster, Ember-Klärung, Ø 6 Monate, Object-Page-Drilldown ----------
  const COST_CLUSTERS = [
    { id: 'housing',  label: 'Wohnen / Fix',          color: '#38bdf8' },
    { id: 'mobility', label: 'Mobilität / Unterkunft', color: '#f59e0b' },
    { id: 'food',     label: 'Lebensmittel / Essen',   color: '#10b981' },
    { id: 'leisure',  label: 'Freizeit',               color: '#a78bfa' },
    { id: 'shopping', label: 'Shopping / Sonstiges',   color: '#94a3b8' }
  ];

  function classifyCostCluster(accountId) {
    const id = String(accountId || '');
    if (id === '4100' || id === '4510') return COST_CLUSTERS[2]; // Lebensmittel / Essen
    if (/^43/.test(id)) return COST_CLUSTERS[0];                 // Wohnen / Fix
    if (/^44/.test(id)) return COST_CLUSTERS[1];                 // Mobilität / Unterkunft
    if (/^45/.test(id)) return COST_CLUSTERS[3];                 // Freizeit
    return COST_CLUSTERS[4];                                     // Shopping / Sonstiges
  }

  const isOpen1900Doc = d => Boolean(d && (d.status === 'open' || d.status === 'partially_cleared' || d.source === 'manual_clearing_diff'));

  /** Offene Ember-Verrechnungsposten (alle Zeiträume): konsistent mit der Offenen Postenliste (ohne status=cleared & ohne clearing_id). */
  function openEmberClearing(docs) {
    let count = 0, sum = 0;
    for (const d of live(docs)) {
      if (!isOpen1900Doc(d)) continue;
      let s = 0, hit = false;
      for (const it of d.fin_document_items || []) {
        if (String(it.account_id) === EMBER_ACCOUNT && !it.clearing_id) {
          s += Number(it.amount) || 0;
          hit = true;
        }
      }
      if (hit && Math.abs(s) >= 0.005) { count++; sum += s; }
    }
    return { count, sum: r2(sum) };
  }

  /** Audit-Vergleich für Konto 1900: alte Dashboard-Zählmenge (ohne Status-/AUGBL-Filter) vs. abgestimmte offene Zählmenge. */
  function auditEmberClearing1900(docs) {
    let legacyCount = 0, legacySum = 0;
    const bySource = {}, byStatus = {}, byClearingNull = { isNull: 0, notNull: 0 };
    const legacyDocs = [];
    for (const d of live(docs)) {
      const items1900 = (d.fin_document_items || []).filter(it => String(it.account_id) === EMBER_ACCOUNT);
      if (!items1900.length) continue;
      const amt = r2(items1900.reduce((acc, it) => acc + (Number(it.amount) || 0), 0));
      if (Math.abs(amt) < 0.005) continue;
      legacyCount++;
      legacySum += amt;
      const src = d.source || '(ohne source)';
      const st = d.status || '(ohne status)';
      const allCleared = items1900.every(it => Boolean(it.clearing_id));
      bySource[src] = (bySource[src] || 0) + 1;
      byStatus[st] = (byStatus[st] || 0) + 1;
      if (allCleared) byClearingNull.notNull++;
      else byClearingNull.isNull++;
      legacyDocs.push({
        id: d.id,
        doc_number: d.doc_number || '',
        posting_date: d.posting_date || '',
        source: src,
        status: st,
        clearing_id: items1900.find(it => it.clearing_id)?.clearing_id || null,
        amount: amt
      });
    }
    return {
      legacy: { count: legacyCount, sum: r2(legacySum), docs: legacyDocs },
      open: openEmberClearing(docs),
      bySource,
      byStatus,
      byClearingNull
    };
  }

  /** Stichtags-Nettovermögen (alle aktiven Belege bis inkl. asOfDate). */
  function netWorthAtDate(docs, accounts, asOfDate, realAssets = null) {
    const cut = String(asOfDate || '');
    const filtered = cut ? live(docs).filter(d => String(d.posting_date || '') <= cut) : live(docs);
    return netWorth(filtered, accounts, realAssets);
  }

  /** Ø der letzten N Monate (nur Monate mit Buchungen im Fenster) für die DB-Analytical-Page. */
  function dbAverages(docs, accounts, toMonth, count = 6) {
    const map = accounts instanceof Map ? accounts : accountMap(accounts);
    const n = Math.max(1, Math.min(24, Number(count) || 6));
    const fromMonth = addMonths(toMonth, -(n - 1));
    const months = monthRange(fromMonth, toMonth);
    let activeMonths = 0;
    const sumDb = { 0: 0, 1: 0, 2: 0, 3: 0 };
    let sumInc = 0, sumExp = 0;
    for (const m of months) {
      const s = summarize(docs, map, { from: m + '-01', to: monthEnd(m), fromMonth: m, toMonth: m });
      if (s.docCount > 0 || Math.abs(s.income) >= 0.005 || Math.abs(s.expense) >= 0.005) {
        activeMonths++;
        sumInc += s.income;
        sumExp += s.expense;
        for (const k of [0, 1, 2, 3]) sumDb[k] += s.db[k] || 0;
      }
    }
    const div = activeMonths > 0 ? activeMonths : 1;
    const income = r2(sumInc / div);
    const expense = r2(sumExp / div);
    const db = { 0: r2(sumDb[0] / div), 1: r2(sumDb[1] / div), 2: r2(sumDb[2] / div), 3: r2(sumDb[3] / div) };
    const net = r2(income - expense);
    return {
      monthsUsed: activeMonths,
      income, expense, net, db,
      cascade: { db1: r2(income - db[1]), db2: r2(income - db[1] - db[2]), rest: net }
    };
  }

  /** Aggregiert die Kostenarten eines Objekts (ohne Doppelzählung) in die 5 Kostenarten-Cluster. */
  function costObjectClusters(row, { usePeriod = false } = {}) {
    if (!row) return [];
    const totals = new Map(COST_CLUSTERS.map(c => [c.id, 0]));
    const addAccs = (accs) => {
      for (const a of accs || []) {
        const cl = classifyCostCluster(a.id);
        const val = Number(a.ist) || 0;
        if (val > 0) totals.set(cl.id, r2((totals.get(cl.id) || 0) + val));
      }
    };
    addAccs(row.accounts);
    if (row.type === 'COST_CENTER') {
      for (const kid of row.children || []) addAccs(kid.accounts);
    }
    const sum = r2([...totals.values()].reduce((s, v) => s + v, 0));
    return COST_CLUSTERS
      .map(c => ({ ...c, amount: r2(totals.get(c.id) || 0), share: sum > 0 ? (totals.get(c.id) || 0) / sum : 0 }))
      .filter(c => c.amount >= 0.005);
  }

  /** Detail-Drilldown für ein Kontierungsobjekt: Matrix Kostenart × Monat + Einzelposten (Line Items). */
  function costObjectBreakdown(docs, accounts, objects, targetId, range = null) {
    const map = accounts instanceof Map ? accounts : accountMap(accounts);
    const objMap = new Map((objects || []).map(o => [o.id, o]));
    const target = objMap.get(targetId);
    if (!target) return null;

    const includedIds = new Set([target.id]);
    if (target.type === 'COST_CENTER') {
      for (const o of objects || []) {
        if (o.type === 'INTERNAL_ORDER' && o.parent_cost_object_id === target.id) includedIds.add(o.id);
      }
    }

    const byAcc = new Map();
    const monthSet = new Set();
    const lineItems = [];
    let total = 0, periodTotal = 0;
    const inPeriod = (m) => !range || (m >= range.fromMonth && m <= range.toMonth);

    for (const d of operative(docs)) {
      const start = monthKey(d.posting_date);
      const merchant = d.fin_merchants?.name || '(ohne Händler)';
      for (const it of d.fin_document_items || []) {
        if (!it.cost_object_id || !includedIds.has(it.cost_object_id)) continue;
        const a = accInfo(map, it.account_id);
        if (a.cls !== 'expense') continue;
        const obj = objMap.get(it.cost_object_id);
        const rawAmt = r2(Number(it.amount) || 0);
        const parts = spreadAmount(rawAmt, it.accrual_months);
        total = r2(total + rawAmt);

        let itemHitsPeriod = false;
        parts.forEach((p, i) => {
          const m = addMonths(start, i);
          monthSet.add(m);
          if (inPeriod(m)) { periodTotal = r2(periodTotal + p); itemHitsPeriod = true; }
          if (!byAcc.has(a.id)) {
            byAcc.set(a.id, { accountId: a.id, accountName: a.name, cluster: classifyCostCluster(a.id), byMonth: {}, total: 0 });
          }
          const row = byAcc.get(a.id);
          row.byMonth[m] = r2((row.byMonth[m] || 0) + p);
          row.total = r2(row.total + p);
        });

        lineItems.push({
          docId: d.id,
          postingDate: d.posting_date,
          merchant,
          description: d.description || '',
          accountId: a.id,
          accountName: a.name,
          costObjectId: it.cost_object_id,
          costObjectCode: obj?.code || '',
          costObjectName: obj?.name || '',
          accrualMonths: Math.max(1, Number(it.accrual_months) || 1),
          amount: rawAmt,
          inPeriod: itemHitsPeriod
        });
      }
    }

    const months = [...monthSet].sort().slice(-12);
    const matrix = [...byAcc.values()]
      .filter(r => Math.abs(r.total) >= 0.005)
      .sort((a, b) => b.total - a.total);
    lineItems.sort((a, b) => String(b.postingDate || '').localeCompare(String(a.postingDate || '')) || (Math.abs(b.amount) - Math.abs(a.amount)));

    return {
      object: target,
      includedCount: includedIds.size,
      total,
      periodTotal,
      months,
      matrix,
      lineItems
    };
  }

  /**
   * Analyse-Daten für die Innenaufträge-Detailansicht (kein Status-/is_active-Filter).
   * Sortiert dynamisch nach Betrag, Aktualität (MAX(posting_date)), Buchungsanzahl oder Name.
   * Aggregiert Kostenarten ohne Doppelzählung (nur bebuchbare Unterkonten zählen; Oberkonten summieren ihre Kinder).
   */
  function internalOrderAnalysis(docs, accounts, objects, opts = {}) {
    const map = accounts instanceof Map ? accounts : accountMap(accounts);
    const yearFilter = String(opts.year || '').trim();
    const search = String(opts.search || '').trim().toLowerCase();
    const sortKey = String(opts.sort || 'amount_desc');
    const summaryIds = new Set();
    for (const a of map.values()) if (a.parent) summaryIds.add(String(a.parent));

    const objList = objects || [];
    const ccMap = new Map(objList.filter(o => o.type === 'COST_CENTER').map(o => [o.id, o]));
    const ioList = objList.filter(o => o.type === 'INTERNAL_ORDER');
    const ioSet = new Set(ioList.map(o => o.id));
    const ccPalette = ['#38bdf8', '#10b981', '#f59e0b', '#a78bfa', '#fb7185', '#22d3ee', '#fb923c', '#818cf8'];
    const ccColorMap = new Map();
    [...ccMap.keys()].sort().forEach((id, idx) => ccColorMap.set(id, ccPalette[idx % ccPalette.length]));

    const aggByIo = new Map(ioList.map(o => [o.id, {
      obj: o,
      totalAmount: 0,
      count: 0,
      lastBookingDate: '',
      byCluster: new Map(COST_CLUSTERS.map(c => [c.id, 0])),
      byParent: new Map(),
      lineItems: []
    }]));

    const yearSet = new Set();

    for (const d of operative(docs)) {
      const pDate = String(d.posting_date || '');
      const docYear = pDate.slice(0, 4);
      const merchant = d.fin_merchants?.name || '(ohne Händler)';
      const desc = d.description || '';
      for (const it of d.fin_document_items || []) {
        if (!it.cost_object_id || !ioSet.has(it.cost_object_id)) continue;
        const accId = String(it.account_id || '');
        if (summaryIds.has(accId)) continue; // Sammelkonten nie doppelt zählen
        const a = accInfo(map, accId);
        if (a.cls !== 'expense') continue;
        if (/^\d{4}$/.test(docYear)) yearSet.add(docYear);
        if (yearFilter && docYear !== yearFilter) continue;

        const agg = aggByIo.get(it.cost_object_id);
        const amt = r2(Number(it.amount) || 0);
        agg.totalAmount = r2(agg.totalAmount + amt);
        agg.count += 1;
        if (pDate && (!agg.lastBookingDate || pDate > agg.lastBookingDate)) agg.lastBookingDate = pDate;

        const cl = classifyCostCluster(accId);
        if (amt > 0) agg.byCluster.set(cl.id, r2((agg.byCluster.get(cl.id) || 0) + amt));

        const pInfo = a.parent ? accInfo(map, a.parent) : a;
        const pId = pInfo.id;
        const pName = pInfo.name;
        const pCluster = classifyCostCluster(pId !== accId ? pId : accId);
        let pGroup = agg.byParent.get(pId);
        if (!pGroup) {
          pGroup = { id: pId, name: pName, color: pCluster.color, amount: 0, count: 0, childrenMap: new Map() };
          agg.byParent.set(pId, pGroup);
        }
        pGroup.amount = r2(pGroup.amount + amt);
        pGroup.count += 1;
        let ch = pGroup.childrenMap.get(accId);
        if (!ch) {
          ch = { id: accId, name: a.name, color: cl.color, amount: 0, count: 0 };
          pGroup.childrenMap.set(accId, ch);
        }
        ch.amount = r2(ch.amount + amt);
        ch.count += 1;

        const parentCc = agg.obj.parent_cost_object_id ? ccMap.get(agg.obj.parent_cost_object_id) : null;
        agg.lineItems.push({
          docId: d.id,
          postingDate: pDate,
          merchant,
          description: desc,
          accountId: accId,
          accountName: a.name,
          parentAccountId: pId,
          parentAccountName: pName,
          costCenterId: parentCc?.id || '',
          costCenterCode: parentCc?.code || '',
          costCenterName: parentCc?.name || '',
          accrualMonths: Math.max(1, Number(it.accrual_months) || 1),
          amount: amt
        });
      }
    }

    let rows = [];
    for (const agg of aggByIo.values()) {
      if (agg.count === 0) continue;
      const o = agg.obj;
      const parentCc = o.parent_cost_object_id ? ccMap.get(o.parent_cost_object_id) : null;
      const totalPos = agg.totalAmount > 0 ? agg.totalAmount : 0;

      const byCluster = COST_CLUSTERS
        .map(c => {
          const amount = r2(agg.byCluster.get(c.id) || 0);
          return { ...c, amount, share: totalPos > 0 ? amount / totalPos : 0 };
        })
        .filter(c => c.amount >= 0.005)
        .sort((a, b) => b.amount - a.amount);

      const byParentAccount = [...agg.byParent.values()]
        .map(p => ({
          id: p.id,
          name: p.name,
          color: p.color,
          amount: r2(p.amount),
          count: p.count,
          share: totalPos > 0 ? r2(p.amount) / totalPos : 0,
          children: [...p.childrenMap.values()]
            .map(ch => ({ ...ch, amount: r2(ch.amount), share: totalPos > 0 ? r2(ch.amount) / totalPos : 0 }))
            .filter(ch => Math.abs(ch.amount) >= 0.005)
            .sort((a, b) => b.amount - a.amount)
        }))
        .filter(p => Math.abs(p.amount) >= 0.005)
        .sort((a, b) => b.amount - a.amount);

      const byCostCenter = parentCc
        ? [{ id: parentCc.id, label: `${parentCc.code ? parentCc.code + ' · ' : ''}${parentCc.name}`, color: ccColorMap.get(parentCc.id) || '#38bdf8', amount: Math.max(0, agg.totalAmount), share: 1 }]
        : [{ id: '__none__', label: 'Ohne Kostenstelle', color: '#64748b', amount: Math.max(0, agg.totalAmount), share: 1 }];

      agg.lineItems.sort((a, b) => b.postingDate.localeCompare(a.postingDate) || (Math.abs(b.amount) - Math.abs(a.amount)));

      rows.push({
        id: o.id,
        code: o.code || '',
        name: o.name || '',
        status: o.status || '',
        parentId: parentCc?.id || '',
        parentCode: parentCc?.code || '',
        parentName: parentCc?.name || '',
        totalAmount: r2(agg.totalAmount),
        count: agg.count,
        lastBookingDate: agg.lastBookingDate,
        byCluster,
        byParentAccount,
        byCostCenter,
        lineItems: agg.lineItems
      });
    }

    if (search) {
      rows = rows.filter(r =>
        r.name.toLowerCase().includes(search) ||
        r.code.toLowerCase().includes(search) ||
        r.parentName.toLowerCase().includes(search) ||
        r.parentCode.toLowerCase().includes(search)
      );
    }

    const cmpRecent = (a, b) => (b.lastBookingDate || '').localeCompare(a.lastBookingDate || '');
    const cmpAmtDesc = (a, b) => b.totalAmount - a.totalAmount;
    switch (sortKey) {
      case 'amount_asc':
        rows.sort((a, b) => (a.totalAmount - b.totalAmount) || cmpRecent(a, b));
        break;
      case 'recent':
        rows.sort((a, b) => cmpRecent(a, b) || cmpAmtDesc(a, b));
        break;
      case 'count_desc':
        rows.sort((a, b) => (b.count - a.count) || cmpAmtDesc(a, b));
        break;
      case 'name_asc':
        rows.sort((a, b) => a.name.localeCompare(b.name, 'de') || cmpAmtDesc(a, b));
        break;
      case 'amount_desc':
      default:
        rows.sort((a, b) => cmpAmtDesc(a, b) || cmpRecent(a, b));
        break;
    }

    const maxAmount = rows.length ? Math.max(1, ...rows.map(r => Math.max(0, r.totalAmount))) : 1;
    const totalSum = r2(rows.reduce((s, r) => s + r.totalAmount, 0));
    const years = [...yearSet].sort((a, b) => b.localeCompare(a));

    return { rows, years, maxAmount, totalSum, count: rows.length };
  }

  const api = {
    spreadAmount, costObjectReport, costElementReport, internalOrderTotalCost, importCoverage,
    formatOrderPeriod, orderDateDistance, sortInternalOrdersByProximity, buildInternalOrderOptions, suggestNearbyInternalOrders, suggestRecentInternalOrders,
    orderPeriodYM, filterOrdersForBulkClose, buildBulkCloseSuggestions,
    COST_CLUSTERS, classifyCostCluster, openEmberClearing, auditEmberClearing1900, netWorthAtDate, dbAverages, costObjectClusters, costObjectBreakdown, internalOrderAnalysis,
    CLEARING_ACCOUNT, EMBER_ACCOUNT, DB_NAMES, dbLevel, classify, accountMap, summaryAccountIds, normalizeMerchantName, periodRange, previousRange, shiftAnchor, addMonths, monthRange, monthLabel, monthShort,
    isClosingEntry, summarize, monthlySeries, balances, netWorth, netWorthBreakdown, openClearing, monthMatrix, incomeStatement, balanceSheet, toCsv, monthMatrixCsv, documentsCsv
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.FinReport = api;
})(typeof window !== 'undefined' ? window : globalThis);
