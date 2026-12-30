// manualBookingModal.js – Manuelle Buchung erfassen („FB50“-Dialog) & Ember-Rebook-Sync
import { initInternalOrderPicker, closeInternalOrderPicker } from './internalOrderPicker.js?v=20261230-015';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });

const GROUP_HEADER_ACCOUNTS = new Set(['1000', '1100', '2000', '2100']);

function todayIso() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseGermanAmount(raw) {
  const s = String(raw ?? '').trim().replace(/[€\s]/g, '');
  if (!s) return NaN;
  // Handhabt "1.234,56", "20,12", "20.12", "1234.5"
  if (s.includes(',') && s.includes('.')) {
    const normalized = s.lastIndexOf(',') > s.lastIndexOf('.')
      ? s.replace(/\./g, '').replace(',', '.')
      : s.replace(/,/g, '');
    return Number(normalized);
  }
  if (s.includes(',')) return Number(s.replace(',', '.'));
  return Number(s);
}

export function extractEmberRef(doc) {
  if (!doc) return null;
  const rawHash = String(doc.raw_hash || '').trim();
  const docKey = String(doc.document_key || '').trim();
  const emberReceiptId = doc.ember_receipt_id ? String(doc.ember_receipt_id).trim() : '';
  const isEmberSource = String(doc.source || '').toLowerCase() === 'ember_receipt';
  const hasEmberPrefix = rawHash.startsWith('ember:') || docKey.startsWith('ember:');
  if (!isEmberSource && !emberReceiptId && !hasEmberPrefix) return null;

  let purchaseId = '';
  if (rawHash.startsWith('ember:')) purchaseId = rawHash.slice(6).trim();
  else if (docKey.startsWith('ember:')) purchaseId = docKey.slice(6).trim();

  return {
    origDocId: doc.id ? String(doc.id) : null,
    emberReceiptId: emberReceiptId || null,
    purchaseId: purchaseId || null,
    rawHash: rawHash || null,
    documentKey: docKey || null
  };
}

export function buildManualPrefillFromDoc(doc, { merchantName = '' } = {}) {
  if (!doc) return null;
  const items = Array.isArray(doc.fin_document_items)
    ? [...doc.fin_document_items].sort((a, b) => (a.line_no ?? 0) - (b.line_no ?? 0))
    : [];
  const debitItem = items.find(it => Number(it.amount) > 0) || items[0] || null;
  const creditItem = items.find(it => Number(it.amount) < 0 && it !== debitItem) || items[1] || null;
  const amount = debitItem ? Math.abs(Number(debitItem.amount) || 0) : Math.abs(Number(doc.total_amount) || 0);

  const rawDesc = String(debitItem?.description || creditItem?.description || '').trim();
  const cleanPurpose = rawDesc.replace(/^STORNO(?:\s*\([^)]*\))?:\s*/i, '').trim();
  const cp = String(merchantName || doc.fin_merchants?.name || '').trim() || cleanPurpose;

  const coItem = items.find(it => it.cost_object_id) || null;
  const emberRef = extractEmberRef(doc);

  return {
    postingDate: String(doc.posting_date || doc.doc_date || todayIso()).slice(0, 10),
    docDate: String(doc.doc_date || doc.posting_date || todayIso()).slice(0, 10),
    counterparty: cp,
    purpose: cleanPurpose || cp,
    debitAccountId: debitItem?.account_id ? String(debitItem.account_id) : '',
    creditAccountId: creditItem?.account_id ? String(creditItem.account_id) : '',
    amount: amount > 0 ? amount.toFixed(2).replace('.', ',') : '',
    costObjectId: coItem?.cost_object_id ? String(coItem.cost_object_id) : '',
    accrualMonths: Number(coItem?.accrual_months) > 1 ? Number(coItem.accrual_months) : 1,
    emberRef,
    fromReversed: true
  };
}

let activeModalState = null;

function closeManualBookingModal() {
  closeInternalOrderPicker();
  if (activeModalState?.ioPicker) {
    activeModalState.ioPicker.destroy();
  }
  const modal = document.getElementById('manual-booking-modal');
  if (modal) modal.classList.add('hidden');
  activeModalState = null;
}

