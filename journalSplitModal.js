// journalSplitModal.js – Split- & Kategorisierungs-Modal inkl. KI-/Historien-Vorschläge, Bon-Positionen und Storno
import { confirmDialog } from './confirmDialog.js?v=20261231-006';
import { getAiConfig, suggestWithAi } from './aiSuggest.js?v=20261231-006';
import { makePicker, closePicker } from './picker.js?v=20261231-006';
import { uploadDmsFile, openDmsPreviewModal, enqueueOfflineDms, hasPendingDmsForDoc, normalizeDmsRef } from './dms.js?v=20261231-006';
import { openCaptureSourceDialog } from './capture.js?v=20261231-006';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isReversedDoc = doc => Boolean(doc && (String(doc.status || '').toLowerCase() === 'reversed' || doc.reversed_by_doc_id || doc.is_reversed));
const isOpenEditableDateDoc = doc => Boolean(doc && !isReversedDoc(doc) && String(doc.status || '').toLowerCase() === 'open');

function toTimeInputValue(createdAt) {
  if (!createdAt) return '';
  const d = new Date(createdAt);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function isValidIsoDateStrict(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str || '').trim());
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const probe = new Date(Date.UTC(y, mo - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() + 1 === mo && probe.getUTCDate() === d;
}

function buildModalMetaText(ctx, doc, bankItem) {
  const displayDate = ctx.getDisplayDate(doc, bankItem);
  const dateMeta = displayDate && doc.posting_date && displayDate !== doc.posting_date
    ? `${displayDate} (gebucht ${doc.posting_date})`
    : (displayDate || doc.posting_date || '');
  const createdTime = ctx.formatCreatedTime ? ctx.formatCreatedTime(doc) : '';
  return `${dateMeta}${createdTime ? ` · ${createdTime} Uhr` : ''} · ${ctx.getAccountName(bankItem.account_id)} · Quelle: ${doc.source}`;
}

function hideDateEditor() {
  const editor = document.getElementById('modal-date-editor');
  const errEl = document.getElementById('modal-date-error');
  if (editor) editor.classList.add('hidden');
  if (errEl) {
    errEl.textContent = '';
    errEl.classList.add('hidden');
  }
}

export function parseSplitAmount(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  let s = String(val ?? '').trim().replace(/\s+/g, '');
  if (!s) return 0;
  s = s.replace(/[\u2212\u2013\u2014]/g, '-');
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else {
    s = s.replace(',', '.');
  }
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
}

export function formatSplitAmountInput(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '';
  const rounded = Math.round(num * 100) / 100;
  if (rounded === 0) return '';
  return rounded.toFixed(2).replace('.', ',');
}

export const FORBIDDEN_SUMMARY_ACCOUNTS = new Set([
  '1000', '1100', '1300', '1400',
  '4300', '4400', '4500', '4600', '4700'
]);

/**
 * Prüft, ob ein Zielkonto ein direkt nicht bebuchbares Sammelkonto ist.
 * Das Klärungskonto 4990 bleibt ausdrücklich als Ziel zulässig.
 */
export function getBlockedSummaryAccount(accountId, summaryIds = null) {
  const id = String(accountId ?? '').trim();
  if (!id || id === '4990') return null;
  if (FORBIDDEN_SUMMARY_ACCOUNTS.has(id)) return id;
  if (summaryIds && typeof summaryIds.has === 'function' && summaryIds.has(id)) return id;
  return null;
}

const ROW_SPLIT_BYPASS_SELECTOR = 'input, select, textarea, label, [data-select-col], .doc-select-wrap, a[href]';
const delegatedContainers = new WeakMap();

/**
 * Prüft, ob ein Event innerhalb einer Zeile aus einem Auswahl- oder Steuerelement stammt,
 * das keinen Row-Click-Split auslösen darf (Checkbox, Label, Links, sonstige Buttons).
 */
export function isSplitRowBypassTarget(target, row, { triggerSelector = '[data-split-trigger]' } = {}) {
  if (!target || !row || typeof target.closest !== 'function') return false;
  const trigger = triggerSelector ? target.closest(triggerSelector) : null;
  if (trigger && row.contains(trigger)) return false;
  const bypass = target.closest(ROW_SPLIT_BYPASS_SELECTOR);
  if (bypass && row.contains(bypass)) return true;
  const btn = target.closest('button');
  if (btn && row.contains(btn)) return true;
  return false;
}

/**
 * Zentraler Event-Delegation-Helper für klickbare Beleg-/Buchungszeilen.
 * Schützt Checkboxen/Labels/[data-select-col], respektiert Status-Guards
 * (data-split-disabled="true" / aria-disabled="true") und verhindert Doppel-Trigger.
 */
export function bindRowSplitDelegation(container, {
  rowSelector = '[data-split-row-id]',
  triggerSelector = '[data-split-trigger]',
  canSplit = null,
  onSplit = null
} = {}) {
  if (!container || typeof container.addEventListener !== 'function' || typeof onSplit !== 'function') return;

  const cfg = { rowSelector, triggerSelector, canSplit, onSplit };
  const existing = delegatedContainers.get(container);
  if (existing) {
    existing.cfg = cfg;
    return;
  }

  const state = { cfg };
  delegatedContainers.set(container, state);

  const handleActivate = (e, isKeyboard = false) => {
    const active = state.cfg;
    const target = e.target;
    if (!target || typeof target.closest !== 'function') return;
    const row = target.closest(active.rowSelector);
    if (!row || !container.contains(row)) return;
    if (row.dataset?.splitDisabled === 'true' || row.getAttribute?.('aria-disabled') === 'true') return;

    if (isKeyboard) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (isSplitRowBypassTarget(target, row, { triggerSelector: active.triggerSelector })) return;
      // Bei Tastatur auf [data-split-trigger] Button übernimmt der Browser den click-Event
      if (target.closest?.('button')) return;
      e.preventDefault();
    } else {
      if (isSplitRowBypassTarget(target, row, { triggerSelector: active.triggerSelector })) return;
    }

    const rowId = String(row.dataset?.splitRowId || row.dataset?.docId || row.dataset?.oiOpen || '');
    if (typeof active.canSplit === 'function' && !active.canSplit(row, rowId, e)) return;
    active.onSplit(row, rowId, e);
  };

  container.addEventListener('click', (e) => handleActivate(e, false));
  container.addEventListener('keydown', (e) => handleActivate(e, true));
}

export function renderModalStatus(doc) {
  const badgeEl = document.getElementById('modal-status-badge');
  const toggleBtn = document.getElementById('btn-toggle-cleared');
  const isReversed = isReversedDoc(doc);
  const status = isReversed ? 'reversed' : String(doc?.status || '').toLowerCase();

  if (badgeEl) {
    if (status === 'open') {
      badgeEl.innerHTML = '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-medium bg-rose-500/15 text-rose-300 border-rose-500/35">Offen</span>';
    } else if (status === 'cleared') {
      badgeEl.innerHTML = '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-medium bg-emerald-500/15 text-emerald-300 border-emerald-500/35">Geklärt ✓</span>';
    } else if (status === 'reversed') {
      badgeEl.innerHTML = '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-medium bg-zinc-800 text-zinc-400 border-zinc-700">Storniert</span>';
    } else {
      badgeEl.innerHTML = '';
    }
  }

  if (toggleBtn) {
    const isReversed = status === 'reversed';
    const isCleared = status === 'cleared';
    toggleBtn.classList.toggle('hidden', isReversed || (status !== 'open' && status !== 'cleared'));
    toggleBtn.disabled = isReversed;
    toggleBtn.setAttribute('aria-pressed', isCleared ? 'true' : 'false');
    if (isCleared) {
      toggleBtn.textContent = 'Geklärt ✓';
      toggleBtn.title = 'Als geklärt markiert – klicken zum Wiederöffnen';
      toggleBtn.setAttribute('aria-label', 'Als geklärt markiert – klicken zum Wiederöffnen');
      toggleBtn.className = 'text-xs font-medium px-3 py-2 rounded-lg border border-emerald-500/60 bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 whitespace-nowrap shrink-0 transition disabled:opacity-40 disabled:cursor-not-allowed';
    } else {
      toggleBtn.textContent = '✓ Geklärt';
      toggleBtn.title = 'Beleg ohne Umbuchung als geklärt markieren';
      toggleBtn.setAttribute('aria-label', 'Beleg als geklärt markieren');
      toggleBtn.className = 'text-xs font-medium px-3 py-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 whitespace-nowrap shrink-0 transition disabled:opacity-40 disabled:cursor-not-allowed';
    }
  }

  const editDateBtn = document.getElementById('btn-edit-doc-date');
  if (editDateBtn) {
    const canEditDate = isOpenEditableDateDoc(doc);
    editDateBtn.classList.toggle('hidden', !canEditDate);
    if (!canEditDate) hideDateEditor();
  }
}

function initModalQueue(ctx, doc, opts = {}) {
  const preserveQueue = Boolean(opts?.preserveQueue);
  const incomingCtx = opts?.queueContext || null;
  if (!(ctx._modalBookedIds instanceof Set)) ctx._modalBookedIds = new Set();

  if (incomingCtx && Array.isArray(incomingCtx.ids)) {
    const ids = incomingCtx.ids.map(String);
    const processed = incomingCtx.processedIds instanceof Set
      ? new Set([...incomingCtx.processedIds].map(String))
      : new Set();
    ctx._modalBookedIds = processed;
    ctx._modalQueue = [...ids];
    const currentIndex = doc?.id != null ? ids.indexOf(String(doc.id)) : -1;
    ctx._modalQueueContext = {
      sourceView: incomingCtx.sourceView || 'journal',
      label: incomingCtx.label || '',
      filter: incomingCtx.filter ?? null,
      tolerance: incomingCtx.tolerance ?? null,
      sort: incomingCtx.sort ?? null,
      ids: [...ids],
      currentIndex: currentIndex >= 0 ? currentIndex : (Number.isInteger(incomingCtx.currentIndex) ? incomingCtx.currentIndex : 0),
      processedIds: processed,
      docById: incomingCtx.docById instanceof Map ? incomingCtx.docById : null,
      entryCategoryById: incomingCtx.entryCategoryById instanceof Map ? incomingCtx.entryCategoryById : null
    };
    return;
  }

  if (preserveQueue && Array.isArray(ctx._modalQueue)) {
    if (ctx._modalQueueContext) {
      const idx = doc?.id != null ? ctx._modalQueueContext.ids.indexOf(String(doc.id)) : -1;
      if (idx >= 0) ctx._modalQueueContext.currentIndex = idx;
      ctx._modalQueueContext.processedIds = ctx._modalBookedIds;
    }
    return;
  }

  ctx._modalBookedIds = new Set();
  const docs = getNavigableDocs(ctx);
  const ids = docs.map(d => String(d.id));
  if (doc?.id != null && !isReversedDoc(doc) && !ids.includes(String(doc.id))) {
    ids.unshift(String(doc.id));
  }
  ctx._modalQueue = [...ids];
  ctx._modalQueueContext = {
    sourceView: 'journal',
    label: '',
    filter: ctx.filterMode || 'active',
    tolerance: null,
    sort: null,
    ids: [...ids],
    currentIndex: doc?.id != null ? ids.indexOf(String(doc.id)) : 0,
    processedIds: ctx._modalBookedIds
  };
}

function removeFromModalQueue(ctx, ids = []) {
  if (!(ctx._modalBookedIds instanceof Set)) ctx._modalBookedIds = new Set();
  const drop = new Set(ids.filter(id => id != null && id !== '').map(String));
  if (!drop.size) return;
  for (const id of drop) {
    ctx._modalBookedIds.add(id);
    if (ctx._modalQueueContext?.processedIds instanceof Set) {
      ctx._modalQueueContext.processedIds.add(id);
    }
    ctx.ppBatch?.selected?.delete?.(id);
  }
  if (Array.isArray(ctx._modalQueue)) {
    ctx._modalQueue = ctx._modalQueue.filter(id => !drop.has(String(id)));
  }
  if (Array.isArray(ctx._modalQueueContext?.ids)) {
    ctx._modalQueueContext.ids = ctx._modalQueueContext.ids.filter(id => !drop.has(String(id)));
  }
}

function findFreshOpenItemDoc(ctx, candidateId) {
  const id = String(candidateId);
  const rawHit = Array.isArray(ctx?.rawDocuments) ? ctx.rawDocuments.find(d => String(d.id) === id) : null;
  if (rawHit) return rawHit;
  const docHit = Array.isArray(ctx?.documents) ? ctx.documents.find(d => String(d.id) === id) : null;
  if (docHit) return docHit;
  return ctx?._modalQueueContext?.docById?.get(id) || null;
}

function isDocEligibleForOpenItemsQueue(freshDoc, queueCtx, docId) {
  if (!freshDoc || isReversedDoc(freshDoc)) return false;
  const statusFilter = queueCtx?.filter?.statusFilter || 'all';
  if (statusFilter === 'all') return true;
  const docStatus = String(freshDoc.status || '').toLowerCase();
  const entryCat = queueCtx?.entryCategoryById?.get(String(docId)) || queueCtx?.filter?.category || 'all';
  if (entryCat === '1310' || entryCat === '1320') return true;
  const isEntryOpen = (entryCat === '1900' || entryCat === 'clearing1900')
    ? (docStatus === 'open' || docStatus === 'partially_cleared')
    : (docStatus === 'open');
  if (statusFilter === 'open') return isEntryOpen;
  if (statusFilter === 'closed') return !isEntryOpen;
  return true;
}

function getQueueDocObjects(ctx) {
  const booked = ctx._modalBookedIds instanceof Set ? ctx._modalBookedIds : new Set();
  if (ctx._modalQueueContext?.sourceView === 'paypal-details') {
    const matches = Array.isArray(ctx?.ppResult?.matches) ? ctx.ppResult.matches : [];
    const byId = new Map(matches.map(m => [String(m.doc.id), m]));
    const ids = Array.isArray(ctx._modalQueue) ? ctx._modalQueue : matches.map(m => String(m.doc.id));
    return ids
      .map(id => byId.get(String(id)))
      .filter(m => m && m.doc && !isReversedDoc(m.doc) && !booked.has(String(m.doc.id)))
      .map(m => (ctx.rawDocuments?.find(d => String(d.id) === String(m.doc.id)) || m.doc));
  }
  if (ctx._modalQueueContext?.sourceView === 'open-items') {
    const ids = Array.isArray(ctx._modalQueue) ? ctx._modalQueue : (ctx._modalQueueContext.ids || []);
    return ids
      .filter(id => !booked.has(String(id)))
      .map(id => ({ id: String(id), doc: findFreshOpenItemDoc(ctx, id) }))
      .filter(({ id, doc }) => isDocEligibleForOpenItemsQueue(doc, ctx._modalQueueContext, id))
      .map(({ doc }) => doc);
  }
  const allDocs = Array.isArray(ctx?.documents) ? ctx.documents : [];
  const byId = new Map(allDocs.map(d => [String(d.id), d]));
  if (Array.isArray(ctx?._modalQueue) && ctx._modalQueue.length) {
    const resolved = ctx._modalQueue
      .map(id => byId.get(String(id)))
      .filter(d => d && !isReversedDoc(d) && !booked.has(String(d.id)));
    if (resolved.length) return resolved;
  }
  return getNavigableDocs(ctx).filter(d => !booked.has(String(d.id)));
}

