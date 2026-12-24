// depositModal.js – Modal zur KI-gestützten Pfanderfassung per Foto (Soll 1320 / Haben 2000)
import { callWithRetry } from './ledger.js?v=20261224-002';
import { getAiConfig, AI_DEFAULTS } from './aiSuggest.js?v=20261224-002';
import { triggerCaptureInput, validateCaptureFile } from './capture.js?v=20261224-002';
import {
  DEPOSIT_DEBIT_ACCOUNT,
  DEPOSIT_CONTRA_ACCOUNT,
  round2,
  resizeImageFile,
  analyzeDepositImage,
  buildDepositDocumentPayload
} from './deposit.js?v=20261224-002';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });

function localTodayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function createBookingKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `deposit:${crypto.randomUUID()}`;
  }
  return `deposit:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
}

function isDuplicateDocError(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  return err?.code === '23505' || msg.includes('duplicate') || msg.includes('unique') || msg.includes('raw_hash');
}

async function ensureDepositAccounts(sb, accounts) {
  const existing = new Set((accounts || []).map(a => String(a.id)));
  const needed = [
    { id: '1300', name: 'Forderungen & Pfandguthaben', account_class: 'asset', parent_id: null, is_active: true },
    { id: '1320', name: 'Pfandguthaben', account_class: 'asset', parent_id: '1300', is_active: true },
    { id: '2000', name: 'Eigenkapital / Eröffnungsbilanz', account_class: 'equity', parent_id: null, is_active: true }
  ].filter(a => !existing.has(a.id));

  if (!needed.length) return false;
  const { error } = await callWithRetry(
    () => sb.from('fin_accounts').upsert(needed, { onConflict: 'id', ignoreDuplicates: true }),
    { timeoutMs: 12000, retries: 1, label: 'Pfand-Konten prüfen' }
  );
  if (error) throw error;
  return true;
}

export function openDepositModal({ sb, accounts = [], onNotify = () => {}, onBooked = async () => {} }) {
  document.getElementById('deposit-modal')?.remove();

  const state = {
    image: null, // { base64Data, mimeType, dataUrl }
    analyzing: false,
    saving: false,
    booked: false,
    bookingKey: createBookingKey(),
    error: '',
    notes: '',
    postingDate: localTodayIso(),
    items: [] // [{ label, count, unit_deposit }]
  };

  const backdrop = document.createElement('div');
  backdrop.id = 'deposit-modal';
  backdrop.className = 'fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4';
  backdrop.style.zIndex = '70';
  document.body.appendChild(backdrop);

  const close = () => {
    document.removeEventListener('keydown', onKeyDown);
    backdrop.remove();
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape' && !state.analyzing && !state.saving) close();
  };
  document.addEventListener('keydown', onKeyDown);

  const totalAmount = () => round2(
    state.items.reduce((s, it) => s + round2((Number(it.count) || 0) * (Number(it.unit_deposit) || 0)), 0)
  );
  const totalCount = () => state.items.reduce((s, it) => s + Math.max(0, Math.round(Number(it.count) || 0)), 0);

  const runAnalysis = async () => {
    if (!state.image || state.analyzing) return;
    const cfg = getAiConfig();
    if (!cfg.apiKey) {
      state.error = 'Kein KI-API-Key hinterlegt (bitte unter Konten → KI-Einstellungen eintragen). Du kannst die Flaschen auch manuell erfassen.';
      render();
      return;
    }
    state.analyzing = true;
    state.error = '';
    render();
    try {
      const res = await analyzeDepositImage({
        base64Data: state.image.base64Data,
        mimeType: state.image.mimeType,
        aiConfig: cfg
      });
      state.items = res.items.map(it => ({ label: it.label, count: it.count, unit_deposit: it.unit_deposit }));
      state.notes = res.notes || '';
      if (!state.items.length && !state.notes) {
        state.notes = 'Keine Pfandflaschen erkannt – bitte manuell ergänzen oder neues Foto aufnehmen.';
      }
    } catch (e) {
      state.error = 'KI-Analyse fehlgeschlagen: ' + (e?.message || e);
    } finally {
      state.analyzing = false;
      render();
    }
  };

  const handleFile = async (file) => {
    if (!file) return;
    const v = validateCaptureFile(file, { allowPdf: true });
    if (!v.ok) {
      state.error = v.error;
      render();
      return;
    }
    if (v.kind === 'pdf') {
      state.error = 'PDF-Dokument erkannt: Für die automatische KI-Pfandzählung wird ein Foto (JPG, PNG, WebP, HEIC) benötigt. Du kannst die Positionen unten manuell erfassen.';
      render();
      return;
    }
    state.error = '';
    state.bookingKey = createBookingKey();
    try {
      state.image = await resizeImageFile(file);
      render();
      await runAnalysis();
    } catch (e) {
      state.error = e?.message || 'Bild konnte nicht geladen werden.';
      render();
    }
  };

  const addQuickItem = (label, unitDeposit) => {
    const existing = state.items.find(it => it.label === label && Math.abs(Number(it.unit_deposit) - unitDeposit) < 0.001);
    if (existing) {
      existing.count = Math.max(1, Math.round(Number(existing.count) || 0) + 1);
    } else {
      state.items.push({ label, count: 1, unit_deposit: unitDeposit });
    }
    render();
  };

  const bookDocument = async () => {
    const total = totalAmount();
    if (total <= 0 || state.saving || state.analyzing || state.booked) return;
    state.saving = true;
    state.error = '';
    render();
    try {
      await ensureDepositAccounts(sb, accounts);
      const payload = buildDepositDocumentPayload({
        items: state.items,
        totalAmount: total,
        postingDate: state.postingDate,
        notes: state.notes,
        debitAccountId: DEPOSIT_DEBIT_ACCOUNT,
        contraAccountId: DEPOSIT_CONTRA_ACCOUNT,
        rawHash: state.bookingKey
      });
      const { error } = await callWithRetry(
        () => sb.rpc('fin_post_document', payload),
        { timeoutMs: 20000, retries: 0, label: 'Pfandbeleg buchen' }
      );
      if (error && !isDuplicateDocError(error)) throw error;
      state.booked = true;
      onNotify(`Pfandbeleg über ${eur(total)} gebucht (Soll 1320 / Haben 2000).`);
      close();
      await onBooked();
    } catch (e) {
      state.error = 'Buchung fehlgeschlagen: ' + (e?.message || e);
      state.saving = false;
      render();
    }
  };

  const render = () => {
    const cfg = getAiConfig();
    const providerLabel = AI_DEFAULTS[cfg.provider]?.label || cfg.provider;
    const total = totalAmount();
    const count = totalCount();

    backdrop.innerHTML = `
      <div class="bg-zinc-900 border border-zinc-800 rounded-2xl w-full max-w-2xl flex flex-col shadow-2xl overflow-hidden" style="max-height: 88vh; max-height: 88dvh;">
        <div class="flex items-center justify-between gap-3 px-4 py-3 border-b border-zinc-800 bg-zinc-950/70 shrink-0">
          <div>
            <h2 class="text-base font-semibold text-white">Pfand-Foto erfassen</h2>
            <p class="text-xs text-zinc-400">Foto aufnehmen → KI zählt Pfandgut → Beleg (Soll 1320 / Haben 2000)</p>
          </div>
          <button type="button" id="pfand-close" class="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 transition" ${state.analyzing || state.saving ? 'disabled' : ''}>✕</button>
        </div>

        <div class="p-4 flex-1 min-h-0 overflow-y-auto space-y-4 text-sm">
          ${!cfg.apiKey ? `
            <div class="px-3 py-2 rounded-lg bg-amber-950/50 border border-amber-500/40 text-amber-200 text-xs">
              Kein KI-API-Key hinterlegt. Für die automatische Foto-Erkennung bitte unter <b>Konten → KI-Einstellungen</b> einen Gemini- oder OpenAI-Key speichern. Manuelle Erfassung funktioniert auch ohne Key.
            </div>
          ` : `
            <div class="flex items-center justify-between text-[11px] text-zinc-400">
              <span>KI-Modell: <span class="text-emerald-300 font-mono">${esc(providerLabel)} · ${esc(cfg.model)}</span></span>
              <span>Einweg 0,25 € · Mehrweg 0,15 € · Bier 0,08 €</span>
            </div>
          `}

          <div id="pfand-dropzone" class="border-2 border-dashed border-zinc-700 hover:border-emerald-500/60 rounded-xl p-3 bg-zinc-950/60 transition">
            ${state.image ? `
              <div class="flex flex-col sm:flex-row items-center gap-3">
                <img src="${state.image.dataUrl}" alt="Pfand-Vorschau" class="w-28 h-28 sm:w-40 sm:h-32 object-cover rounded-lg border border-zinc-800 bg-zinc-900 shrink-0">
                <div class="flex-1 space-y-2 text-center sm:text-left">
                  <div class="text-xs text-zinc-400">Foto geladen (${state.image.width}×${state.image.height} px)</div>
                  <div class="flex flex-wrap justify-center sm:justify-start gap-2">
                    <button type="button" id="pfand-camera-btn" class="min-h-[44px] px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium" ${state.analyzing || state.saving ? 'disabled' : ''}>📷 Kamera</button>
                    <button type="button" id="pfand-gallery-btn" class="min-h-[44px] px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium" ${state.analyzing || state.saving ? 'disabled' : ''}>🖼 Galerie / Fotos</button>
                    <button type="button" id="pfand-doc-btn" class="min-h-[44px] px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200 text-xs font-medium" ${state.analyzing || state.saving ? 'disabled' : ''}>📁 Dokument / PDF</button>
                    <button type="button" id="pfand-reanalyze-btn" class="min-h-[44px] px-3 py-1.5 rounded-xl stash-brand-grad text-xs font-semibold transition hover:opacity-90 disabled:opacity-40" ${state.analyzing || state.saving || !cfg.apiKey ? 'disabled' : ''}>
                      ${state.analyzing ? 'Analysiere Foto…' : 'Erneut analysieren'}
                    </button>
                  </div>
                </div>
              </div>
            ` : `
              <div class="py-4 text-center space-y-2.5">
                <div class="text-zinc-200 font-medium">Foto von Pfandflaschen aufnehmen oder Datei wählen</div>
                <div class="text-xs text-zinc-500">Kamera öffnen, Bild aus Galerie/Fotos wählen, Dokument laden oder hierher ziehen</div>
                <div class="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button type="button" id="pfand-camera-btn" class="min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 rounded-xl stash-brand-grad text-xs font-semibold transition hover:opacity-90">
                    📷 Kamera
                  </button>
                  <button type="button" id="pfand-gallery-btn" class="min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-100 text-xs font-medium">
                    🖼 Galerie / Fotos
                  </button>
                  <button type="button" id="pfand-doc-btn" class="min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-200 text-xs font-medium">
                    📁 Dokument / PDF
                  </button>
                </div>
              </div>
            `}
          </div>

          ${state.analyzing ? `
            <div class="flex items-center gap-2 px-3 py-2 rounded-lg bg-emerald-950/40 border border-emerald-500/30 text-emerald-200 text-xs">
              <span class="inline-block w-3.5 h-3.5 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin"></span>
              <span>KI zählt Flaschen und berechnet Pfandbeträge…</span>
            </div>
          ` : ''}

          ${state.error ? `
            <div class="px-3 py-2 rounded-lg bg-red-950/50 border border-red-500/40 text-red-200 text-xs">${esc(state.error)}</div>
          ` : ''}

          <div class="space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="text-xs font-medium text-zinc-300">Erkannte / erfasste Positionen (${count} Stück)</span>
              <div class="flex flex-wrap gap-1">
                <button type="button" data-quick-label="Einwegflasche / Dose" data-quick-rate="0.25" class="pfand-quick px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-200 border border-zinc-700">+ 0,25 €</button>
                <button type="button" data-quick-label="Mehrweg PET / Bügel" data-quick-rate="0.15" class="pfand-quick px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-200 border border-zinc-700">+ 0,15 €</button>
                <button type="button" data-quick-label="Mehrweg Bier" data-quick-rate="0.08" class="pfand-quick px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-200 border border-zinc-700">+ 0,08 €</button>
                <button type="button" data-quick-label="Getränkekasten" data-quick-rate="1.50" class="pfand-quick px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-200 border border-zinc-700">+ 1,50 €</button>
              </div>
            </div>

            <div class="space-y-1.5">
              ${state.items.length ? state.items.map((it, idx) => {
                const lineTotal = round2((Number(it.count) || 0) * (Number(it.unit_deposit) || 0));
                return `
                  <div class="space-y-2 bg-zinc-950 border border-zinc-800 rounded-lg p-2.5" data-idx="${idx}">
                    <div class="flex items-center gap-2">
                      <input type="text" class="pfand-label flex-1 min-w-0 bg-zinc-900 border border-zinc-800 rounded px-2 py-1 text-xs text-white" value="${esc(it.label)}" placeholder="Bezeichnung">
                      <button type="button" class="pfand-del px-1.5 py-1 text-zinc-500 hover:text-red-400 text-xs shrink-0" title="Entfernen">✕</button>
                    </div>
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <div class="flex items-center gap-1">
                        <button type="button" class="pfand-dec px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 font-medium">−</button>
                        <input type="number" min="0" step="1" class="pfand-count w-12 text-center bg-zinc-900 border border-zinc-800 rounded px-1 py-1 text-xs text-white font-mono" value="${esc(it.count)}">
                        <button type="button" class="pfand-inc px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 font-medium">+</button>
                      </div>
                      <div class="flex items-center gap-2">
                        <span class="text-xs text-zinc-500">×</span>
                        <input type="number" min="0" step="0.01" class="pfand-rate w-20 text-right bg-zinc-900 border border-zinc-800 rounded px-2 py-1 text-xs text-white font-mono" value="${Number(it.unit_deposit || 0).toFixed(2)}" title="Pfand je Stück (€)">
                        <span class="text-xs text-zinc-500">€</span>
                        <span class="font-mono text-xs text-emerald-400 tabular-nums min-w-[4rem] text-right">${eur(lineTotal)}</span>
                      </div>
                    </div>
                  </div>
                `;
              }).join('') : `
                <div class="text-xs text-zinc-500 bg-zinc-950/60 border border-zinc-800/80 rounded-lg p-3 text-center">
                  Noch keine Positionen. Foto aufnehmen oder oben per Schnell-Button hinzufügen.
                </div>
              `}
            </div>
          </div>

          <div class="grid sm:grid-cols-2 gap-3">
            <label class="block space-y-1">
              <span class="text-xs text-zinc-400">Buchungsdatum</span>
              <input id="pfand-date" type="date" value="${esc(state.postingDate)}" class="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-white">
            </label>
            <label class="block space-y-1">
              <span class="text-xs text-zinc-400">Hinweis / Notiz (optional)</span>
              <input id="pfand-notes" type="text" value="${esc(state.notes)}" placeholder="z. B. Küche / Balkon" class="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-white">
            </label>
          </div>

          <div class="bg-zinc-950 border border-zinc-800 rounded-xl p-3 space-y-1.5 text-xs">
            <div class="flex items-center justify-between text-zinc-400">
              <span>Buchungsvorschau (Eröffnungsbuchung)</span>
              <span class="font-mono text-sm font-semibold text-white">Gesamt: ${eur(total)}</span>
            </div>
            <div class="flex items-center justify-between pt-1 border-t border-zinc-800/80">
              <span class="text-zinc-200">Soll: <code class="text-emerald-300">1320</code> Pfandguthaben</span>
              <span class="font-mono text-emerald-400 tabular-nums">+${eur(total)}</span>
            </div>
            <div class="flex items-center justify-between">
              <span class="text-zinc-300">Haben: <code class="text-zinc-400">2000</code> Eigenkapital / Eröffnungsbilanz</span>
              <span class="font-mono text-zinc-400 tabular-nums">-${eur(total)}</span>
            </div>
          </div>
        </div>

        <div class="flex items-center justify-end gap-2 px-4 py-3 border-t border-zinc-800 bg-zinc-950/70 shrink-0">
          <button type="button" id="pfand-cancel" class="px-3 py-2 rounded-lg border border-zinc-700 hover:bg-zinc-800 text-xs text-zinc-300" ${state.analyzing || state.saving ? 'disabled' : ''}>Abbrechen</button>
          <button type="button" id="pfand-book" class="px-4 py-2 rounded-xl stash-brand-grad text-xs font-semibold transition hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed" ${total <= 0 || state.analyzing || state.saving ? 'disabled' : ''}>
            ${state.saving ? 'Buche Beleg…' : `Beleg buchen (${eur(total)})`}
          </button>
        </div>
      </div>
    `;

    backdrop.querySelector('#pfand-close').onclick = () => { if (!state.analyzing && !state.saving) close(); };
    backdrop.querySelector('#pfand-cancel').onclick = () => { if (!state.analyzing && !state.saving) close(); };
    backdrop.onclick = (e) => { if (e.target === backdrop && !state.analyzing && !state.saving) close(); };

    const pickFrom = (source) => {
      triggerCaptureInput(source, {
        allowPdf: true,
        onFile: ({ file }) => { void handleFile(file); },
        onError: (msg) => { state.error = msg; render(); }
      });
    };
    backdrop.querySelector('#pfand-camera-btn')?.addEventListener('click', () => pickFrom('camera'));
    backdrop.querySelector('#pfand-gallery-btn')?.addEventListener('click', () => pickFrom('gallery'));
    backdrop.querySelector('#pfand-doc-btn')?.addEventListener('click', () => pickFrom('document'));
    backdrop.querySelector('#pfand-reanalyze-btn')?.addEventListener('click', () => runAnalysis());

    const dropzone = backdrop.querySelector('#pfand-dropzone');
    dropzone?.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('border-emerald-500'); });
    dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('border-emerald-500'));
    dropzone?.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('border-emerald-500');
      const file = e.dataTransfer?.files?.[0];
      if (file) handleFile(file);
    });

    backdrop.querySelectorAll('.pfand-quick').forEach(btn => {
      btn.addEventListener('click', () => addQuickItem(btn.dataset.quickLabel, Number(btn.dataset.quickRate)));
    });

    const updateTotalsOnly = () => {
      const t = totalAmount();
      const bookBtn = backdrop.querySelector('#pfand-book');
      if (bookBtn) {
        bookBtn.disabled = t <= 0 || state.analyzing || state.saving;
        bookBtn.textContent = state.saving ? 'Buche Beleg…' : `Beleg buchen (${eur(t)})`;
      }
      render();
    };

    backdrop.querySelectorAll('[data-idx]').forEach(row => {
      const idx = Number(row.dataset.idx);
      row.querySelector('.pfand-label')?.addEventListener('change', (e) => {
        state.items[idx].label = e.target.value;
      });
      row.querySelector('.pfand-count')?.addEventListener('change', (e) => {
        state.items[idx].count = Math.max(0, Math.round(Number(e.target.value) || 0));
        updateTotalsOnly();
      });
      row.querySelector('.pfand-rate')?.addEventListener('change', (e) => {
        state.items[idx].unit_deposit = Math.max(0, round2(Number(String(e.target.value).replace(',', '.')) || 0));
        updateTotalsOnly();
      });
      row.querySelector('.pfand-dec')?.addEventListener('click', () => {
        state.items[idx].count = Math.max(0, Math.round(Number(state.items[idx].count) || 0) - 1);
        render();
      });
      row.querySelector('.pfand-inc')?.addEventListener('click', () => {
        state.items[idx].count = Math.round(Number(state.items[idx].count) || 0) + 1;
        render();
      });
      row.querySelector('.pfand-del')?.addEventListener('click', () => {
        state.items.splice(idx, 1);
        render();
      });
    });

    backdrop.querySelector('#pfand-date')?.addEventListener('change', (e) => { state.postingDate = e.target.value; });
    backdrop.querySelector('#pfand-notes')?.addEventListener('input', (e) => { state.notes = e.target.value; });
    backdrop.querySelector('#pfand-book')?.addEventListener('click', () => bookDocument());
  };

  render();
}