async function loadAccountsAndCostObjects(sb) {
  let accounts = [];
  let costObjects = [];
  try {
    const { data, error } = await sb
      .from('fin_accounts')
      .select('id, name, account_class, parent_id, is_active')
      .order('id');
    if (!error && Array.isArray(data)) {
      accounts = data.filter(a => a && a.is_active !== false && !GROUP_HEADER_ACCOUNTS.has(String(a.id)));
    }
  } catch (e) {
    console.warn('Kontenrahmen konnte nicht geladen werden:', e);
  }
  try {
    const { data, error } = await sb
      .from('fin_cost_objects')
      .select('id, code, name, type, status, parent_cost_object_id')
      .order('code');
    if (error) {
      console.warn('Kontierungsobjekte konnten nicht geladen werden:', error);
    } else if (Array.isArray(data)) {
      costObjects = data.filter(Boolean);
    }
  } catch (e) {
    console.warn('Kontierungsobjekte konnten nicht geladen werden:', e);
    costObjects = [];
  }
  return { accounts, costObjects };
}

function accountOptionLabel(acc) {
  return `${acc.id} · ${acc.name || acc.id}`;
}

function buildAccountOptionsHtml(accounts, selectedId = '') {
  const sel = String(selectedId || '');
  const sorted = [...accounts].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const placeholder = `<option value="" ${!sel ? 'selected' : ''}>Konto wählen…</option>`;
  return placeholder + sorted.map(a => {
    const id = String(a.id);
    return `<option value="${esc(id)}" ${id === sel ? 'selected' : ''}>${esc(accountOptionLabel(a))}</option>`;
  }).join('');
}

function compareCostObjects(a, b) {
  const ca = a?.status === 'CLOSED' ? 1 : 0;
  const cb = b?.status === 'CLOSED' ? 1 : 0;
  if (ca !== cb) return ca - cb;
  return String(a?.code || a?.name || '').localeCompare(String(b?.code || b?.name || ''));
}

export function formatCostObjectLabel(c) {
  const base = c?.code ? `${c.code} · ${c.name}` : String(c?.name || '');
  return c?.status === 'CLOSED' ? `${base} (abgeschlossen)` : base;
}

function renderOptionTag(c, selectedId) {
  return `<option value="${esc(c.id)}" ${String(c.id) === String(selectedId) ? 'selected' : ''}>${esc(formatCostObjectLabel(c))}</option>`;
}

export function buildIoOptionsHtml(costObjects, ccId = '', selectedIoId = '') {
  const ios = (costObjects || [])
    .filter(c => c && c.type === 'INTERNAL_ORDER')
    .sort(compareCostObjects);
  const placeholder = `<option value="">Kein Innenauftrag</option>`;
  if (!ccId) {
    return placeholder + ios.map(c => renderOptionTag(c, selectedIoId)).join('');
  }
  const matched = ios.filter(c => c.parent_cost_object_id && String(c.parent_cost_object_id) === String(ccId));
  const others = ios.filter(c => !c.parent_cost_object_id || String(c.parent_cost_object_id) !== String(ccId));
  if (!matched.length || !others.length) {
    return placeholder + ios.map(c => renderOptionTag(c, selectedIoId)).join('');
  }
  return placeholder
    + `<optgroup label="Passend zur Kostenstelle">${matched.map(c => renderOptionTag(c, selectedIoId)).join('')}</optgroup>`
    + `<optgroup label="Weitere Innenaufträge">${others.map(c => renderOptionTag(c, selectedIoId)).join('')}</optgroup>`;
}

function renderIoOptions(selectEl, costObjects, ccId, selectedIoId = '') {
  if (!selectEl) return;
  selectEl.innerHTML = buildIoOptionsHtml(costObjects, ccId, selectedIoId);
}