export function openModal(ctx, doc, paypalPayment = null, opts = {}) {
  ctx._modalActionToken = (ctx._modalActionToken || 0) + 1;
  ctx.activeDoc = doc;
  ctx._modalStatusChanged = false;
  initModalQueue(ctx, doc, opts);
  const retBtn = document.getElementById('btn-modal-return');
  if (retBtn) {
    if (ctx.returnTo) {
      retBtn.textContent = `← Zurück zu ${ctx.returnTo.label}`;
      retBtn.classList.remove('hidden');
    } else if (ctx.returnToOpenItems) {
      retBtn.textContent = '← Zurück zu Offene Posten';
      retBtn.classList.remove('hidden');
    } else {
      retBtn.classList.add('hidden');
    }
  }
  ctx.ppPending = paypalPayment ? { code: paypalPayment.code, date: paypalPayment.date, docId: doc.id, orderId: paypalPayment.orderId || null } : null;
  const bankItem = ctx.findBankItem(doc);
  const counterItems = (doc.fin_document_items || []).filter(i => i.id !== bankItem.id);

  ctx.activeBankItem = bankItem;
  const bankAmt = Number(bankItem.amount) || 0;

  hideDateEditor();
  document.getElementById('modal-merchant').textContent = doc.fin_merchants?.name || 'Beleg aufteilen / kategorisieren';
  document.getElementById('modal-meta').textContent = buildModalMetaText(ctx, doc, bankItem);
  ctx._modalMetaBaseSuffix = '';
  document.getElementById('modal-total').textContent = `${bankAmt >= 0 ? '+' : ''}${bankAmt.toFixed(2).replace('.', ',')} €`;
  const dbLookupEl = document.getElementById('modal-db-lookup');
  if (dbLookupEl) {
    const dbOrder = window.FinBahn ? window.FinBahn.extractOrderNumber([
      doc.fin_merchants?.name || '',
      bankItem.description || '',
      counterItems.map(i => i.description || '').join(' '),
      paypalPayment?.name || '',
      paypalPayment?.description || '',
      paypalPayment?.orderId || '',
      Array.isArray(paypalPayment?.positions) ? paypalPayment.positions.map(p => p?.description || '').join(' ') : ''
    ].filter(Boolean).join(' ')) : null;
    const amznOrder = (paypalPayment?.orderId && window.FinAmazon && (ctx.ppResult?.label === 'Amazon' || window.FinAmazon.extractOrderNumber(paypalPayment.orderId))
      ? paypalPayment.orderId : null)
      || (window.FinAmazon ? window.FinAmazon.extractOrderNumber(`${doc.fin_merchants?.name || ''} ${bankItem.description || ''} ${counterItems.map(i => i.description || '').join(' ')}`) : null);
    const amznUrl = amznOrder && window.FinAmazon ? window.FinAmazon.orderUrl(amznOrder) : '';
    const parts = [];
    if (dbOrder) {
      parts.push(`<button type="button" data-order="${esc(dbOrder)}" class="db-modal-lookup inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border bg-rose-500/10 text-rose-300 border-rose-500/30 hover:bg-rose-500/20 transition">Auftragsnummer <span class="font-mono font-semibold">${esc(dbOrder)}</span> kopieren &amp; auf bahn.de prüfen ↗</button>`);
    }
    if (amznUrl) {
      parts.push(`<a href="${esc(amznUrl)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border bg-amber-500/10 text-amber-300 border-amber-500/30 hover:bg-amber-500/20 transition">Amazon-Bestellung <span class="font-mono font-semibold">${esc(amznOrder)}</span> öffnen ↗</a>`);
    }
    const rawBankDesc = String(bankItem.description || '').trim();
    const sepIdx = rawBankDesc.indexOf(' – ');
    const bankRef = sepIdx > 0 ? rawBankDesc.slice(sepIdx + 3).trim() : rawBankDesc;
    const counterText = counterItems.map(i => i.description).filter(Boolean).join(' · ');
    if (bankRef && bankRef !== 'Split-Buchung Bankseite' && (paypalPayment || bankRef !== counterText)) {
      parts.push(`<span class="inline-flex items-center text-[11px] text-zinc-400 bg-zinc-950 border border-zinc-800 rounded-lg px-2.5 py-1">Bankreferenz: ${esc(bankRef)}</span>`);
    }
    if (parts.length) {
      dbLookupEl.innerHTML = `<div class="flex flex-wrap gap-2">${parts.join('')}</div>`;
      dbLookupEl.querySelector('.db-modal-lookup')?.addEventListener('click', () => ctx.openDbLookup(dbOrder));
      dbLookupEl.classList.remove('hidden');
    } else {
      dbLookupEl.classList.add('hidden');
      dbLookupEl.innerHTML = '';
    }
  }
  document.getElementById('chk-save-merchant-rule').checked = false;
  const ruleLbl = document.querySelector('#chk-save-merchant-rule + span');
  if (ruleLbl) ruleLbl.textContent = ctx.coAvailable && ctx.hasCoColumn ? 'Konto und Kontierung als Standard für diesen Händler merken' : 'Konto als Standard für diesen Händler merken';

  const notesWrap = document.getElementById('modal-notes-wrap');
  const notesEl = document.getElementById('modal-doc-notes');
  const saveNotesBtn = document.getElementById('btn-save-doc-notes');
  if (notesWrap && notesEl) {
    notesWrap.classList.toggle('hidden', !ctx.hasNotesColumn);
    notesEl.value = doc.notes || '';
  }
  if (saveNotesBtn) saveNotesBtn.disabled = false;
  renderModalDms(ctx, doc);

  const rowsEl = document.getElementById('split-rows');
  rowsEl.innerHTML = '';

  const summaryIds = ctx.getSummaryIds();
  const merchantName = doc.fin_merchants?.name || '';
  const manualRules = ctx.hasRules ? ctx.rules.filter(r => r.source === 'manual') : [];
  const pickValidAcc = (sg) => (sg && ctx.accounts.some(a => a.id === sg.account_id) && !summaryIds.has(sg.account_id) ? sg.account_id : '');

  if (paypalPayment) {
    let hits = 0;
    const fallbackDesc = counterItems.find(i => i.account_id === '4990')?.description || bankItem.description || '';
    paypalPayment.positions.forEach(p => {
      const explicitAcc = p.account_id && ctx.accounts.some(a => a.id === String(p.account_id)) && !summaryIds.has(String(p.account_id))
        ? String(p.account_id) : '';
      const sg = !explicitAcc && window.FinRules && ctx.hasRules
        ? window.FinRules.suggest(`${merchantName} ${p.description || ''}`, ctx.rules)
        : null;
      const acc = explicitAcc || pickValidAcc(sg);
      if (acc) hits++;
      const rowAmt = p.amount ? Math.abs(p.amount) : (paypalPayment.positions.length === 1 ? Math.abs(bankAmt) : 0);
      appendSplitRow(ctx, acc, rowAmt, (p.description || '').trim() || fallbackDesc, p.cost_object_id || '');
    });
    const isPartialBank = paypalPayment.bankAmount != null && Math.abs(paypalPayment.bankAmount - paypalPayment.amount) > 0.01;
    const ppSuffix = ` · ${ctx.ppResult?.label || 'Händler'}-Vorschlag` +
      (isPartialBank ? ` · Bankanteil ${Math.abs(bankAmt).toFixed(2).replace('.', ',')} € von ${Math.abs(paypalPayment.amount).toFixed(2).replace('.', ',')} €` : '') +
      (paypalPayment.shippingDiff > 0 ? ` · inkl. Versandkosten (+${paypalPayment.shippingDiff.toFixed(2).replace('.', ',')} €)` : '') +
      (paypalPayment.discountDiff > 0 ? ` · inkl. Rabatt (-${paypalPayment.discountDiff.toFixed(2).replace('.', ',')} €)` : '') +
      (ctx.hasRules ? ` · Konto per Regel: ${hits}/${paypalPayment.positions.length}` : '') +
      (paypalPayment.unsplit ? ' · Beträge je Artikel bitte selbst eintragen' : '');
    ctx._modalMetaBaseSuffix = ppSuffix;
    document.getElementById('modal-meta').textContent += ppSuffix;
  } else {
    const sign = bankAmt < 0 ? 1 : -1;
    counterItems.forEach(item => {
      let acc = item.account_id;
      if (acc === '4990' && window.FinRules && manualRules.length) {
        const sg = window.FinRules.suggest(`${merchantName} ${item.description || ''}`, manualRules);
        acc = pickValidAcc(sg) || acc;
      }
      const signedAmt = sign * (Number(item.amount) || 0);
      appendSplitRow(ctx, acc, signedAmt, item.description || '', item.cost_object_id || '', item.accrual_months || 1, item.equipment_id || '');
    });
  }

  recalcSplitBalance(ctx);
  setModalProgress(null);
  renderModalStatus(doc);
  const revBtn = document.getElementById('btn-reverse-only');
  const revInfo = typeof ctx.getReversalLinkInfo === 'function' ? ctx.getReversalLinkInfo(doc) : { role: 'none', partnerId: '', partnerDocNumber: '', reversalReason: '' };
  const blockReverse = isReversedDoc(doc) || revInfo.role === 'st' || Boolean(ctx.isStReversalDoc?.(doc));
  if (revBtn) {
    revBtn.disabled = blockReverse;
    revBtn.classList.toggle('hidden', blockReverse);
  }
  const revBanner = document.getElementById('modal-reversal-info');
  if (revBanner) {
    const hasReason = Boolean(revInfo.reversalReason);
    const hasPartner = Boolean(revInfo.partnerDocNumber || revInfo.partnerId);
    if (revInfo.role !== 'none' && (hasReason || hasPartner)) {
      const label = revInfo.role === 'st'
        ? (revInfo.partnerDocNumber ? `↳ zu ${revInfo.partnerDocNumber}` : '↳ zum Originalbeleg')
        : (revInfo.partnerDocNumber ? `↳ Storno: ${revInfo.partnerDocNumber}` : '↳ zum Stornobeleg');
      const roleTitle = revInfo.role === 'st' ? 'Stornobeleg (ST)' : 'Stornierter Originalbeleg';
      revBanner.innerHTML = `
        <div class="rounded-xl border border-rose-500/30 bg-rose-950/20 px-3 py-2 text-xs space-y-1">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="font-medium text-rose-300">${esc(roleTitle)}</span>
            ${hasPartner ? `<button type="button" data-modal-rev-id="${esc(revInfo.partnerId)}" data-modal-rev-doc="${esc(revInfo.partnerDocNumber)}" class="reversal-jump-link font-mono whitespace-nowrap shrink-0">${esc(label)}</button>` : ''}
          </div>
          ${hasReason ? `<div class="text-rose-200/90"><span class="text-rose-400/80 uppercase text-[10px] mr-1">Grund:</span>${esc(revInfo.reversalReason)}</div>` : ''}
        </div>`;
      revBanner.querySelector('button[data-modal-rev-id]')?.addEventListener('click', (e) => {
        e.stopPropagation();
        const pid = e.currentTarget.dataset.modalRevId || '';
        const pdoc = e.currentTarget.dataset.modalRevDoc || '';
        document.getElementById('doc-modal')?.classList.add('hidden');
        ctx.jumpToReversalPartner?.(pid, pdoc)?.catch(() => {});
      });
      revBanner.classList.remove('hidden');
    } else {
      revBanner.classList.add('hidden');
      revBanner.innerHTML = '';
    }
  }
  closePicker();
  const modal = document.getElementById('doc-modal');
  modal.classList.remove('hidden');
  const modalCard = modal.firstElementChild;
  if (modalCard) modalCard.scrollTop = 0;
  updateModalNav(ctx, doc);
  loadReceiptLines(ctx, doc);
  const auditEl = document.getElementById('modal-audit-meta');
  if (auditEl) {
    const auditText = window.FinDocLinks?.formatAuditMeta ? window.FinDocLinks.formatAuditMeta(doc) : '';
    if (auditText) {
      auditEl.textContent = auditText;
      auditEl.classList.remove('hidden');
    } else {
      auditEl.textContent = '';
      auditEl.classList.add('hidden');
    }
  }
  loadModalCounterparts(ctx, doc);
  loadModalLinks(ctx, doc);
  showModalSuggestion(ctx, doc, paypalPayment ? [] : counterItems);
}

function renderModalCounterpartsHtml(clearingId, clearedAt, summary) {
  const shortId = window.FinClearing?.shortClearingId
    ? window.FinClearing.shortClearingId(clearingId)
    : String(clearingId || '').replace(/-/g, '').slice(0, 8).toUpperCase();
  const s = String(clearedAt || '').slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const dateDe = m ? `${m[3]}.${m[2]}.${m[1]}` : s;
  const peers = summary?.peers || [];
  const label = summary?.label || (peers.length > 1 ? `Gegenbelege (${peers.length})` : 'Gegenbeleg');
  return `
    <div class="rounded-xl border border-emerald-500/30 bg-emerald-950/15 px-3 py-2 text-xs space-y-1.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2">
          <span class="inline-flex items-center px-2 py-0.5 rounded-md border border-emerald-500/35 bg-emerald-500/15 font-mono text-[11px] font-medium text-emerald-300">AUGBL ${esc(shortId)}</span>
          ${dateDe ? `<span class="text-[11px] text-zinc-400">ausgeglichen am ${esc(dateDe)}</span>` : ''}
        </div>
        <span class="text-[11px] text-zinc-400">${esc(label)}</span>
      </div>
      <div class="flex flex-wrap gap-1.5">
        ${peers.map(p => {
          const text = window.FinClearing?.formatCounterpartRef
            ? window.FinClearing.formatCounterpartRef(p)
            : `${p.merchant || 'Beleg'} (${p.date || ''})`;
          return `<button type="button" data-modal-open-peer="${esc(p.docId)}" class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-950/80 hover:bg-zinc-800 border border-zinc-700/80 text-zinc-200 transition text-left max-w-full" title="Gegenbeleg öffnen">
            <span class="text-emerald-400 shrink-0">↔</span>
            <span class="truncate">${esc(text)}</span>
          </button>`;
        }).join('')}
      </div>
    </div>
  `;
}

async function loadModalCounterparts(ctx, doc) {
  const box = document.getElementById('modal-counterpart-box');
  if (!box) return;
  const items = Array.isArray(doc?.fin_document_items) ? doc.fin_document_items : [];
  const clrItem = items.find(i => Boolean(i?.clearing_id));
  if (!clrItem?.clearing_id) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }

  const clearingId = String(clrItem.clearing_id);
  const clearedAt = clrItem.cleared_at || null;
  const token = ctx._modalActionToken;

  const bindPeerClicks = (docCache) => {
    box.querySelectorAll('[data-modal-open-peer]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const peerId = String(btn.dataset.modalOpenPeer || '');
        if (!peerId) return;
        let peerDoc = docCache?.get(peerId)
          || (ctx.rawDocuments || []).find(d => String(d.id) === peerId)
          || (ctx.documents || []).find(d => String(d.id) === peerId)
          || null;
        if (!peerDoc && ctx.sb) {
          try {
            const coCol = ctx.hasCoColumn && ctx.coAvailable ? ', cost_object_id, accrual_months' : '';
            const clrCol = ctx.hasClearingIdColumn !== false ? ', clearing_id, cleared_at' : '';
            const { data } = await ctx.sb
              .from('fin_documents')
              .select(`id, created_at, doc_date, posting_date, total_amount, status, source, ember_receipt_id, merchant_id, fin_merchants(name), fin_document_items(id, line_no, account_id, amount, description${coCol}${clrCol})`)
              .eq('id', peerId)
              .single();
            peerDoc = data || null;
          } catch { /* non-fatal */ }
        }
        if (peerDoc && typeof ctx.openModal === 'function') {
          ctx.openModal(peerDoc, null, { preserveQueue: true });
        }
      });
    });
  };

  // 1. Sofortige Vorschau aus lokalem Cache (falls bereits geladen)
  const localMembers = [];
  const localDocs = new Map();
  const seenLocal = new Set();
  for (const d of [...(ctx.rawDocuments || []), ...(ctx.documents || [])]) {
    if (!d || seenLocal.has(String(d.id))) continue;
    seenLocal.add(String(d.id));
    const dItems = (d.fin_document_items || []).filter(i => String(i?.clearing_id || '') === clearingId);
    if (!dItems.length) continue;
    localDocs.set(String(d.id), d);
    for (const it of dItems) {
      localMembers.push({
        id: it.id,
        docId: String(d.id),
        merchant: d.fin_merchants?.name || (d.source === 'manual_clearing_diff' ? 'Differenzbuchung' : ''),
        description: it.description || '',
        date: d.posting_date || d.doc_date || '',
        amount: Number(it.amount) || 0,
        accountId: it.account_id || '',
        source: d.source || ''
      });
    }
  }
  const localSummary = window.FinClearing?.buildCounterpartSummary
    ? window.FinClearing.buildCounterpartSummary({ docId: String(doc.id) }, localMembers)
    : null;
  if (localSummary) {
    box.innerHTML = renderModalCounterpartsHtml(clearingId, clearedAt, localSummary);
    box.classList.remove('hidden');
    bindPeerClicks(localDocs);
  } else {
    box.classList.add('hidden');
    box.innerHTML = '';
  }

  // 2. Vollständige Geschwister-Zeilen aus Supabase nachladen
  if (!ctx.sb || ctx.hasClearingIdColumn === false) return;
  try {
    const { data, error } = await ctx.sb
      .from('fin_document_items')
      .select('id, document_id, account_id, amount, description, clearing_id, cleared_at, fin_documents(id, doc_date, posting_date, total_amount, status, source, fin_merchants(name))')
      .eq('clearing_id', clearingId);
    if (error || !Array.isArray(data) || ctx._modalActionToken !== token) return;
    const remoteMembers = data
      .filter(r => r && r.fin_documents && r.fin_documents.status !== 'reversed')
      .map(r => {
        const d = r.fin_documents;
        return {
          id: r.id,
          docId: String(r.document_id),
          merchant: d.fin_merchants?.name || (d.source === 'manual_clearing_diff' ? 'Differenzbuchung' : ''),
          description: r.description || '',
          date: d.posting_date || d.doc_date || '',
          amount: Number(r.amount) || 0,
          accountId: r.account_id || '',
          source: d.source || ''
        };
      });
    const remoteSummary = window.FinClearing?.buildCounterpartSummary
      ? window.FinClearing.buildCounterpartSummary({ docId: String(doc.id) }, remoteMembers)
      : null;
    if (remoteSummary && ctx._modalActionToken === token) {
      box.innerHTML = renderModalCounterpartsHtml(clearingId, clearedAt || data[0]?.cleared_at || null, remoteSummary);
      box.classList.remove('hidden');
      bindPeerClicks(localDocs);
    }
  } catch { /* non-fatal */ }
}

