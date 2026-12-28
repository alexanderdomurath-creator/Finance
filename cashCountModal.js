// cashCountModal.js – Kassensturz-Modal (Desktop) / Bottom Sheet (Mobile) für Konto 1200 Wallet Bargeld

export const CASH_ACCOUNT_ID = '1200';
export const PREFERRED_CONTRA_IDS = ['4690', '4510', '4520', '4100', '4990'];
export const PREFERRED_COST_CENTER_CODES = ['1100', '2000', '9000'];
export const STATIC_GROUP_ACCOUNTS = new Set(['1000', '1100', '2000', '2100']);

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });

export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export function todayIso(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function defaultCashCountPurpose(date = new Date()) {
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const y = date.getFullYear();
  return `Kassensturz Wallet (${m}/${y})`;
}

export function parseCashAmount(raw) {
  const s = String(raw ?? '').trim().replace(/[€\s]/g, '');
  if (!s) return NaN;
  let normalized = s;
  if (s.includes(',') && s.includes('.')) {
    normalized = s.lastIndexOf(',') > s.lastIndexOf('.')
      ? s.replace(/\./g, '').replace(',', '.')
      : s.replace(/,/g, '');
  } else if (s.includes(',')) {
    normalized = s.replace(',', '.');
  }
  if (!/^-?\d+(?:\.\d+)?$/.test(normalized)) return NaN;
  const val = Number(normalized);
  return Number.isFinite(val) ? round2(val) : NaN;
}

export function defaultSelectionForDirection(direction) {
  if (direction === 'surplus') {
    return { contraAccountId: '4990', costCenterCode: '9000' };
  }
  return { contraAccountId: '4690', costCenterCode: '1100' };
}

export function computeCashCount(actualRaw, bookBalance) {
  const book = round2(Number(bookBalance) || 0);
  const rawStr = String(actualRaw ?? '').trim();
  if (!rawStr) {
    return { valid: false, empty: true, negative: false, book, actual: null, diff: null, absAmount: 0, direction: 'none' };
  }
  const actual = parseCashAmount(rawStr);
  if (!Number.isFinite(actual)) {
    return { valid: false, empty: false, negative: false, book, actual: null, diff: null, absAmount: 0, direction: 'none' };
  }
  if (actual < 0) {
    return { valid: false, empty: false, negative: true, book, actual, diff: null, absAmount: 0, direction: 'none' };
  }
  const diff = round2(actual - book);
  const absAmount = round2(Math.abs(diff));
  const direction = absAmount < 0.005 ? 'equal' : (diff < 0 ? 'shortage' : 'surplus');
  return {
    valid: true,
    empty: false,
    negative: false,
    book,
    actual,
    diff: direction === 'equal' ? 0 : diff,
    absAmount: direction === 'equal' ? 0 : absAmount,
    direction
  };
}

export function resolveBookingAccounts(direction, contraAccountId, cashAccountId = CASH_ACCOUNT_ID) {
  const contra = String(contraAccountId || '').trim();
  const cash = String(cashAccountId || CASH_ACCOUNT_ID).trim();
  if (direction === 'shortage') {
    return { debitAccountId: contra, creditAccountId: cash };
  }
  if (direction === 'surplus') {
    return { debitAccountId: cash, creditAccountId: contra };
  }
  return { debitAccountId: '', creditAccountId: '' };
}

export function getBookableContraAccounts(accounts, cashAccountId = CASH_ACCOUNT_ID) {
  const list = Array.isArray(accounts) ? accounts : [];
  const parentIds = new Set();
  for (const a of list) {
    if (a && a.parent_id != null && String(a.parent_id).trim() !== '') {
      parentIds.add(String(a.parent_id).trim());
    }
  }
  return list
    .filter(a => {
      if (!a || a.is_active === false) return false;
      const id = String(a.id || '').trim();
      if (!id || id === String(cashAccountId)) return false;
      if (STATIC_GROUP_ACCOUNTS.has(id)) return false;
      if (parentIds.has(id)) return false;
      return true;
    })
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

export function findPreferredCostCenter(costObjects, targetCode) {
  const list = Array.isArray(costObjects) ? costObjects : [];
  const code = String(targetCode || '').trim();
  if (!code) return null;
  const exact = list.find(c => String(c.code || '').trim() === code);
  if (exact) return exact;
  const byPrefix = list.find(c => String(c.name || '').trim().startsWith(code));
  return byPrefix || null;
}

function buildContraOptionsHtml(bookableAccounts, selectedId) {
  const sel = String(selectedId || '');
  const prefOrder = new Map(PREFERRED_CONTRA_IDS.map((id, idx) => [id, idx]));
  const preferred = bookableAccounts
    .filter(a => prefOrder.has(String(a.id)))
    .sort((a, b) => prefOrder.get(String(a.id)) - prefOrder.get(String(b.id)));
  const others = bookableAccounts.filter(a => !prefOrder.has(String(a.id)));

  const opt = a => {
    const id = String(a.id);
    return `<option value="${esc(id)}" ${id === sel ? 'selected' : ''}>${esc(id)} · ${esc(a.name || id)}</option>`;
  };

  let html = '';
  if (preferred.length) {
    html += `<optgroup label="Häufige Gegenkonten">${preferred.map(opt).join('')}</optgroup>`;
  }
  if (others.length) {
    html += `<optgroup label="Weitere bebuchbare Konten">${others.map(opt).join('')}</optgroup>`;
  }
  if (!html) {
    html = `<option value="">Keine bebuchbaren Konten verfügbar</option>`;
  }
  return html;
}

function buildCostCenterOptionsHtml(costCenters, selectedId) {
  const sel = String(selectedId || '');
  const prefOrder = new Map(PREFERRED_COST_CENTER_CODES.map((c, idx) => [c, idx]));
  const preferred = [];
  const others = [];
  for (const c of costCenters) {
    const code = String(c.code || '').trim();
    const isPref = prefOrder.has(code) || PREFERRED_COST_CENTER_CODES.some(p => String(c.name || '').trim().startsWith(p));
    (isPref ? preferred : others).push(c);
  }
  preferred.sort((a, b) => {
    const ai = prefOrder.has(String(a.code || '').trim()) ? prefOrder.get(String(a.code || '').trim()) : 99;
    const bi = prefOrder.has(String(b.code || '').trim()) ? prefOrder.get(String(b.code || '').trim()) : 99;
    return ai - bi || String(a.code || a.name).localeCompare(String(b.code || b.name));
  });
  others.sort((a, b) => String(a.code || a.name).localeCompare(String(b.code || b.name)));

  const label = c => {
    const code = String(c.code || '').trim();
    const name = String(c.name || '').trim();
    if (code && !name.startsWith(code)) return `${code} · ${name}`;
    return name || code;
  };
  const opt = c => `<option value="${esc(c.id)}" ${String(c.id) === sel ? 'selected' : ''}>${esc(label(c))}</option>`;

  let html = `<option value="" ${!sel ? 'selected' : ''}>Keine Kostenstelle</option>`;
  if (preferred.length) {
    html += `<optgroup label="Standard-Kostenstellen">${preferred.map(opt).join('')}</optgroup>`;
  }
  if (others.length) {
    html += `<optgroup label="Weitere Kostenstellen">${others.map(opt).join('')}</optgroup>`;
  }
  return html;
}

async function loadActiveCostCenters(sb) {
  try {
    const { data, error } = await sb
      .from('fin_cost_objects')
      .select('id, code, name, type, status')
      .eq('type', 'COST_CENTER')
      .order('code');
    if (error || !Array.isArray(data)) return [];
    return data.filter(c => c && c.status !== 'CLOSED');
  } catch {
    return [];
  }
}

export async function openCashCountModal({
  sb,
  ledger,
  accounts = [],
  bookBalance = 0,
  onSaved = null,
  onNotify = null
}) {
  if (!sb || !ledger) return;
  const existing = document.getElementById('cash-count-modal');
  if (existing) existing.remove();

  const notify = typeof onNotify === 'function' ? onNotify : (msg) => console.log(msg);
  const cashAcc = (accounts || []).find(a => String(a.id) === CASH_ACCOUNT_ID) || { id: CASH_ACCOUNT_ID, name: 'Wallet Bargeld' };
  const cashLabel = `${cashAcc.id} · ${cashAcc.name}`;
  const bookableAccounts = getBookableContraAccounts(accounts, CASH_ACCOUNT_ID);
  const accountById = new Map(bookableAccounts.map(a => [String(a.id), a]));
  const costCenters = await loadActiveCostCenters(sb);

  const initialBook = round2(Number(bookBalance) || 0);
  const initialDefaults = defaultSelectionForDirection('shortage');
  const initialContraId = accountById.has(initialDefaults.contraAccountId)
    ? initialDefaults.contraAccountId
    : (bookableAccounts[0] ? String(bookableAccounts[0].id) : '');
  const initialCcObj = findPreferredCostCenter(costCenters, initialDefaults.costCenterCode);
  const initialCcId = initialCcObj ? String(initialCcObj.id) : '';

  const backdrop = document.createElement('div');
  backdrop.id = 'cash-count-modal';
  backdrop.className = 'fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex stash-modal-backdrop';
  backdrop.innerHTML = `
    <div class="w-full sm:max-w-lg bg-zinc-900 border border-zinc-800 stash-sheet shadow-2xl p-5 sm:p-6 max-h-[92vh] overflow-y-auto">
      <div class="flex items-start justify-between gap-3 mb-4">
        <div class="min-w-0">
          <h3 class="text-lg font-semibold text-white">Kassensturz</h3>
          <p class="text-xs text-zinc-400 mt-0.5">${esc(cashLabel)} abgleichen</p>
        </div>
        <button id="cc-close" type="button" aria-label="Schließen" class="text-zinc-400 hover:text-white text-xl leading-none px-2 py-1 rounded-lg hover:bg-zinc-800">&times;</button>
      </div>

      <form id="cc-form" class="space-y-4">
        <!-- Buchsaldo schreibgeschützt -->
        <div class="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800">
          <span class="text-xs text-zinc-400">Aktueller Buchsaldo (${esc(CASH_ACCOUNT_ID)})</span>
          <span id="cc-book-balance" class="text-sm font-mono font-semibold text-zinc-200 tabular-nums">${esc(eur(initialBook))}</span>
        </div>

        <!-- Gezählter Ist-Bestand -->
        <div>
          <label for="cc-actual" class="block text-xs font-medium text-zinc-300 mb-1.5">Gezählter Ist-Bestand (€)</label>
          <input id="cc-actual" type="text" inputmode="decimal" autocomplete="off"
            placeholder="${esc(initialBook.toFixed(2).replace('.', ','))}"
            class="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-700 text-zinc-100 text-base font-mono tabular-nums focus:outline-none">
          <p class="text-[11px] text-zinc-500 mt-1">Komma oder Punkt als Dezimaltrennzeichen (z.&nbsp;B. 42,50).</p>
        </div>

        <!-- Live-Differenz & Buchungsvorschau -->
        <div id="cc-preview" class="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3.5 text-sm">
          <p class="text-xs text-zinc-500">Ist-Bestand eingeben, um Differenz und Buchungsvorschau zu berechnen.</p>
        </div>

        <!-- Gegenkonto & Kostenstelle -->
        <div id="cc-fields" class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label for="cc-contra" class="block text-xs font-medium text-zinc-300 mb-1.5">Gegenkonto</label>
            <select id="cc-contra" class="w-full min-h-[44px] px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-700 text-zinc-100 text-sm">
              ${buildContraOptionsHtml(bookableAccounts, initialContraId)}
            </select>
          </div>
          <div>
            <label for="cc-cost-center" class="block text-xs font-medium text-zinc-300 mb-1.5">Kostenstelle</label>
            <select id="cc-cost-center" class="w-full min-h-[44px] px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-700 text-zinc-100 text-sm">
              ${buildCostCenterOptionsHtml(costCenters, initialCcId)}
            </select>
          </div>
        </div>

        <!-- Buchungstext -->
        <div>
          <label for="cc-purpose" class="block text-xs font-medium text-zinc-300 mb-1.5">Buchungstext</label>
          <input id="cc-purpose" type="text" value="${esc(defaultCashCountPurpose())}" autocomplete="off"
            class="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-zinc-950 border border-zinc-700 text-zinc-100 text-sm">
        </div>

        <!-- Fehlermeldung -->
        <div id="cc-error" class="hidden rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300"></div>

        <!-- Aktionen -->
        <div class="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-1">
          <button id="cc-cancel" type="button" class="min-h-[44px] px-4 py-2 rounded-xl border border-zinc-700 text-sm text-zinc-300 hover:bg-zinc-800 transition">Abbrechen</button>
          <button id="cc-submit" type="submit" disabled class="min-h-[44px] px-5 py-2 rounded-xl stash-brand-grad text-sm font-semibold transition hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed">Ausgleich buchen</button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(backdrop);

  const form = backdrop.querySelector('#cc-form');
  const actualEl = backdrop.querySelector('#cc-actual');
  const contraEl = backdrop.querySelector('#cc-contra');
  const ccEl = backdrop.querySelector('#cc-cost-center');
  const purposeEl = backdrop.querySelector('#cc-purpose');
  const previewEl = backdrop.querySelector('#cc-preview');
  const fieldsEl = backdrop.querySelector('#cc-fields');
  const errEl = backdrop.querySelector('#cc-error');
  const submitBtn = backdrop.querySelector('#cc-submit');
  const closeBtn = backdrop.querySelector('#cc-close');
  const cancelBtn = backdrop.querySelector('#cc-cancel');

  let saving = false;
  let lastDirection = 'none';
  let currentCalc = computeCashCount('', initialBook);

  const showError = (msg) => {
    if (!msg) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    } else {
      errEl.textContent = msg;
      errEl.classList.remove('hidden');
    }
  };

  const close = () => {
    if (saving) return;
    document.removeEventListener('keydown', onKeyDown);
    backdrop.remove();
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKeyDown);

  const applyDefaultsForDirection = (direction) => {
    const defs = defaultSelectionForDirection(direction);
    if (accountById.has(defs.contraAccountId)) {
      contraEl.value = defs.contraAccountId;
    }
    const ccMatch = findPreferredCostCenter(costCenters, defs.costCenterCode);
    ccEl.value = ccMatch ? String(ccMatch.id) : '';
  };

  const accountDisplay = (id) => {
    if (String(id) === CASH_ACCOUNT_ID) return cashLabel;
    const acc = accountById.get(String(id));
    return acc ? `${acc.id} · ${acc.name}` : String(id || '—');
  };

  const updatePreview = () => {
    showError('');
    currentCalc = computeCashCount(actualEl.value, initialBook);

    // Bei Richtungswechsel automatisch Standard-Gegenkonto & -Kostenstelle setzen
    if ((currentCalc.direction === 'shortage' || currentCalc.direction === 'surplus') && currentCalc.direction !== lastDirection) {
      applyDefaultsForDirection(currentCalc.direction);
      lastDirection = currentCalc.direction;
    } else if (currentCalc.direction === 'none' || currentCalc.direction === 'equal') {
      lastDirection = currentCalc.direction;
    }

    if (!currentCalc.valid) {
      fieldsEl.classList.remove('opacity-50');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Ausgleich buchen';
      if (currentCalc.empty) {
        previewEl.className = 'rounded-xl border border-zinc-800 bg-zinc-950/70 p-3.5 text-sm';
        previewEl.innerHTML = `<p class="text-xs text-zinc-500">Ist-Bestand eingeben, um Differenz und Buchungsvorschau zu berechnen.</p>`;
      } else if (currentCalc.negative) {
        previewEl.className = 'rounded-xl border border-red-500/30 bg-red-500/10 p-3.5 text-sm';
        previewEl.innerHTML = `<p class="text-xs text-red-300">Der gezählte Bargeldbestand darf nicht negativ sein.</p>`;
      } else {
        previewEl.className = 'rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-sm';
        previewEl.innerHTML = `<p class="text-xs text-amber-300">Bitte einen gültigen Betrag eingeben (z.&nbsp;B. 42,50).</p>`;
      }
      return;
    }

    if (currentCalc.direction === 'equal') {
      fieldsEl.classList.add('opacity-50');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Keine Buchung nötig';
      previewEl.className = 'rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3.5 text-sm';
      previewEl.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <span class="text-emerald-300 font-medium text-sm">✓ Stimmt überein – keine Buchung nötig</span>
          <span class="font-mono text-xs text-emerald-300 tabular-nums">0,00 €</span>
        </div>`;
      return;
    }

    fieldsEl.classList.remove('opacity-50');
    const isShortage = currentCalc.direction === 'shortage';
    const contraId = contraEl.value;
    const { debitAccountId, creditAccountId } = resolveBookingAccounts(currentCalc.direction, contraId, CASH_ACCOUNT_ID);
    const diffFormatted = `${currentCalc.diff > 0 ? '+' : ''}${eur(currentCalc.diff)}`;
    const badgeClass = isShortage
      ? 'border-amber-500/40 bg-amber-500/10'
      : 'border-emerald-500/40 bg-emerald-500/10';
    const titleText = isShortage ? 'Fehlbetrag' : 'Überschuss';
    const titleColor = isShortage ? 'text-amber-300' : 'text-emerald-300';

    previewEl.className = `rounded-xl border ${badgeClass} p-3.5 space-y-2.5 text-sm`;
    previewEl.innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <span class="font-medium ${titleColor}">${titleText}</span>
        <span class="font-mono font-bold ${titleColor} tabular-nums">${esc(diffFormatted)}</span>
      </div>
      <div class="border-t border-zinc-800/80 pt-2 space-y-1 text-xs">
        <div class="flex items-center justify-between gap-2">
          <span class="text-zinc-400">Soll: <span class="text-zinc-200">${esc(accountDisplay(debitAccountId))}</span></span>
          <span class="font-mono text-zinc-200 tabular-nums">+${esc(eur(currentCalc.absAmount))}</span>
        </div>
        <div class="flex items-center justify-between gap-2">
          <span class="text-zinc-400">Haben: <span class="text-zinc-200">${esc(accountDisplay(creditAccountId))}</span></span>
          <span class="font-mono text-zinc-200 tabular-nums">−${esc(eur(currentCalc.absAmount))}</span>
        </div>
      </div>`;

    submitBtn.disabled = saving || !contraId;
    submitBtn.textContent = `Ausgleich buchen (${eur(currentCalc.absAmount)})`;
  };

  actualEl.addEventListener('input', updatePreview);
  contraEl.addEventListener('change', updatePreview);
  ccEl.addEventListener('change', () => showError(''));
  closeBtn.addEventListener('click', close);
  cancelBtn.addEventListener('click', close);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (saving) return;
    currentCalc = computeCashCount(actualEl.value, initialBook);
    if (!currentCalc.valid || currentCalc.direction === 'equal' || currentCalc.direction === 'none') {
      updatePreview();
      return;
    }
    const contraId = String(contraEl.value || '').trim();
    if (!contraId) {
      showError('Bitte ein Gegenkonto auswählen.');
      return;
    }
    const purpose = String(purposeEl.value || '').trim();
    if (!purpose) {
      showError('Bitte einen Buchungstext eingeben.');
      return;
    }
    const { debitAccountId, creditAccountId } = resolveBookingAccounts(currentCalc.direction, contraId, CASH_ACCOUNT_ID);
    const bookingDate = todayIso();

    saving = true;
    submitBtn.disabled = true;
    closeBtn.disabled = true;
    cancelBtn.disabled = true;
    submitBtn.textContent = 'Buche…';
    showError('');

    try {
      const res = await ledger.postManualDocument({
        postingDate: bookingDate,
        docDate: bookingDate,
        counterparty: 'Kassensturz Wallet',
        purpose,
        debitAccountId,
        creditAccountId,
        amount: currentCalc.absAmount,
        costObjectId: ccEl.value || null,
        accrualMonths: 1
      });
      saving = false;
      close();
      const kindLabel = currentCalc.direction === 'shortage' ? 'Fehlbetrag' : 'Überschuss';
      if (res?.coError) {
        notify(`Kassensturz gebucht (${kindLabel} ${eur(currentCalc.absAmount)}), Hinweis Kontierung: ${res.coError}`);
      } else {
        notify(`Kassensturz gebucht: ${kindLabel} ${eur(currentCalc.absAmount)}`);
      }
      if (typeof onSaved === 'function') {
        await onSaved(res);
      }
    } catch (err) {
      saving = false;
      closeBtn.disabled = false;
      cancelBtn.disabled = false;
      submitBtn.disabled = false;
      submitBtn.textContent = `Ausgleich buchen (${eur(currentCalc.absAmount)})`;
      showError(`Buchung fehlgeschlagen: ${err?.message || String(err)}`);
    }
  });

  // Fokus direkt auf das Betragsfeld
  setTimeout(() => actualEl.focus(), 20);
}