export async function openManualBookingModal({
  sb,
  ledger,
  prefill = null,
  onSaved = null,
  onNotify = null
}) {
  const modal = document.getElementById('manual-booking-modal');
  if (!modal || !sb || !ledger) return;
  const notify = typeof onNotify === 'function' ? onNotify : (msg) => console.log(msg);

  const errEl = modal.querySelector('#mb-error');
  const form = modal.querySelector('#mb-form');
  const dateEl = modal.querySelector('#mb-date');
  const cpEl = modal.querySelector('#mb-counterparty');
  const purposeEl = modal.querySelector('#mb-purpose');
  const debitEl = modal.querySelector('#mb-debit');
  const creditEl = modal.querySelector('#mb-credit');
  const amountEl = modal.querySelector('#mb-amount');
  const coDetails = modal.querySelector('#mb-co-details');
  const ccEl = modal.querySelector('#mb-cc');
  const ioMount = modal.querySelector('#mb-io-picker');
  let ioPicker = null;
  const pcEl = modal.querySelector('#mb-pc');
  const emberWrap = modal.querySelector('#mb-ember-wrap');
  const emberCheck = modal.querySelector('#mb-ember-sync');
  const emberHint = modal.querySelector('#mb-ember-hint');
  const titleEl = modal.querySelector('#mb-title');
  const subEl = modal.querySelector('#mb-subtitle');
  const submitBtn = modal.querySelector('#mb-submit');
  const closeBtn = modal.querySelector('#mb-close');
  const cancelBtn = modal.querySelector('#mb-cancel');

  const showError = (msg) => {
    if (!errEl) return;
    if (!msg) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    } else {
      errEl.textContent = msg;
      errEl.classList.remove('hidden');
    }
  };

  showError('');
  if (submitBtn) {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Buchung speichern';
  }
  if (titleEl) titleEl.textContent = prefill?.fromReversed ? 'Als neue Buchung übernehmen' : 'Manuelle Buchung erfassen';
  if (subEl) {
    subEl.textContent = prefill?.fromReversed
      ? 'Der stornierte Beleg bleibt unverändert im Audit Trail.'
      : 'Soll/Haben-Buchung, Korrektur oder Verrechnungskonto-Ausgleich';
  }

  // Hidden Ember-Referenz
  const emberRef = prefill?.emberRef || null;
  activeModalState = { emberRef, costObjects: [], accounts: [], ioPicker: null, onSaved, notify };

  if (emberWrap && emberCheck) {
    if (emberRef) {
      emberWrap.classList.remove('hidden');
      emberCheck.checked = true;
      if (emberHint) {
        const refLabel = emberRef.purchaseId || emberRef.emberReceiptId || emberRef.origDocId || 'Ember-Bon';
        emberHint.textContent = `Referenz erkannt (${refLabel}).`;
      }
    } else {
      emberWrap.classList.add('hidden');
      emberCheck.checked = false;
    }
  }

  // Formular vorbefüllen
  if (dateEl) dateEl.value = prefill?.postingDate || todayIso();
  if (cpEl) cpEl.value = prefill?.counterparty || '';
  if (purposeEl) purposeEl.value = prefill?.purpose || '';
  if (amountEl) amountEl.value = prefill?.amount || '';

  modal.classList.remove('hidden');

  const { accounts, costObjects } = await loadAccountsAndCostObjects(sb);
  if (!activeModalState) return; // Modal wurde während des Ladens geschlossen
  activeModalState.accounts = accounts;
  activeModalState.costObjects = costObjects;

  if (debitEl) debitEl.innerHTML = buildAccountOptionsHtml(accounts, prefill?.debitAccountId || '');
  if (creditEl) creditEl.innerHTML = buildAccountOptionsHtml(accounts, prefill?.creditAccountId || '');

  // Controlling-Dropdowns befüllen
  const ccs = costObjects.filter(c => c.type === 'COST_CENTER').sort(compareCostObjects);
  const pcs = costObjects.filter(c => c.type === 'PROFIT_CENTER').sort(compareCostObjects);
  let initCc = '';
  let initIo = '';
  let initPc = '';
  if (prefill?.costObjectId) {
    const matched = costObjects.find(c => String(c.id) === String(prefill.costObjectId));
    if (matched) {
      if (matched.type === 'COST_CENTER') initCc = String(matched.id);
      else if (matched.type === 'INTERNAL_ORDER') {
        initIo = String(matched.id);
        initCc = matched.parent_cost_object_id ? String(matched.parent_cost_object_id) : '';
      } else if (matched.type === 'PROFIT_CENTER') initPc = String(matched.id);
    }
  }

  if (ccEl) {
    ccEl.innerHTML = `<option value="">Keine Kostenstelle</option>` + ccs.map(c => renderOptionTag(c, initCc)).join('');
  }
  if (ioMount) {
    ioPicker = initInternalOrderPicker(ioMount, {
      id: 'mb-io',
      name: 'internal_order_id',
      costObjects,
      value: initIo,
      ccId: initCc,
      emptyLabel: 'Kein Innenauftrag',
      defaultStatus: 'all',
      onChange: (newIoId, selectedOrder) => {
        if (newIoId && pcEl) pcEl.value = '';
        if (selectedOrder?.parent_cost_object_id && ccEl) {
          ccEl.value = String(selectedOrder.parent_cost_object_id);
          ioPicker?.setCostCenter(ccEl.value);
        }
      }
    });
    activeModalState.ioPicker = ioPicker;
  }
  if (pcEl) {
    pcEl.innerHTML = `<option value="">Kein Profit Center</option>` + pcs.map(c => renderOptionTag(c, initPc)).join('');
  }
  if (coDetails) coDetails.open = Boolean(initCc || initIo || initPc);

  // Auto-Gruppierung / Auto-Fill zwischen Kostenstelle, Innenauftrag & Profit Center
  if (ccEl) {
    ccEl.onchange = () => {
      if (ccEl.value && pcEl) pcEl.value = '';
      ioPicker?.setCostCenter(ccEl.value);
    };
  }
  if (pcEl) {
    pcEl.onchange = () => {
      if (pcEl.value) {
        if (ccEl) ccEl.value = '';
        ioPicker?.setCostCenter('');
        ioPicker?.setValue('', { silent: true });
      }
    };
  }

  // Close handlers
  if (closeBtn) closeBtn.onclick = closeManualBookingModal;
  if (cancelBtn) cancelBtn.onclick = closeManualBookingModal;
  modal.onclick = (e) => {
    if (e.target === modal) closeManualBookingModal();
  };

  if (form) {
    form.onsubmit = async (e) => {
      e.preventDefault();
      showError('');

      const postingDate = String(dateEl?.value || '').trim();
      const counterparty = String(cpEl?.value || '').trim();
      const purpose = String(purposeEl?.value || '').trim();
      const debitAccountId = String(debitEl?.value || '').trim();
      const creditAccountId = String(creditEl?.value || '').trim();
      const amount = parseGermanAmount(amountEl?.value);
      const ioVal = ioPicker ? ioPicker.getValue() : (modal.querySelector('#mb-io')?.value || '');
      const costObjectId = String(ioVal || ccEl?.value || pcEl?.value || '').trim() || null;
      const syncEmber = Boolean(emberRef && emberCheck?.checked);

      if (!/^\d{4}-\d{2}-\d{2}$/.test(postingDate)) return showError('Bitte ein gültiges Buchungsdatum angeben.');
      if (!counterparty) return showError('Bitte einen Geschäftspartner / Empfänger angeben.');
      if (!purpose) return showError('Bitte einen Verwendungszweck / Buchungstext angeben.');
      if (!debitAccountId || !creditAccountId) return showError('Bitte Konto (Soll) und Gegenkonto (Haben) auswählen.');
      if (debitAccountId === creditAccountId) return showError('Konto (Soll) und Gegenkonto (Haben) dürfen nicht identisch sein.');
      if (!Number.isFinite(amount) || amount <= 0) return showError('Bitte einen positiven Betrag (> 0,00 €) eingeben.');

      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Wird gebucht…';
      }

      try {
        const res = await ledger.postManualDocument({
          postingDate,
          docDate: postingDate,
          counterparty,
          purpose,
          debitAccountId,
          creditAccountId,
          amount,
          costObjectId,
          accrualMonths: prefill?.accrualMonths || 1,
          emberRef,
          syncEmber
        });

        let msg = `Buchung gespeichert (${eur(amount)}).`;
        if (res.coError) {
          msg += ` Hinweis: Kontierung nicht gesetzt (${res.coError}).`;
        }
        if (syncEmber && res.emberSync) {
          if (res.emberSync.ok) {
            msg += ' Ember-Bon wurde wieder als aktiv markiert.';
          } else {
            msg += ` Achtung: Ember-Status konnte nicht synchronisiert werden (${res.emberSync.reason}).`;
          }
        }
        notify(msg);

        const cb = activeModalState?.onSaved;
        closeManualBookingModal();
        if (typeof cb === 'function') await cb(res);
      } catch (err) {
        showError(err?.message || 'Buchung konnte nicht gespeichert werden.');
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Buchung speichern';
        }
      }
    };
  }

  // Fokus auf erstes relevantes Feld
  setTimeout(() => {
    if (!cpEl?.value) cpEl?.focus();
    else if (!amountEl?.value) amountEl?.focus();
    else submitBtn?.focus();
  }, 30);
}