export function getNavigableDocs(ctx) {
  if (ctx?._modalQueueContext?.sourceView === 'open-items') {
    const qCtx = ctx._modalQueueContext;
    const rawById = new Map((Array.isArray(ctx?.rawDocuments) ? ctx.rawDocuments : []).map(d => [String(d.id), d]));
    const docListById = new Map((Array.isArray(ctx?.documents) ? ctx.documents : []).map(d => [String(d.id), d]));
    const pickOpenItem = (candidateId) => {
      const id = String(candidateId);
      if (excludeIds.has(id)) return null;
      const freshDoc = rawById.get(id) || docListById.get(id) || qCtx.docById?.get(id) || null;
      if (!isDocEligibleForOpenItemsQueue(freshDoc, qCtx, id)) return null;
      return { doc: freshDoc, payment: null };
    };
    if (Array.isArray(queueBefore) && queueBefore.length && prevIdx >= 0) {
      for (let i = prevIdx + 1; i < queueBefore.length; i++) {
        const hit = pickOpenItem(queueBefore[i]);
        if (hit) return hit;
      }
      for (let i = 0; i < prevIdx; i++) {
        const hit = pickOpenItem(queueBefore[i]);
        if (hit) return hit;
      }
      return null;
    }
    if (Array.isArray(ctx?._modalQueue) && ctx._modalQueue.length) {
      for (const rawId of ctx._modalQueue) {
        const hit = pickOpenItem(rawId);
        if (hit) return hit;
      }
    }
    return null;
  }

  const activeDocs = Array.isArray(ctx?.documents)
    ? ctx.documents.filter(d => d && !isReversedDoc(d))
    : [];
  const byId = new Map(activeDocs.map(d => [String(d.id), d]));
  const rowIds = [...(ctx?.container?.querySelectorAll('#doc-list .doc-row[data-doc-id]') || [])]
    .map(el => String(el.dataset.docId));
  if (rowIds.length && byId.size) {
    const seen = new Set();
    const ordered = [];
    for (const id of rowIds) {
      if (seen.has(id)) continue;
      const doc = byId.get(id);
      if (doc) {
        seen.add(id);
        ordered.push(doc);
      }
    }
    for (const doc of activeDocs) {
      const id = String(doc.id);
      if (!seen.has(id)) {
        seen.add(id);
        ordered.push(doc);
      }
    }
    return ordered;
  }
  return activeDocs;
}

export function updateModalNav(ctx, doc) {
  const bar = document.getElementById('modal-top-bar');
  const retBtn = document.getElementById('btn-modal-return');
  const nav = document.getElementById('modal-nav');
  const pos = document.getElementById('modal-nav-pos');
  const prevBtn = document.getElementById('btn-modal-prev');
  const nextBtn = document.getElementById('btn-modal-next');
  const hasReturn = !!(retBtn && !retBtn.classList.contains('hidden'));
  const isPaypalQueue = ctx._modalQueueContext?.sourceView === 'paypal-details';
  const docs = doc && (!ctx.ppPending || isPaypalQueue) ? getQueueDocObjects(ctx) : [];
  const idx = doc ? docs.findIndex(d => String(d.id) === String(doc.id)) : -1;
  const showNav = idx >= 0 && docs.length > 1;
  if (nav) nav.classList.toggle('hidden', !showNav);
  if (showNav) {
    if (pos) pos.textContent = `${idx + 1} / ${docs.length}`;
    if (prevBtn) prevBtn.disabled = idx <= 0;
    if (nextBtn) nextBtn.disabled = idx >= docs.length - 1;
  }
  if (bar) bar.classList.toggle('hidden', !hasReturn && !showNav);
}

export function navigateModal(ctx, delta) {
  if (!ctx.activeDoc) return;
  const isPaypalQueue = ctx._modalQueueContext?.sourceView === 'paypal-details';
  if (ctx.ppPending && !isPaypalQueue) return;
  const progressEl = document.getElementById('modal-progress');
  if (progressEl && !progressEl.classList.contains('hidden')) return;
  const docs = getQueueDocObjects(ctx);
  const idx = docs.findIndex(d => String(d.id) === String(ctx.activeDoc.id));
  if (idx < 0) return;
  const target = docs[idx + delta];
  if (!target) return;
  if (isPaypalQueue) {
    const match = (ctx.ppResult?.matches || []).find(m => String(m.doc.id) === String(target.id));
    if (!match) return;
    openModal(ctx, target, match.payment || null, { preserveQueue: true });
    return;
  }
  openModal(ctx, target, null, { preserveQueue: true });
}

export async function ensureHistoryIndex(ctx) {
  if (ctx.historyIndex) return ctx.historyIndex;
  let docs = ctx.rawDocuments || [];
  if (ctx.hasMoreDocs) {
    const coCol = ctx.hasCoColumn ? ', cost_object_id, accrual_months' : '';
    const { data, error } = await ctx.sb.from('fin_documents')
      .select(`id, status, fin_merchants ( id, name ), fin_document_items ( account_id, amount, description${coCol} )`)
      .eq('status', 'cleared')
      .order('posting_date', { ascending: false })
      .limit(2000);
    if (!error && data) docs = data.map(d => ({ ...d, merchant_id: d.fin_merchants?.id || '' }));
  } else {
    docs = docs.map(d => ({ ...d, merchant_id: d.fin_merchants?.id || '' }));
  }
  ctx.historyIndex = window.FinSuggest.buildIndex(docs, {
    summaryIds: ctx.getSummaryIds(),
    isPaymentAccount: id => ctx.isPaymentAccount(id)
  });
  return ctx.historyIndex;
}

export async function showModalSuggestion(ctx, doc, counterItems) {
  const host = document.getElementById('split-suggestion');
  if (!host) return;
  host.classList.add('hidden');
  host.innerHTML = '';
  const openItem = counterItems.find(i => i.account_id === '4990');
  if (!openItem || !window.FinSuggest) return;
  host.className = 'mb-3 px-3 py-2 rounded-lg border border-zinc-800 bg-zinc-950/60 text-xs text-zinc-400';
  host.textContent = 'Prüfe Vorschlag aus Historie…';
  try {
    const index = await ensureHistoryIndex(ctx);
    if (ctx.activeDoc?.id !== doc.id) return;
    const summaryIds = ctx.getSummaryIds();
    const validAccountIds = new Set(ctx.accounts.filter(a => !summaryIds.has(a.id)).map(a => a.id));
    const closedCoIds = new Set(ctx.costObjects.filter(c => c.status === 'CLOSED').map(c => c.id));
    const purpose = openItem.description || ctx.findBankItem(doc).description || '';
    const hasAiKey = Boolean(getAiConfig().apiKey);

    const manualRules = ctx.hasRules ? ctx.rules.filter(r => r.source === 'manual') : [];
    const manualRule = window.FinRules && manualRules.length
      ? window.FinRules.suggest(`${doc.fin_merchants?.name || ''} ${purpose}`, manualRules)
      : null;

    const renderSuggestion = (sg) => {
      if (manualRule?.manual_cost_object) sg.cost_object_id = '';
      const sgCo = sg.cost_object_id ? ctx.costObjects.find(c => c.id === sg.cost_object_id) : null;
      const coTypeLabel = sgCo?.type === 'PROFIT_CENTER' ? 'Profit Center'
        : sgCo?.type === 'COST_CENTER' ? 'Kostenstelle'
        : sgCo?.type === 'INTERNAL_ORDER' ? 'Auftrag' : '';
      const coDetail = sgCo ? (sgCo.type === 'INTERNAL_ORDER' ? ctx.costObjectLabel(sg.cost_object_id) : `${sgCo.code} – ${sgCo.name}`) : '';
      const coText = sgCo ? `${coTypeLabel ? `${coTypeLabel} ` : ''}${coDetail}` : '';
      host.className = 'mb-3 flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg border border-emerald-800/70 bg-emerald-950/30 text-xs';
      host.innerHTML = `
        <div class="min-w-0">
          <span class="font-medium text-emerald-300">Vorschlag (${esc(sg.confidence)}):</span>
          <span class="text-white font-medium">${esc(ctx.getAccountName(sg.account_id))}</span>
          ${coText ? `<span class="text-sky-300">· ${esc(coText)}${sg.accrual_months > 1 ? ` (${sg.accrual_months} Mon.)` : ''}</span>` : ''}
          ${sg.reasons.length ? `<span class="text-zinc-400 ml-1">(${esc(sg.reasons.join(', '))})</span>` : ''}
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          ${hasAiKey && sg.source !== 'ai' ? '<button type="button" id="btn-ask-ai" class="px-2 py-1 rounded border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-sky-300">KI fragen</button>' : ''}
          <button type="button" id="btn-apply-suggestion" class="px-2.5 py-1 rounded-lg stash-brand-grad font-semibold transition hover:opacity-90">Übernehmen</button>
        </div>`;
      host.querySelector('#btn-apply-suggestion').addEventListener('click', () => {
        const rowsEl = document.getElementById('split-rows');
        const existingCos = [...rowsEl.querySelectorAll('.split-row')].map(r =>
          r.querySelector('.split-io')?.value || r.querySelector('.split-cc')?.value || r.querySelector('.split-pc')?.value || ''
        );
        const existingEqs = [...rowsEl.querySelectorAll('.split-row')].map(r =>
          r.querySelector('.split-equipment')?.value || ''
        );
        const bankAmt = Number(ctx.activeBankItem?.amount) || 0;
        const sign = bankAmt < 0 ? 1 : -1;
        rowsEl.innerHTML = '';
        counterItems.forEach((item, idx) => {
          const preservedCo = existingCos[idx] || item.cost_object_id || '';
          const preservedEq = existingEqs[idx] || item.equipment_id || '';
          const signedAmt = sign * (Number(item.amount) || 0);
          if (item.account_id === '4990') {
            appendSplitRow(ctx,
              sg.account_id,
              signedAmt,
              item.description || '',
              sg.source === 'ai' ? preservedCo : (sg.cost_object_id || preservedCo),
              sg.accrual_months || item.accrual_months || 1,
              preservedEq
            );
          } else {
            appendSplitRow(ctx, item.account_id, signedAmt, item.description || '', preservedCo, item.accrual_months || 1, preservedEq);
          }
        });
        recalcSplitBalance(ctx);
        host.classList.add('hidden');
      });
      host.querySelector('#btn-ask-ai')?.addEventListener('click', runAi);
    };

    const runAi = async () => {
      host.className = 'mb-3 px-3 py-2 rounded-lg border border-sky-900/60 bg-sky-950/20 text-xs text-sky-200';
      host.textContent = 'Frage KI nach Vorschlag…';
      try {
        const aiSg = await suggestWithAi({
          merchantName: doc.fin_merchants?.name || '',
          purpose,
          amount: Number(openItem.amount) || 0,
          postingDate: ctx.getDisplayDate(doc, ctx.activeBankItem) || doc.posting_date || '',
          accounts: ctx.accounts,
          costObjects: ctx.costObjects,
          validAccountIds,
          closedCoIds
        });
        if (ctx.activeDoc?.id !== doc.id) return;
        if (!aiSg) {
          host.className = 'mb-3 px-3 py-2 rounded-lg border border-zinc-800 bg-zinc-950/60 text-xs text-zinc-400';
          host.textContent = 'KI konnte kein eindeutiges Konto zuordnen.';
          return;
        }
        renderSuggestion(aiSg);
      } catch (err) {
        if (ctx.activeDoc?.id !== doc.id) return;
        host.className = 'mb-3 px-3 py-2 rounded-lg border border-amber-900/60 bg-amber-950/20 text-xs text-amber-300';
        host.textContent = 'KI-Anfrage fehlgeschlagen: ' + (err.message || err);
      }
    };

    const sg = window.FinSuggest.suggest({
      merchantId: doc.fin_merchants?.id || '',
      merchantName: doc.fin_merchants?.name || '',
      purpose,
      amount: Number(openItem.amount) || 0,
      rules: ctx.rules,
      closedCoIds,
      validAccountIds
    }, index);

    if (sg) {
      renderSuggestion(sg);
    } else if (hasAiKey) {
      host.className = 'mb-3 flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg border border-zinc-800 bg-zinc-950/60 text-xs';
      host.innerHTML = `
        <span class="text-zinc-400">Kein Treffer aus Historie oder Regeln.</span>
        <button type="button" id="btn-ask-ai" class="shrink-0 px-2.5 py-1 rounded bg-sky-700 hover:bg-sky-600 text-white font-medium">KI-Vorschlag anfordern</button>`;
      host.querySelector('#btn-ask-ai').addEventListener('click', runAi);
    } else {
      host.className = 'mb-3 px-3 py-2 rounded-lg border border-zinc-800 bg-zinc-950/40 text-[11px] text-zinc-500';
      host.textContent = 'Kein Treffer aus Historie/Regeln · Optional: KI-API-Key unter „Konten“ hinterlegen.';
    }
  } catch (e) {
    console.warn('Vorschlag fehlgeschlagen:', e);
    host.classList.add('hidden');
  }
}

