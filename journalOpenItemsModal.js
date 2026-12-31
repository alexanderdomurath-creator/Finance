// journalOpenItemsModal.js – Offene Postenliste (Klärung 4990, Ember 1900, Forderungen 1310, Pfand 1320, Verbindl. 2120)
// Inkl. revisionssicherem Postenausgleich (clearing_id / cleared_at, SAP AUGBL/AUGDT),
// Ein-Klick-Differenzbuchung (z. B. Trinkgeld auf 4510 – Essen) & Ausgleich-Rücknahme (FBRA).
import { bindRowSplitDelegation } from './journalSplitModal.js?v=20261231-008';
import { confirmDialog } from './confirmDialog.js?v=20261231-008';
import { formatSupabaseError } from './ledger.js?v=20261231-008';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CATEGORIES = [
  { key: 'all', label: 'Alle' },
  { key: '4990', label: 'Klärung 4990', accountIds: ['4990'] },
  { key: '1900', label: 'Ember 1900', accountIds: ['1900'] },
  { key: 'clearing1900', label: 'Verrechnung 1900', accountIds: ['1900'] },
  { key: '1310', label: 'Forderungen 1310', accountIds: ['1310', '1300'] },
  { key: '1320', label: 'Pfand 1320', accountIds: ['1320'] },
  { key: '2120', label: 'Verbindl. 2120', accountIds: ['2120'] },
  { key: 'audit1900', label: 'Dashboard-Zählmenge 1900', accountIds: ['1900'] },
  { key: 'other', label: 'Sonstige' }
];

const BADGE_STYLE = {
  '4990': 'background:rgba(234,179,8,0.14);color:#fde047;border-color:rgba(234,179,8,0.32);',
  '1900': 'background:linear-gradient(135deg,rgba(249,115,22,0.20),rgba(245,158,11,0.16));color:#fdba74;border-color:rgba(249,115,22,0.40);',
  clearing1900: 'background:rgba(56,189,248,0.14);color:#7dd3fc;border-color:rgba(56,189,248,0.32);',
  '1310': 'background:rgba(16,185,129,0.14);color:#6ee7b7;border-color:rgba(16,185,129,0.32);',
  '1320': 'background:rgba(20,184,166,0.14);color:#5eead4;border-color:rgba(20,184,166,0.32);',
  '2120': 'background:rgba(168,85,247,0.14);color:#d8b4fe;border-color:rgba(168,85,247,0.34);',
  other: 'background:rgba(63,63,70,0.4);color:#d4d4d8;border-color:rgba(82,82,91,0.45);'
};

const RECLASSIFY_TARGETS = [
  { accountId: '1900', label: 'Verrechnung 1900', hint: 'Für Gegenbuchungen zu Ember-Kassenbons (ausgleichbar)' },
  { accountId: '4990', label: 'Klärung 4990', hint: 'Zur späteren Kategorisierung im Journal' },
  { accountId: '1310', label: 'Forderungen 1310', hint: 'Auslagen / Splitwise (ausgleichbar)' },
  { accountId: '1320', label: 'Pfand 1320', hint: 'Pfandguthaben (ausgleichbar)' },
  { accountId: '2120', label: 'Verbindl. 2120', hint: 'Sonstige Verbindlichkeiten / Eingangsrechnungen (ausgleichbar)' }
];

function canEditEntryCategory(e) {
  return Boolean(
    e
    && !e.clearingId
    && e.isOpen
    && e.status !== 'reversed'
    && e.source !== 'ember_receipt'
    && e.source !== 'manual_clearing_diff'
  );
}

