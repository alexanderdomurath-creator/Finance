// documentLinks.js – DOM-freie Helfer für Beleg-Verknüpfungen, Ursprungssuche & Audit-Metadaten
// Läuft im Browser (window.FinDocLinks) und in Node-Tests (require('./documentLinks.js')).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FinDocLinks = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VALID_LINK_TYPES = new Set(['clearing', 'reference', 'adjustment']);
  const CLEARING_ACCOUNT_PRIORITY = ['1310', '1320', '1300', '1900'];
  const SOFT_WARNING_ACCOUNTS = new Set(['1310', '3900']);

  function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function normalizeLinkType(type) {
    const t = String(type || '').trim().toLowerCase();
    return VALID_LINK_TYPES.has(t) ? t : 'reference';
  }

  function linkTypeLabel(type) {
    const t = normalizeLinkType(type);
    if (t === 'clearing') return 'Ausgleich';
    if (t === 'adjustment') return 'Korrektur';
    return 'Referenz';
  }

  function getDocDate(doc) {
    const s = String(doc?.doc_date || doc?.posting_date || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
  }

  function parseIsoDateMs(iso) {
    const s = String(iso || '').slice(0, 10);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) return NaN;
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }

  function dayDiffAbs(aIso, bIso) {
    const a = parseIsoDateMs(aIso);
    const b = parseIsoDateMs(bIso);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return Infinity;
    return Math.abs(a - b) / 86400000;
  }

  function isReversedDoc(doc) {
    if (!doc) return true;
    const status = String(doc.status || '').toLowerCase();
    return status === 'reversed' || Boolean(doc.reversed_by_doc_id) || Boolean(doc.is_reversed);
  }

  function getDocNumber(doc) {
    if (doc?.doc_number) return String(doc.doc_number).trim();
    const id = String(doc?.id || '');
    return id ? id.slice(0, 8).toUpperCase() : '';
  }

  function getDocAccountAmount(doc, accountId) {
    const target = String(accountId || '');
    if (!target) return 0;
    const items = Array.isArray(doc?.fin_document_items) ? doc.fin_document_items : [];
    let sum = 0;
    let found = false;
    for (const it of items) {
      if (String(it?.account_id || '') === target) {
        sum += Number(it?.amount) || 0;
        found = true;
      }
    }
    return found ? round2(sum) : null;
  }

  function getRelevantClearingAccounts(doc) {
    const items = Array.isArray(doc?.fin_document_items) ? doc.fin_document_items : [];
    const present = new Set(items.map(it => String(it?.account_id || '')).filter(Boolean));
    return CLEARING_ACCOUNT_PRIORITY.filter(acc => present.has(acc));
  }

  function getDocSummaryText(doc) {
    const merchant = String(doc?.fin_merchants?.name || '').trim();
    if (merchant) return merchant;
    const items = Array.isArray(doc?.fin_document_items) ? doc.fin_document_items : [];
    const desc = items.map(it => String(it?.description || '').trim()).find(Boolean);
    return desc || 'Beleg';
  }

  function getDocDisplayAmount(doc, preferredAccountId = null) {
    if (preferredAccountId) {
      const accAmt = getDocAccountAmount(doc, preferredAccountId);
      if (accAmt !== null) return accAmt;
    }
    const total = Number(doc?.total_amount);
    if (Number.isFinite(total) && total !== 0) return round2(total);
    const items = Array.isArray(doc?.fin_document_items) ? doc.fin_document_items : [];
    const pos = items.filter(it => Number(it?.amount) > 0).reduce((s, it) => s + Number(it.amount), 0);
    return round2(pos);
  }

  function shouldSuggestOriginSearch(doc, hasLinks = false) {
    if (!doc || hasLinks || isReversedDoc(doc)) return false;
    if (String(doc.source || '').toLowerCase() === 'manual') return true;
    const items = Array.isArray(doc.fin_document_items) ? doc.fin_document_items : [];
    return items.some(it => String(it?.account_id || '') === '1310');
  }

  function normalizeAmountQuery(q) {
    let s = String(q || '').trim().replace(/[€\s]/g, '');
    if (!s) return null;
    if (!/^[+-]?\d+([.,]\d{1,2})?$/.test(s)) return null;
    s = s.replace(',', '.');
    const n = Number(s);
    return Number.isFinite(n) ? round2(n) : null;
  }

  function formatDateDe(iso) {
    const s = String(iso || '').slice(0, 10);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    return m ? `${m[3]}.${m[2]}.${m[1]}` : s;
  }

  function formatDateTimeDe(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${dd}.${mm}.${yyyy} ${hh}:${mi}`;
  }

  function isoDateLocal(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  function formatAuditMeta(doc) {
    if (!doc) return '';
    const bookingDate = getDocDate(doc);
    const createdIso = isoDateLocal(doc.created_at);
    const updatedIso = isoDateLocal(doc.updated_at);
    const createdMs = doc.created_at ? new Date(doc.created_at).getTime() : NaN;
    const updatedMs = doc.updated_at ? new Date(doc.updated_at).getTime() : NaN;
    const parts = [];

    if (doc.created_at && createdIso && (!bookingDate || createdIso !== bookingDate)) {
      const txt = formatDateTimeDe(doc.created_at);
      if (txt) parts.push(`Erstellt: ${txt}`);
    }
    if (doc.updated_at && Number.isFinite(updatedMs) && (!Number.isFinite(createdMs) || updatedMs - createdMs > 60000)) {
      if (!bookingDate || updatedIso !== bookingDate || (Number.isFinite(createdMs) && updatedMs - createdMs > 60000)) {
        const txt = formatDateTimeDe(doc.updated_at);
        if (txt) parts.push(`Geändert: ${txt}`);
      }
    }
    return parts.join(' · ');
  }

  function isWithinWindow(candDate, targetDate, dayWindow = 90) {
    if (!candDate || !targetDate) return true;
    const candYear = candDate.slice(0, 4);
    const targetYear = targetDate.slice(0, 4);
    if (candYear && targetYear && candYear === targetYear) return true;
    return dayDiffAbs(candDate, targetDate) <= dayWindow;
  }

  /**
   * Sucht Ursprungs-/Ausgleichsbelege für einen Zielbeleg:
   *  1. Exakter Gegenbetrag (candAmt ≈ -targetAmt)
   *  2. 2er-Kombination (a.amt + b.amt ≈ ±targetAmt, z. B. -106,50 + 120,00 = +13,50)
   */
  function findOriginCandidates(targetDoc, allDocs, opts = {}) {
    const dayWindow = Number.isFinite(opts.dayWindow) ? opts.dayWindow : 90;
    const tolerance = Number.isFinite(opts.tolerance) ? opts.tolerance : 0.01;
    const maxExact = Number.isFinite(opts.maxExact) ? opts.maxExact : 15;
    const maxPairs = Number.isFinite(opts.maxPairs) ? opts.maxPairs : 12;
    const excludeIds = opts.excludeIds instanceof Set ? opts.excludeIds : new Set();

    if (!targetDoc || !Array.isArray(allDocs)) {
      return { accountId: null, targetAmount: 0, exact: [], pairs: [] };
    }

    const clearingAccs = Array.isArray(opts.accountIds) && opts.accountIds.length
      ? opts.accountIds.map(String)
      : getRelevantClearingAccounts(targetDoc);

    const accountId = clearingAccs[0] || null;
    if (!accountId) {
      return { accountId: null, targetAmount: 0, exact: [], pairs: [] };
    }

    const targetAmount = getDocAccountAmount(targetDoc, accountId);
    if (targetAmount === null || Math.abs(targetAmount) < 0.005) {
      return { accountId, targetAmount: 0, exact: [], pairs: [] };
    }

    const targetId = String(targetDoc.id || '');
    const targetDate = getDocDate(targetDoc);

    const pool = [];
    for (const d of allDocs) {
      if (!d || isReversedDoc(d)) continue;
      const id = String(d.id || '');
      if (!id || id === targetId || excludeIds.has(id)) continue;
      const amt = getDocAccountAmount(d, accountId);
      if (amt === null || Math.abs(amt) < 0.005) continue;
      const date = getDocDate(d);
      if (!isWithinWindow(date, targetDate, dayWindow)) continue;
      pool.push({
        doc: d,
        id,
        amount: amt,
        date,
        distance: dayDiffAbs(date, targetDate)
      });
    }

    // 1. Exakter Gegenbetrag (Betrag * -1)
    const exact = pool
      .filter(c => Math.abs(c.amount + targetAmount) <= tolerance)
      .sort((a, b) => a.distance - b.distance)
      .slice(0, maxExact)
      .map(c => ({
        doc: c.doc,
        amount: c.amount,
        accountId,
        date: c.date,
        distance: Number.isFinite(c.distance) ? Math.round(c.distance) : null
      }));

    // 2. 2er-Kombination (Paar-Differenz): a + b == +targetAmount oder -targetAmount
    const exactIds = new Set(exact.map(e => String(e.doc.id)));
    const pairPool = pool.filter(c => !exactIds.has(c.id));
    const pairs = [];
    const seenPairs = new Set();

    for (let i = 0; i < pairPool.length; i++) {
      const a = pairPool[i];
      for (let j = i + 1; j < pairPool.length; j++) {
        const b = pairPool[j];
        const sum = round2(a.amount + b.amount);
        const matchesOpposite = Math.abs(sum + targetAmount) <= tolerance;
        const matchesSame = Math.abs(sum - targetAmount) <= tolerance;
        if (!matchesOpposite && !matchesSame) continue;
        // Sinnvolle Differenz-Paare bevorzugen: bei kleinen Zielbeträgen auch gegenläufige Paare
        const key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
        if (seenPairs.has(key)) continue;
        seenPairs.add(key);
        const maxDist = Math.max(a.distance || 0, b.distance || 0);
        const avgDist = ((Number.isFinite(a.distance) ? a.distance : 365) + (Number.isFinite(b.distance) ? b.distance : 365)) / 2;
        pairs.push({
          docs: [a.doc, b.doc],
          amounts: [a.amount, b.amount],
          sum,
          matchKind: matchesOpposite ? 'opposite' : 'same',
          accountId,
          spreadDays: Number.isFinite(maxDist) ? Math.round(maxDist) : null,
          score: avgDist + (matchesOpposite ? 0 : 15)
        });
      }
    }

    pairs.sort((a, b) => a.score - b.score);

    return {
      accountId,
      targetAmount,
      exact,
      pairs: pairs.slice(0, maxPairs)
    };
  }

  function needsContextSoftWarning({ source = '', splits = [], notes = '', hasLinks = false } = {}) {
    if (String(source || '').toLowerCase() !== 'manual') {
      return { warn: false, reason: '' };
    }
    const cleanNote = String(notes || '').trim();
    if (cleanNote || hasLinks) {
      return { warn: false, reason: '' };
    }
    const hitAccounts = (Array.isArray(splits) ? splits : [])
      .map(sp => String(sp?.account_id || '').trim())
      .filter(acc => SOFT_WARNING_ACCOUNTS.has(acc));
    if (!hitAccounts.length) {
      return { warn: false, reason: '' };
    }
    return {
      warn: true,
      reason: 'Keine Notiz oder Referenz hinterlegt – trotzdem buchen?',
      accounts: [...new Set(hitAccounts)]
    };
  }

  function searchLinkCandidates(query, allDocs, opts = {}) {
    const excludeIds = opts.excludeIds instanceof Set ? opts.excludeIds : new Set();
    const limit = Number.isFinite(opts.limit) ? opts.limit : 20;
    const rawQ = String(query || '').trim();
    const q = rawQ.toLowerCase();
    const amtQ = normalizeAmountQuery(rawQ);
    const list = Array.isArray(allDocs) ? allDocs : [];
    const results = [];

    for (const d of list) {
      if (!d || isReversedDoc(d)) continue;
      const id = String(d.id || '');
      if (!id || excludeIds.has(id)) continue;

      if (!q) {
        results.push(d);
        if (results.length >= limit) break;
        continue;
      }

      const docNum = getDocNumber(d).toLowerCase();
      const dateIso = getDocDate(d);
      const dateDe = formatDateDe(dateIso);
      const merchant = String(d.fin_merchants?.name || '').toLowerCase();
      const items = Array.isArray(d.fin_document_items) ? d.fin_document_items : [];
      const desc = items.map(it => String(it?.description || '')).join(' ').toLowerCase();
      const notes = String(d.notes || '').toLowerCase();
      const idLow = id.toLowerCase();

      let hit = docNum.includes(q)
        || idLow.includes(q)
        || merchant.includes(q)
        || desc.includes(q)
        || notes.includes(q)
        || dateIso.includes(q)
        || dateDe.includes(q);

      if (!hit && amtQ !== null) {
        const absQ = Math.abs(amtQ);
        const total = Math.abs(Number(d.total_amount) || 0);
        if (Math.abs(total - absQ) <= 0.01) hit = true;
        else if (items.some(it => Math.abs(Math.abs(Number(it?.amount) || 0) - absQ) <= 0.01)) hit = true;
      }

      if (hit) {
        results.push(d);
        if (results.length >= limit) break;
      }
    }
    return results;
  }

  return {
    VALID_LINK_TYPES,
    CLEARING_ACCOUNT_PRIORITY,
    SOFT_WARNING_ACCOUNTS,
    normalizeLinkType,
    linkTypeLabel,
    getDocDate,
    getDocNumber,
    getDocAccountAmount,
    getRelevantClearingAccounts,
    getDocSummaryText,
    getDocDisplayAmount,
    shouldSuggestOriginSearch,
    formatDateDe,
    formatAuditMeta,
    findOriginCandidates,
    needsContextSoftWarning,
    searchLinkCandidates
  };
}));