export async function loadReceiptLines(ctx, doc) {
  const el = document.getElementById('receipt-lines');
  if (!el) return;
  el.classList.add('hidden');
  el.innerHTML = '';

  const num = v => Number(v).toFixed(2).replace('.', ',');

  if (doc.source === 'ember_receipt' && ctx.hasReceiptLines !== false) {
    el.innerHTML = '<p class="text-xs text-zinc-500">Lade Bon-Positionen …</p>';
    el.classList.remove('hidden');
    const { data, error } = await ctx.sb.from('fin_receipt_lines')
      .select('line_no, raw_name, name, quantity, unit, total_price, category')
      .eq('document_id', doc.id).order('line_no');
    if (ctx.activeDoc !== doc) return;
    if (error) {
      if (/fin_receipt_lines|relation|schema cache/i.test(error.message || '')) ctx.hasReceiptLines = false;
      el.classList.add('hidden');
      return;
    }
    if (!data.length) {
      el.innerHTML = '<p class="text-xs text-zinc-500">Keine Bon-Positionen vorhanden (in Amber unter „Ins Finance-Modul buchen“ nachtragen).</p>';
      return;
    }
    const sum = data.reduce((s, l) => s + (Number(l.total_price) || 0), 0);
    el.innerHTML = `
      <div class="mb-2 flex justify-between items-center">
        <span class="text-xs font-medium uppercase tracking-wider text-zinc-400">Kassenbon (${data.length} Positionen)</span>
        <span class="text-xs font-mono text-zinc-400">${num(sum)} €</span>
      </div>
      <div class="rounded-lg border border-zinc-800 divide-y divide-zinc-800 max-h-56 overflow-y-auto">
        ${data.map(l => `
          <div class="flex items-baseline justify-between gap-3 px-2 py-1.5 text-xs">
            <span class="min-w-0 truncate text-zinc-200" title="${esc(l.raw_name || '')}">${esc(l.name || l.raw_name || '–')}${l.category ? ` <span class="text-zinc-500">· ${esc(l.category)}</span>` : ''}</span>
            <span class="shrink-0 font-mono ${Number(l.total_price) < 0 ? 'text-emerald-400' : 'text-zinc-300'}">${l.quantity && Number(l.quantity) !== 1 ? `${esc(String(Number(l.quantity)))}${l.unit ? ' ' + esc(l.unit) : ''} · ` : ''}${num(l.total_price)} €</span>
          </div>`).join('')}
      </div>`;
    return;
  }

  if (ctx.hasPayslips === false) return;
  const { data: ps, error: psErr } = await ctx.sb.from('fin_payslips')
    .select('period, employer, gross_total, net_statutory, net_payout, line_items')
    .eq('matched_document_id', doc.id)
    .maybeSingle();
  if (ctx.activeDoc !== doc) return;
  if (psErr) {
    if (/fin_payslips|does not exist|42P01|PGRST205|relation|schema cache/i.test(psErr.message || '')) ctx.hasPayslips = false;
    return;
  }
  if (!ps) return;

  const items = Array.isArray(ps.line_items) && ps.line_items.length
    ? ps.line_items
    : [
        { label: 'Gesamt-Brutto', amount: Number(ps.gross_total) || 0 },
        ...(Number(ps.net_statutory) ? [{ label: 'Gesetzliches Netto', amount: Number(ps.net_statutory) }] : []),
        { label: 'Auszahlungsbetrag', amount: Number(ps.net_payout) || 0 }
      ];
  el.classList.remove('hidden');
  el.innerHTML = `
    <div class="mb-2 flex flex-wrap justify-between items-center gap-2">
      <span class="text-xs font-medium uppercase tracking-wider text-zinc-400">Gehaltsabrechnung ${esc(ps.period)}${ps.employer ? ` · ${esc(ps.employer)}` : ''} (${items.length} Positionen)</span>
      <span class="text-xs font-mono text-zinc-400">Brutto ${num(ps.gross_total)} € → Netto ${num(ps.net_payout)} €</span>
    </div>
    <div class="rounded-lg border border-zinc-800 divide-y divide-zinc-800 max-h-56 overflow-y-auto">
      ${items.map(l => {
        const amt = Number(l.amount) || 0;
        const cleanLabel = String(l.label || 'Position').replace(/\s+-?(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}(?:\s*-)?\s*$/, '').trim() || l.label || 'Position';
        return `
          <div class="flex items-baseline justify-between gap-3 px-2 py-1.5 text-xs">
            <span class="min-w-0 truncate text-zinc-200">${esc(cleanLabel)}${l.category ? ` <span class="text-zinc-500">· ${esc(l.category)}</span>` : ''}</span>
            <span class="shrink-0 font-mono ${amt < 0 ? 'text-amber-300' : 'text-emerald-300'}">${amt >= 0 ? '+' : ''}${num(amt)} €</span>
          </div>`;
      }).join('')}
    </div>`;
}

