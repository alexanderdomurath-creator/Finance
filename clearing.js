// Stash: DOM-freie Clearing-Logik für 1900 Ember Clearing (1:1, n:1 Sammelausgleich, Differenzen & Index)
// Im Browser global `window.FinClearing`, in Node per require('./clearing.js').
(function (root) {
  'use strict';

  const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100 || 0;

  function normText(s) {
    return String(s || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  function daysDiff(d1, d2) {
    const t1 = Date.parse(String(d1 || '') + 'T00:00:00Z');
    const t2 = Date.parse(String(d2 || '') + 'T00:00:00Z');
    if (!Number.isFinite(t1) || !Number.isFinite(t2)) return Infinity;
    return Math.abs(t1 - t2) / 86400000;
  }

  function getDoc1900Amount(doc) {
    const items = Array.isArray(doc?.fin_document_items) ? doc.fin_document_items : [];
    const items1900 = items.filter(i => String(i.account_id) === '1900');
    if (items1900.length) {
      return r2(Math.abs(items1900.reduce((s, i) => s + (Number(i.amount) || 0), 0)));
    }
    return r2(Math.abs(Number(doc?.total_amount) || 0));
  }

  function computeOpenAmounts(openDocs, clearingLinks = []) {
    const clearedMap = new Map();
    for (const l of clearingLinks || []) {
      if (!l || l.is_reversed) continue;
      const id = String(l.open_document_id || '');
      if (!id) continue;
      clearedMap.set(id, r2((clearedMap.get(id) || 0) + (Number(l.cleared_amount) || 0)));
    }

    const result = new Map();
    for (const doc of openDocs || []) {
      const id = String(doc?.id || '');
      if (!id) continue;
      const originalAmount = getDoc1900Amount(doc);
      const clearedAmount = clearedMap.get(id) || 0;
      const openAmount = r2(Math.max(0, originalAmount - clearedAmount));
      let clearingStatus = doc.status === 'reversed' ? 'reversed' : 'open';
      if (clearingStatus !== 'reversed') {
        if (openAmount <= 0.005 && (clearedAmount > 0.005 || doc.status === 'cleared')) {
          clearingStatus = 'cleared';
        } else if (clearedAmount > 0.005 || doc.status === 'partially_cleared') {
          clearingStatus = 'partially_cleared';
        } else {
          clearingStatus = 'open';
        }
      }
      result.set(id, { originalAmount, clearedAmount, openAmount, clearingStatus });
    }
    return result;
  }

  function merchantMatches(txTextNorm, docMerchantNorm) {
    if (!txTextNorm || !docMerchantNorm || docMerchantNorm.length < 3) return false;
    if (txTextNorm.includes(docMerchantNorm)) return true;
    const words = docMerchantNorm.split(' ').filter(w => w.length >= 4);
    return words.some(w => txTextNorm.includes(w));
  }

  function scoreSingleCandidate(tx, cand) {
    const absBank = r2(Math.abs(Number(tx.amount) || 0));
    const openAmt = cand.openAmount;
    const diff = r2(absBank - openAmt);
    const absDiff = Math.abs(diff);
    const dDiff = daysDiff(tx.postingDate, cand.docDate);
    const txText = normText(`${tx.counterparty || ''} ${tx.purpose || ''}`);
    const sameMerchant = merchantMatches(txText, normText(cand.merchant));

    if (dDiff > 21 && absDiff > 0.05) return null;
    if (absDiff > 1.0 && !(sameMerchant && absBank < openAmt && dDiff <= 14)) return null;

    let score = 0;
    const reasons = [];

    if (absDiff <= 0.01) {
      score += 55;
      reasons.push('Betrag exakt');
    } else if (absDiff <= 0.05) {
      score += 48;
      reasons.push(`Betrag ±${absDiff.toFixed(2)} €`);
    } else if (absDiff <= 1.0) {
      score += 30;
      reasons.push(`Differenz ${diff >= 0 ? '+' : '-'}${absDiff.toFixed(2)} €`);
    } else if (sameMerchant && absBank < openAmt) {
      score += 25;
      reasons.push('Teilzahlung möglich');
    }

    if (dDiff <= 1) {
      score += 25;
      reasons.push('Datum ±1 T.');
    } else if (dDiff <= 4) {
      score += 20;
      reasons.push(`Datum ±${Math.round(dDiff)} T.`);
    } else if (dDiff <= 7) {
      score += 12;
      reasons.push(`Datum ±${Math.round(dDiff)} T.`);
    } else if (dDiff <= 14) {
      score += 5;
      reasons.push(`Datum ±${Math.round(dDiff)} T.`);
    }

    if (sameMerchant) {
      score += 20;
      reasons.push('Händler passt');
    }

    return {
      matchType: '1:1',
      docs: [cand.doc],
      docIds: [cand.id],
      totalOpen: openAmt,
      bankAmount: absBank,
      diff,
      score: Math.min(100, score),
      reasons,
      sameMerchant
    };
  }

  function findBatchCandidates(tx, candidates) {
    const absBank = r2(Math.abs(Number(tx.amount) || 0));
    const txText = normText(`${tx.counterparty || ''} ${tx.purpose || ''}`);
    const pool = candidates
      .filter(c => c.openAmount > 0.005 && c.openAmount < absBank + 0.05 && daysDiff(tx.postingDate, c.docDate) <= 14)
      .slice(0, 12);
    if (pool.length < 2) return [];

    const results = [];
    const n = pool.length;
    const maxMask = 1 << n;
    for (let mask = 3; mask < maxMask; mask++) {
      // Mindestens 2 Belege, maximal 6 Belege pro Sammelausgleich
      let count = 0;
      for (let b = 0; b < n; b++) if (mask & (1 << b)) count++;
      if (count < 2 || count > 6) continue;

      let sum = 0;
      const chosen = [];
      let allSameMerchant = true;
      let maxDays = 0;
      for (let b = 0; b < n; b++) {
        if (!(mask & (1 << b))) continue;
        const c = pool[b];
        sum += c.openAmount;
        chosen.push(c);
        if (!merchantMatches(txText, normText(c.merchant))) allSameMerchant = false;
        const dd = daysDiff(tx.postingDate, c.docDate);
        if (dd > maxDays) maxDays = dd;
      }
      sum = r2(sum);
      const diff = r2(absBank - sum);
      const absDiff = Math.abs(diff);
      if (absDiff > (allSameMerchant ? 0.50 : 0.05)) continue;

      let score = absDiff <= 0.01 ? 55 : (absDiff <= 0.05 ? 48 : 32);
      if (maxDays <= 4) score += 20;
      else if (maxDays <= 7) score += 12;
      else score += 5;
      if (allSameMerchant) score += 20;
      // Leichter Bonus für kompakte Gruppen
      score += Math.max(0, 5 - count);

      const reasons = [
        `Sammelausgleich (${count} Bons = ${sum.toFixed(2)} €)`,
        absDiff <= 0.01 ? 'Summe exakt' : `Diff ${diff >= 0 ? '+' : '-'}${absDiff.toFixed(2)} €`
      ];
      if (allSameMerchant) reasons.push('Händler passt');

      results.push({
        matchType: 'n:1',
        docs: chosen.map(c => c.doc),
        docIds: chosen.map(c => c.id),
        totalOpen: sum,
        bankAmount: absBank,
        diff,
        score: Math.min(100, score),
        reasons,
        sameMerchant: allSameMerchant
      });
    }
    results.sort((a, b) => b.score - a.score || Math.abs(a.diff) - Math.abs(b.diff) || a.docs.length - b.docs.length);
    return results.slice(0, 5);
  }

  function matchCsvRowsToEmber1900(rows, openDocs, clearingLinks = []) {
    const openMap = computeOpenAmounts(openDocs, clearingLinks);
    const candidates = (openDocs || [])
      .map(doc => {
        const info = openMap.get(String(doc.id));
        if (!info || info.openAmount <= 0.005 || info.clearingStatus === 'cleared') return null;
        return {
          id: String(doc.id),
          doc,
          docDate: doc.doc_date || doc.posting_date || '',
          merchant: doc.fin_merchants?.name || '',
          openAmount: info.openAmount,
          originalAmount: info.originalAmount
        };
      })
      .filter(Boolean);

    const out = [];
    for (let rowIndex = 0; rowIndex < (rows || []).length; rowIndex++) {
      const row = rows[rowIndex];
      if (!row || Number(row.amount) >= 0 || !candidates.length) {
        out.push({ rowIndex, row, tier: 'none', best: null, candidates: [] });
        continue;
      }

      const singles = candidates
        .map(c => scoreSingleCandidate(row, c))
        .filter(Boolean)
        .sort((a, b) => b.score - a.score || Math.abs(a.diff) - Math.abs(b.diff));

      const batches = findBatchCandidates(row, candidates);
      const allMatches = [...singles, ...batches].sort((a, b) => {
        // Exakte 1:1 bei gleichem Score vor n:1 bevorzugen
        if (b.score !== a.score) return b.score - a.score;
        if (a.matchType !== b.matchType) return a.matchType === '1:1' ? -1 : 1;
        return Math.abs(a.diff) - Math.abs(b.diff);
      });

      const best = allMatches[0] || null;
      if (!best) {
        out.push({ rowIndex, row, tier: 'none', best: null, candidates: [] });
        continue;
      }

      const ambiguous = singles.length > 1 && singles[0].score >= 70 && (singles[0].score - singles[1].score) <= 5;
      let tier = 'none';
      if (best.score >= 75 && Math.abs(best.diff) <= 0.05 && !ambiguous) {
        tier = 'strong';
      } else if (best.score >= 45) {
        tier = 'possible';
      }

      out.push({
        rowIndex,
        row,
        tier,
        ambiguous,
        best,
        candidates: allMatches.slice(0, 6)
      });
    }
    return out;
  }

  function buildClearingIndex(docs, clearingLinks = []) {
    const docById = new Map((docs || []).map(d => [String(d.id), d]));
    const linksByDocId = new Map();
    const groupsById = new Map();
    const activeLinks = (clearingLinks || []).filter(l => l && !l.is_reversed);

    for (const l of activeLinks) {
      const gid = String(l.clearing_group_id || l.clearing_document_id || l.id);
      const openId = String(l.open_document_id || '');
      const clearId = String(l.clearing_document_id || '');
      if (!openId || !clearId) continue;

      if (!linksByDocId.has(openId)) linksByDocId.set(openId, []);
      linksByDocId.get(openId).push(l);
      if (clearId !== openId) {
        if (!linksByDocId.has(clearId)) linksByDocId.set(clearId, []);
        linksByDocId.get(clearId).push(l);
      }

      let g = groupsById.get(gid);
      if (!g) {
        const clearDoc = docById.get(clearId) || null;
        g = {
          groupId: gid,
          clearingDocId: clearId,
          clearingDoc: clearDoc,
          openDocIds: [],
          openDocs: [],
          links: [],
          totalCleared: 0,
          totalDiff: Number(l.difference_amount) || 0,
          differenceAccountId: l.difference_account_id || null,
          clearingDate: l.clearing_date || clearDoc?.posting_date || '',
          matchSource: l.match_source || 'manual',
          isBatch: false
        };
        groupsById.set(gid, g);
      }
      g.links.push(l);
      g.totalCleared = r2(g.totalCleared + (Number(l.cleared_amount) || 0));
      if (!g.openDocIds.includes(openId)) {
        g.openDocIds.push(openId);
        const od = docById.get(openId);
        if (od) g.openDocs.push(od);
      }
      g.isBatch = g.openDocIds.length > 1;
    }

    const groupOrder = [...groupsById.keys()];
    const groupSeqById = new Map(groupOrder.map((gid, i) => [gid, i + 1]));

    return {
      linksByDocId,
      groupsById,
      groupSeqById,
      activeLinks
    };
  }

  function generateClearingId() {
    if (typeof globalThis !== 'undefined' && typeof globalThis.crypto?.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
  }

  function shortClearingId(id) {
    const s = String(id || '').replace(/-/g, '').trim();
    return s ? s.slice(0, 8).toUpperCase() : '';
  }

  function isLineItemCleared(item) {
    return Boolean(item && item.clearing_id);
  }

  /**
   * Rundungssichere Saldo-Prüfung für markierte OP-Positionen (analog SAP AUGBL).
   * Vorzeichen-Konvention in Stash (Soll = +, Haben = -):
   *   Beispiel: ember-Bon (-93,90 auf 1900) + Bankzahlung (+100,00 auf 1900) => sum = +6,10 €
   *   Um 1900 auf 0,00 € auszugleichen:
   *     - Differenzzeile auf Verrechnungskonto (1900): diffItemAmount = -sum = -6,10 €
   *     - Gegenzeile auf Aufwandskonto (4510 Essen):   diffOffsetAmount = +sum = +6,10 € (Aufwand/Soll)
   */
  function calcClearingBalance(items = []) {
    let sumCents = 0;
    let maxAbsCents = 0;
    for (const it of items || []) {
      const amt = Number(it?.amount) || 0;
      const cents = Math.round(amt * 100);
      sumCents += cents;
      const absC = Math.abs(cents);
      if (absC > maxAbsCents) maxAbsCents = absC;
    }
    const sum = (sumCents / 100) || 0;
    const absDiff = Math.abs(sumCents) / 100;
    const isBalanced = sumCents === 0;
    const diffItemAmount = (-sumCents / 100) || 0;
    const diffOffsetAmount = (sumCents / 100) || 0;
    const pctOfMax = maxAbsCents > 0 ? Math.abs(sumCents) / maxAbsCents : 0;
    const isLargeDiff = !isBalanced && (absDiff > 25 || (maxAbsCents > 0 && pctOfMax > 0.25));
    return {
      sum,
      sumCents,
      isBalanced,
      absDiff,
      diffItemAmount,
      diffOffsetAmount,
      pctOfMax,
      isLargeDiff
    };
  }

  function formatDateDe(iso) {
    const s = String(iso || '').slice(0, 10);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    return m ? `${m[3]}.${m[2]}.${m[1]}` : s;
  }

  function formatSignedEur(val) {
    const n = Math.round((Number(val) || 0) * 100) / 100 || 0;
    const abs = Math.abs(n).toFixed(2).replace('.', ',');
    return `${n >= 0 ? '+' : '-'}${abs} €`;
  }

  /**
   * Formatiert einen einzelnen Gegenbeleg kompakt und null-/undefined-sicher, z. B.:
   *   "EDEKA – Ember-Bon (30.11.2026, -20,12 €)"
   */
  function formatCounterpartRef(peer) {
    if (!peer || typeof peer !== 'object') return '';
    const merchant = String(peer.merchant || '').trim();
    const desc = String(peer.description || '').trim();
    let title = '';
    if (merchant && desc && desc.toLowerCase() !== merchant.toLowerCase() && !desc.toLowerCase().startsWith(merchant.toLowerCase())) {
      const shortDesc = desc.length > 42 ? desc.slice(0, 41).trimEnd() + '…' : desc;
      title = `${merchant} – ${shortDesc}`;
    } else if (merchant) {
      title = merchant;
    } else if (desc) {
      title = desc.length > 42 ? desc.slice(0, 41).trimEnd() + '…' : desc;
    } else {
      title = 'Beleg';
    }
    const meta = [];
    const dateDe = formatDateDe(peer.date || peer.posting_date || peer.doc_date || '');
    if (dateDe) meta.push(dateDe);
    if (peer.amount != null && Number.isFinite(Number(peer.amount))) {
      meta.push(formatSignedEur(peer.amount));
    }
    return meta.length ? `${title} (${meta.join(', ')})` : title;
  }

  /**
   * Ermittelt die Gegenbeleg-Zusammenfassung für einen Posten innerhalb einer Ausgleichsgruppe.
   * Dedupliziert mehrere Positionen desselben Partner-Belegs auf einen Eintrag.
   */
  function buildCounterpartSummary(self, members = []) {
    if (!self || !Array.isArray(members) || !members.length) return null;
    const selfDocId = String(self.docId || self.doc_id || self.document_id || '');
    const selfEntryId = String(self.id || '');
    const byDoc = new Map();
    for (const m of members) {
      if (!m) continue;
      const mDocId = String(m.docId || m.doc_id || m.document_id || '');
      const mEntryId = String(m.id || '');
      if (selfDocId && mDocId && mDocId === selfDocId) continue;
      if (!selfDocId && selfEntryId && mEntryId === selfEntryId) continue;
      const key = mDocId || mEntryId;
      if (!key) continue;
      if (!byDoc.has(key)) {
        byDoc.set(key, {
          docId: mDocId || key,
          merchant: m.merchant || '',
          description: m.description || '',
          date: m.date || m.posting_date || m.doc_date || '',
          amount: Number(m.amount) || 0,
          accountId: m.accountId || m.account_id || '',
          source: m.source || '',
          isDiffDoc: Boolean(m.isDiffDoc || m.source === 'manual_clearing_diff')
        });
      } else {
        const cur = byDoc.get(key);
        cur.amount = r2(cur.amount + (Number(m.amount) || 0));
      }
    }
    const peers = [...byDoc.values()].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    if (!peers.length) return null;
    const refs = peers.map(formatCounterpartRef).filter(Boolean);
    if (!refs.length) return null;
    const isMulti = peers.length > 1;
    return {
      peers,
      label: isMulti ? `Gegenbelege (${peers.length})` : 'Gegenbeleg',
      text: isMulti ? `${refs[0]} + ${peers.length - 1} weitere` : refs[0],
      fullText: refs.join(' · '),
      isMulti,
      primaryPeer: peers[0]
    };
  }

  root.FinClearing = {
    r2,
    getDoc1900Amount,
    computeOpenAmounts,
    matchCsvRowsToEmber1900,
    buildClearingIndex,
    generateClearingId,
    shortClearingId,
    isLineItemCleared,
    calcClearingBalance,
    formatCounterpartRef,
    buildCounterpartSummary
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = root.FinClearing;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
