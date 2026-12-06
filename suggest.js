// Stash: Historien- & Logik-Vorschläge für offene 4990-Klärungsbelege (Stufe 1).
// DOM-/netzwerkfrei – im Browser global `FinSuggest`, in Node per require().
(function (root) {
  'use strict';

  const STOP = new Set((
    'amazon paypal klarna stripe adyen sumup zettle mollie dkb sepa lastschrift ueberweisung überweisung ' +
    'kartenzahlung giropay visa debit credit mandat referenz datum iban bic buchung zahlung zahlungen ' +
    'rechnung beleg auftrag empfänger empfaenger verwendungszweck gmbh mbh ohg kg ug ag ltd inc ' +
    'europe deutschland germany berlin muenchen münchen hamburg koeln köln frankfurt ' +
    'und oder mit fuer für von der die das den dem des ein eine einen zum zur beim vom aus'
  ).split(/\s+/));

  const norm = s => String(s || '').toLowerCase().normalize('NFC');

  function tokens(text) {
    const out = new Set();
    for (const t of norm(text).split(/[^\p{L}\p{N}]+/u)) {
      if (t.length >= 4 && !/^\d+$/.test(t) && !STOP.has(t)) out.add(t);
    }
    return [...out];
  }

  function merchantPrefix(name) {
    for (const t of norm(name).split(/[^\p{L}\p{N}]+/u)) {
      if (t.length >= 4 && !/^\d+$/.test(t) && !STOP.has(t)) return t;
    }
    return '';
  }

  const pushMap = (map, key, val) => {
    let arr = map.get(key);
    if (!arr) { arr = []; map.set(key, arr); }
    arr.push(val);
  };

  /**
   * Baut einen Suchindex aus bereits geklärten Belegen.
   * Erwartet Belege mit { merchant_id, fin_merchants: { name }, fin_document_items: [...] }.
   */
  function buildIndex(docs, { summaryIds = new Set(), isPaymentAccount = () => false } = {}) {
    const byMerchant = new Map();
    const byPrefix = new Map();
    const byToken = new Map();
    const byAmount = new Map();

    for (const d of docs || []) {
      if (d.status === 'reversed') continue;
      const mName = d.fin_merchants?.name || '';
      const prefix = merchantPrefix(mName);
      const items = d.fin_document_items || [];
      const bankItem = items.find(i => isPaymentAccount(i.account_id));

      for (const it of items) {
        const accId = String(it.account_id || '');
        if (!accId || accId === '4990' || summaryIds.has(accId) || isPaymentAccount(accId)) continue;
        // Gegenposition: >= 0 ist Ausgang/Aufwand, < 0 ist Eingang/Ertrag
        const dir = Number(it.amount) >= 0 ? 'out' : 'in';
        const entry = {
          account_id: accId,
          cost_object_id: it.cost_object_id || '',
          accrual_months: Math.max(1, Number(it.accrual_months) || 1)
        };

        if (d.merchant_id) pushMap(byMerchant, `${dir}|${d.merchant_id}`, entry);
        if (prefix) pushMap(byPrefix, `${dir}|${prefix}`, entry);

        const text = `${mName} ${it.description || ''} ${bankItem?.description || ''}`;
        for (const tok of tokens(text)) pushMap(byToken, `${dir}|${tok}`, entry);

        const cents = Math.round(Math.abs(Number(it.amount) || 0) * 100);
        if (cents >= 100) pushMap(byAmount, `${dir}|${cents}`, entry);
      }
    }

    return { byMerchant, byPrefix, byToken, byAmount };
  }

  function countByAccount(entries) {
    const counts = new Map();
    for (const e of entries || []) counts.set(e.account_id, (counts.get(e.account_id) || 0) + 1);
    return counts;
  }

  function pickCostObject(entries, accountId, closedCoIds) {
    const coCounts = new Map();
    const accrCounts = new Map();
    for (const e of entries || []) {
      if (e.account_id !== accountId) continue;
      if (e.cost_object_id && !(closedCoIds && closedCoIds.has(e.cost_object_id))) {
        coCounts.set(e.cost_object_id, (coCounts.get(e.cost_object_id) || 0) + 1);
      }
      accrCounts.set(e.accrual_months, (accrCounts.get(e.accrual_months) || 0) + 1);
    }
    const topCo = [...coCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    const topAccr = [...accrCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 1;
    return { cost_object_id: topCo, accrual_months: topAccr };
  }

  /**
   * Schlägt für eine offene 4990-Position Konto + optional Kontierungsobjekt vor.
   * amount = Betrag der Gegenposition (>= 0 Ausgang, < 0 Eingang).
   */
  function suggest({ merchantId = '', merchantName = '', purpose = '', amount = 0, rules = [], closedCoIds = new Set(), validAccountIds = null } = {}, index) {
    if (!index) return null;
    const dir = Number(amount) >= 0 ? 'out' : 'in';
    const scores = new Map();
    const reasons = new Map();
    const coPool = new Map();

    const addScore = (accId, pts, reason, entries = null) => {
      if (!accId || accId === '4990') return;
      if (validAccountIds && !validAccountIds.has(accId)) return;
      scores.set(accId, (scores.get(accId) || 0) + pts);
      if (reason) {
        const list = reasons.get(accId) || [];
        if (!list.includes(reason)) list.push(reason);
        reasons.set(accId, list);
      }
      if (entries) {
        const pool = coPool.get(accId) || [];
        for (const e of entries) if (e.account_id === accId) pool.push(e);
        coPool.set(accId, pool);
      }
    };

    // 1. Exakter Händler in der Historie
    const mEntries = merchantId ? (index.byMerchant.get(`${dir}|${merchantId}`) || []) : [];
    for (const [accId, cnt] of countByAccount(mEntries)) {
      addScore(accId, 12 + Math.min(cnt, 8) * 2, `${cnt}× beim selben Händler`, mEntries);
    }

    // 2. Ähnlicher Händlername (z. B. Filialen wie „REWE ...“)
    const prefix = merchantPrefix(merchantName);
    const pEntries = prefix ? (index.byPrefix.get(`${dir}|${prefix}`) || []) : [];
    if (!mEntries.length && pEntries.length) {
      for (const [accId, cnt] of countByAccount(pEntries)) {
        addScore(accId, 7 + Math.min(cnt, 6), `${cnt}× ähnlicher Händler („${prefix}“)`, pEntries);
      }
    }

    // 3. Stichwortregeln (manuell & gelernt)
    const fullText = `${merchantName} ${purpose}`.trim();
    const low = norm(fullText);
    const toks = tokens(fullText);
    const tokSet = new Set(toks);
    const manualCoAccs = new Set();
    for (const r of rules || []) {
      const kw = norm(r.keyword);
      if (!kw) continue;
      const manual = r.source === 'manual';
      if (!(manual ? low.includes(kw) : tokSet.has(kw))) continue;
      const pts = manual ? 25 : 6 + Math.min(Number(r.hits) || 1, 5);
      addScore(r.account_id, pts, manual ? `Regel „${r.keyword}“` : `Stichwort „${r.keyword}“`);
      if (r.manual_cost_object) manualCoAccs.add(r.account_id);
    }

    // 4. Verwendungszweck-Token-Ähnlichkeit aus der Historie
    const tokCounts = new Map();
    const tokEntriesAll = [];
    for (const tok of tokSet) {
      const entries = index.byToken.get(`${dir}|${tok}`) || [];
      if (!entries.length) continue;
      tokEntriesAll.push(...entries);
      for (const [accId, cnt] of countByAccount(entries)) {
        const prev = tokCounts.get(accId) || { hits: 0, words: [] };
        prev.hits += Math.min(cnt, 3);
        if (!prev.words.includes(tok)) prev.words.push(tok);
        tokCounts.set(accId, prev);
      }
    }
    for (const [accId, info] of tokCounts) {
      const pts = Math.min(18, info.words.length * 4 + info.hits);
      addScore(accId, pts, `ähnlicher Text („${info.words.slice(0, 2).join('“, „')}“)`, tokEntriesAll);
    }

    // 5. Wiederkehrender Betrag
    const cents = Math.round(Math.abs(Number(amount) || 0) * 100);
    const aEntries = cents >= 100 ? (index.byAmount.get(`${dir}|${cents}`) || []) : [];
    for (const [accId, cnt] of countByAccount(aEntries)) {
      if (cnt >= 2 || scores.has(accId)) {
        const eur = (cents / 100).toFixed(2).replace('.', ',') + ' €';
        addScore(accId, 6 + Math.min(cnt, 5) * 2, `gleicher Betrag ${eur} (${cnt}×)`, aEntries);
      }
    }

    const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
    if (!ranked.length || ranked[0][1] < 7) return null;
    if (ranked[1] && ranked[1][1] === ranked[0][1]) return null;

    const bestAcc = ranked[0][0];
    const bestScore = ranked[0][1];
    const coPick = pickCostObject(coPool.get(bestAcc) || [], bestAcc, closedCoIds);
    return {
      account_id: bestAcc,
      cost_object_id: manualCoAccs.has(bestAcc) ? '' : coPick.cost_object_id,
      accrual_months: coPick.accrual_months,
      confidence: bestScore >= 14 ? 'hoch' : 'mittel',
      reasons: (reasons.get(bestAcc) || []).slice(0, 2),
      score: bestScore
    };
  }

  const api = { tokens, merchantPrefix, buildIndex, suggest };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.FinSuggest = api;
})(typeof window !== 'undefined' ? window : globalThis);