export function appendSplitRow(ctx, selectedAccountId = '4100', signedAmount = 0, note = '', costObjectId = '', accrualMonths = 1, equipmentId = '') {
  const rowsEl = document.getElementById('split-rows');
  const row = document.createElement('div');
  row.className = 'split-row grid grid-cols-12 gap-2 items-center min-w-0 bg-zinc-950 p-2 rounded-lg border border-zinc-800';

  const accOptions = ctx.groupedAccountOptions();
  const withCo = ctx.coAvailable && ctx.hasCoColumn;
  const withEq = Boolean(ctx.equipmentAvailable && ctx.hasEquipmentColumn && Array.isArray(ctx.equipment) && ctx.equipment.length);
  const newCoCls = 'bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs text-white min-w-0';
  const refDate = ctx.activeDoc ? (ctx.getDisplayDate(ctx.activeDoc, ctx.activeBankItem) || ctx.activeDoc.posting_date || '') : '';
  const refYm = /^(\d{4})-(\d{2})/.exec(refDate);

  const eqOptionsHtml = withEq
    ? `<option value="">Kein Equipment / Kfz</option>` + ctx.equipment
        .map(eq => `<option value="${esc(eq.id)}" ${String(eq.id) === String(equipmentId || '') ? 'selected' : ''}>${esc(eq.name)}${eq.ownership_type ? ` (${eq.ownership_type === 'owned' ? 'Eigentum' : eq.ownership_type === 'shared' ? 'Geteilt' : eq.ownership_type === 'leased' ? 'Leasing' : eq.ownership_type === 'rental' ? 'Miete' : esc(eq.ownership_type)})` : ''}</option>`)
        .join('')
    : '';

  const initMonths = Math.max(1, parseInt(accrualMonths, 10) || 1);
  const startAccrualExpanded = initMonths > 1;

  row.innerHTML = `
    <div class="acc-slot col-span-12 sm:col-span-5"></div>
    <input type="text" placeholder="Belegtext / Artikelname" value="${esc(note)}" title="${esc(note || 'Belegtext / Artikelname')}" class="split-note col-span-7 sm:col-span-4 min-w-0 w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs text-zinc-200">
    <input type="text" inputmode="decimal" value="${formatSplitAmountInput(signedAmount)}" placeholder="0,00" class="split-amount col-span-4 sm:col-span-2 min-w-0 w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs font-mono text-right text-white">
    <button type="button" class="btn-remove-row col-span-1 min-w-0 text-zinc-500 hover:text-red-400 text-center text-sm">✕</button>
    ${withEq ? `<label class="col-span-12 sm:col-span-6 flex items-center gap-1.5 text-[11px] text-zinc-400 min-w-0">
      <span class="shrink-0">Equipment / Kfz</span>
      <select class="split-equipment flex-1 min-w-0 bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs text-zinc-200">${eqOptionsHtml}</select>
    </label>` : ''}
    ${withCo ? `<div class="split-co-row col-span-12 min-w-0">
      <div class="co-slot min-w-0">
        <button type="button" class="btn-new-co order-last shrink-0 whitespace-nowrap px-2.5 py-1.5 text-xs rounded border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-emerald-400" title="Kostenstelle, Innenauftrag oder Profit Center neu anlegen">+ Neu</button>
      </div>
      <div class="split-accrual-wrap shrink-0 flex items-center gap-1">
        <button type="button" class="btn-toggle-accrual ${startAccrualExpanded ? 'hidden' : ''} inline-flex items-center gap-1 whitespace-nowrap shrink-0 px-2 py-1.5 text-xs rounded border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-400 hover:text-zinc-200 transition" title="Auf mehrere Monate verteilen" aria-expanded="${startAccrualExpanded ? 'true' : 'false'}">
          <svg class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
          <span class="accrual-chip-label">${initMonths > 1 ? `÷ ${initMonths} M.` : 'Perioden'}</span>
        </button>
        <div class="split-accrual-expanded ${startAccrualExpanded ? '' : 'hidden'} flex items-center gap-1 text-xs text-zinc-400 whitespace-nowrap">
          <span>auf</span>
          <input type="number" min="1" step="1" value="${initMonths}" title="Verteilung auf mehrere Monate (Periodenabgrenzung)" class="split-accrual w-14 bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs font-mono text-right text-white">
          <span>Monate</span>
          <button type="button" class="btn-collapse-accrual px-1.5 py-1 text-xs rounded text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800 transition" title="Perioden-Eingabe einklappen" aria-label="Perioden-Eingabe einklappen">×</button>
        </div>
      </div>
    </div>
    <div class="io-suggest hidden col-span-12 flex flex-wrap items-center gap-1.5 text-[11px]"></div>
    <div class="new-co hidden col-span-12 grid grid-cols-6 gap-1.5 border border-zinc-800 rounded-lg p-2 bg-zinc-900/60">
      <select class="nc-type ${newCoCls} col-span-3 sm:col-span-2"><option value="INTERNAL_ORDER">Innenauftrag</option><option value="COST_CENTER">Kostenstelle</option><option value="PROFIT_CENTER">Profit Center</option></select>
      <input class="nc-code ${newCoCls} col-span-3 sm:col-span-2 font-mono uppercase" placeholder="Nummer wird automatisch vergeben" disabled>
      <input class="nc-budget ${newCoCls} col-span-6 sm:col-span-2" inputmode="decimal" placeholder="Budget € (optional)">
      <input class="nc-name ${newCoCls} col-span-6" placeholder="Bezeichnung">
      <select class="nc-parent ${newCoCls} col-span-6 sm:col-span-3"><option value="">Kostenstelle wählen (Pflicht)</option>${ctx.costObjects.filter(c => c.type === 'COST_CENTER' && c.status !== 'CLOSED').map(c => `<option value="${esc(c.id)}">${esc(c.code)} – ${esc(c.name)}</option>`).join('')}</select>
      ${ctx.orderMonthSelectHtml(`nc-month ${newCoCls} col-span-3 sm:col-span-2`, refYm ? Number(refYm[2]) : '')}
      <input type="number" min="2000" max="2100" class="nc-year ${newCoCls} col-span-3 sm:col-span-1 font-mono" placeholder="Jahr" value="${refYm ? esc(refYm[1]) : ''}">
      <div class="col-span-6 flex justify-end gap-1.5">
        <button type="button" class="nc-cancel px-2.5 py-1.5 text-xs rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300">Abbrechen</button>
        <button type="button" class="nc-save px-2.5 py-1.5 text-xs rounded-lg stash-brand-grad font-semibold transition hover:opacity-90">Anlegen &amp; wählen</button>
      </div>
    </div>` : ''}
  `;
  row.querySelector('.acc-slot').replaceWith(makePicker({ cls: 'split-account', options: accOptions, value: selectedAccountId, wrapCls: 'col-span-12 sm:col-span-5 min-w-0', btnCls: 'text-xs text-white' }));
  const noteInput = row.querySelector('.split-note');
  if (noteInput) {
    const syncNoteTitle = () => { noteInput.title = noteInput.value || noteInput.placeholder || ''; };
    noteInput.addEventListener('input', syncNoteTitle);
    noteInput.addEventListener('change', syncNoteTitle);
  }
  if (withEq) {
    const eqSelect = row.querySelector('.split-equipment');
    const syncEqTitle = () => {
      if (!eqSelect) return;
      const opt = eqSelect.options[eqSelect.selectedIndex];
      eqSelect.title = opt ? opt.textContent : '';
    };
    syncEqTitle();
    eqSelect?.addEventListener('change', () => {
      syncEqTitle();
      const eq = ctx.equipment.find(e => String(e.id) === String(eqSelect.value || ''));
      if (!eq) return;
      // default_expense_account nur vorbelegen, wenn Konto in der Zeile noch leer (bzw. 4990 Klärung) ist
      const accInput = row.querySelector('.split-account');
      if (eq.default_expense_account && accInput && (!accInput.value || accInput.value === '4990')) {
        const summaryIds = typeof ctx.getSummaryIds === 'function' ? ctx.getSummaryIds() : null;
        if (!getBlockedSummaryAccount(eq.default_expense_account, summaryIds) && ctx.accounts?.some(a => String(a.id) === String(eq.default_expense_account))) {
          accInput.value = String(eq.default_expense_account);
          accInput.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
      // default_cost_center nur vorbelegen, wenn Kostenstelle/Innenauftrag/Profit-Center in der Zeile noch leer sind
      if (eq.default_cost_center && withCo && row._applyDefaultCostCenter) {
        row._applyDefaultCostCenter(String(eq.default_cost_center));
      }
    });
  }
  if (withCo) {
    const accrualInput = row.querySelector('.split-accrual');
    const accrualToggle = row.querySelector('.btn-toggle-accrual');
    const accrualExpanded = row.querySelector('.split-accrual-expanded');
    const accrualCollapse = row.querySelector('.btn-collapse-accrual');
    const accrualChipLabel = row.querySelector('.accrual-chip-label');
    const getMonths = () => Math.max(1, parseInt(accrualInput?.value, 10) || 1);
    const syncAccrualChip = () => {
      const m = getMonths();
      if (accrualChipLabel) accrualChipLabel.textContent = m > 1 ? `÷ ${m} M.` : 'Perioden';
      if (accrualToggle) {
        const isActive = m > 1;
        accrualToggle.classList.toggle('text-amber-300', isActive);
        accrualToggle.classList.toggle('border-amber-500/40', isActive);
        accrualToggle.classList.toggle('bg-amber-500/10', isActive);
        accrualToggle.classList.toggle('text-zinc-400', !isActive);
        accrualToggle.classList.toggle('border-zinc-700', !isActive);
        accrualToggle.classList.toggle('bg-zinc-900', !isActive);
        accrualToggle.title = isActive ? `Auf ${m} Monate verteilt (klicken zum Bearbeiten)` : 'Auf mehrere Monate verteilen';
      }
    };
    const setAccrualExpanded = (expanded, focus = false) => {
      if (!accrualExpanded || !accrualToggle) return;
      accrualExpanded.classList.toggle('hidden', !expanded);
      accrualToggle.classList.toggle('hidden', expanded);
      accrualToggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      syncAccrualChip();
      if (expanded && focus && accrualInput) {
        accrualInput.focus();
        accrualInput.select?.();
      }
    };
    syncAccrualChip();
    accrualToggle?.addEventListener('click', () => setAccrualExpanded(true, true));
    accrualCollapse?.addEventListener('click', () => setAccrualExpanded(false));
    accrualInput?.addEventListener('input', syncAccrualChip);
    accrualInput?.addEventListener('change', () => {
      const m = getMonths();
      if (accrualInput) accrualInput.value = String(m);
      syncAccrualChip();
      if (m > 1) setAccrualExpanded(true);
    });

    const slot = row.querySelector('.co-slot');
    const byId = id => ctx.costObjects.find(c => c.id === id);
    const state = { cc: '', io: '', pc: '' };
    const cur = byId(costObjectId);
    if (cur?.type === 'INTERNAL_ORDER') { state.io = cur.id; state.cc = cur.parent_cost_object_id || ''; }
    else if (cur?.type === 'PROFIT_CENTER') state.pc = cur.id;
    else state.cc = costObjectId || '';
    const mountPickers = () => {
      slot.querySelector('.cc-wrap')?.remove();
      slot.querySelector('.io-wrap')?.remove();
      slot.querySelector('.pc-wrap')?.remove();
      slot.querySelector('.co-open-hint')?.remove();
      const closedTag = c => c.status === 'CLOSED' ? ' (abgeschlossen)' : '';
      const ccOpts = [{ value: '', label: 'Keine Kostenstelle' }].concat(ctx.costObjects
        .filter(c => c.type === 'COST_CENTER' && (c.status !== 'CLOSED' || c.id === state.cc))
        .map(c => ({ value: c.id, label: `${c.code} – ${c.name}${closedTag(c)}` })));
      const ioOpts = window.FinReport?.buildInternalOrderOptions
        ? window.FinReport.buildInternalOrderOptions(ctx.costObjects, { selectedId: state.io, parentCcId: state.cc, refDate, includeAllCc: true, includeClosed: true })
        : [{ value: '', label: 'Kein Innenauftrag' }].concat(ctx.costObjects
            .filter(c => c.type === 'INTERNAL_ORDER')
            .map(c => ({ value: c.id, label: `${c.code} · ${c.name}${closedTag(c)}`, ...(c.status === 'CLOSED' && c.id !== state.io ? { disabled: true } : {}) })));
      const pcOpts = [{ value: '', label: 'Kein Profit Center' }].concat(ctx.costObjects
        .filter(c => c.type === 'PROFIT_CENTER' && (c.status !== 'CLOSED' || c.id === state.pc))
        .map(c => ({ value: c.id, label: `${c.code} – ${c.name}${closedTag(c)}` })));
      const ccP = makePicker({ cls: 'split-cc', options: ccOpts, value: state.cc, wrapCls: 'cc-wrap min-w-0', btnCls: 'text-xs text-sky-200 whitespace-nowrap' });
      const ioP = makePicker({ cls: 'split-io', options: ioOpts, value: state.io, wrapCls: 'io-wrap min-w-0', btnCls: 'text-xs text-sky-200 whitespace-nowrap', initialFacets: state.cc ? { cc: state.cc } : null });
      const pcP = makePicker({ cls: 'split-pc', options: pcOpts, value: state.pc, wrapCls: 'pc-wrap min-w-0', btnCls: 'text-xs text-sky-200 whitespace-nowrap' });
      ccP.querySelector('input').addEventListener('change', ev => {
        state.cc = ev.target.value;
        if (state.cc) state.pc = '';
        if (state.io && state.cc && byId(state.io)?.parent_cost_object_id !== state.cc) state.io = '';
        mountPickers();
      });
      ioP.querySelector('input').addEventListener('change', ev => {
        state.io = ev.target.value;
        if (state.io) { state.cc = byId(state.io)?.parent_cost_object_id || ''; state.pc = ''; }
        mountPickers();
      });
      pcP.querySelector('input').addEventListener('change', ev => {
        state.pc = ev.target.value;
        if (state.pc) { state.cc = ''; state.io = ''; }
        mountPickers();
      });
      slot.prepend(pcP);
      slot.prepend(ioP);
      slot.prepend(ccP);
      const curAccId = row.querySelector('.split-account')?.value || selectedAccountId;
      if (ctx.activeDoc?.source === 'ember_receipt' && ctx.isExpenseAccount?.(curAccId) && !state.cc && !state.io && !state.pc) {
        const hint = document.createElement('span');
        hint.className = 'co-open-hint inline-flex items-center px-2 py-1 rounded text-[11px] border bg-amber-500/15 text-amber-300 border-amber-500/30 shrink-0';
        hint.textContent = 'Kontierung offen';
        hint.title = 'Bitte Kostenstelle oder Innenauftrag wählen';
        slot.append(hint);
      }
      const sugEl = row.querySelector('.io-suggest');
      if (sugEl) {
        const nearby = !state.io && refDate && window.FinReport?.suggestNearbyInternalOrders
          ? window.FinReport.suggestNearbyInternalOrders(ctx.costObjects, { refDate, parentCcId: state.cc, limit: 3 })
          : [];
        const recent = !state.io && window.FinReport?.suggestRecentInternalOrders
          ? window.FinReport.suggestRecentInternalOrders(ctx.costObjects, ctx.recentIoIds, {
              parentCcId: state.cc,
              excludeIds: nearby.map(c => c.id),
              limit: 3
            })
          : [];
        if (nearby.length || recent.length) {
          sugEl.classList.remove('hidden');
          const renderBtn = c => {
            const p = ctx.orderPeriodText(c);
            return `<button type="button" data-io-pick="${esc(c.id)}" class="px-2 py-0.5 rounded-full border border-sky-500/30 bg-sky-500/10 hover:bg-sky-500/20 text-sky-200 transition">${esc(c.code)} · ${esc(c.name)}${p ? ` (${esc(p)})` : ''}</button>`;
          };
          const parts = [];
          if (nearby.length) {
            parts.push(`<span class="text-zinc-500">Nahe ${esc(refYm ? `${refYm[2]}/${refYm[1]}` : refDate)}:</span>` + nearby.map(renderBtn).join(''));
          }
          if (recent.length) {
            parts.push(`<span class="text-zinc-500">Zuletzt genutzt:</span>` + recent.map(renderBtn).join(''));
          }
          sugEl.innerHTML = parts.join('');
          sugEl.querySelectorAll('[data-io-pick]').forEach(btn => btn.addEventListener('click', () => {
            state.io = btn.dataset.ioPick;
            state.cc = byId(state.io)?.parent_cost_object_id || '';
            state.pc = '';
            mountPickers();
          }));
        } else {
          sugEl.classList.add('hidden');
          sugEl.innerHTML = '';
        }
      }
      const np = row.querySelector('.nc-parent');
      if (np) {
        const keep = np.value;
        np.innerHTML = '<option value="">Kostenstelle wählen (Pflicht)</option>' + ctx.costObjects.filter(c => c.type === 'COST_CENTER' && c.status !== 'CLOSED')
          .map(c => `<option value="${esc(c.id)}">${esc(c.code)} – ${esc(c.name)}</option>`).join('');
        np.value = keep || state.cc || '';
      }
    };
    row._refreshCo = mountPickers;
    row._applyDefaultCostCenter = (ccCode) => {
      if (state.cc || state.io || state.pc) return;
      const needle = String(ccCode || '').trim().toUpperCase();
      if (!needle) return;
      const match = ctx.costObjects.find(c =>
        c.type === 'COST_CENTER' &&
        c.status !== 'CLOSED' &&
        (String(c.code || '').toUpperCase() === needle || String(c.code || '').toUpperCase().startsWith(needle + '-'))
      );
      if (match) {
        state.cc = match.id;
        mountPickers();
      }
    };
    mountPickers();
    const form = row.querySelector('.new-co');
    const q = sel => form.querySelector(sel);
    row.querySelector('.btn-new-co').addEventListener('click', () => { form.classList.toggle('hidden'); if (!form.classList.contains('hidden')) q('.nc-name').focus(); });
    q('.nc-type').addEventListener('change', () => {
      const t = q('.nc-type').value;
      const io = t === 'INTERNAL_ORDER';
      const pc = t === 'PROFIT_CENTER';
      q('.nc-parent').classList.toggle('hidden', !io);
      q('.nc-month')?.classList.toggle('hidden', !io);
      q('.nc-year')?.classList.toggle('hidden', !io);
      q('.nc-budget').classList.toggle('hidden', pc);
      q('.nc-code').disabled = io;
      q('.nc-code').placeholder = io ? 'Nummer wird automatisch vergeben' : pc ? 'Code, z. B. PC_BERUF' : 'Code, z. B. 1000-WOHNEN';
      if (io) q('.nc-code').value = '';
      if (pc) q('.nc-budget').value = '';
    });
    q('.nc-month')?.addEventListener('change', () => {
      if (q('.nc-month').value && q('.nc-year') && !q('.nc-year').value) q('.nc-year').value = String(new Date().getFullYear());
    });
    q('.nc-cancel').addEventListener('click', () => form.classList.add('hidden'));
    q('.nc-save').addEventListener('click', async () => {
      const btn = q('.nc-save');
      btn.disabled = true;
      try {
        const co = await ctx.createCostObject({
          type: q('.nc-type').value,
          code: q('.nc-code').value,
          name: q('.nc-name').value,
          budget: q('.nc-budget').value,
          parentId: q('.nc-parent').value,
          periodYear: q('.nc-year')?.value,
          periodMonth: q('.nc-month')?.value
        });
        if (co.type === 'INTERNAL_ORDER') { state.io = co.id; state.cc = co.parent_cost_object_id || ''; state.pc = ''; }
        else if (co.type === 'PROFIT_CENTER') { state.pc = co.id; state.cc = ''; state.io = ''; }
        else { state.cc = co.id; state.io = ''; state.pc = ''; }
        document.querySelectorAll('.split-row').forEach(r => r._refreshCo?.());
        form.classList.add('hidden');
        ['.nc-code', '.nc-name', '.nc-budget'].forEach(sel => { q(sel).value = ''; });
        if (q('.nc-month')) q('.nc-month').value = refYm ? String(Number(refYm[2])) : '';
        if (q('.nc-year')) q('.nc-year').value = refYm ? refYm[1] : '';
        ctx.onNotify(co.type === 'INTERNAL_ORDER' ? `Innenauftrag ${co.code} · ${co.name} angelegt` : `${co.type === 'PROFIT_CENTER' ? 'Profit Center' : 'Kostenstelle'} ${co.code} angelegt`);
        ctx.renderList();
      } catch (e) {
        ctx.onNotify(e.message || String(e));
      } finally { btn.disabled = false; }
    });
  }

  row.querySelector('.split-amount').addEventListener('input', () => recalcSplitBalance(ctx));
  row.querySelector('.btn-remove-row').addEventListener('click', () => {
    if (rowsEl.children.length > 1) {
      row.remove();
      recalcSplitBalance(ctx);
    }
  });

  rowsEl.appendChild(row);
}

export function recalcSplitBalance(ctx) {
  const targetAbs = Math.abs(Number(ctx.activeBankItem.amount) || 0);
  const inputs = [...document.querySelectorAll('.split-amount')];
  const sum = inputs.reduce((acc, inp) => acc + parseSplitAmount(inp.value), 0);
  const diff = Number((targetAbs - sum).toFixed(2));

  const indicator = document.getElementById('split-balance-indicator');
  const saveBtn = document.getElementById('btn-save-splits');
  const nextBtn = document.getElementById('btn-save-splits-next');

  if (diff === 0 && sum > 0) {
    indicator.textContent = 'Ausgeglichen (0,00 € Rest)';
    indicator.className = 'font-mono text-xs font-semibold text-emerald-400';
    if (saveBtn) saveBtn.disabled = false;
    if (nextBtn) nextBtn.disabled = false;
  } else {
    indicator.textContent = `Differenz: ${diff.toFixed(2).replace('.', ',')} €`;
    indicator.className = 'font-mono text-xs font-semibold text-amber-400';
    if (saveBtn) saveBtn.disabled = true;
    if (nextBtn) nextBtn.disabled = true;
  }
}

export function setModalProgress(pct, label = '') {
  const wrap = document.getElementById('modal-progress');
  if (!wrap) return;
  if (pct == null) { wrap.classList.add('hidden'); return; }
  const p = Math.max(0, Math.min(100, Math.round(pct)));
  wrap.classList.remove('hidden');
  const lbl = document.getElementById('modal-progress-label');
  const pctEl = document.getElementById('modal-progress-pct');
  const bar = document.getElementById('modal-progress-bar');
  if (lbl && label) lbl.textContent = label;
  if (pctEl) pctEl.textContent = `${p} %`;
  if (bar) bar.style.width = `${p}%`;
}

function restoreOpenItemsIfPending(ctx, { force = true } = {}) {
  const saved = ctx.returnToOpenItems;
  if (!saved) return false;
  ctx.returnToOpenItems = null;
  if (ctx.openOpenItemsModal) {
    ctx.openOpenItemsModal({ force, state: saved }).catch(err =>
      ctx.onNotify('Offene Posten konnten nicht geladen werden: ' + (err.message || err))
    );
  }
  return true;
}

export function triggerReturn(ctx) {
  const info = ctx.returnTo;
  ctx._modalQueue = null;
  ctx._modalQueueContext = null;
  ctx._modalBookedIds = new Set();
  if (info) {
    ctx.returnTo = null;
    ctx.returnToOpenItems = null;
    document.getElementById('doc-modal')?.classList.add('hidden');
    if (info.onReturn) info.onReturn();
    return;
  }
  document.getElementById('doc-modal')?.classList.add('hidden');
  restoreOpenItemsIfPending(ctx, { force: Boolean(ctx._modalStatusChanged) });
}

export function bindModalEvents(ctx) {
  bindModalLinkEvents(ctx);
  document.getElementById('btn-modal-return')?.addEventListener('click', () => {
    triggerReturn(ctx);
  });
  document.getElementById('btn-modal-prev')?.addEventListener('click', () => {
    navigateModal(ctx, -1);
  });
  document.getElementById('btn-modal-next')?.addEventListener('click', () => {
    navigateModal(ctx, 1);
  });
  document.getElementById('btn-close-modal')?.addEventListener('click', () => {
    ctx._modalQueue = null;
    ctx._modalQueueContext = null;
    ctx._modalBookedIds = new Set();
    document.getElementById('doc-modal').classList.add('hidden');
    restoreOpenItemsIfPending(ctx, { force: Boolean(ctx._modalStatusChanged) });
  });

  document.getElementById('btn-add-split')?.addEventListener('click', () => {
    const targetAbs = Math.abs(Number(ctx.activeBankItem.amount) || 0);
    const currentSum = [...document.querySelectorAll('.split-amount')]
      .reduce((acc, inp) => acc + parseSplitAmount(inp.value), 0);
    const rest = Math.max(0, Number((targetAbs - currentSum).toFixed(2)));
    const summaryIds = ctx.getSummaryIds();
    const fallbackAcc = ctx.accounts.find(a => a.id === '4200' && !summaryIds.has(a.id))?.id || ctx.accounts.find(a => !summaryIds.has(a.id))?.id || '4990';
    appendSplitRow(ctx, fallbackAcc, rest, '');
    recalcSplitBalance(ctx);
  });

  document.getElementById('btn-edit-doc-date')?.addEventListener('click', () => {
    const doc = ctx.activeDoc;
    if (!isOpenEditableDateDoc(doc)) return;
    const editor = document.getElementById('modal-date-editor');
    const dateInput = document.getElementById('modal-edit-date-input');
    const timeInput = document.getElementById('modal-edit-time-input');
    const errEl = document.getElementById('modal-date-error');
    if (!editor || !dateInput || !timeInput) return;
    if (!editor.classList.contains('hidden')) {
      hideDateEditor();
      return;
    }
    const currentDate = ctx.getDisplayDate(doc, ctx.activeBankItem) || doc.doc_date || doc.posting_date || '';
    const currentTime = toTimeInputValue(doc.created_at);
    dateInput.value = /^\d{4}-\d{2}-\d{2}$/.test(currentDate) ? currentDate : '';
    timeInput.value = currentTime;
    ctx._modalEditInitialTime = currentTime;
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    }
    editor.classList.remove('hidden');
    dateInput.focus();
  });

  document.getElementById('btn-cancel-doc-date')?.addEventListener('click', () => {
    hideDateEditor();
  });

  const handleSaveDocDate = async () => {
    const doc = ctx.activeDoc;
    const btn = document.getElementById('btn-save-doc-date');
    const dateInput = document.getElementById('modal-edit-date-input');
    const timeInput = document.getElementById('modal-edit-time-input');
    const errEl = document.getElementById('modal-date-error');
    if (!doc || !btn || btn.disabled || !dateInput) return;

    const showErr = (msg) => {
      if (errEl) {
        errEl.textContent = msg;
        errEl.classList.remove('hidden');
      }
    };

    if (!isOpenEditableDateDoc(doc)) {
      showErr('Datum kann nur für offene Posten geändert werden.');
      return;
    }

    const newDate = String(dateInput.value || '').trim();
    if (!isValidIsoDateStrict(newDate)) {
      showErr('Bitte ein gültiges Datum eingeben.');
      dateInput.focus();
      return;
    }

    const enteredTime = String(timeInput?.value || '').trim();
    const initialTime = String(ctx._modalEditInitialTime || '').trim();
    const timeChanged = enteredTime !== '' && enteredTime !== initialTime;

    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    }
    btn.disabled = true;
    try {
      const updated = await ctx.ledger.updateDocumentDate(doc.id, newDate, {
        newTime: timeChanged ? enteredTime : null,
        origCreatedAt: doc.created_at || null
      });
      const nextDocDate = updated.doc_date || newDate;
      const nextPostingDate = updated.posting_date || newDate;
      const nextCreatedAt = updated.created_at || doc.created_at;

      const patchDoc = (target) => {
        if (!target) return;
        target.doc_date = nextDocDate;
        target.posting_date = nextPostingDate;
        if (nextCreatedAt) target.created_at = nextCreatedAt;
      };
      patchDoc(doc);
      const idStr = String(doc.id);
      for (const list of [ctx.rawDocuments, ctx.documents]) {
        const hit = Array.isArray(list) ? list.find(d => String(d.id) === idStr) : null;
        if (hit) patchDoc(hit);
      }
      if (ctx._modalQueueContext?.docById instanceof Map) {
        const qHit = ctx._modalQueueContext.docById.get(idStr);
        if (qHit) patchDoc(qHit);
      }
      ctx._modalStatusChanged = true;

      const metaEl = document.getElementById('modal-meta');
      if (metaEl && ctx.activeBankItem) {
        metaEl.textContent = buildModalMetaText(ctx, doc, ctx.activeBankItem) + (ctx._modalMetaBaseSuffix || '');
      }
      hideDateEditor();
      if (typeof ctx.applyFilters === 'function') ctx.applyFilters(true);
      else ctx.renderRowsOnly?.();
      ctx.onNotify('Datum aktualisiert');
    } catch (e) {
      const msg = e?.message || String(e);
      showErr(msg);
      ctx.onNotify('Datum konnte nicht gespeichert werden: ' + msg);
    } finally {
      btn.disabled = false;
    }
  };

  document.getElementById('btn-save-doc-date')?.addEventListener('click', () => {
    void handleSaveDocDate();
  });
  for (const inpId of ['modal-edit-date-input', 'modal-edit-time-input']) {
    document.getElementById(inpId)?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void handleSaveDocDate();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        hideDateEditor();
      }
    });
  }

  document.getElementById('btn-save-doc-notes')?.addEventListener('click', async () => {
    const btn = document.getElementById('btn-save-doc-notes');
    const notesEl = document.getElementById('modal-doc-notes');
    if (!btn || btn.disabled || !ctx.activeDoc) return;
    btn.disabled = true;
    try {
      const val = notesEl?.value.trim() || '';
      const ok = await ctx.ledger.updateDocumentNotes(ctx.activeDoc.id, val);
      if (!ok) {
        ctx.hasNotesColumn = false;
        document.getElementById('modal-notes-wrap')?.classList.add('hidden');
        ctx.onNotify('Belegnotiz nicht gespeichert (Migration supabase/doc-notes.sql noch nicht eingespielt).');
        return;
      }
      ctx.activeDoc.notes = val || null;
      ctx.renderRowsOnly();
      ctx.onNotify(val ? 'Belegnotiz gespeichert.' : 'Belegnotiz entfernt.');
    } catch (e) {
      ctx.onNotify('Notiz speichern fehlgeschlagen: ' + (e.message || e));
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('btn-reverse-only')?.addEventListener('click', async () => {
    if (ctx._savingModal || !ctx.activeDoc || isReversedDoc(ctx.activeDoc)) return;
    if (!await confirmDialog({ title: 'Beleg stornieren?', message: 'Der Beleg wird storniert und zählt danach in keiner Auswertung mehr. Der Vorgang bleibt als Storno nachvollziehbar.', confirmLabel: 'Stornieren', danger: true })) return;
    if (ctx._savingModal || !ctx.activeDoc || isReversedDoc(ctx.activeDoc)) return;
    const revBtn = document.getElementById('btn-reverse-only');
    const saveBtn = document.getElementById('btn-save-splits');
    const nextBtn = document.getElementById('btn-save-splits-next');
    const toggleBtn = document.getElementById('btn-toggle-cleared');
    const revDoc = ctx.activeDoc;
    const revDocId = revDoc.id;
    ctx._savingModal = true;
    if (revBtn) revBtn.disabled = true;
    if (saveBtn) saveBtn.disabled = true;
    if (nextBtn) nextBtn.disabled = true;
    if (toggleBtn) toggleBtn.disabled = true;
    try {
      setModalProgress(35, 'Beleg wird storniert…');
      const snap = ctx.snapshotDoc(revDoc);
      await ctx.ledger.reverseDocument(revDocId, {
        localStatus: revDoc?.status ?? null,
        localReversedBy: revDoc?.reversed_by_doc_id ?? null,
        localUpdatedAt: revDoc?.updated_at ?? null
      });
      ctx.activeDoc = null;
      ctx.markDocumentReversedLocally?.(revDocId);
      ctx.selectedDocIds.delete(String(revDocId));
      if (snap) ctx.pushUndo({ label: 'Beleg storniert', recreateDocs: [snap] });
      setModalProgress(75, 'Belege werden aktualisiert…');
      let refreshFailed = false;
      try {
        await ctx.refresh();
      } catch (refreshErr) {
        refreshFailed = true;
        console.warn('[Stash/Modal] Aktualisierung nach Storno fehlgeschlagen:', refreshErr);
      }
      setModalProgress(100, 'Fertig.');
      document.getElementById('doc-modal').classList.add('hidden');
      setModalProgress(null);
      ctx.onNotify(refreshFailed ? 'Beleg storniert (Ansicht wird beim nächsten Laden aktualisiert).' : 'Beleg storniert.');
      restoreOpenItemsIfPending(ctx, { force: true });
    } catch (e) {
      setModalProgress(null);
      const msg = String(e?.message || e || '');
      if (/^Beleg wird bereits umgebucht/i.test(msg)) {
        ctx.onNotify('Aktion läuft bereits…');
      } else if (/bereits storniert|already reversed/i.test(msg)) {
        ctx.activeDoc = null;
        ctx.markDocumentReversedLocally?.(revDocId);
        document.getElementById('doc-modal').classList.add('hidden');
        ctx.onNotify(msg, { actionLabel: 'Ansicht aktualisieren', onAction: () => ctx.refresh().catch(() => {}) });
        restoreOpenItemsIfPending(ctx, { force: true });
      } else {
        if (revBtn) revBtn.disabled = false;
        if (toggleBtn) toggleBtn.disabled = false;
        if (ctx.activeDoc) recalcSplitBalance(ctx);
        ctx.onNotify('Storno fehlgeschlagen: ' + msg);
      }
    } finally {
      ctx._savingModal = false;
    }
  });

  document.getElementById('btn-toggle-cleared')?.addEventListener('click', async () => {
    const doc = ctx.activeDoc;
    if (!doc || doc.status === 'reversed') return;
    const toggleBtn = document.getElementById('btn-toggle-cleared');
    const nextStatus = doc.status === 'open' ? 'cleared' : 'open';
    if (toggleBtn) toggleBtn.disabled = true;
    try {
      await ctx.ledger.updateDocumentStatus(doc.id, nextStatus);
      doc.status = nextStatus;
      ctx._modalStatusChanged = true;
      for (const list of [ctx.rawDocuments, ctx.documents]) {
        const hit = Array.isArray(list) ? list.find(d => String(d.id) === String(doc.id)) : null;
        if (hit) hit.status = nextStatus;
      }
      if (nextStatus === 'cleared') {
        await ctx.refresh().catch(() => {});
        document.getElementById('doc-modal').classList.add('hidden');
        ctx.onNotify('Beleg als geklärt markiert.');
        restoreOpenItemsIfPending(ctx, { force: true });
      } else {
        renderModalStatus(doc);
        ctx.refresh().catch(() => {});
        ctx.onNotify('Beleg wieder geöffnet.');
      }
    } catch (e) {
      renderModalStatus(doc);
      ctx.onNotify('Statuswechsel fehlgeschlagen: ' + (e.message || e));
    }
  });

  document.getElementById('btn-save-splits')?.addEventListener('click', () => {
    saveModalSplits(ctx, false);
  });
  document.getElementById('btn-save-splits-next')?.addEventListener('click', () => {
    saveModalSplits(ctx, true);
  });
}

export function resolveNextVoucherFromQueue(ctx, { bookedDocId = null, newDocId = null, queueBefore = [], prevIdx = -1 } = {}) {
  const excludeIds = new Set(ctx?._modalBookedIds instanceof Set ? [...ctx._modalBookedIds].map(String) : []);
  if (ctx?._modalQueueContext?.processedIds instanceof Set) {
    for (const id of ctx._modalQueueContext.processedIds) excludeIds.add(String(id));
  }
  if (bookedDocId != null && bookedDocId !== '') excludeIds.add(String(bookedDocId));
  if (newDocId != null && newDocId !== '') excludeIds.add(String(newDocId));

  if (ctx?._modalQueueContext?.sourceView === 'paypal-details') {
    const matches = Array.isArray(ctx?.ppResult?.matches) ? ctx.ppResult.matches : [];
    const byId = new Map(matches.map(m => [String(m.doc.id), m]));
    const rawById = new Map((Array.isArray(ctx?.rawDocuments) ? ctx.rawDocuments : []).map(d => [String(d.id), d]));
    const pickMatch = (candidateId) => {
      if (excludeIds.has(candidateId)) return null;
      const m = byId.get(candidateId);
      if (!m?.doc) return null;
      const freshDoc = rawById.get(candidateId) || m.doc;
      if (isReversedDoc(freshDoc)) return null;
      return { doc: freshDoc, payment: m.payment || null };
    };
    if (Array.isArray(queueBefore) && queueBefore.length && prevIdx >= 0) {
      for (let i = prevIdx + 1; i < queueBefore.length; i++) {
        const hit = pickMatch(String(queueBefore[i]));
        if (hit) return hit;
      }
      return null;
    }
    if (Array.isArray(ctx?._modalQueue) && ctx._modalQueue.length) {
      for (const rawId of ctx._modalQueue) {
        const hit = pickMatch(String(rawId));
        if (hit) return hit;
      }
    }
    return null;
  }

  if (ctx?._modalQueueContext?.sourceView === 'open-items') {
    const qCtx = ctx._modalQueueContext;
    const rawById = new Map((Array.isArray(ctx?.rawDocuments) ? ctx.rawDocuments : []).map(d => [String(d.id), d]));
    const docListById = new Map((Array.isArray(ctx?.documents) ? ctx.documents : []).map(d => [String(d.id), d]));
    const pickOpenItem = (candidateId) => {
      const id = String(candidateId);
      if (excludeIds.has(id)) return null;
      const freshDoc = rawById.get(id) || docListById.get(id) || qCtx.docById?.get(id) || null;
      if (!isDocEligibleForOpenItemsQueue(freshDoc, qCtx, id)) return null;
      return { doc: freshDoc, payment: null };
    };
    if (Array.isArray(queueBefore) && queueBefore.length && prevIdx >= 0) {
      for (let i = prevIdx + 1; i < queueBefore.length; i++) {
        const hit = pickOpenItem(queueBefore[i]);
        if (hit) return hit;
      }
      for (let i = 0; i < prevIdx; i++) {
        const hit = pickOpenItem(queueBefore[i]);
        if (hit) return hit;
      }
      return null;
    }
    if (Array.isArray(ctx?._modalQueue) && ctx._modalQueue.length) {
      for (const rawId of ctx._modalQueue) {
        const hit = pickOpenItem(rawId);
        if (hit) return hit;
      }
    }
    return null;
  }

  const activeDocs = Array.isArray(ctx?.documents)
    ? ctx.documents.filter(d => d && !isReversedDoc(d) && !excludeIds.has(String(d.id)))
    : [];
  const byId = new Map(activeDocs.map(d => [String(d.id), d]));

  if (Array.isArray(queueBefore) && queueBefore.length && prevIdx >= 0) {
    for (let i = prevIdx + 1; i < queueBefore.length; i++) {
      const candidateId = String(queueBefore[i]);
      if (excludeIds.has(candidateId)) continue;
      const hit = byId.get(candidateId);
      if (hit) return { doc: hit, payment: null };
    }
    return null;
  }

  if (Array.isArray(ctx?._modalQueue) && ctx._modalQueue.length) {
    for (const rawId of ctx._modalQueue) {
      const candidateId = String(rawId);
      if (excludeIds.has(candidateId)) continue;
      const hit = byId.get(candidateId);
      if (hit) return { doc: hit, payment: null };
    }
  }

  return null;
}

export function findNextVoucher(ctx, opts = {}) {
  return resolveNextVoucherFromQueue(ctx, opts)?.doc || null;
}

export function openNextVoucher(ctx, nextEntry, message = '') {
  const doc = nextEntry?.doc || nextEntry;
  const payment = nextEntry?.doc ? (nextEntry.payment || null) : null;
  openModal(ctx, doc, payment, { preserveQueue: true });
  if (message) ctx.onNotify(message);
}

export function closeModalAfterAction(ctx, message = '', { restoreOpenItems = true, notifyOpts = undefined } = {}) {
  ctx._modalActionToken = (ctx._modalActionToken || 0) + 1;
  ctx._modalQueue = null;
  ctx._modalQueueContext = null;
  ctx._modalBookedIds = new Set();
  document.getElementById('doc-modal')?.classList.add('hidden');
  setModalProgress(null);
  if (message) ctx.onNotify(message, notifyOpts);
  if (restoreOpenItems) restoreOpenItemsIfPending(ctx, { force: true });
}

export async function postVoucher(ctx) {
  const activeDoc = ctx.activeDoc;
  const activeBankItem = ctx.activeBankItem;
  const bankAmt = Number(activeBankItem.amount) || 0;
  const sign = bankAmt < 0 ? 1 : -1;

  const splits = [...document.querySelectorAll('.split-row')].map(row => {
    const rawVal = parseSplitAmount(row.querySelector('.split-amount').value);
    return {
      account_id: row.querySelector('.split-account').value,
      amount: sign * rawVal,
      description: row.querySelector('.split-note').value.trim(),
      cost_object_id: row.querySelector('.split-io')?.value || row.querySelector('.split-cc')?.value || row.querySelector('.split-pc')?.value || null,
      equipment_id: row.querySelector('.split-equipment')?.value || null,
      accrual_months: Math.max(1, parseInt(row.querySelector('.split-accrual')?.value, 10) || 1)
    };
  });

  if (!splits.length || splits.some(sp => !sp.account_id)) {
    const err = new Error('Bitte für jede Position ein Konto wählen.');
    err.isValidation = true;
    throw err;
  }

  const summaryIds = typeof ctx.getSummaryIds === 'function' ? ctx.getSummaryIds() : null;
  const blockedAcc = splits
    .map(sp => getBlockedSummaryAccount(sp.account_id, summaryIds))
    .find(Boolean);
  if (blockedAcc) {
    const err = new Error(`Konto ${blockedAcc} ist ein Sammelkonto und darf nicht direkt bebucht werden. Bitte ein Unterkonto wählen.`);
    err.isValidation = true;
    throw err;
  }

  if (document.getElementById('chk-save-merchant-rule').checked && activeDoc.fin_merchants?.id && splits.length === 1) {
    setModalProgress(15, 'Händler-Standard speichern…');
    await ctx.sb
      .from('fin_merchants')
      .update({ default_account_id: splits[0].account_id })
      .eq('id', activeDoc.fin_merchants.id);
    if (ctx.coAvailable && ctx.hasCoColumn) {
      const manualRules = ctx.hasRules ? ctx.rules.filter(r => r.source === 'manual') : [];
      const manualRule = window.FinRules && manualRules.length
        ? window.FinRules.suggest(`${activeDoc.fin_merchants?.name || ''} ${splits[0].description || ''}`, manualRules)
        : null;
      const defaultCo = manualRule?.manual_cost_object ? null : (splits[0].cost_object_id || null);
      const { error: coErr } = await ctx.sb.from('fin_merchants')
        .update({ default_cost_object_id: defaultCo })
        .eq('id', activeDoc.fin_merchants.id);
      if (coErr) ctx.onNotify('Standard-Kontierung nicht gespeichert (CO-Migration eingespielt?): ' + coErr.message);
    }
  }

  const bookedDocId = activeDoc.id;
  const docNotes = document.getElementById('modal-doc-notes')?.value.trim() || '';
  const snap = ctx.snapshotDoc(activeDoc, bookedDocId);
  setModalProgress(35, 'Beleg wird umgebucht…');
  const hasOpSplit = splits.some(sp => ['4990', '1900', '1300', '1310', '1320'].includes(String(sp.account_id)));
  const preserveOpen = (activeDoc?.status === 'open' && hasOpSplit)
    || (activeDoc?.source === 'ember_receipt' && activeDoc?.status === 'open')
    || splits.some(sp => String(sp.account_id) === '4990');
  const origBankDesc = String(activeBankItem?.description || '').trim();
  const baseBankDesc = (origBankDesc && origBankDesc !== 'Split-Buchung Bankseite') ? origBankDesc : '';
  const pendingOid = ctx.ppPending?.orderId ? String(ctx.ppPending.orderId).trim() : '';
  const bankDescription = pendingOid && !baseBankDesc.toUpperCase().includes(pendingOid.toUpperCase())
    ? (baseBankDesc ? `${baseBankDesc} · ${pendingOid}` : pendingOid)
    : (baseBankDesc || 'Split-Buchung Bankseite');
  const newDocId = await ctx.ledger.reclassifyOrSplitDocument(
    bookedDocId,
    activeBankItem.account_id,
    bankAmt,
    splits,
    {
      notes: docNotes,
      dmsRef: activeDoc?.dms_ref || null,
      preserveOpen,
      bankDescription,
      localStatus: activeDoc?.status ?? null,
      localReversedBy: activeDoc?.reversed_by_doc_id ?? null,
      localUpdatedAt: activeDoc?.updated_at ?? null
    }
  );
  ctx.recordRecentInternalOrders(splits.map(sp => sp.cost_object_id));
  if (snap) {
    ctx.pushUndo({
      label: 'Beleg umgebucht',
      reverseDocIds: newDocId ? [newDocId] : [],
      recreateDocs: [snap]
    });
  }

  const wasPpPending = Boolean(ctx.ppPending && ctx.ppResult);
  ctx.activeDoc = null;
  ctx._modalStatusChanged = true;
  removeFromModalQueue(ctx, [bookedDocId, newDocId]);
  ctx.markDocumentReversedLocally?.(bookedDocId);

  if (wasPpPending) {
    setModalProgress(65, 'Stichwortregeln aktualisieren…');
    try {
      const learnRows = new Map();
      for (const sp of splits) {
        if (!sp.account_id || sp.account_id === '4990' || !window.FinRules) continue;
        for (const r of window.FinRules.learn(sp.description, sp.account_id, ctx.rules)) learnRows.set(r.keyword + '|' + r.account_id, r);
      }
      await ctx.saveRuleRows([...learnRows.values()]);
    } catch (e) { console.warn('Regeln lernen fehlgeschlagen:', e); }
  }
  if (ctx.ppResult) {
    const bookedIdStr = String(bookedDocId);
    ctx.ppResult.matches = ctx.ppResult.matches.filter(x => String(x.doc.id) !== bookedIdStr);
  }
  ctx.ppPending = null;

  setModalProgress(80, 'Belege werden aktualisiert…');
  let refreshFailed = false;
  try {
    await ctx.refresh();
  } catch (refreshErr) {
    refreshFailed = true;
    console.warn('[Stash/Modal] Aktualisierung nach erfolgreicher Buchung fehlgeschlagen:', refreshErr);
  }
  setModalProgress(100, 'Fertig.');

  return { bookedDocId, newDocId, refreshFailed };
}

export async function saveModalSplits(ctx, goNext = false) {
  if (ctx._savingModal) return;
  const saveBtn = document.getElementById('btn-save-splits');
  const nextBtn = document.getElementById('btn-save-splits-next');
  const revBtn = document.getElementById('btn-reverse-only');
  const toggleBtn = document.getElementById('btn-toggle-cleared');
  const triggerBtn = goNext ? nextBtn : saveBtn;
  if (!triggerBtn || triggerBtn.disabled || !ctx.activeDoc || isReversedDoc(ctx.activeDoc)) return;

  if (window.FinDocLinks?.needsContextSoftWarning) {
    const splitAccRows = [...document.querySelectorAll('#split-rows .split-account')].map(el => ({ account_id: el.value }));
    const noteVal = document.getElementById('modal-doc-notes')?.value.trim() || '';
    const hasLinks = Array.isArray(ctx._activeDocLinks) && ctx._activeDocLinks.length > 0;
    const sw = window.FinDocLinks.needsContextSoftWarning({
      source: ctx.activeDoc.source,
      splits: splitAccRows,
      notes: noteVal,
      hasLinks
    });
    if (sw.warn) {
      const ok = await confirmDialog({
        title: 'Ohne Kontext buchen?',
        message: sw.reason,
        confirmLabel: 'Trotzdem buchen'
      });
      if (!ok) return;
      if (!ctx.activeDoc || isReversedDoc(ctx.activeDoc)) return;
    }
  }

  const actionToken = (ctx._modalActionToken || 0) + 1;
  ctx._modalActionToken = actionToken;
  const activeDocId = String(ctx.activeDoc.id);
  const queueBefore = goNext
    ? (Array.isArray(ctx._modalQueue) && ctx._modalQueue.length
        ? [...ctx._modalQueue]
        : getNavigableDocs(ctx).map(d => String(d.id)))
    : [];
  const prevIdx = goNext ? queueBefore.findIndex(id => String(id) === activeDocId) : -1;

  ctx._savingModal = true;
  if (saveBtn) saveBtn.disabled = true;
  if (nextBtn) nextBtn.disabled = true;
  if (revBtn) revBtn.disabled = true;
  if (toggleBtn) toggleBtn.disabled = true;

  try {
    const result = await postVoucher(ctx);
    if (ctx._modalActionToken !== actionToken) return;

    const baseMsg = result.refreshFailed
      ? 'Beleg umgebucht (Ansicht wird beim nächsten Laden aktualisiert).'
      : 'Beleg umgebucht.';

    if (goNext) {
      const isPaypalQueue = ctx._modalQueueContext?.sourceView === 'paypal-details';
      const isOpenItemsQueue = ctx._modalQueueContext?.sourceView === 'open-items';
      const ppLabel = ctx._modalQueueContext?.label || ctx.ppResult?.label || 'PayPal';
      const nextEntry = resolveNextVoucherFromQueue(ctx, {
        bookedDocId: result.bookedDocId,
        newDocId: result.newDocId,
        queueBefore,
        prevIdx
      });
      if (nextEntry) {
        openNextVoucher(ctx, nextEntry, baseMsg);
        return;
      }
      const donePrefix = isPaypalQueue
        ? `Alle ${ppLabel}-Treffer gebucht`
        : isOpenItemsQueue
          ? 'Alle gefilterten Posten bearbeitet'
          : 'Alle offenen Belege gebucht';
      const doneMsg = result.refreshFailed
        ? `${donePrefix} (Ansicht wird beim nächsten Laden aktualisiert).`
        : `${donePrefix}.`;
      closeModalAfterAction(ctx, doneMsg);
      return;
    }

    closeModalAfterAction(ctx, baseMsg);
  } catch (e) {
    if (ctx._modalActionToken !== actionToken) return;
    setModalProgress(null);
    if (e?.isValidation) {
      ctx.onNotify(e.message);
      if (ctx.activeDoc) recalcSplitBalance(ctx);
      return;
    }
    const msg = String(e?.message || e || '');
    if (/^Beleg wird bereits umgebucht/i.test(msg)) {
      ctx.onNotify('Umbuchung läuft bereits…');
      return;
    }
    if (/^Beleg gebucht|^Beleg wurde bereits storniert/i.test(msg)) {
      const staleDocId = ctx.activeDoc?.id;
      console.warn('[Stash/Modal] Statuskonflikt beim Umbuchen:', { docId: staleDocId, message: msg });
      ctx.activeDoc = null;
      ctx.ppPending = null;
      if (staleDocId) {
        removeFromModalQueue(ctx, [staleDocId]);
        ctx.markDocumentReversedLocally?.(staleDocId);
      }
      if (ctx.ppResult && staleDocId) {
        const staleIdStr = String(staleDocId);
        ctx.ppResult.matches = ctx.ppResult.matches.filter(x => String(x.doc.id) !== staleIdStr);
      }
      await ctx.refresh().catch(() => {});
      if (ctx._modalActionToken !== actionToken) return;
      if (goNext) {
        const nextEntry = resolveNextVoucherFromQueue(ctx, {
          bookedDocId: staleDocId,
          queueBefore,
          prevIdx
        });
        if (nextEntry) {
          openNextVoucher(ctx, nextEntry, 'Beleg war bereits storniert/umgebucht – zum nächsten Beleg gewechselt.');
          return;
        }
      }
      closeModalAfterAction(ctx, msg, {
        notifyOpts: { actionLabel: 'Ansicht aktualisieren', onAction: () => ctx.refresh().catch(() => {}) }
      });
      return;
    }
    if (/Zeitüberschreitung|Failed to fetch|NetworkError|Load failed|network/i.test(msg)) {
      console.error('[Stash/Modal] Netzwerk-/Sync-Fehler beim Umbuchen:', e);
      ctx.onNotify('Netzwerk-/Sync-Fehler beim Buchen: ' + msg);
    } else {
      console.error('[Stash/Modal] Buchen fehlgeschlagen:', e);
      ctx.onNotify('Buchen fehlgeschlagen: ' + msg);
    }
    if (ctx.activeDoc) recalcSplitBalance(ctx);
  } finally {
    if (ctx._modalActionToken === actionToken) {
      if (revBtn) revBtn.disabled = !ctx.activeDoc || isReversedDoc(ctx.activeDoc);
      if (toggleBtn) toggleBtn.disabled = !ctx.activeDoc || isReversedDoc(ctx.activeDoc);
      ctx._savingModal = false;
    } else {
      ctx._savingModal = false;
    }
  }
}

async function uploadDmsForModal(ctx, doc, file, fileHash = '') {
  if (!file || !doc) return;
  const infoEl = document.getElementById('modal-dms-info');
  if (infoEl) infoEl.textContent = 'Originalbeleg wird ins DMS hochgeladen…';
  try {
    const ref = await uploadDmsFile(ctx.sb, file, { docId: doc.id, dateStr: doc.doc_date || doc.posting_date, fileHash });
    const ok = await ctx.ledger.updateDocumentDmsRef(doc.id, ref);
    if (!ok) {
      ctx.hasDmsColumn = false;
      renderModalDms(ctx, doc);
      ctx.onNotify('DMS-Referenz nicht gespeichert (Migration supabase/dms-receipts.sql noch nicht eingespielt).');
      return;
    }
    doc.dms_ref = ref;
    renderModalDms(ctx, doc);
    ctx.renderRowsOnly();
    ctx.onNotify('📄 Originalbeleg im DMS archiviert.');
  } catch (err) {
    try {
      await enqueueOfflineDms(doc.id, file, { dateStr: doc.doc_date || doc.posting_date, error: err?.message });
      renderModalDms(ctx, doc);
      ctx.onNotify('⏳ Offline / Upload fehlgeschlagen – Beleg lokal für späteren DMS-Upload vorgemerkt.');
    } catch {
      renderModalDms(ctx, doc);
      ctx.onNotify('DMS-Upload fehlgeschlagen: ' + (err?.message || err));
    }
  }
}

async function openDmsCaptureForModal(ctx, doc) {
  if (!doc) return;
  const picked = await openCaptureSourceDialog({
    title: 'Originalbeleg erfassen (DMS)',
    subtitle: 'Foto aufnehmen, aus Galerie wählen oder PDF/Scan hochladen.',
    allowPdf: true
  });
  if (!picked?.file) return;
  await uploadDmsForModal(ctx, doc, picked.file, picked.fileHash || '');
}

export function renderModalDms(ctx, doc) {
  const wrap = document.getElementById('modal-dms-wrap');
  const actionsEl = document.getElementById('modal-dms-actions');
  const infoEl = document.getElementById('modal-dms-info');
  if (!wrap || !actionsEl || !infoEl) return;

  const ref = normalizeDmsRef(doc?.dms_ref);
  const queued = !ref && hasPendingDmsForDoc(doc?.id);
  actionsEl.innerHTML = '';

  if (ref) {
    const isPdf = ref.mimeType === 'application/pdf' || /\.pdf$/i.test(ref.fileName);
    const sizeKb = ref.size ? `${Math.max(1, Math.round(ref.size / 1024))} KB` : '';
    infoEl.innerHTML = `<div class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-2 min-w-0">
        <span class="px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${isPdf ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30' : 'bg-sky-500/20 text-sky-300 border border-sky-500/30'}">${isPdf ? 'PDF' : 'IMG'}</span>
        <span class="text-zinc-200 truncate">${esc(ref.fileName)}</span>
        ${sizeKb ? `<span class="text-[10px] text-zinc-500 shrink-0">${esc(sizeKb)}</span>` : ''}
      </div>
      <span class="text-[10px] text-emerald-400 shrink-0">✓ im DMS</span>
    </div>`;
    actionsEl.innerHTML = `
      <button type="button" id="btn-dms-open" title="Originalbeleg öffnen" class="text-xs bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 px-2.5 py-1 rounded-md border border-sky-500/40 font-semibold whitespace-nowrap shrink-0">📄 Öffnen</button>
      <button type="button" id="btn-dms-attach" title="Originalbeleg ersetzen" class="text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-300 px-2 py-1 rounded-md border border-zinc-700 whitespace-nowrap shrink-0">Ersetzen</button>
      <button type="button" id="btn-dms-remove" class="text-xs bg-zinc-800 hover:bg-zinc-700 text-rose-300 px-2 py-1 rounded-md border border-zinc-700 whitespace-nowrap shrink-0" title="Verknüpfung entfernen">✕</button>
    `;
    actionsEl.querySelector('#btn-dms-open')?.addEventListener('click', () => {
      openDmsPreviewModal(ref, { sb: ctx.sb, title: doc?.fin_merchants?.name || ref.fileName });
    });
    actionsEl.querySelector('#btn-dms-attach')?.addEventListener('click', () => { void openDmsCaptureForModal(ctx, doc); });
    actionsEl.querySelector('#btn-dms-remove')?.addEventListener('click', async () => {
      const ok = await ctx.ledger.updateDocumentDmsRef(doc.id, null);
      if (ok) {
        doc.dms_ref = null;
        renderModalDms(ctx, doc);
        ctx.renderRowsOnly();
        ctx.onNotify('DMS-Verknüpfung entfernt.');
      }
    });
    return;
  }

  if (queued) {
    infoEl.innerHTML = '<span class="text-amber-300">⏳ Originalbeleg lokal vorgemerkt (wird hochgeladen, sobald wieder online).</span>';
  } else {
    infoEl.textContent = ctx.hasDmsColumn
      ? 'Noch kein Originalbeleg verknüpft (Foto oder PDF anhängen).'
      : 'Hinweis: DMS-Spalte (supabase/dms-receipts.sql) in Supabase noch nicht angelegt.';
  }
  actionsEl.innerHTML = `<button type="button" id="btn-dms-attach" title="Originalbeleg anhängen (Kamera, Galerie oder PDF)" class="text-xs bg-zinc-800 hover:bg-zinc-700 text-emerald-400 px-2.5 py-1 rounded-md border border-zinc-700 whitespace-nowrap shrink-0">📎 Anhängen</button>`;
  actionsEl.querySelector('#btn-dms-attach')?.addEventListener('click', () => { void openDmsCaptureForModal(ctx, doc); });
}

// =====================================================================
// Beleg-Verknüpfungen (document_links), Ursprungssuche & Differenzfinder
// =====================================================================

function formatEurSigned(n) {
  const v = Number(n) || 0;
  return `${v >= 0 ? '+' : ''}${v.toFixed(2).replace('.', ',')} €`;
}

function getAllDocsPool(ctx) {
  const map = new Map();
  for (const d of (ctx?.rawDocuments || [])) {
    if (d?.id) map.set(String(d.id), d);
  }
  for (const d of (ctx?.documents || [])) {
    if (d?.id && !map.has(String(d.id))) map.set(String(d.id), d);
  }
  return [...map.values()];
}

async function fetchDocByIdForLink(ctx, docId) {
  const id = String(docId || '');
  if (!id) return null;
  const cached = getAllDocsPool(ctx).find(d => String(d.id) === id);
  if (cached) return cached;
  if (!ctx?.sb) return null;
  try {
    const coCol = ctx.hasCoColumn && ctx.coAvailable ? ', cost_object_id, accrual_months' : '';
    const clrCol = ctx.hasClearingIdColumn !== false ? ', clearing_id, cleared_at' : '';
    const updCol = ctx.hasUpdatedAtColumn !== false ? ', updated_at' : '';
    const docNumCol = ctx.hasDocNumberColumn !== false ? ', doc_number' : '';
    const { data } = await ctx.sb
      .from('fin_documents')
      .select(`id, created_at${updCol}, doc_date, posting_date, total_amount, status, reversed_by_doc_id, source, ember_receipt_id, merchant_id${docNumCol}, fin_merchants(id, name), fin_document_items(id, line_no, account_id, amount, description${coCol}${clrCol})`)
      .eq('id', id)
      .single();
    return data || null;
  } catch {
    return null;
  }
}

async function openLinkedDocument(ctx, targetDocId) {
  const targetDoc = await fetchDocByIdForLink(ctx, targetDocId);
  if (!targetDoc) {
    ctx.onNotify('Verknüpfter Beleg konnte nicht geladen werden.');
    return;
  }
  openModal(ctx, targetDoc, null, { preserveQueue: true });
}

function updateOriginButtonVisibility(ctx, doc, links) {
  const originBtn = document.getElementById('btn-find-doc-origin');
  if (!originBtn) return;
  const hasLinks = Array.isArray(links) && links.length > 0;
  const show = window.FinDocLinks?.shouldSuggestOriginSearch
    ? window.FinDocLinks.shouldSuggestOriginSearch(doc, hasLinks)
    : false;
  originBtn.classList.toggle('hidden', !show);
}

function renderModalLinks(ctx, doc, links, { missingTable = false } = {}) {
  const listEl = document.getElementById('modal-links-list');
  const originBtn = document.getElementById('btn-find-doc-origin');
  const addBtn = document.getElementById('btn-add-doc-link');
  if (!listEl) return;

  if (missingTable) {
    if (originBtn) originBtn.classList.add('hidden');
    if (addBtn) addBtn.disabled = true;
    listEl.innerHTML = '<span class="text-zinc-500">Hinweis: Tabelle <span class="font-mono">document_links</span> noch nicht angelegt (Migration <span class="font-mono">supabase/migrations/20261228_document_links.sql</span>).</span>';
    return;
  }
  if (addBtn) addBtn.disabled = false;

  const list = Array.isArray(links) ? links : [];
  updateOriginButtonVisibility(ctx, doc, list);

  if (!list.length) {
    listEl.innerHTML = '<span class="text-zinc-500">Keine verknüpften Belege.</span>';
    return;
  }

  const allDocs = getAllDocsPool(ctx);
  const byId = new Map(allDocs.map(d => [String(d.id), d]));
  const helpers = window.FinDocLinks;

  const chips = list.map(link => {
    const otherId = String(link.other_doc_id || (String(link.source_doc_id) === String(doc?.id) ? link.target_doc_id : link.source_doc_id));
    const otherDoc = link.other_doc || byId.get(otherId) || null;
    const belnr = otherDoc ? helpers.getDocNumber(otherDoc) : otherId.slice(0, 8).toUpperCase();
    const dateDe = otherDoc ? helpers.formatDateDe(helpers.getDocDate(otherDoc)) : '';
    const summary = otherDoc ? helpers.getDocSummaryText(otherDoc) : 'Beleg laden…';
    const amt = otherDoc ? formatEurSigned(helpers.getDocDisplayAmount(otherDoc)) : '';
    const typeLbl = helpers.linkTypeLabel(link.link_type);
    const typeCls = link.link_type === 'clearing'
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
      : link.link_type === 'adjustment'
        ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
        : 'bg-sky-500/15 text-sky-300 border-sky-500/35';

    return `
      <div class="flex items-center justify-between gap-2 rounded-md border border-zinc-800 bg-zinc-900/70 px-2.5 py-1.5 min-w-0">
        <button type="button" data-open-linked-doc="${esc(otherId)}" class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-left min-w-0 flex-1 hover:text-white transition" title="Verknüpften Beleg öffnen">
          <span class="px-1.5 py-0.5 rounded border text-[10px] font-medium shrink-0 ${typeCls}">${esc(typeLbl)}</span>
          <span class="font-mono text-[11px] text-emerald-300 shrink-0">${esc(belnr)}</span>
          ${dateDe ? `<span class="text-[11px] text-zinc-400 shrink-0">${esc(dateDe)}</span>` : ''}
          <span class="text-zinc-200 truncate max-w-[180px] sm:max-w-[260px]">${esc(summary)}</span>
          ${amt ? `<span class="font-mono text-[11px] text-zinc-300 shrink-0">${esc(amt)}</span>` : ''}
        </button>
        <button type="button" data-unlink-id="${esc(link.id)}" title="Verknüpfung lösen" aria-label="Verknüpfung lösen" class="text-zinc-500 hover:text-rose-300 px-1.5 py-0.5 rounded hover:bg-zinc-800 transition shrink-0">×</button>
      </div>
    `;
  }).join('');

  listEl.innerHTML = `<div class="space-y-1.5">${chips}</div>`;

  listEl.querySelectorAll('[data-open-linked-doc]').forEach(btn => {
    btn.addEventListener('click', () => {
      void openLinkedDocument(ctx, btn.dataset.openLinkedDoc);
    });
  });

  listEl.querySelectorAll('[data-unlink-id]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const linkId = btn.dataset.unlinkId;
      if (!linkId) return;
      btn.disabled = true;
      try {
        await ctx.ledger.deleteDocumentLink(linkId);
        ctx._activeDocLinks = (ctx._activeDocLinks || []).filter(l => String(l.id) !== String(linkId));
        renderModalLinks(ctx, ctx.activeDoc, ctx._activeDocLinks);
        ctx.onNotify('Beleg-Verknüpfung gelöst.');
      } catch (err) {
        btn.disabled = false;
        ctx.onNotify('Verknüpfung lösen fehlgeschlagen: ' + (err?.message || err));
      }
    });
  });
}