function formatEur(val) {
  const n = Math.round((Number(val) || 0) * 100) / 100 || 0;
  return `${n >= 0 ? '+' : '-'}${Math.abs(n).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
}

function formatAbsEur(val) {
  const n = Math.abs(Math.round((Number(val) || 0) * 100) / 100 || 0);
  return `${n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
}

function formatDateDe(iso) {
  const s = String(iso || '').slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : s;
}

function shortAugbl(id) {
  if (window.FinClearing?.shortClearingId) return window.FinClearing.shortClearingId(id);
  return String(id || '').replace(/-/g, '').slice(0, 8).toUpperCase();
}

function getCounterpartSummary(entry, allEntries = []) {
  if (!entry || !Array.isArray(allEntries) || !allEntries.length) return null;
  let members = [];
  if (entry.clearingId) {
    members = allEntries.filter(x => x && x.clearingId === entry.clearingId);
  } else if (entry.pairId) {
    members = allEntries.filter(x => x && x.pairId === entry.pairId);
  } else {
    return null;
  }
  if (members.length < 2) return null;
  if (window.FinClearing?.buildCounterpartSummary) {
    return window.FinClearing.buildCounterpartSummary(entry, members);
  }
  const peers = members.filter(m => String(m.docId) !== String(entry.docId));
  if (!peers.length) return null;
  const fmt = p => `${p.merchant || 'Beleg'} (${formatDateDe(p.date)}, ${formatEur(p.amount)})`;
  return {
    peers,
    label: peers.length > 1 ? `Gegenbelege (${peers.length})` : 'Gegenbeleg',
    text: peers.length > 1 ? `${fmt(peers[0])} + ${peers.length - 1} weitere` : fmt(peers[0]),
    fullText: peers.map(fmt).join(' · '),
    isMulti: peers.length > 1,
    primaryPeer: peers[0]
  };
}

function openDocDetailById(ctx, docId) {
  const st = ctx.openItems;
  const id = String(docId || '');
  if (!st || !id) return;
  const doc = st.docById?.get(id);
  if (!doc || String(doc.status || '').toLowerCase() === 'reversed' || doc.reversed_by_doc_id) return;
  const savedState = {
    category: st.category || 'all',
    statusFilter: st.statusFilter || 'all',
    search: st.search || ''
  };
  ctx.returnToOpenItems = savedState;
  closeOpenItemsModal(ctx);
  ctx.openModal(doc, null);
}

function calcBalance(items) {
  if (window.FinClearing?.calcClearingBalance) return window.FinClearing.calcClearingBalance(items);
  let sumCents = 0;
  let maxAbsCents = 0;
  for (const it of items || []) {
    const c = Math.round((Number(it?.amount) || 0) * 100);
    sumCents += c;
    if (Math.abs(c) > maxAbsCents) maxAbsCents = Math.abs(c);
  }
  const sum = (sumCents / 100) || 0;
  const absDiff = Math.abs(sumCents) / 100;
  const pctOfMax = maxAbsCents > 0 ? Math.abs(sumCents) / maxAbsCents : 0;
  return {
    sum,
    sumCents,
    isBalanced: sumCents === 0,
    absDiff,
    diffItemAmount: (-sumCents / 100) || 0,
    diffOffsetAmount: (sumCents / 100) || 0,
    pctOfMax,
    isLargeDiff: sumCents !== 0 && (absDiff > 25 || (maxAbsCents > 0 && pctOfMax > 0.25))
  };
}

function daysAgoLabel(dateStr) {
  if (!dateStr) return '';
  const ts = Date.parse(dateStr + 'T00:00:00Z');
  if (!Number.isFinite(ts)) return '';
  const today = new Date();
  const todayUtc = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const diff = Math.round((todayUtc - ts) / 86400000);
  if (diff <= 0) return 'heute';
  if (diff === 1) return 'gestern';
  return `vor ${diff} T.`;
}

function linkPair(a, b, pairId, pairKind) {
  a.pairId = pairId;
  b.pairId = pairId;
  a.pairKind = pairKind;
  b.pairKind = pairKind;
  a.partner = { docId: b.docId, date: b.date, merchant: b.merchant, amount: b.amount, category: b.category, isOpen: b.isOpen };
  b.partner = { docId: a.docId, date: a.date, merchant: a.merchant, amount: a.amount, category: a.category, isOpen: a.isOpen };
}

function dateDiffDays(d1, d2) {
  const t1 = Date.parse(String(d1 || '') + 'T00:00:00Z');
  const t2 = Date.parse(String(d2 || '') + 'T00:00:00Z');
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return Infinity;
  return Math.abs(t1 - t2) / 86400000;
}

function getClearingMeta(items) {
  const withId = (items || []).filter(i => Boolean(i?.clearing_id));
  if (!withId.length) return { clearingId: null, clearedAt: null, allCleared: false };
  const allCleared = withId.length === (items || []).length;
  return {
    clearingId: String(withId[0].clearing_id),
    clearedAt: withId[0].cleared_at || null,
    allCleared
  };
}

function markSettledAccountEntries(entries, category) {
  const list = entries.filter(e => e.category === category);
  if (!list.length) return;
  const total = list.reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const used = new Set();
  const pos = list.filter(e => !e.clearingId && e.amount > 0.005);
  const neg = list.filter(e => !e.clearingId && e.amount < -0.005);
  let seq = 1;

  for (const p of pos) {
    const match = neg.find(n =>
      !used.has(n.id) &&
      p.merchant === n.merchant &&
      Math.abs(p.amount + n.amount) <= 0.01
    );
    if (match) {
      used.add(p.id);
      used.add(match.id);
      linkPair(p, match, `${category}#${seq++}`, 'settled');
    }
  }
  for (const p of pos) {
    if (used.has(p.id)) continue;
    const match = neg.find(n => !used.has(n.id) && Math.abs(p.amount + n.amount) <= 0.01);
    if (match) {
      used.add(p.id);
      used.add(match.id);
      linkPair(p, match, `${category}#${seq++}`, 'settled');
    }
  }

  if (Math.abs(total) < 0.01) {
    for (const e of list) e.isOpen = false;
  } else {
    for (const e of list) e.isOpen = !e.clearingId && !used.has(e.id);
  }
}

function pairEmber1900Entries(entries) {
  // Bereits über clearing_id (AUGBL) verbundene Zeilen nicht noch einmal heuristisch paaren
  const list = entries.filter(e => !e.clearingId && (e.category === '1900' || e.category === 'clearing1900'));
  if (!list.length) return;
  const used = new Set();
  const emberList = list.filter(e => e.category === '1900');
  const otherList = list.filter(e => e.category === 'clearing1900');
  let seq = 1;

  const tryMatch = (sources, targets, { sameMerchant = false, maxDays = Infinity } = {}) => {
    for (const a of sources) {
      if (used.has(a.id)) continue;
      let best = null;
      let bestDiff = Infinity;
      for (const b of targets) {
        if (used.has(b.id) || b.id === a.id) continue;
        if (sameMerchant && a.merchant !== b.merchant) continue;
        if (Math.abs(a.amount + b.amount) > 0.05) continue;
        const diff = dateDiffDays(a.date, b.date);
        if (diff > maxDays) continue;
        if (diff < bestDiff) {
          best = b;
          bestDiff = diff;
        }
      }
      if (best) {
        used.add(a.id);
        used.add(best.id);
        const kind = (!a.isOpen && !best.isOpen) ? 'settled' : 'candidate';
        linkPair(a, best, `1900#${seq++}`, kind);
      }
    }
  };

  tryMatch(emberList, otherList, { sameMerchant: true, maxDays: 7 });
  tryMatch(emberList, otherList, { sameMerchant: false, maxDays: 7 });
  tryMatch(emberList, otherList, { sameMerchant: false, maxDays: Infinity });
}

function findDefaultCostObjectId(ctx, selectedEntries) {
  // 1. Kostenstelle aus erstem markierten Ursprungsbeleg übernehmen
  for (const e of selectedEntries || []) {
    if (e.costObjectId) return e.costObjectId;
  }
  // 2. Sonst Fallback auf 1100-ALLTAG (falls vorhanden)
  const cos = ctx.costObjects || [];
  const alltag = cos.find(c =>
    String(c.status || '').toUpperCase() !== 'CLOSED' &&
    (/1100-ALLTAG/i.test(String(c.code || '')) || /1100-ALLTAG/i.test(String(c.name || '')))
  );
  return alltag ? String(alltag.id) : '';
}

function findDefaultOffsetAccountId(ctx) {
  const accounts = (ctx.accounts || []).filter(a => a && a.is_active !== false);
  const acc4510 = accounts.find(a => String(a.id) === '4510');
  if (acc4510) return '4510';
  const essen = accounts.find(a => /^4\d{3}$/.test(String(a.id)) && /essen|restaurant|gastro|lebensmittel/i.test(String(a.name || '')));
  if (essen) return String(essen.id);
  const firstExp = accounts.find(a => /^4\d{3}$/.test(String(a.id)) && String(a.id) !== '4990');
  return firstExp ? String(firstExp.id) : '4510';
}

function classifyOpenItems(ctx, docs) {
  const entries = [];
  const docById = new Map();

  for (const doc of docs) {
    if (!doc || String(doc.status || '').toLowerCase() === 'reversed' || doc.reversed_by_doc_id) continue;
    docById.set(String(doc.id), doc);
    const items = doc.fin_document_items || [];
    const bankItem = ctx.findBankItem ? ctx.findBankItem(doc) : items[0];
    const merchant = doc.fin_merchants?.name || 'Ohne Geschäftspartner';
    const merchantId = doc.merchant_id || doc.fin_merchants?.id || null;
    const baseDesc = (bankItem?.description || items[0]?.description || '').trim();
    const docCostObjectId = items.find(i => i.cost_object_id)?.cost_object_id || null;

    const items4990 = items.filter(i => String(i.account_id) === '4990');
    if (items4990.length) {
      const amt4990 = items4990.reduce((s, i) => s + (Number(i.amount) || 0), 0);
      const displayAmt = bankItem && String(bankItem.account_id) !== '4990' ? Number(bankItem.amount) || 0 : -amt4990;
      const desc4990 = items4990.map(i => i.description).filter(Boolean).join(' · ').trim();
      const clr = getClearingMeta(items4990);
      entries.push({
        id: `${doc.id}:4990`,
        docId: String(doc.id),
        itemIds: items4990.map(i => i.id).filter(Boolean),
        category: '4990',
        accountId: '4990',
        date: doc.posting_date || doc.doc_date || '',
        merchant,
        merchantId,
        costObjectId: docCostObjectId,
        description: desc4990 || baseDesc,
        notes: doc.notes || '',
        amount: displayAmt,
        rawAmount: amt4990,
        isOpen: !clr.allCleared && doc.status === 'open',
        clearingId: clr.allCleared ? clr.clearingId : null,
        clearedAt: clr.allCleared ? clr.clearedAt : null,
        status: doc.status,
        source: doc.source || '',
        selectable: false
      });
    }

    const items1900 = items.filter(i => String(i.account_id) === '1900');
    const isEmberDoc = doc.source === 'ember_receipt';
    const isClearing1900 = !isEmberDoc && items1900.length > 0;
    if (isEmberDoc || isClearing1900) {
      const amt1900 = items1900.length
        ? items1900.reduce((s, i) => s + (Number(i.amount) || 0), 0)
        : (Number(doc.total_amount) || 0);
      const cat1900 = isEmberDoc ? '1900' : 'clearing1900';
      const coOpen = Boolean(
        ctx.coAvailable && ctx.hasCoColumn && isEmberDoc &&
        items.some(i => ctx.isExpenseAccount?.(i.account_id) && !i.cost_object_id)
      );
      const clr = getClearingMeta(items1900);
      const isDiffDoc = doc.source === 'manual_clearing_diff';
      const docNumber = window.FinParse?.getDocNumber ? window.FinParse.getDocNumber(doc) : String(doc.doc_number || '').trim();
      const rawClearingId = clr.clearingId || items1900.find(i => i?.clearing_id)?.clearing_id || null;
      const isLegacy1900Match = items1900.length > 0 && Math.abs(amt1900) >= 0.005;
      entries.push({
        id: `${doc.id}:${cat1900}`,
        docId: String(doc.id),
        docNumber,
        itemIds: items1900.map(i => i.id).filter(Boolean),
        category: cat1900,
        accountId: '1900',
        date: doc.posting_date || doc.doc_date || '',
        merchant: isDiffDoc ? 'Differenzbuchung' : merchant,
        merchantId,
        costObjectId: docCostObjectId,
        description: items1900[0]?.description || baseDesc || (isEmberDoc ? 'Ember-Kassenbon' : 'Verrechnung 1900'),
        notes: doc.notes || '',
        amount: amt1900,
        rawAmount: amt1900,
        isOpen: !clr.allCleared && (doc.status === 'open' || doc.status === 'partially_cleared' || isDiffDoc),
        clearingId: clr.allCleared ? clr.clearingId : null,
        rawClearingId,
        clearedAt: clr.allCleared ? clr.clearedAt : null,
        status: doc.status,
        source: doc.source || '',
        isDiffDoc,
        isLegacy1900Match,
        coOpen,
        selectable: items1900.length > 0
      });
    }

    const items1310 = items.filter(i => ['1310', '1300'].includes(String(i.account_id)));
    if (items1310.length) {
      const amt1310 = items1310.reduce((s, i) => s + (Number(i.amount) || 0), 0);
      const clr = getClearingMeta(items1310);
      entries.push({
        id: `${doc.id}:1310`,
        docId: String(doc.id),
        itemIds: items1310.map(i => i.id).filter(Boolean),
        category: '1310',
        accountId: String(items1310[0].account_id),
        date: doc.posting_date || doc.doc_date || '',
        merchant,
        merchantId,
        costObjectId: docCostObjectId,
        description: items1310.map(i => i.description).filter(Boolean).join(' · ') || baseDesc,
        notes: doc.notes || '',
        amount: amt1310,
        rawAmount: amt1310,
        isOpen: !clr.allCleared,
        clearingId: clr.allCleared ? clr.clearingId : null,
        clearedAt: clr.allCleared ? clr.clearedAt : null,
        status: doc.status,
        source: doc.source || '',
        selectable: items1310.length > 0
      });
    }

    const items1320 = items.filter(i => String(i.account_id) === '1320');
    if (items1320.length) {
      const amt1320 = items1320.reduce((s, i) => s + (Number(i.amount) || 0), 0);
      const clr = getClearingMeta(items1320);
      entries.push({
        id: `${doc.id}:1320`,
        docId: String(doc.id),
        itemIds: items1320.map(i => i.id).filter(Boolean),
        category: '1320',
        accountId: '1320',
        date: doc.posting_date || doc.doc_date || '',
        merchant,
        merchantId,
        costObjectId: docCostObjectId,
        description: items1320.map(i => i.description).filter(Boolean).join(' · ') || baseDesc,
        notes: doc.notes || '',
        amount: amt1320,
        rawAmount: amt1320,
        isOpen: !clr.allCleared,
        clearingId: clr.allCleared ? clr.clearingId : null,
        clearedAt: clr.allCleared ? clr.clearedAt : null,
        status: doc.status,
        source: doc.source || '',
        selectable: items1320.length > 0
      });
    }

    const items2120 = items.filter(i => String(i.account_id) === '2120');
    if (items2120.length) {
      const amt2120 = items2120.reduce((s, i) => s + (Number(i.amount) || 0), 0);
      const clr = getClearingMeta(items2120);
      const docNumber = window.FinParse?.getDocNumber ? window.FinParse.getDocNumber(doc) : String(doc.doc_number || '').trim();
      entries.push({
        id: `${doc.id}:2120`,
        docId: String(doc.id),
        docNumber,
        itemIds: items2120.map(i => i.id).filter(Boolean),
        category: '2120',
        accountId: '2120',
        date: doc.posting_date || doc.doc_date || '',
        merchant,
        merchantId,
        costObjectId: docCostObjectId,
        description: items2120.map(i => i.description).filter(Boolean).join(' · ') || baseDesc,
        notes: doc.notes || '',
        amount: amt2120,
        rawAmount: amt2120,
        isOpen: !clr.allCleared,
        clearingId: clr.allCleared ? clr.clearingId : null,
        clearedAt: clr.allCleared ? clr.clearedAt : null,
        status: doc.status,
        source: doc.source || '',
        selectable: items2120.length > 0
      });
    }

    if (doc.status === 'open' && !items4990.length && !isEmberDoc && !isClearing1900 && !items1310.length && !items1320.length && !items2120.length) {
      const counterItems = bankItem
        ? items.filter(i => i !== bankItem && String(i.id) !== String(bankItem.id))
        : items;
      const effectiveItems = counterItems.length ? counterItems : items;
      entries.push({
        id: `${doc.id}:other`,
        docId: String(doc.id),
        itemIds: effectiveItems.map(i => i.id).filter(Boolean),
        category: 'other',
        accountId: effectiveItems[0]?.account_id || bankItem?.account_id || '',
        date: doc.posting_date || doc.doc_date || '',
        merchant,
        merchantId,
        costObjectId: docCostObjectId,
        description: baseDesc,
        notes: doc.notes || '',
        amount: Number(bankItem?.amount ?? doc.total_amount) || 0,
        rawAmount: Number(doc.total_amount) || 0,
        isOpen: true,
        clearingId: null,
        clearedAt: null,
        status: doc.status,
        source: doc.source || '',
        selectable: false
      });
    }
  }

  markSettledAccountEntries(entries, '1310');
  markSettledAccountEntries(entries, '1320');
  markSettledAccountEntries(entries, '2120');
  pairEmber1900Entries(entries);
  entries.sort((a, b) => (b.date || '').localeCompare(a.date || '') || String(b.docId).localeCompare(String(a.docId)));
  return { entries, docById };
}

function summarizeCategories(entries) {
  const sumFor = (cat) => {
    const list = entries.filter(e => e.category === cat);
    const openList = list.filter(e => e.isOpen);
    const total = openList.reduce((s, e) => s + (Number(e.amount) || 0), 0);
    return { count: openList.length, closedCount: list.length - openList.length, total: Math.round(total * 100) / 100 };
  };
  const audit1900List = entries.filter(e => e.isLegacy1900Match);
  const audit1900OpenList = audit1900List.filter(e => e.isOpen);
  const audit1900Total = Math.round(audit1900List.reduce((s, e) => s + (Number(e.amount) || 0), 0) * 100) / 100;
  return {
    '4990': sumFor('4990'),
    '1900': sumFor('1900'),
    clearing1900: sumFor('clearing1900'),
    '1310': sumFor('1310'),
    '1320': sumFor('1320'),
    '2120': sumFor('2120'),
    audit1900: { count: audit1900List.length, openCount: audit1900OpenList.length, closedCount: audit1900List.length - audit1900OpenList.length, total: audit1900Total },
    other: sumFor('other')
  };
}

function getFilteredEntries(state) {
  const q = (state.search || '').trim().toLowerCase();
  const isAudit = state.category === 'audit1900';
  return state.entries.filter(e => {
    if (isAudit) {
      if (!e.isLegacy1900Match) return false;
    } else {
      if (state.category !== 'all' && e.category !== state.category) return false;
      if (state.statusFilter === 'open' && !e.isOpen) return false;
      if (state.statusFilter === 'closed' && e.isOpen) return false;
    }
    if (!q) return true;
    const hay = `${e.docNumber || ''} ${e.merchant} ${e.description} ${e.notes} ${e.accountId} ${e.date} ${e.source || ''} ${e.status || ''} ${e.rawClearingId || e.clearingId || ''}`.toLowerCase();
    return hay.includes(q);
  });
}

function exportOpenItemsCsv(entries) {
  const rows = [
    ['Belegnummer', 'Datum', 'Status', 'Belegstatus', 'Quelle', 'Kategorie', 'Konto', 'Ausgleichs-ID', 'Ausgleichsdatum', 'Geschäftspartner', 'Verwendungszweck', 'Notiz', 'Betrag'],
    ...entries.map(e => [
      e.docNumber || '',
      e.date,
      e.isOpen ? 'Offen' : 'Ausgeglichen',
      e.status || '',
      e.source || '',
      CATEGORIES.find(c => c.key === e.category)?.label || e.category,
      e.accountId,
      e.rawClearingId || e.clearingId || '',
      e.clearedAt ? String(e.clearedAt).slice(0, 10) : '',
      e.merchant,
      e.description,
      e.notes,
      (Math.round((Number(e.amount) || 0) * 100) / 100).toFixed(2).replace('.', ',')
    ])
  ];
  const csv = window.FinReport?.toCsv
    ? window.FinReport.toCsv(rows)
    : '\ufeff' + rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `offene-posten-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function fetchAllPages(buildQuery, pageSize = 1000) {
  const { data: first, error, count } = await buildQuery(0, pageSize - 1, true);
  if (error) throw error;
  const rows = [...(first || [])];
  if (!first || first.length < pageSize) return rows;

  const total = Number(count) || 0;
  if (total > pageSize) {
    const pages = [];
    for (let from = pageSize; from < total; from += pageSize) {
      pages.push(buildQuery(from, Math.min(from + pageSize - 1, total - 1), false));
    }
    const results = await Promise.all(pages);
    for (const r of results) {
      if (r.error) throw r.error;
      if (r.data) rows.push(...r.data);
    }
    return rows;
  }

  for (let from = pageSize; ; from += pageSize) {
    const { data, error: pErr } = await buildQuery(from, from + pageSize - 1, false);
    if (pErr) throw pErr;
    if (data) rows.push(...data);
    if (!data || data.length < pageSize) break;
  }
  return rows;
}

function getSelectedEntries(state) {
  if (!state?.selectedIds?.size) return [];
  return (state.entries || []).filter(e => state.selectedIds.has(e.id) && e.isOpen && e.selectable && e.itemIds?.length);
}

async function fetchRelevantOpenItemDocs(ctx) {
  const coCol = ctx.hasCoColumn && ctx.coAvailable ? ', cost_object_id, accrual_months' : '';
  const clrCol = ctx.hasClearingIdColumn !== false ? ', clearing_id, cleared_at' : '';
  const docNumCol = ctx.hasDocNumberColumn !== false ? ', doc_number' : '';
  const notesCol = ctx.hasNotesColumn ? ', notes' : '';

  const buildSelect = (withClr, withDocNum) =>
    `id${withDocNum ? docNumCol : ''}, created_at, doc_date, posting_date, total_amount, status, reversed_by_doc_id, source, ember_receipt_id, merchant_id${notesCol}, fin_merchants(name), fin_document_items(id, line_no, account_id, amount, description${coCol}${withClr ? clrCol : ''})`;

  const runLoad = async (withClr, withDocNum) => {
    const selectStr = buildSelect(withClr, withDocNum);
    const [openDocs, specialRows] = await Promise.all([
      fetchAllPages((from, to, withCount) =>
        ctx.sb
          .from('fin_documents')
          .select(selectStr, withCount ? { count: 'exact' } : undefined)
          .in('status', ['open', 'partially_cleared'])
          .is('reversed_by_doc_id', null)
          .order('posting_date', { ascending: false })
          .order('id', { ascending: true })
          .range(from, to)
      ),
      fetchAllPages((from, to, withCount) =>
        ctx.sb
          .from('fin_document_items')
          .select('document_id', withCount ? { count: 'exact' } : undefined)
          .in('account_id', ['1900', '1300', '1310', '1320', '2120'])
          .range(from, to)
      )
    ]);

    const byId = new Map();
    for (const doc of openDocs) {
      if (doc && String(doc.status || '').toLowerCase() !== 'reversed' && !doc.reversed_by_doc_id) {
        byId.set(String(doc.id), doc);
      }
    }

    const missingIds = [...new Set(specialRows.map(r => r.document_id).filter(Boolean).map(String))]
      .filter(id => !byId.has(id));

    if (missingIds.length) {
      const chunkJobs = [];
      for (let i = 0; i < missingIds.length; i += 200) {
        const chunk = missingIds.slice(i, i + 200);
        chunkJobs.push(
          ctx.sb
            .from('fin_documents')
            .select(selectStr)
            .in('id', chunk)
            .neq('status', 'reversed')
            .is('reversed_by_doc_id', null)
        );
      }
      const chunkResults = await Promise.all(chunkJobs);
      for (const { data, error } of chunkResults) {
        if (error) throw error;
        for (const doc of data || []) {
          if (doc && String(doc.status || '').toLowerCase() !== 'reversed' && !doc.reversed_by_doc_id) {
            byId.set(String(doc.id), doc);
          }
        }
      }
    }

    return [...byId.values()];
  };

  try {
    return await runLoad(Boolean(clrCol), Boolean(docNumCol));
  } catch (err) {
    const msg = String(err?.message || '');
    const missClr = Boolean(clrCol) && /clearing_id|cleared_at|42703|PGRST204/i.test(msg);
    const missDocNum = Boolean(docNumCol) && /\bdoc_number\b/i.test(msg);
    if (missClr || missDocNum) {
      if (missClr) ctx.hasClearingIdColumn = false;
      if (missDocNum) ctx.hasDocNumberColumn = false;
      return await runLoad(Boolean(clrCol) && !missClr, Boolean(docNumCol) && !missDocNum);
    }
    throw err;
  }
}

export async function openOpenItemsModal(ctx, { force = false, state = null, keepEntries = false } = {}) {
  const prevCat = state?.category ?? ctx.openItems?.category ?? 'all';
  const prevStatus = state?.statusFilter ?? ctx.openItems?.statusFilter ?? 'all';
  const prevSearch = state?.search ?? ctx.openItems?.search ?? '';
  const prevSelected = state?.selectedIds ?? ctx.openItems?.selectedIds ?? new Set();

  if (ctx._loadingOpenItems && !force) return;

  const seq = (ctx._openItemsFetchSeq || 0) + 1;
  ctx._openItemsFetchSeq = seq;

  const hasFullLocal = !force
    && ctx.loadLimit === 'all'
    && !ctx.hasMoreDocs
    && (ctx.filterMode === 'active' || ctx.filterMode === 'all')
    && Array.isArray(ctx.rawDocuments);

  if (keepEntries && ctx.openItems) {
    ctx.openItems = {
      ...ctx.openItems,
      loading: true,
      category: prevCat,
      statusFilter: prevStatus,
      search: prevSearch,
      selectedIds: new Set(prevSelected),
      diffDialog: null,
      categoryDialog: null,
      clearingGroupDialogId: null
    };
  } else {
    const localActive = (ctx.rawDocuments || []).filter(d => d.status !== 'reversed' && !d.reversed_by_doc_id);
    const localClassified = classifyOpenItems(ctx, localActive);
    ctx.openItems = {
      loading: !hasFullLocal,
      entries: localClassified.entries,
      docById: localClassified.docById,
      summary: summarizeCategories(localClassified.entries),
      category: prevCat,
      statusFilter: prevStatus,
      search: prevSearch,
      selectedIds: new Set(prevSelected),
      diffDialog: null,
      categoryDialog: null,
      clearingGroupDialogId: null
    };
  }
  renderOpenItemsModal(ctx);

  if (hasFullLocal) return;

  ctx._loadingOpenItems = true;
  const btn = ctx.container?.querySelector('#btn-open-items');
  if (btn) btn.disabled = true;

  try {
    const relevantDocs = await fetchRelevantOpenItemDocs(ctx);
    if (ctx._openItemsFetchSeq !== seq || !ctx.openItems) return; // Veraltet oder Modal inzwischen geschlossen
    const { entries, docById } = classifyOpenItems(ctx, relevantDocs);
    const validOpenIds = new Set(entries.filter(e => e.isOpen).map(e => e.id));
    const prunedSelection = new Set([...(ctx.openItems.selectedIds || [])].filter(id => validOpenIds.has(id)));
    ctx.openItems = {
      loading: false,
      entries,
      docById,
      summary: summarizeCategories(entries),
      category: ctx.openItems.category || 'all',
      statusFilter: ctx.openItems.statusFilter || 'all',
      search: ctx.openItems.search || '',
      selectedIds: prunedSelection,
      diffDialog: null,
      categoryDialog: null,
      clearingGroupDialogId: null
    };
    renderOpenItemsModal(ctx);
  } catch (err) {
    if (ctx._openItemsFetchSeq === seq && ctx.openItems) {
      ctx.openItems.loading = false;
      renderOpenItemsModal(ctx);
    }
    throw err;
  } finally {
    if (ctx._openItemsFetchSeq === seq) {
      ctx._loadingOpenItems = false;
      if (btn) btn.disabled = false;
    }
  }
}

export function closeOpenItemsModal(ctx) {
  ctx.openItems = null;
  renderOpenItemsModal(ctx);
}

function renderSingleRowHtml(e, { inGroup = false, selectedIds = null, allEntries = null } = {}) {
  const badgeStyle = BADGE_STYLE[e.category] || BADGE_STYLE.other;
  const catLabel = CATEGORIES.find(c => c.key === e.category)?.label || e.category;
  const amtCls = e.amount > 0 ? 'text-emerald-400' : (e.amount < 0 ? 'text-red-400' : 'text-zinc-300');
  const age = daysAgoLabel(e.date);
  const canSelect = Boolean(e.isOpen && e.selectable && e.itemIds?.length);
  const isSelected = canSelect && selectedIds?.has(e.id);
  const stateBadge = e.isOpen
    ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-medium shrink-0" style="background:rgba(244,63,94,0.14);color:#fda4af;border-color:rgba(244,63,94,0.35)"><span class="rounded-full" style="width:6px;height:6px;background:#f43f5e;display:inline-block"></span>Offen</span>`
    : `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-medium shrink-0" style="background:rgba(16,185,129,0.14);color:#6ee7b7;border-color:rgba(16,185,129,0.35)"><span class="rounded-full" style="width:6px;height:6px;background:#10b981;display:inline-block"></span>Ausgeglichen</span>`;

  const augblChip = e.clearingId
    ? `<button type="button" data-oi-open-clr="${esc(e.clearingId)}" class="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 text-[11px] font-mono text-emerald-300 transition" title="Verknüpfte Ausgleichsgruppe anzeigen / Ausgleich aufheben">AUGBL ${esc(shortAugbl(e.clearingId))}${e.clearedAt ? ` · ${esc(formatDateDe(e.clearedAt))}` : ''}</button>`
    : '';

  const cp = e.clearingId ? getCounterpartSummary(e, allEntries) : null;
  const counterpartChip = cp
    ? (cp.isMulti
        ? `<button type="button" data-oi-open-clr="${esc(e.clearingId)}" class="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-zinc-700/80 bg-zinc-900/90 hover:bg-zinc-800 text-[11px] text-zinc-300 transition max-w-full" title="${esc(cp.label + ': ' + cp.fullText)}"><span class="text-zinc-500 shrink-0">${esc(cp.label)}:</span><span class="truncate">${esc(cp.text)}</span></button>`
        : `<button type="button" data-oi-open-doc="${esc(cp.primaryPeer.docId)}" class="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-zinc-700/80 bg-zinc-900/90 hover:bg-zinc-800 text-[11px] text-zinc-300 transition max-w-full" title="Gegenbeleg öffnen: ${esc(cp.fullText)}"><span class="text-zinc-500 shrink-0">${esc(cp.label)}:</span><span class="truncate">${esc(cp.text)}</span></button>`)
    : '';

  const partnerChip = !inGroup && !e.clearingId && e.partner
    ? (() => {
        const pCat = CATEGORIES.find(c => c.key === e.partner.category)?.label || e.partner.category;
        return `<button type="button" data-oi-show-pair="${esc(e.pairId)}" class="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-sky-500/30 bg-sky-500/10 hover:bg-sky-500/20 text-[11px] text-sky-300 transition">↔ ${esc(pCat)} · ${esc(e.partner.date)} (${esc(formatEur(e.partner.amount))})</button>`;
      })()
    : '';

  const isDisabled = String(e.status || '').toLowerCase() === 'reversed';
  const canEditCat = canEditEntryCategory(e);
  const badgeText = e.category === 'other' && e.accountId ? `${catLabel} · ${e.accountId}` : catLabel;
  const badgeHtml = canEditCat
    ? `<button type="button" data-oi-edit-cat="${esc(e.id)}" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-medium shrink-0 hover:brightness-125 transition cursor-pointer" style="${badgeStyle}" title="Konto / Kategorie ändern (revisionssichere Umbuchung)"><span>${esc(badgeText)}</span><span class="opacity-75 text-[10px]">✎</span></button>`
    : `<span class="px-2 py-0.5 rounded-md border text-[11px] font-medium shrink-0" style="${badgeStyle}">${esc(badgeText)}</span>`;
  const checkboxHtml = canSelect
    ? `<label class="shrink-0 flex items-center justify-center w-8 h-8 -ml-1 rounded-lg hover:bg-zinc-800/80 cursor-pointer" data-oi-check-wrap="1" title="Zum Ausgleichen auswählen">
         <input type="checkbox" class="oi-select-cb w-4 h-4 rounded border-zinc-600 bg-zinc-950 accent-emerald-500 cursor-pointer" data-oi-select="${esc(e.id)}" ${isSelected ? 'checked' : ''}>
       </label>`
    : '';

  return `
    <div ${isDisabled ? `data-split-row-id="${esc(e.docId)}" data-split-disabled="true" aria-disabled="true"` : `role="button" tabindex="0" data-oi-open="${esc(e.docId)}" data-split-row-id="${esc(e.docId)}"`} style="border-left:3px solid ${isSelected ? '#10b981' : (e.isOpen ? '#f43f5e' : '#10b981')};${isDisabled ? 'opacity:0.5;' : (e.isOpen ? '' : 'opacity:0.88;')}${isSelected ? 'background:rgba(16,185,129,0.08);' : ''}" class="px-3 sm:px-4 py-2.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 sm:gap-4 transition ${isDisabled ? '' : 'hover:bg-zinc-900/70 cursor-pointer'}">
      <div class="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1">
        ${checkboxHtml}
        <div class="w-20 shrink-0">
          <div class="text-xs font-mono text-zinc-300">${esc(e.date)}</div>
          ${age ? `<div class="text-[10px] text-zinc-500">${esc(age)}</div>` : ''}
        </div>
        ${stateBadge}
        ${badgeHtml}
        ${e.isDiffDoc ? `<span class="px-2 py-0.5 rounded-md border text-[11px] font-medium shrink-0 bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/35">Differenz</span>` : ''}
        ${e.coOpen ? `<span class="px-2 py-0.5 rounded-md border text-[11px] font-medium shrink-0 bg-amber-500/15 text-amber-300 border-amber-500/35" title="Kostenstelle / Innenauftrag noch nicht zugeordnet">Kontierung offen</span>` : ''}
        <div class="min-w-0 flex-1">
          <div class="text-sm font-medium text-zinc-100 truncate">${esc(e.merchant)}</div>
          <div class="text-xs text-zinc-400 truncate">${e.category === '2120' && e.docNumber ? `<span class="font-mono text-[11px] text-purple-300/90 mr-1.5">${esc(e.docNumber)}</span>` : ''}${esc(e.description || '—')}${e.notes ? ` · <span class="text-zinc-500">${esc(e.notes)}</span>` : ''}</div>
          <div class="flex flex-wrap items-center gap-1.5">${augblChip}${counterpartChip}${partnerChip}</div>
        </div>
      </div>
      <div class="flex items-center gap-2 shrink-0 ml-auto">
        ${!e.clearingId && (e.category === '1900' || e.category === 'clearing1900' || e.category === 'other') && (e.status === 'open' || e.status === 'cleared') ? `
          <button type="button" data-oi-toggle="${esc(e.docId)}" data-next-status="${e.status === 'open' ? 'cleared' : 'open'}" class="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs ${e.status === 'open' ? 'text-sky-300' : 'text-amber-300'} transition whitespace-nowrap">${e.status === 'open' ? 'Geklärt' : 'Wieder öffnen'}</button>
        ` : ''}
        <span class="font-mono text-sm font-medium w-24 text-right ${amtCls}">${formatEur(e.amount)}</span>
      </div>
    </div>
  `;
}

function groupVisibleBlocks(filtered) {
  const byClr = new Map();
  const byPair = new Map();
  for (const e of filtered) {
    if (e.clearingId) {
      if (!byClr.has(e.clearingId)) byClr.set(e.clearingId, []);
      byClr.get(e.clearingId).push(e);
    } else if (e.pairId) {
      if (!byPair.has(e.pairId)) byPair.set(e.pairId, []);
      byPair.get(e.pairId).push(e);
    }
  }
  const renderedClr = new Set();
  const renderedPairs = new Set();
  const blocks = [];
  for (const e of filtered) {
    if (e.clearingId && byClr.get(e.clearingId).length > 1) {
      if (renderedClr.has(e.clearingId)) continue;
      renderedClr.add(e.clearingId);
      blocks.push({ type: 'clearing', clearingId: e.clearingId, items: byClr.get(e.clearingId) });
    } else if (!e.clearingId && e.pairId && byPair.get(e.pairId).length > 1) {
      if (renderedPairs.has(e.pairId)) continue;
      renderedPairs.add(e.pairId);
      blocks.push({ type: 'pair', pairId: e.pairId, items: byPair.get(e.pairId) });
    } else {
      blocks.push({ type: 'single', item: e });
    }
  }
  return blocks;
}

function renderAudit1900View(ctx, filtered) {
  const bySource = {};
  const byStatus = {};
  let clrNull = 0;
  let clrNotNull = 0;
  let openNow = 0;
  let totalAmt = 0;

  for (const e of filtered) {
    const src = e.source || '(ohne source)';
    const st = e.status || '(ohne status)';
    bySource[src] = (bySource[src] || 0) + 1;
    byStatus[st] = (byStatus[st] || 0) + 1;
    if (e.rawClearingId) clrNotNull++;
    else clrNull++;
    if (e.isOpen) openNow++;
    totalAmt += Number(e.amount) || 0;
  }
  totalAmt = Math.round(totalAmt * 100) / 100;

  const chips = (obj, cls) => Object.entries(obj)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-mono ${cls}">${esc(k)}: <b>${v}</b></span>`)
    .join('');

  if (ctx.openItems?.loading && !filtered.length) {
    return `<div class="max-w-5xl mx-auto py-12 text-center text-sm text-zinc-400">Lade Audit-Zählmenge 1900…</div>`;
  }

  return `
    <div class="max-w-5xl mx-auto space-y-3 pb-16">
      <div class="p-3 sm:p-4 rounded-xl border border-amber-500/35 bg-amber-950/15 space-y-2.5 text-xs">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div class="font-semibold text-amber-200">Audit: Alte Dashboard-Zählmenge 1900 (${filtered.length} Belege · ${esc(formatEur(totalAmt))})</div>
            <div class="text-[11px] text-amber-100/75">Zeigt alle nicht-stornierten Belege mit <span class="font-mono">account_id = '1900'</span> und <span class="font-mono">|SUM(amount)| ≥ 0,005 €</span> (unabhängig von <span class="font-mono">status</span> &amp; <span class="font-mono">clearing_id</span>). Davon aktuell wirklich offen: <b class="text-emerald-300 font-mono">${openNow}</b>.</div>
          </div>
          <div class="flex flex-wrap gap-1.5">
            <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-rose-500/35 bg-rose-500/10 text-rose-200 text-[11px] font-mono">clearing_id IS NULL: <b>${clrNull}</b></span>
            <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-emerald-500/35 bg-emerald-500/10 text-emerald-200 text-[11px] font-mono">clearing_id NOT NULL: <b>${clrNotNull}</b></span>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="text-[10px] uppercase tracking-wider text-zinc-400 mr-1">source:</span>
          ${chips(bySource, 'border-zinc-700 bg-zinc-900/90 text-zinc-200') || '<span class="text-zinc-500">—</span>'}
          <span class="text-[10px] uppercase tracking-wider text-zinc-400 ml-2 mr-1">status:</span>
          ${chips(byStatus, 'border-sky-500/30 bg-sky-500/10 text-sky-200') || '<span class="text-zinc-500">—</span>'}
        </div>
      </div>

      ${!filtered.length ? `<div class="py-10 text-center text-sm text-zinc-500">Keine Belege in der 1900-Auditmenge.</div>` : `
        <div class="hidden sm:block rounded-xl border border-zinc-800 bg-zinc-950/70 overflow-x-auto">
          <table class="w-full text-xs text-left border-collapse">
            <thead class="bg-zinc-900/90 text-zinc-400 border-b border-zinc-800 text-[11px]">
              <tr>
                <th class="px-3 py-2 font-medium">doc_number</th>
                <th class="px-3 py-2 font-medium">posting_date</th>
                <th class="px-3 py-2 font-medium">source</th>
                <th class="px-3 py-2 font-medium">status</th>
                <th class="px-3 py-2 font-medium">clearing_id</th>
                <th class="px-3 py-2 font-medium">Partner / Text</th>
                <th class="px-3 py-2 font-medium text-right">amount</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-zinc-800/70">
              ${filtered.map(e => {
                const amtCls = e.amount > 0 ? 'text-emerald-400' : (e.amount < 0 ? 'text-red-400' : 'text-zinc-300');
                const stCls = e.isOpen ? 'text-rose-300' : 'text-emerald-300';
                return `
                  <tr role="button" tabindex="0" data-oi-open="${esc(e.docId)}" data-split-row-id="${esc(e.docId)}" class="hover:bg-zinc-900/80 cursor-pointer transition">
                    <td class="px-3 py-2 font-mono text-zinc-200 whitespace-nowrap">${esc(e.docNumber || '—')}</td>
                    <td class="px-3 py-2 font-mono text-zinc-300 whitespace-nowrap">${esc(e.date)}</td>
                    <td class="px-3 py-2 font-mono text-zinc-300 whitespace-nowrap">${esc(e.source || '—')}</td>
                    <td class="px-3 py-2 font-mono whitespace-nowrap ${stCls}">${esc(e.status || '—')}</td>
                    <td class="px-3 py-2 font-mono whitespace-nowrap ${e.rawClearingId ? 'text-emerald-300' : 'text-zinc-500'}">${e.rawClearingId ? esc(shortAugbl(e.rawClearingId)) : 'NULL'}</td>
                    <td class="px-3 py-2 text-zinc-300 max-w-[220px] truncate" title="${esc(e.merchant + ' · ' + (e.description || ''))}">${esc(e.merchant)}</td>
                    <td class="px-3 py-2 font-mono font-medium text-right whitespace-nowrap ${amtCls}">${esc(formatEur(e.amount))}</td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>

        <div class="sm:hidden space-y-2">
          ${filtered.map(e => {
            const amtCls = e.amount > 0 ? 'text-emerald-400' : (e.amount < 0 ? 'text-red-400' : 'text-zinc-300');
            const stCls = e.isOpen ? 'text-rose-300' : 'text-emerald-300';
            return `
              <div role="button" tabindex="0" data-oi-open="${esc(e.docId)}" data-split-row-id="${esc(e.docId)}" class="p-3 rounded-xl border border-zinc-800 bg-zinc-950/70 space-y-1.5 cursor-pointer hover:bg-zinc-900/80 transition">
                <div class="flex items-center justify-between gap-2">
                  <span class="font-mono text-xs text-zinc-200">${esc(e.docNumber || '—')} · ${esc(e.date)}</span>
                  <span class="font-mono text-xs font-semibold ${amtCls}">${esc(formatEur(e.amount))}</span>
                </div>
                <div class="text-xs text-zinc-200 truncate">${esc(e.merchant)}</div>
                <div class="flex flex-wrap gap-1.5 text-[10px] font-mono">
                  <span class="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-300">${esc(e.source || '—')}</span>
                  <span class="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 ${stCls}">${esc(e.status || '—')}</span>
                  <span class="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 ${e.rawClearingId ? 'text-emerald-300' : 'text-zinc-500'}">CLR: ${e.rawClearingId ? esc(shortAugbl(e.rawClearingId)) : 'NULL'}</span>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `}
    </div>
  `;
}

function renderRowsHtml(ctx, filtered) {
  if (ctx.openItems?.category === 'audit1900') {
    return renderAudit1900View(ctx, filtered);
  }
  const selectedIds = ctx.openItems?.selectedIds || new Set();
  const allEntries = ctx.openItems?.entries || filtered;
  if (ctx.openItems?.loading && !filtered.length) {
    return `<div class="max-w-6xl mx-auto py-12 text-center text-sm text-zinc-400">Lade offene Posten…</div>`;
  }
  if (!filtered.length) {
    return `<div class="max-w-6xl mx-auto py-12 text-center text-sm text-zinc-500">Keine Posten in dieser Auswahl.</div>`;
  }
  const blocks = groupVisibleBlocks(filtered);
  return `
    <div class="max-w-6xl mx-auto space-y-2 pb-16">
      ${blocks.map(b => {
        if (b.type === 'single') {
          return `<div class="bg-zinc-950/60 border border-zinc-800 rounded-xl overflow-hidden">${renderSingleRowHtml(b.item, { selectedIds, allEntries })}</div>`;
        }
        if (b.type === 'clearing') {
          const bal = calcBalance(b.items);
          const clearedDate = b.items.find(x => x.clearedAt)?.clearedAt;
          return `
            <div data-oi-clr-group="${esc(b.clearingId)}" class="rounded-xl border border-emerald-500/35 bg-emerald-950/10 overflow-hidden">
              <div class="px-3 sm:px-4 py-1.5 bg-zinc-950/80 border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border font-mono font-medium bg-emerald-500/15 text-emerald-300 border-emerald-500/35">AUGBL ${esc(shortAugbl(b.clearingId))}</span>
                  ${clearedDate ? `<span class="text-zinc-400">ausgeglichen am ${esc(formatDateDe(clearedDate))}</span>` : ''}
                  <button type="button" data-oi-open-clr="${esc(b.clearingId)}" class="px-2 py-0.5 rounded-md bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200 transition">Details / Aufheben</button>
                </div>
                <span class="font-mono ${bal.isBalanced ? 'text-emerald-400' : 'text-amber-300'}">Saldo ${esc(formatEur(bal.sum))}</span>
              </div>
              <div class="divide-y divide-zinc-800/70 bg-zinc-950/50">
                ${b.items.map(it => renderSingleRowHtml(it, { inGroup: true, selectedIds, allEntries })).join('')}
              </div>
            </div>
          `;
        }
        const bal = calcBalance(b.items);
        const allClosed = b.items.every(x => !x.isOpen);
        const canClearPair = !allClosed
          && b.items.length >= 2
          && b.items.every(x => x.isOpen && x.selectable && x.itemIds?.length);
        const accent = allClosed ? 'border-emerald-500/35 bg-emerald-950/10' : 'border-sky-500/35 bg-sky-950/10';
        const pillCls = allClosed
          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
          : 'bg-sky-500/15 text-sky-300 border-sky-500/30';
        const pillText = allClosed ? 'Verbunden · Ausgeglichen' : 'Verbunden · Offener Abgleich';
        const pairActionBtn = canClearPair
          ? (bal.isBalanced
              ? `<button type="button" data-oi-clear-pair="${esc(b.pairId)}" class="px-2.5 py-0.5 rounded-md border border-emerald-500/45 bg-emerald-500/15 hover:bg-emerald-500/25 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 text-emerald-300 font-medium transition whitespace-nowrap disabled:opacity-50 disabled:cursor-wait" title="Alle Buchungen dieser Gruppe direkt verbinden und als ausgeglichen markieren">Verbinden</button>`
              : `<button type="button" data-oi-clear-pair="${esc(b.pairId)}" disabled class="px-2.5 py-0.5 rounded-md border border-amber-500/35 bg-amber-500/10 text-amber-300/80 font-medium whitespace-nowrap cursor-not-allowed opacity-75" title="Ausgleich nicht möglich: Saldo ist ${esc(formatEur(bal.sum))} (muss 0,00 € sein). Bitte Checkboxen und „Differenz ausbuchen“ nutzen.">Saldo ≠ 0,00 €</button>`)
          : '';
        return `
          <div data-oi-pair="${esc(b.pairId)}" class="rounded-xl border ${accent} overflow-hidden">
            <div class="px-3 sm:px-4 py-1.5 bg-zinc-950/80 border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border font-medium ${pillCls}">↔ ${esc(pillText)}</span>
              <div class="flex items-center gap-2 ml-auto">
                ${pairActionBtn}
                <span class="font-mono ${bal.isBalanced ? 'text-emerald-400' : 'text-amber-300'}">Saldo ${esc(formatEur(bal.sum))}</span>
              </div>
            </div>
            <div class="divide-y divide-zinc-800/70 bg-zinc-950/50">
              ${b.items.map(it => renderSingleRowHtml(it, { inGroup: true, selectedIds, allEntries })).join('')}
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function renderActionBarHtml(ctx) {
  const st = ctx.openItems;
  const selected = getSelectedEntries(st);
  if (selected.length < 2) return '';
  const bal = calcBalance(selected);
  const defaultOffsetAcc = findDefaultOffsetAccountId(ctx);
  const diffLabel = `${formatAbsEur(bal.absDiff)} auf ${defaultOffsetAcc} ausbuchen`;
  const saldoCls = bal.isBalanced ? 'text-emerald-400' : 'text-amber-300';

  return `
    <div id="oi-action-bar" class="sticky bottom-0 z-20 shrink-0 px-3 sm:px-5 py-2.5 sm:py-3 border-t border-emerald-500/35 bg-zinc-950/95 backdrop-blur-md flex flex-wrap items-center justify-between gap-2.5 shadow-2xl">
      <div class="flex flex-wrap items-center gap-2 sm:gap-3 text-xs">
        <span class="px-2 py-0.5 rounded-md bg-zinc-800 border border-zinc-700 text-zinc-200 font-medium">${selected.length} ausgewählt</span>
        <span class="text-zinc-400">Live-Ausgleichssaldo:</span>
        <span class="font-mono text-sm font-semibold ${saldoCls}">${esc(formatEur(bal.sum))}</span>
        ${bal.isBalanced ? `<span class="text-emerald-400 text-[11px] font-medium">✓ Exakt ausgeglichen</span>` : ''}
        <button type="button" id="oi-clear-selection" class="text-[11px] text-zinc-400 hover:text-zinc-200 underline underline-offset-2 ml-1">Auswahl aufheben</button>
      </div>
      <div class="flex flex-wrap items-center gap-2 ml-auto">
        <button type="button" id="oi-btn-clear" ${bal.isBalanced ? '' : 'disabled'} class="px-3 py-1.5 rounded-xl text-xs font-semibold transition ${bal.isBalanced ? 'stash-brand-grad hover:opacity-90' : 'bg-zinc-800 text-zinc-500 border border-zinc-700 cursor-not-allowed'}">Ausgleichen</button>
        ${!bal.isBalanced ? `
          <button type="button" id="oi-btn-diff-clear" class="px-3 py-1.5 rounded-xl text-xs font-semibold bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/45 transition">
            Differenz ausbuchen &amp; ausgleichen <span class="font-mono opacity-90">(${esc(diffLabel)})</span>
          </button>
        ` : ''}
      </div>
    </div>
  `;
}

function renderDiffDialogHtml(ctx) {
  const st = ctx.openItems;
  const dlg = st?.diffDialog;
  if (!dlg) return '';
  const selected = getSelectedEntries(st);
  const bal = calcBalance(selected);
  const accounts = (ctx.accounts || []).filter(a => a && a.is_active !== false && !['1000', '1100', '2000', '2100'].includes(String(a.id)));
  const expenseFirst = [
    ...accounts.filter(a => /^4\d{3}$/.test(String(a.id)) && String(a.id) !== '4990'),
    ...accounts.filter(a => !/^4\d{3}$/.test(String(a.id)) && String(a.id) !== '1900')
  ].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const activeCos = (ctx.costObjects || []).filter(c => String(c.status || '').toUpperCase() !== 'CLOSED');
  const clearingAcc = selected[0]?.accountId || '1900';

  return `
    <div id="oi-diff-backdrop" class="fixed inset-0 z-[60] bg-black/75 backdrop-blur-sm flex items-center justify-center p-3">
      <div class="bg-zinc-900 border border-zinc-700 rounded-2xl w-full max-w-lg shadow-2xl overflow-hidden text-zinc-100">
        <div class="px-4 py-3 border-b border-zinc-800 flex items-center justify-between bg-zinc-950/70">
          <div>
            <h4 class="text-sm font-semibold text-white">Differenz ausbuchen &amp; ausgleichen</h4>
            <p class="text-[11px] text-zinc-400">Bucht die exakte Differenz gegen das Gegenkonto und gleicht alle ${selected.length} markierten Positionen gemeinsam aus.</p>
          </div>
          <button type="button" id="oi-diff-cancel-x" class="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs">✕</button>
        </div>
        <div class="p-4 space-y-3 text-xs">
          <div class="p-2.5 rounded-xl bg-zinc-950 border border-zinc-800 space-y-1 font-mono">
            <div class="flex justify-between text-zinc-400">
              <span>Saldo markierte Posten (${esc(clearingAcc)}):</span>
              <span class="text-amber-300">${esc(formatEur(bal.sum))}</span>
            </div>
            <div class="flex justify-between text-zinc-300">
              <span>Ausgleichszeile (${esc(clearingAcc)}):</span>
              <span class="${bal.diffItemAmount >= 0 ? 'text-emerald-400' : 'text-red-400'}">${esc(formatEur(bal.diffItemAmount))}</span>
            </div>
            <div class="flex justify-between text-zinc-100 font-semibold border-t border-zinc-800 pt-1">
              <span>Differenzbuchung (${esc(dlg.offsetAccountId)}):</span>
              <span class="${bal.diffOffsetAmount >= 0 ? 'text-amber-300' : 'text-emerald-400'}">${esc(formatEur(bal.diffOffsetAmount))} ${bal.diffOffsetAmount > 0 ? '(Aufwand)' : '(Minderung)'}</span>
            </div>
          </div>

          ${bal.isLargeDiff ? `
            <div class="p-2.5 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-200 text-[11px]">
              <strong>Hinweis:</strong> Ungewöhnlich große Differenz (${esc(formatAbsEur(bal.absDiff))}${bal.pctOfMax > 0 ? ` / ${Math.round(bal.pctOfMax * 100)} %` : ''}). Bitte prüfe, ob wirklich alle zusammengehörigen Posten markiert wurden.
            </div>
          ` : ''}

          <div>
            <label class="block text-[11px] text-zinc-400 mb-1">Gegenkonto</label>
            <select id="oi-diff-account" class="w-full bg-zinc-950 border border-zinc-700 rounded-xl px-3 py-2 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500">
              ${expenseFirst.map(a => `<option value="${esc(a.id)}" ${String(a.id) === String(dlg.offsetAccountId) ? 'selected' : ''}>${esc(a.id)} – ${esc(a.name)}</option>`).join('')}
            </select>
          </div>

          ${activeCos.length ? `
            <div>
              <label class="block text-[11px] text-zinc-400 mb-1">Kostenstelle / Innenauftrag (optional)</label>
              <select id="oi-diff-co" class="w-full bg-zinc-950 border border-zinc-700 rounded-xl px-3 py-2 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500">
                <option value="">– Ohne Kontierung –</option>
                ${activeCos.map(c => `<option value="${esc(c.id)}" ${String(c.id) === String(dlg.costObjectId || '') ? 'selected' : ''}>${esc(c.code ? `${c.code} · ${c.name}` : c.name)}</option>`).join('')}
              </select>
            </div>
          ` : ''}

          <div>
            <label class="block text-[11px] text-zinc-400 mb-1">Buchungstext</label>
            <input id="oi-diff-desc" type="text" value="${esc(dlg.description)}" placeholder="Trinkgeld / Differenz" class="w-full bg-zinc-950 border border-zinc-700 rounded-xl px-3 py-2 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500">
          </div>
        </div>
        <div class="px-4 py-3 border-t border-zinc-800 flex items-center justify-end gap-2 bg-zinc-950/60">
          <button type="button" id="oi-diff-cancel" class="px-3 py-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-200 transition">Abbrechen</button>
          <button type="button" id="oi-diff-confirm" class="px-3.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold text-xs transition">Differenz buchen &amp; ausgleichen</button>
        </div>
      </div>
    </div>
  `;
}

function renderCategoryDialogHtml(ctx) {
  const st = ctx.openItems;
  const dlg = st?.categoryDialog;
  if (!dlg) return '';
  const entry = (st.entries || []).find(x => x.id === dlg.entryId);
  if (!entry) return '';
  const doc = st.docById?.get(String(entry.docId));
  const items = doc?.fin_document_items || [];
  const bankItem = ctx.findBankItem ? ctx.findBankItem(doc) : items[0];
  const counterItems = bankItem
    ? items.filter(i => i !== bankItem && String(i.id) !== String(bankItem.id))
    : [];
  const currentAcc = String(entry.accountId || counterItems[0]?.account_id || '');
  const isMultiSplit = counterItems.length > 1;
  const targets = RECLASSIFY_TARGETS.filter(t =>
    !(ctx.accounts?.length) || ctx.accounts.some(a => String(a.id) === t.accountId && a.is_active !== false)
  );
  const selectedAcc = String(dlg.targetAccountId || (currentAcc === '1900' ? '4990' : '1900'));

  return `
    <div id="oi-cat-backdrop" class="fixed inset-0 z-[60] bg-black/75 backdrop-blur-sm flex items-center justify-center p-3">
      <div class="bg-zinc-900 border border-zinc-700 rounded-2xl w-full max-w-md shadow-2xl overflow-hidden text-zinc-100">
        <div class="px-4 py-3 border-b border-zinc-800 flex items-center justify-between bg-zinc-950/70">
          <div>
            <h4 class="text-sm font-semibold text-white">Konto / Kategorie ändern</h4>
            <p class="text-[11px] text-zinc-400">Revisionssichere Umbuchung (Storno &amp; Neu) – Status bleibt <span class="text-rose-300">Offen</span>.</p>
          </div>
          <button type="button" id="oi-cat-cancel-x" class="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs">✕</button>
        </div>
        <div class="p-4 space-y-3 text-xs">
          <div class="p-2.5 rounded-xl bg-zinc-950 border border-zinc-800 space-y-0.5">
            <div class="flex items-center justify-between gap-2">
              <span class="font-medium text-zinc-100 truncate">${esc(entry.merchant)}</span>
              <span class="font-mono font-medium shrink-0 ${entry.amount >= 0 ? 'text-emerald-400' : 'text-red-400'}">${esc(formatEur(entry.amount))}</span>
            </div>
            <div class="text-[11px] text-zinc-400 truncate">${esc(entry.date)} · Aktuell: <span class="font-mono text-zinc-200">${esc(currentAcc || '—')}</span> · ${esc(entry.description || '—')}</div>
          </div>

          ${isMultiSplit ? `
            <div class="p-2.5 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-200 text-[11px]">
              Dieser Beleg hat ${counterItems.length} Gegenpositionen. Eine Schnell-Umbuchung fasst sie auf das gewählte Zielkonto zusammen. Für einzelne Teilpositionen nutze den Split-Editor.
            </div>
          ` : ''}

          ${dlg.error ? `
            <div role="alert" class="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/45 text-rose-200 text-[11px]">
              <strong>Umbuchung fehlgeschlagen:</strong> ${esc(dlg.error)}
            </div>
          ` : ''}

          <div class="space-y-1.5">
            <div class="text-[11px] text-zinc-400">Zielkonto wählen</div>
            ${targets.map(t => {
              const active = selectedAcc === t.accountId;
              const isCurrent = currentAcc === t.accountId;
              return `
                <button type="button" data-oi-cat-pick="${esc(t.accountId)}" ${dlg.saving ? 'disabled' : ''} class="w-full text-left px-3 py-2 rounded-xl border transition flex items-center justify-between gap-2 ${active ? 'bg-emerald-500/15 border-emerald-500/60 text-emerald-200' : 'bg-zinc-950/70 border-zinc-800 hover:bg-zinc-800/80 text-zinc-200'} ${dlg.saving ? 'opacity-60 cursor-wait' : ''}">
                  <div class="min-w-0">
                    <div class="font-medium flex items-center gap-1.5">
                      <span>${esc(t.label)}</span>
                      ${isCurrent ? `<span class="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 border border-zinc-700">aktuell</span>` : ''}
                    </div>
                    <div class="text-[11px] text-zinc-400 truncate">${esc(t.hint)}</div>
                  </div>
                  <span class="font-mono text-xs shrink-0">${active ? '✓' : esc(t.accountId)}</span>
                </button>
              `;
            }).join('')}
          </div>
        </div>
        <div class="px-4 py-3 border-t border-zinc-800 flex flex-wrap items-center justify-between gap-2 bg-zinc-950/60">
          <button type="button" id="oi-cat-open-split" ${dlg.saving ? 'disabled' : ''} class="px-2.5 py-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-200 transition disabled:opacity-50">Split-Editor öffnen</button>
          <div class="flex items-center gap-2">
            <button type="button" id="oi-cat-cancel" ${dlg.saving ? 'disabled' : ''} class="px-3 py-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-200 transition disabled:opacity-50">Abbrechen</button>
            <button type="button" id="oi-cat-confirm" ${(selectedAcc === currentAcc || dlg.saving) ? 'disabled' : ''} class="px-3.5 py-1.5 rounded-xl text-xs font-semibold transition ${(selectedAcc === currentAcc || dlg.saving) ? 'bg-zinc-800 text-zinc-500 border border-zinc-700 cursor-not-allowed' : 'stash-brand-grad hover:opacity-90'}">${dlg.saving ? 'Buche um…' : 'Umbuchen'}</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderClearingGroupDialogHtml(ctx) {
  const st = ctx.openItems;
  const gid = st?.clearingGroupDialogId;
  if (!gid) return '';
  const items = (st.entries || []).filter(e => e.clearingId === gid);
  const bal = calcBalance(items);
  const diffItems = items.filter(e => e.isDiffDoc || e.source === 'manual_clearing_diff');
  const clearedDate = items.find(e => e.clearedAt)?.clearedAt;

  return `
    <div id="oi-clr-backdrop" class="fixed inset-0 z-[60] bg-black/75 backdrop-blur-sm flex items-center justify-center p-3">
      <div class="bg-zinc-900 border border-zinc-700 rounded-2xl w-full max-w-xl shadow-2xl overflow-hidden text-zinc-100">
        <div class="px-4 py-3 border-b border-zinc-800 flex items-center justify-between bg-zinc-950/70">
          <div>
            <h4 class="text-sm font-semibold text-white">Ausgleichsgruppe <span class="font-mono text-emerald-300">AUGBL ${esc(shortAugbl(gid))}</span></h4>
            <p class="text-[11px] text-zinc-400">${clearedDate ? `Ausgeglichen am ${esc(formatDateDe(clearedDate))}` : 'Ausgeglichene Positionen'} · ID: <span class="font-mono">${esc(gid)}</span></p>
          </div>
          <button type="button" id="oi-clr-close-x" class="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs">✕</button>
        </div>
        <div class="p-4 space-y-3 text-xs max-h-[60vh] overflow-y-auto">
          <div class="divide-y divide-zinc-800 rounded-xl border border-zinc-800 bg-zinc-950/70 overflow-hidden">
            ${items.map(it => {
              const cp = getCounterpartSummary(it, items);
              return `
              <div class="px-3 py-2 flex items-center justify-between gap-2">
                <div class="min-w-0">
                  <div class="font-medium text-zinc-100 flex items-center gap-1.5">
                    <button type="button" data-oi-open-doc="${esc(it.docId)}" class="text-left hover:text-emerald-300 transition truncate" title="Belegdetails öffnen">${esc(it.merchant)}</button>
                    ${(it.isDiffDoc || it.source === 'manual_clearing_diff') ? `<span class="px-1.5 py-0.5 rounded bg-fuchsia-500/15 text-fuchsia-300 border border-fuchsia-500/30 text-[10px]">Differenzbuchung</span>` : ''}
                  </div>
                  <div class="text-[11px] text-zinc-400 truncate">${esc(it.date)} · Konto ${esc(it.accountId)} · ${esc(it.description || '—')}</div>
                  ${cp ? `<div class="text-[11px] text-zinc-500 truncate mt-0.5" title="${esc(cp.fullText)}">${esc(cp.label)}: <span class="text-zinc-300">${esc(cp.text)}</span></div>` : ''}
                </div>
                <div class="flex items-center gap-2 shrink-0">
                  ${(it.isDiffDoc || it.source === 'manual_clearing_diff') && it.status !== 'reversed' ? `
                    <button type="button" data-oi-reverse-diff="${esc(it.docId)}" class="px-2 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 text-[10px] transition">Stornieren</button>
                  ` : ''}
                  <span class="font-mono font-medium ${it.amount >= 0 ? 'text-emerald-400' : 'text-red-400'}">${esc(formatEur(it.amount))}</span>
                </div>
              </div>
            `;
            }).join('') || `<div class="p-3 text-zinc-500 text-center">Keine weiteren Positionen geladen.</div>`}
          </div>

          <div class="flex justify-between font-mono text-xs px-1">
            <span class="text-zinc-400">Gesamtsaldo der Gruppe:</span>
            <span class="${bal.isBalanced ? 'text-emerald-400' : 'text-amber-300'}">${esc(formatEur(bal.sum))}</span>
          </div>

          ${diffItems.length ? `
            <div class="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-[11px]">
              Zu dieser Ausgleichsgruppe gehört eine automatische Differenzbuchung. „Ausgleich aufheben“ setzt alle Zeilen zurück auf <strong>offen</strong>, ohne Belege zu löschen – die Differenzbuchung kannst du bei Bedarf hier separat stornieren.
            </div>
          ` : ''}
        </div>
        <div class="px-4 py-3 border-t border-zinc-800 flex flex-wrap items-center justify-between gap-2 bg-zinc-950/60">
          <button type="button" id="oi-clr-reset" class="px-3 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 text-xs font-medium transition">Ausgleich aufheben (FBRA)</button>
          <button type="button" id="oi-clr-close" class="px-3 py-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-200 transition">Schließen</button>
        </div>
      </div>
    </div>
  `;
}

function bindActionBarEvents(ctx, modal) {
  modal.querySelector('#oi-clear-selection')?.addEventListener('click', () => {
    ctx.openItems.selectedIds.clear();
    refreshOpenItemsBody(ctx);
  });

  modal.querySelector('#oi-btn-clear')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const selected = getSelectedEntries(ctx.openItems);
    if (selected.length < 2) return;
    const bal = calcBalance(selected);
    if (!bal.isBalanced) return;

    btn.disabled = true;
    try {
      const itemIds = selected.flatMap(it => it.itemIds || []).filter(Boolean);
      const docIds = selected.map(it => it.docId).filter(Boolean);
      const res = await ctx.ledger.clearLineItems({ itemIds, docIds });
      ctx.openItems.selectedIds.clear();
      ctx.onNotify(`✓ ${selected.length} Posten ausgeglichen (AUGBL ${shortAugbl(res.clearingId)}).`);
      await openOpenItemsModal(ctx, { force: true });
      ctx.refresh?.().catch(() => {});
    } catch (err) {
      btn.disabled = false;
      ctx.onNotify('Ausgleich fehlgeschlagen: ' + (err.message || err));
    }
  });

  modal.querySelector('#oi-btn-diff-clear')?.addEventListener('click', () => {
    const selected = getSelectedEntries(ctx.openItems);
    if (selected.length < 2) return;
    ctx.openItems.diffDialog = {
      offsetAccountId: findDefaultOffsetAccountId(ctx),
      costObjectId: findDefaultCostObjectId(ctx, selected),
      description: 'Trinkgeld / Differenz'
    };
    renderOpenItemsModal(ctx);
  });
}

function bindDialogEvents(ctx, modal) {
  // Differenz-Dialog
  const closeDiff = () => {
    ctx.openItems.diffDialog = null;
    renderOpenItemsModal(ctx);
  };
  modal.querySelector('#oi-diff-cancel')?.addEventListener('click', closeDiff);
  modal.querySelector('#oi-diff-cancel-x')?.addEventListener('click', closeDiff);
  modal.querySelector('#oi-diff-account')?.addEventListener('change', (e) => {
    if (ctx.openItems?.diffDialog) {
      ctx.openItems.diffDialog.offsetAccountId = e.target.value;
      renderOpenItemsModal(ctx);
    }
  });
  modal.querySelector('#oi-diff-co')?.addEventListener('change', (e) => {
    if (ctx.openItems?.diffDialog) ctx.openItems.diffDialog.costObjectId = e.target.value;
  });
  modal.querySelector('#oi-diff-desc')?.addEventListener('input', (e) => {
    if (ctx.openItems?.diffDialog) ctx.openItems.diffDialog.description = e.target.value;
  });
  modal.querySelector('#oi-diff-confirm')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const dlg = ctx.openItems?.diffDialog;
    const selected = getSelectedEntries(ctx.openItems);
    if (!dlg || selected.length < 2) return;

    btn.disabled = true;
    try {
      const clearingAccountId = selected[0]?.accountId || '1900';
      const merchantId = selected.find(s => s.merchantId)?.merchantId || null;
      const latestDate = [...selected].map(s => s.date).filter(Boolean).sort().pop() || new Date().toISOString().slice(0, 10);
      const res = await ctx.ledger.postClearingDifferenceAndClear({
        items: selected,
        clearingAccountId,
        offsetAccountId: dlg.offsetAccountId || '4510',
        costObjectId: dlg.costObjectId || null,
        description: dlg.description || 'Trinkgeld / Differenz',
        postingDate: latestDate,
        merchantId
      });
      ctx.openItems.diffDialog = null;
      ctx.openItems.selectedIds.clear();
      ctx.onNotify(`✓ Differenz (${formatAbsEur(res.differenceAmount)}) auf ${dlg.offsetAccountId} ausgebucht & ausgeglichen (AUGBL ${shortAugbl(res.clearingId)}).`);
      await openOpenItemsModal(ctx, { force: true });
      ctx.refresh?.().catch(() => {});
    } catch (err) {
      btn.disabled = false;
      ctx.onNotify('Differenzausgleich fehlgeschlagen: ' + (err.message || err));
    }
  });

  // Konto-/Kategorie-Änderungsdialog (revisionssichere Umbuchung über Storno & Neu)
  const closeCat = () => {
    if (ctx.openItems?.categoryDialog?.saving) return;
    if (ctx.openItems) ctx.openItems.categoryDialog = null;
    renderOpenItemsModal(ctx);
  };
  modal.querySelector('#oi-cat-cancel')?.addEventListener('click', closeCat);
  modal.querySelector('#oi-cat-cancel-x')?.addEventListener('click', closeCat);
  modal.querySelector('#oi-cat-backdrop')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeCat();
  });
  modal.querySelectorAll('[data-oi-cat-pick]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (ctx.openItems?.categoryDialog && !ctx.openItems.categoryDialog.saving) {
        ctx.openItems.categoryDialog.targetAccountId = btn.dataset.oiCatPick;
        ctx.openItems.categoryDialog.error = null;
        renderOpenItemsModal(ctx);
      }
    });
  });
  modal.querySelector('#oi-cat-open-split')?.addEventListener('click', () => {
    const dlg = ctx.openItems?.categoryDialog;
    if (dlg?.saving) return;
    const entry = (ctx.openItems?.entries || []).find(x => x.id === dlg?.entryId);
    if (!entry) return;
    openDocDetailById(ctx, entry.docId);
  });
  modal.querySelector('#oi-cat-confirm')?.addEventListener('click', async () => {
    const dlg = ctx.openItems?.categoryDialog;
    if (!dlg || dlg.saving) return;
    const entry = (ctx.openItems?.entries || []).find(x => x.id === dlg?.entryId);
    const targetAcc = String(dlg?.targetAccountId || '').trim();
    if (!entry || !targetAcc || targetAcc === String(entry.accountId || '')) return;

    const doc = ctx.openItems?.docById?.get(String(entry.docId));
    if (!doc) {
      dlg.error = 'Belegdaten konnten nicht geladen werden.';
      renderOpenItemsModal(ctx);
      ctx.onNotify(dlg.error);
      return;
    }
    const items = doc.fin_document_items || [];
    const bankItem = ctx.findBankItem ? ctx.findBankItem(doc) : items[0];
    const bankAmount = Number(bankItem?.amount);
    if (!bankItem?.account_id || !Number.isFinite(bankAmount) || Math.abs(bankAmount) < 0.005) {
      ctx.onNotify('Keine eindeutige Bankseite gefunden – bitte im Split-Editor umbuchen.');
      openDocDetailById(ctx, entry.docId);
      return;
    }
    const counterItems = items.filter(i => i !== bankItem && String(i.id) !== String(bankItem.id));
    const counterAmount = Math.round((-bankAmount) * 100) / 100;
    const desc = (counterItems[0]?.description || entry.description || bankItem.description || '').trim();
    const bankDesc = (bankItem.description || entry.description || '').trim();

    dlg.saving = true;
    dlg.error = null;
    renderOpenItemsModal(ctx);

    let newDocId;
    try {
      newDocId = await ctx.ledger.reclassifyOrSplitDocument(
        doc.id,
        String(bankItem.account_id),
        bankAmount,
        [{ account_id: targetAcc, amount: counterAmount, description: desc }],
        {
          preserveOpen: true,
          bankDescription: bankDesc,
          notes: doc.notes || '',
          localStatus: doc.status,
          localReversedBy: doc.reversed_by_doc_id || null,
          localUpdatedAt: doc.updated_at || null
        }
      );
    } catch (err) {
      const rawMsg = String(err?.message || '');
      const isAlreadyReversed = Boolean(
        err?.alreadyReversed
        || err?.code === 'P0001'
        || /bereits storniert|already reversed/i.test(rawMsg)
      );

      if (isAlreadyReversed) {
        // Stornierten Beleg lokal sofort entfernen, Dialog schließen, sauber neu laden & Warnung zeigen
        if (typeof ctx.markDocumentReversedLocally === 'function') {
          ctx.markDocumentReversedLocally(doc.id);
        } else if (Array.isArray(ctx.rawDocuments)) {
          ctx.rawDocuments = ctx.rawDocuments.filter(d => String(d.id) !== String(doc.id));
        }
        if (ctx.openItems) {
          const remainingDocs = [...(ctx.openItems.docById?.values() || [])]
            .filter(d => String(d.id) !== String(doc.id));
          const updated = classifyOpenItems(ctx, remainingDocs);
          ctx.openItems.categoryDialog = null;
          ctx.openItems.entries = updated.entries;
          ctx.openItems.docById = updated.docById;
          ctx.openItems.summary = summarizeCategories(updated.entries);
          ctx.openItems.selectedIds?.delete(entry.id);
          renderOpenItemsModal(ctx);
        }
        ctx.onNotify('Dieser Beleg wurde bereits storniert – Ansicht wurde aktualisiert.');
        try {
          await openOpenItemsModal(ctx, { force: true, keepEntries: true });
        } catch (reloadErr) {
          ctx.onNotify('Postenliste konnte nicht neu geladen werden: ' + formatSupabaseError(reloadErr));
        }
        ctx.refresh?.().catch(() => {});
        return;
      }

      const msg = formatSupabaseError(err, 'Umbuchung fehlgeschlagen.');
      if (ctx.openItems?.categoryDialog) {
        ctx.openItems.categoryDialog.saving = false;
        ctx.openItems.categoryDialog.error = msg;
        renderOpenItemsModal(ctx);
      }
      ctx.onNotify('Umbuchung fehlgeschlagen: ' + msg);
      return;
    }

    // Lokalen Zustand (openItems + rawDocuments) sofort synchronisieren,
    // damit der alte stornierte 4100-Beleg niemals kurzzeitig wieder aufblitzt.
    const prevCat = ctx.openItems.category;
    const targetLabel = RECLASSIFY_TARGETS.find(t => t.accountId === targetAcc)?.label || targetAcc;
    const newDoc = {
      ...doc,
      id: String(newDocId),
      status: 'open',
      reversed_by_doc_id: null,
      raw_hash: `reclass:${doc.id}`,
      total_amount: Math.round(Math.abs(bankAmount) * 100) / 100,
      fin_document_items: [
        {
          id: `tmp:${newDocId}:1`,
          line_no: 1,
          account_id: String(bankItem.account_id),
          amount: Math.round(bankAmount * 100) / 100,
          description: bankDesc,
          clearing_id: null,
          cleared_at: null
        },
        {
          id: `tmp:${newDocId}:2`,
          line_no: 2,
          account_id: targetAcc,
          amount: counterAmount,
          description: desc,
          clearing_id: null,
          cleared_at: null
        }
      ]
    };

    if (typeof ctx.markDocumentReversedLocally === 'function') {
      ctx.markDocumentReversedLocally(doc.id);
    } else if (Array.isArray(ctx.rawDocuments)) {
      ctx.rawDocuments = ctx.rawDocuments.filter(d => String(d.id) !== String(doc.id));
    }
    if (Array.isArray(ctx.rawDocuments) && !ctx.rawDocuments.some(d => String(d.id) === String(newDocId))) {
      ctx.rawDocuments.unshift(newDoc);
      ctx.rebuildReversalIndex?.();
    }

    const patchedDocs = [...(ctx.openItems.docById?.values() || [])]
      .filter(d => String(d.id) !== String(doc.id) && String(d.id) !== String(newDocId));
    patchedDocs.push(newDoc);
    const patched = classifyOpenItems(ctx, patchedDocs);
    const nextCat = prevCat === 'other' ? 'all' : prevCat;
    ctx.openItems.categoryDialog = null;
    ctx.openItems.entries = patched.entries;
    ctx.openItems.docById = patched.docById;
    ctx.openItems.summary = summarizeCategories(patched.entries);
    ctx.openItems.category = nextCat;
    ctx.openItems.selectedIds?.delete(entry.id);
    ctx.onNotify(`✓ Posten auf „${targetLabel}“ umgebucht (bleibt offen).`);
    renderOpenItemsModal(ctx);

    try {
      await openOpenItemsModal(ctx, {
        force: true,
        keepEntries: true,
        state: { category: nextCat }
      });
    } catch (reloadErr) {
      ctx.onNotify('Postenliste konnte nicht neu geladen werden: ' + (reloadErr?.message || reloadErr));
    }
    ctx.refresh?.().catch(() => {});
  });

  // Ausgleichsgruppen-Dialog (Details / FBRA)
  const closeClr = () => {
    ctx.openItems.clearingGroupDialogId = null;
    renderOpenItemsModal(ctx);
  };
  modal.querySelector('#oi-clr-close')?.addEventListener('click', closeClr);
  modal.querySelector('#oi-clr-close-x')?.addEventListener('click', closeClr);
  modal.querySelectorAll('#oi-clr-backdrop [data-oi-open-doc]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openDocDetailById(ctx, btn.dataset.oiOpenDoc);
    });
  });
  modal.querySelector('#oi-clr-reset')?.addEventListener('click', async (e) => {
    const gid = ctx.openItems?.clearingGroupDialogId;
    if (!gid) return;
    const ok = await confirmDialog({
      title: 'Ausgleich aufheben?',
      message: `Alle Positionen der Gruppe AUGBL ${shortAugbl(gid)} werden wieder als offene Posten markiert (clearing_id = NULL). Belege werden nicht gelöscht.`,
      confirmLabel: 'Ausgleich aufheben',
      danger: true
    });
    if (!ok) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await ctx.ledger.resetLineItemClearing({ clearingId: gid });
      ctx.openItems.clearingGroupDialogId = null;
      const hint = res.diffDocIds?.length
        ? ' Hinweis: Eine zugehörige Differenzbuchung blieb bestehen und kann separat storniert werden.'
        : '';
      ctx.onNotify(`✓ Ausgleich AUGBL ${shortAugbl(gid)} aufgehoben.${hint}`);
      await openOpenItemsModal(ctx, { force: true });
      ctx.refresh?.().catch(() => {});
    } catch (err) {
      btn.disabled = false;
      ctx.onNotify('Fehler beim Aufheben: ' + (err.message || err));
    }
  });
  modal.querySelectorAll('[data-oi-reverse-diff]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const docId = btn.dataset.oiReverseDiff;
      const ok = await confirmDialog({
        title: 'Differenzbeleg stornieren?',
        message: 'Der automatisch erzeugte Differenzbeleg wird revisionssicher storniert.',
        confirmLabel: 'Stornieren',
        danger: true
      });
      if (!ok) return;
      btn.disabled = true;
      try {
        await ctx.ledger.reverseDocument(docId);
        ctx.onNotify('✓ Differenzbeleg storniert.');
        await openOpenItemsModal(ctx, { force: true });
        ctx.refresh?.().catch(() => {});
      } catch (err) {
        btn.disabled = false;
        ctx.onNotify('Storno fehlgeschlagen: ' + (err.message || err));
      }
    });
  });
}

function bindOpenItemsRowEvents(ctx, modal) {
  const listWrap = modal.querySelector('#oi-list-wrap') || modal;

  // Checkboxen abfangen, damit ein Klick nicht den Split-Editor öffnet
  listWrap.querySelectorAll('[data-oi-check-wrap]').forEach(lbl => {
    lbl.addEventListener('click', (e) => e.stopPropagation());
  });
  listWrap.querySelectorAll('[data-oi-select]').forEach(cb => {
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', (e) => {
      const id = e.currentTarget.dataset.oiSelect;
      if (e.currentTarget.checked) ctx.openItems.selectedIds.add(id);
      else ctx.openItems.selectedIds.delete(id);
      refreshOpenItemsBody(ctx);
    });
  });

  bindRowSplitDelegation(listWrap, {
    rowSelector: '[data-oi-open][data-split-row-id]',
    triggerSelector: '[data-split-trigger]',
    onSplit: (_row, docId) => {
      const st = ctx.openItems;
      const doc = st?.docById?.get(String(docId));
      if (!doc || String(doc.status || '').toLowerCase() === 'reversed' || doc.reversed_by_doc_id) return;
      const filtered = getFilteredEntries(st);
      const seen = new Set();
      const ids = [];
      const docById = new Map();
      const entryCategoryById = new Map();
      for (const e of filtered) {
        const id = String(e.docId);
        if (seen.has(id)) continue;
        const d = st.docById?.get(id);
        if (!d || String(d.status || '').toLowerCase() === 'reversed' || d.reversed_by_doc_id) continue;
        if (st.statusFilter === 'open' && !e.isOpen) continue;
        if (st.statusFilter === 'closed' && e.isOpen) continue;
        seen.add(id);
        ids.push(id);
        docById.set(id, d);
        entryCategoryById.set(id, e.category);
      }
      const savedState = {
        category: st.category || 'all',
        statusFilter: st.statusFilter || 'all',
        search: st.search || ''
      };
      ctx.returnToOpenItems = savedState;
      const currentIndex = ids.indexOf(String(docId));
      const queueContext = {
        sourceView: 'open-items',
        label: 'Offene Posten',
        filter: savedState,
        tolerance: null,
        sort: null,
        ids,
        currentIndex: currentIndex >= 0 ? currentIndex : 0,
        processedIds: new Set(),
        docById,
        entryCategoryById
      };
      closeOpenItemsModal(ctx);
      ctx.openModal(doc, null, { queueContext });
    }
  });

  modal.querySelectorAll('[data-oi-edit-cat]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const entryId = btn.dataset.oiEditCat;
      const entry = (ctx.openItems?.entries || []).find(x => x.id === entryId);
      if (!entry || !canEditEntryCategory(entry)) return;
      ctx.openItems.categoryDialog = {
        entryId,
        targetAccountId: String(entry.accountId) === '1900' ? '4990' : '1900',
        saving: false,
        error: null
      };
      renderOpenItemsModal(ctx);
    });
  });

  modal.querySelectorAll('[data-oi-open-clr]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      ctx.openItems.clearingGroupDialogId = btn.dataset.oiOpenClr;
      renderOpenItemsModal(ctx);
    });
  });

  modal.querySelectorAll('[data-oi-open-doc]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openDocDetailById(ctx, btn.dataset.oiOpenDoc);
    });
  });

  modal.querySelectorAll('[data-oi-show-pair]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const pairId = btn.dataset.oiShowPair;
      ctx.openItems.category = 'all';
      ctx.openItems.statusFilter = 'all';
      renderOpenItemsModal(ctx);
      const target = document.getElementById('open-items-modal')?.querySelector(`[data-oi-pair="${CSS.escape(pairId)}"]`);
      target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  });

  modal.querySelectorAll('[data-oi-clear-pair]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (btn.disabled) return;
      const pairId = btn.dataset.oiClearPair;
      const members = (ctx.openItems?.entries || []).filter(
        x => !x.clearingId && x.pairId === pairId && x.isOpen && x.selectable && x.itemIds?.length
      );
      if (members.length < 2) {
        ctx.onNotify('Keine vollständige offene Vorschlagsgruppe gefunden.');
        return;
      }
      const bal = calcBalance(members);
      if (!bal.isBalanced) {
        ctx.onNotify(`Ausgleich nicht möglich: Saldo ist ${formatEur(bal.sum)} (muss 0,00 € sein).`);
        return;
      }

      const prevLabel = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Verbinde…';
      try {
        const itemIds = members.flatMap(it => it.itemIds || []).filter(Boolean);
        const docIds = members.map(it => it.docId).filter(Boolean);
        const res = await ctx.ledger.clearLineItems({ itemIds, docIds });
        for (const it of members) ctx.openItems?.selectedIds?.delete(it.id);
        ctx.onNotify(`✓ ${members.length} Posten verbunden & ausgeglichen (AUGBL ${shortAugbl(res.clearingId)}).`);
        await openOpenItemsModal(ctx, { force: true });
        ctx.refresh?.().catch(() => {});
      } catch (err) {
        btn.disabled = false;
        btn.textContent = prevLabel;
        ctx.onNotify('Verbinden fehlgeschlagen: ' + formatSupabaseError(err));
      }
    });
  });

  modal.querySelectorAll('[data-oi-toggle]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const docId = btn.dataset.oiToggle;
      const nextStatus = btn.dataset.nextStatus === 'open' ? 'open' : 'cleared';
      btn.disabled = true;
      try {
        const { error } = await ctx.sb.from('fin_documents').update({ status: nextStatus }).eq('id', docId);
        if (error) throw error;
        ctx.onNotify(nextStatus === 'open' ? 'Beleg wieder geöffnet.' : 'Beleg als geklärt markiert.');
        await openOpenItemsModal(ctx, { force: true });
        ctx.refresh().catch(() => {});
      } catch (err) {
        btn.disabled = false;
        ctx.onNotify('Fehler: ' + (err.message || err));
      }
    });
  });
}

function refreshOpenItemsBody(ctx) {
  const modal = document.getElementById('open-items-modal');
  const st = ctx.openItems;
  if (!modal || !st) return;
  const filtered = getFilteredEntries(st);
  const wrap = modal.querySelector('#oi-list-wrap');
  if (wrap) {
    const prevScroll = wrap.scrollTop;
    wrap.innerHTML = renderRowsHtml(ctx, filtered);
    wrap.scrollTop = prevScroll;
    bindOpenItemsRowEvents(ctx, modal);
  }
  const barWrap = modal.querySelector('#oi-action-bar-wrap');
  if (barWrap) {
    barWrap.innerHTML = renderActionBarHtml(ctx);
    bindActionBarEvents(ctx, modal);
  }
  const countEl = modal.querySelector('#oi-filtered-count');
  if (countEl) {
    const sum = filtered.reduce((s, e) => s + (Number(e.amount) || 0), 0);
    countEl.textContent = st.loading ? 'Lade offene Posten…' : `${filtered.length} Posten · Summe ${formatEur(sum)}`;
  }
  const filterJournalBtn = modal.querySelector('#oi-filter-journal');
  if (filterJournalBtn) {
    const cat = CATEGORIES.find(c => c.key === st.category);
    filterJournalBtn.classList.toggle('hidden', !cat?.accountIds);
  }
}

export function renderOpenItemsModal(ctx) {
  let modal = document.getElementById('open-items-modal');
  const st = ctx.openItems;
  if (!st) {
    if (modal) modal.remove();
    document.body.style.overflow = '';
    return;
  }

  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'open-items-modal';
    modal.className = 'fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-5';
    document.body.appendChild(modal);
  }
  document.body.style.overflow = 'hidden';

  const s = st.summary;
  const filtered = getFilteredEntries(st);
  const filteredSum = filtered.reduce((acc, e) => acc + (Number(e.amount) || 0), 0);
  const activeCat = CATEGORIES.find(c => c.key === st.category);

  const kpiCard = (key, title, info, tone) => {
    const active = st.category === key;
    const dotColor = info.count > 0 ? '#f43f5e' : '#10b981';
    return `
      <button type="button" data-oi-cat="${key}" class="text-left p-2.5 sm:p-3 rounded-xl border transition ${active ? 'bg-zinc-800/90 border-emerald-500/60' : 'bg-zinc-950/70 border-zinc-800 hover:bg-zinc-900'}">
        <div class="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
          <span class="inline-flex items-center gap-1.5"><span class="rounded-full" style="width:6px;height:6px;background:${dotColor};display:inline-block"></span>${esc(title)}</span>
          <span class="font-mono text-zinc-500">${st.loading ? '…' : `${info.count} offen`}</span>
        </div>
        <div class="mt-1 font-mono text-sm sm:text-base font-semibold" style="${tone}">${st.loading ? '—' : formatEur(info.total)}</div>
      </button>
    `;
  };

  modal.innerHTML = `
    <div class="relative bg-zinc-900 border border-zinc-800 rounded-2xl w-full max-w-6xl flex flex-col shadow-2xl overflow-hidden text-zinc-100" style="height:90vh;height:90dvh;max-height:90vh;max-height:90dvh;">
      <div class="shrink-0 px-4 sm:px-5 py-3.5 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-3 bg-zinc-950/60" style="flex-shrink:0;">
        <div>
          <h3 class="text-base font-semibold text-white">Offene Postenliste</h3>
          <p class="text-xs text-zinc-400">Markiere 2+ offene Posten zum Ausgleichen (inkl. Differenzbuchung wie Trinkgeld). Klick auf eine Zeile öffnet den Beleg.</p>
        </div>
        <div class="flex items-center gap-2">
          <button type="button" id="oi-refresh" class="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-200 transition">Aktualisieren</button>
          <button type="button" id="oi-export" class="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-200 transition">CSV-Export</button>
          <button type="button" id="oi-close" aria-label="Schließen" class="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-300 text-xs transition inline-flex items-center justify-center">✕</button>
        </div>
      </div>

      <div class="shrink-0 px-4 sm:px-5 py-3 border-b border-zinc-800 space-y-2.5 bg-zinc-900/80" style="flex-shrink:0;">
        <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
          ${kpiCard('4990', 'Klärung 4990', s['4990'], 'color:#fde047;')}
          ${kpiCard('1900', 'Ember-Bons 1900', s['1900'], 'color:#fb923c;')}
          ${kpiCard('1310', 'Forderungen 1310', s['1310'], 'color:#6ee7b7;')}
          ${kpiCard('1320', 'Pfandguthaben 1320', s['1320'], 'color:#5eead4;')}
          ${kpiCard('2120', 'Verbindl. 2120', s['2120'], 'color:#d8b4fe;')}
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <div class="flex bg-zinc-950 p-1 rounded-lg border border-zinc-800 text-xs overflow-x-auto max-w-full">
              ${CATEGORIES.filter(c => (c.key !== 'other' || s.other.count > 0) && (c.key !== 'clearing1900' || s.clearing1900.count + s.clearing1900.closedCount > 0) && (c.key !== 'audit1900' || s.audit1900.count > 0)).map(c => `
                <button type="button" data-oi-cat="${c.key}" class="px-2.5 py-1 rounded whitespace-nowrap transition ${st.category === c.key ? (c.key === 'audit1900' ? 'bg-amber-500/25 text-amber-200 border border-amber-500/40 font-semibold' : 'stash-brand-grad font-semibold') : 'text-zinc-400 hover:text-zinc-200'}">${esc(c.label)}${c.key === 'audit1900' ? ` (${s.audit1900.count})` : ''}</button>
              `).join('')}
            </div>
            <div class="flex bg-zinc-950 p-1 rounded-lg border border-zinc-800 text-xs">
              <button type="button" data-oi-status="all" class="px-2 py-1 rounded whitespace-nowrap transition ${st.statusFilter === 'all' ? 'bg-zinc-700 text-white' : 'text-zinc-400 hover:text-white'}">Alle</button>
              <button type="button" data-oi-status="open" style="${st.statusFilter === 'open' ? 'background:#e11d48;color:#fff;' : ''}" class="inline-flex items-center gap-1.5 px-2 py-1 rounded whitespace-nowrap transition ${st.statusFilter === 'open' ? '' : 'text-zinc-400 hover:text-white'}"><span class="rounded-full" style="width:6px;height:6px;background:${st.statusFilter === 'open' ? '#fff' : '#f43f5e'};display:inline-block"></span>Offene Posten</button>
              <button type="button" data-oi-status="closed" class="inline-flex items-center gap-1.5 px-2 py-1 rounded whitespace-nowrap transition ${st.statusFilter === 'closed' ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}"><span class="rounded-full" style="width:6px;height:6px;background:${st.statusFilter === 'closed' ? '#09090B' : '#10b981'};display:inline-block"></span>Ausgeglichene Posten</button>
            </div>
          </div>
          <div class="flex items-center gap-2 flex-1 sm:flex-initial sm:min-w-[260px]">
            <input id="oi-search" type="search" value="${esc(st.search)}" placeholder="Suche (Partner, Text, AUGBL, Datum…)" class="w-full py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg px-2.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500">
            <button type="button" id="oi-filter-journal" class="${activeCat?.accountIds ? '' : 'hidden '}px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-emerald-300 whitespace-nowrap transition">Im Journal zeigen</button>
          </div>
        </div>
        <div id="oi-filtered-count" class="text-[11px] text-zinc-400 font-mono">${st.loading ? 'Lade offene Posten…' : `${filtered.length} Posten · Summe ${formatEur(filteredSum)}`}</div>
      </div>

      <div id="oi-list-wrap" class="flex-1 overflow-y-auto p-3 sm:p-5" style="min-height:0;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;">
        ${renderRowsHtml(ctx, filtered)}
      </div>

      <div id="oi-action-bar-wrap" class="shrink-0">
        ${renderActionBarHtml(ctx)}
      </div>

      ${renderDiffDialogHtml(ctx)}
      ${renderCategoryDialogHtml(ctx)}
      ${renderClearingGroupDialogHtml(ctx)}
    </div>
  `;

  modal.querySelector('#oi-close')?.addEventListener('click', () => closeOpenItemsModal(ctx));
  modal.querySelector('#oi-refresh')?.addEventListener('click', () => {
    openOpenItemsModal(ctx, { force: true }).catch(err => ctx.onNotify('Aktualisieren fehlgeschlagen: ' + (err.message || err)));
  });
  modal.querySelector('#oi-export')?.addEventListener('click', () => {
    exportOpenItemsCsv(getFilteredEntries(ctx.openItems));
  });
  modal.querySelectorAll('[data-oi-cat]').forEach(btn => {
    btn.addEventListener('click', () => {
      ctx.openItems.category = btn.dataset.oiCat;
      renderOpenItemsModal(ctx);
    });
  });
  modal.querySelectorAll('[data-oi-status]').forEach(btn => {
    btn.addEventListener('click', () => {
      ctx.openItems.statusFilter = btn.dataset.oiStatus;
      renderOpenItemsModal(ctx);
    });
  });
  modal.querySelector('#oi-search')?.addEventListener('input', (e) => {
    ctx.openItems.search = e.target.value;
    refreshOpenItemsBody(ctx);
  });
  modal.querySelector('#oi-filter-journal')?.addEventListener('click', () => {
    const cat = CATEGORIES.find(c => c.key === ctx.openItems?.category);
    if (!cat?.accountIds) return;
    const accFilter = cat.accountIds.filter(id => ctx.accounts?.some(a => String(a.id) === id));
    closeOpenItemsModal(ctx);
    if (cat.key === '4990') {
      ctx.filterMode = 'unassigned';
      ctx.filters = ctx.emptyFilters();
    } else {
      ctx.filterMode = 'active';
      ctx.filters = { ...ctx.emptyFilters(), category: accFilter.length ? accFilter : cat.accountIds };
    }
    ctx.refresh().catch(err => ctx.onNotify('Fehler beim Laden: ' + (err.message || err)));
  });

  bindOpenItemsRowEvents(ctx, modal);
  bindActionBarEvents(ctx, modal);
  bindDialogEvents(ctx, modal);
}