export async function loadModalLinks(ctx, doc) {
  ctx._activeDocLinks = [];
  const listEl = document.getElementById('modal-links-list');
  const pickerEl = document.getElementById('modal-links-picker');
  const originEl = document.getElementById('modal-links-origin');
  const searchEl = document.getElementById('modal-links-search');
  if (pickerEl) pickerEl.classList.add('hidden');
  if (originEl) { originEl.classList.add('hidden'); originEl.innerHTML = ''; }
  if (searchEl) searchEl.value = '';
  if (!listEl || !doc?.id) return;

  if (ctx.hasDocLinksTable === false) {
    renderModalLinks(ctx, doc, [], { missingTable: true });
    return;
  }

  const token = ctx._modalActionToken;
  listEl.textContent = 'Verknüpfungen werden geladen…';
  try {
    const links = await ctx.ledger.listDocumentLinks(doc.id);
    if (ctx._modalActionToken !== token || String(ctx.activeDoc?.id) !== String(doc.id)) return;
    if (links === null) {
      ctx.hasDocLinksTable = false;
      renderModalLinks(ctx, doc, [], { missingTable: true });
      return;
    }

    const poolIds = new Set(getAllDocsPool(ctx).map(d => String(d.id)));
    const enriched = await Promise.all(links.map(async (link) => {
      if (poolIds.has(String(link.other_doc_id))) return link;
      const other = await fetchDocByIdForLink(ctx, link.other_doc_id);
      return other ? { ...link, other_doc: other } : link;
    }));
    if (ctx._modalActionToken !== token || String(ctx.activeDoc?.id) !== String(doc.id)) return;
    ctx._activeDocLinks = enriched;
    renderModalLinks(ctx, doc, enriched);
  } catch (err) {
    if (ctx._modalActionToken !== token) return;
    listEl.innerHTML = `<span class="text-rose-400">Fehler beim Laden der Verknüpfungen: ${esc(err?.message || err)}</span>`;
  }
}

async function createLinkFromModal(ctx, doc, targetDocIds, { linkType = 'reference', note = null } = {}) {
  const ids = (Array.isArray(targetDocIds) ? targetDocIds : [targetDocIds])
    .map(String)
    .filter(id => id && id !== String(doc?.id));
  if (!doc?.id || !ids.length) return;

  let added = 0;
  let dupes = 0;
  for (const tid of ids) {
    const res = await ctx.ledger.createDocumentLink(doc.id, tid, { linkType, note });
    if (res?.missingTable) {
      ctx.hasDocLinksTable = false;
      renderModalLinks(ctx, doc, [], { missingTable: true });
      ctx.onNotify('Tabelle document_links fehlt (Migration supabase/migrations/20261228_document_links.sql).');
      return;
    }
    if (res?.duplicate) { dupes++; continue; }
    if (res?.link) added++;
  }

  await loadModalLinks(ctx, doc);
  if (added > 0) {
    ctx.onNotify(added === 1 ? 'Beleg verknüpft.' : `${added} Belege verknüpft.`);
  } else if (dupes > 0) {
    ctx.onNotify('Beleg ist bereits verknüpft.');
  }
}

function renderLinkPickerResults(ctx, doc) {
  const resultsEl = document.getElementById('modal-links-results');
  const searchEl = document.getElementById('modal-links-search');
  const typeEl = document.getElementById('modal-links-type');
  if (!resultsEl || !doc || !window.FinDocLinks) return;

  const excludeIds = new Set([String(doc.id)]);
  for (const l of (ctx._activeDocLinks || [])) {
    if (l?.other_doc_id) excludeIds.add(String(l.other_doc_id));
  }

  const hits = window.FinDocLinks.searchLinkCandidates(searchEl?.value || '', getAllDocsPool(ctx), {
    excludeIds,
    limit: 20
  });

  if (!hits.length) {
    resultsEl.innerHTML = '<div class="text-zinc-500 px-2 py-1.5">Keine passenden Belege gefunden.</div>';
    return;
  }

  const helpers = window.FinDocLinks;
  resultsEl.innerHTML = hits.map(cand => {
    const belnr = helpers.getDocNumber(cand);
    const dateDe = helpers.formatDateDe(helpers.getDocDate(cand));
    const summary = helpers.getDocSummaryText(cand);
    const amt = formatEurSigned(helpers.getDocDisplayAmount(cand));
    return `
      <div class="flex items-center justify-between gap-2 rounded-md border border-zinc-800 hover:border-zinc-700 bg-zinc-900/60 px-2.5 py-1.5 min-w-0">
        <div class="min-w-0 flex-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span class="font-mono text-[11px] text-zinc-300 shrink-0">${esc(belnr)}</span>
          ${dateDe ? `<span class="text-[11px] text-zinc-500 shrink-0">${esc(dateDe)}</span>` : ''}
          <span class="text-zinc-200 truncate max-w-[180px] sm:max-w-[240px]">${esc(summary)}</span>
          <span class="font-mono text-[11px] text-zinc-300 shrink-0">${esc(amt)}</span>
        </div>
        <button type="button" data-pick-link-id="${esc(cand.id)}" class="px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 text-[11px] font-medium shrink-0 transition">
          Verknüpfen
        </button>
      </div>
    `;
  }).join('');

  resultsEl.querySelectorAll('[data-pick-link-id]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const targetId = btn.dataset.pickLinkId;
      if (!targetId) return;
      btn.disabled = true;
      try {
        await createLinkFromModal(ctx, doc, targetId, { linkType: typeEl?.value || 'reference' });
      } catch (err) {
        btn.disabled = false;
        ctx.onNotify('Verknüpfen fehlgeschlagen: ' + (err?.message || err));
      }
    });
  });
}

function runOriginSearch(ctx, doc) {
  const originEl = document.getElementById('modal-links-origin');
  const pickerEl = document.getElementById('modal-links-picker');
  if (!originEl || !doc || !window.FinDocLinks) return;
  if (pickerEl) pickerEl.classList.add('hidden');

  const excludeIds = new Set([String(doc.id)]);
  for (const l of (ctx._activeDocLinks || [])) {
    if (l?.other_doc_id) excludeIds.add(String(l.other_doc_id));
  }

  const res = window.FinDocLinks.findOriginCandidates(doc, getAllDocsPool(ctx), {
    excludeIds,
    dayWindow: 90,
    tolerance: 0.01,
    maxExact: 10,
    maxPairs: 10
  });

  const helpers = window.FinDocLinks;
  const sections = [];

  if (!res.accountId) {
    sections.push('<div class="text-amber-200/90">Kein Verrechnungskonto (z. B. 1310, 1320, 1300, 1900) in diesem Beleg gefunden. Nutze „+ Beleg verknüpfen“ für die manuelle Suche.</div>');
  } else {
    sections.push(`
      <div class="flex items-center justify-between gap-2 text-amber-300">
        <span class="font-medium">Ursprungssuche · Konto ${esc(res.accountId)} · Zielbetrag ${esc(formatEurSigned(res.targetAmount))}</span>
        <button type="button" id="btn-close-origin-panel" class="text-zinc-400 hover:text-zinc-200 px-1">✕</button>
      </div>
    `);

    if (res.exact.length) {
      sections.push('<div class="text-[11px] uppercase tracking-wider text-zinc-400 pt-1">Exakter Gegenbetrag</div>');
      sections.push(res.exact.map(item => {
        const d = item.doc;
        return `
          <div class="flex items-center justify-between gap-2 rounded-md border border-emerald-500/25 bg-zinc-950/80 px-2.5 py-1.5 min-w-0">
            <button type="button" data-origin-open="${esc(d.id)}" class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-left min-w-0 flex-1 hover:text-white transition">
              <span class="font-mono text-[11px] text-emerald-300 shrink-0">${esc(helpers.getDocNumber(d))}</span>
              <span class="text-[11px] text-zinc-400 shrink-0">${esc(helpers.formatDateDe(item.date))}</span>
              <span class="text-zinc-200 truncate max-w-[180px] sm:max-w-[240px]">${esc(helpers.getDocSummaryText(d))}</span>
              <span class="font-mono text-[11px] text-emerald-300 shrink-0">${esc(formatEurSigned(item.amount))}</span>
            </button>
            <button type="button" data-origin-link="${esc(d.id)}" class="px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 text-[11px] font-medium shrink-0 transition">
              Verknüpfen
            </button>
          </div>
        `;
      }).join(''));
    }

    if (res.pairs.length) {
      sections.push('<div class="text-[11px] uppercase tracking-wider text-zinc-400 pt-1">2er-Kombination (Paar-Differenz)</div>');
      sections.push(res.pairs.map((p, idx) => {
        const [d1, d2] = p.docs;
        const [a1, a2] = p.amounts;
        return `
          <div class="flex items-center justify-between gap-2 rounded-md border border-amber-500/25 bg-zinc-950/80 px-2.5 py-1.5 min-w-0">
            <div class="min-w-0 flex-1 space-y-0.5">
              <div class="flex flex-wrap items-center gap-x-1.5 text-[11px]">
                <button type="button" data-origin-open="${esc(d1.id)}" class="font-mono text-amber-300 hover:underline">${esc(helpers.getDocNumber(d1))}</button>
                <span class="text-zinc-400">${esc(helpers.formatDateDe(helpers.getDocDate(d1)))}</span>
                <span class="text-zinc-200 truncate max-w-[140px]">${esc(helpers.getDocSummaryText(d1))}</span>
                <span class="font-mono text-zinc-200">${esc(formatEurSigned(a1))}</span>
              </div>
              <div class="flex flex-wrap items-center gap-x-1.5 text-[11px]">
                <button type="button" data-origin-open="${esc(d2.id)}" class="font-mono text-amber-300 hover:underline">${esc(helpers.getDocNumber(d2))}</button>
                <span class="text-zinc-400">${esc(helpers.formatDateDe(helpers.getDocDate(d2)))}</span>
                <span class="text-zinc-200 truncate max-w-[140px]">${esc(helpers.getDocSummaryText(d2))}</span>
                <span class="font-mono text-zinc-200">${esc(formatEurSigned(a2))}</span>
              </div>
              <div class="text-[10px] text-amber-200/80 font-mono">Summe: ${esc(formatEurSigned(p.sum))}</div>
            </div>
            <button type="button" data-origin-link-pair="${idx}" class="px-2 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/40 text-[11px] font-medium shrink-0 transition">
              Verknüpfen
            </button>
          </div>
        `;
      }).join(''));
    }

    if (!res.exact.length && !res.pairs.length) {
      sections.push('<div class="text-zinc-400">Keine exakten Gegenbeträge oder 2er-Differenzen im selben Jahr / ±90 Tagen gefunden.</div>');
    }
  }

  originEl.innerHTML = sections.join('');
  originEl.classList.remove('hidden');

  originEl.querySelector('#btn-close-origin-panel')?.addEventListener('click', () => {
    originEl.classList.add('hidden');
  });

  originEl.querySelectorAll('[data-origin-open]').forEach(btn => {
    btn.addEventListener('click', () => {
      void openLinkedDocument(ctx, btn.dataset.originOpen);
    });
  });

  originEl.querySelectorAll('[data-origin-link]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const targetId = btn.dataset.originLink;
      btn.disabled = true;
      try {
        await createLinkFromModal(ctx, doc, targetId, { linkType: 'clearing', note: 'Ursprungssuche (exakter Gegenbetrag)' });
      } catch (err) {
        btn.disabled = false;
        ctx.onNotify('Verknüpfen fehlgeschlagen: ' + (err?.message || err));
      }
    });
  });

  originEl.querySelectorAll('[data-origin-link-pair]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const pair = res.pairs[Number(btn.dataset.originLinkPair)];
      if (!pair) return;
      btn.disabled = true;
      try {
        await createLinkFromModal(ctx, doc, pair.docs.map(d => d.id), {
          linkType: 'clearing',
          note: `Ursprungssuche (Paar-Differenz ${formatEurSigned(pair.sum)})`
        });
      } catch (err) {
        btn.disabled = false;
        ctx.onNotify('Verknüpfen fehlgeschlagen: ' + (err?.message || err));
      }
    });
  });
}

function bindModalLinkEvents(ctx) {
  document.getElementById('btn-add-doc-link')?.addEventListener('click', () => {
    if (!ctx.activeDoc) return;
    const pickerEl = document.getElementById('modal-links-picker');
    const originEl = document.getElementById('modal-links-origin');
    if (!pickerEl) return;
    if (originEl) originEl.classList.add('hidden');
    const opening = pickerEl.classList.contains('hidden');
    pickerEl.classList.toggle('hidden', !opening);
    if (opening) {
      renderLinkPickerResults(ctx, ctx.activeDoc);
      document.getElementById('modal-links-search')?.focus();
    }
  });

  document.getElementById('btn-close-link-picker')?.addEventListener('click', () => {
    document.getElementById('modal-links-picker')?.classList.add('hidden');
  });

  document.getElementById('modal-links-search')?.addEventListener('input', () => {
    if (ctx.activeDoc) renderLinkPickerResults(ctx, ctx.activeDoc);
  });

  document.getElementById('btn-find-doc-origin')?.addEventListener('click', () => {
    if (!ctx.activeDoc) return;
    runOriginSearch(ctx, ctx.activeDoc);
  });
}
