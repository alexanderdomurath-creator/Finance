// invoiceView.js – Eingangsrechnungen erfassen (Foto/PDF + Gemini Vision), prüfen, buchen & ausgleichen.
import { callWithRetry } from './ledger.js?v=20261230-011';
import { getAiConfig, aiGenerate } from './aiSuggest.js?v=20261230-011';
import { confirmDialog } from './confirmDialog.js?v=20261230-011';
import { makePicker, closePicker } from './picker.js?v=20261230-011';
import { triggerCaptureInput, openCaptureSourceDialog, validateCaptureFile } from './capture.js?v=20261230-011';
import {
  uploadDmsFile,
  openDmsPreviewModal,
  isValidDmsRef,
  computeFileHash,
  lookupDmsRefInStorage,
  getDmsBucket
} from './dms.js?v=20261230-011';

const PDFJS_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const PDFJS_WORKER_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
let pdfJsPromise = null;

function loadPdfJs() {
  if (window.pdfjsLib) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_CDN;
    return Promise.resolve(window.pdfjsLib);
  }
  if (pdfJsPromise) return pdfJsPromise;
  pdfJsPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = PDFJS_CDN;
    s.async = true;
    s.onload = () => {
      if (!window.pdfjsLib) {
        pdfJsPromise = null;
        reject(new Error('pdf.js konnte nicht initialisiert werden.'));
        return;
      }
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_CDN;
      resolve(window.pdfjsLib);
    };
    s.onerror = () => {
      pdfJsPromise = null;
      reject(new Error('pdf.js konnte nicht vom CDN geladen werden.'));
    };
    document.head.appendChild(s);
  });
  return pdfJsPromise;
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const idx = res.indexOf(',');
      resolve({
        dataUrl: res,
        base64Data: idx >= 0 ? res.slice(idx + 1) : res,
        mimeType: file.type || 'image/jpeg'
      });
    };
    reader.onerror = () => reject(new Error('Datei konnte nicht gelesen werden.'));
    reader.readAsDataURL(file);
  });
}

async function renderPdfPagesForVision(file, onProgress) {
  const pdfjs = await loadPdfJs();
  const buf = await file.arrayBuffer();
  const pdf = await pdfjs.getDocument({ data: buf }).promise;
  const totalPages = pdf.numPages || 0;
  const pageInfo = window.FinInvoices.selectPdfPagesForVision(totalPages, 8);
  const images = [];

  for (let i = 0; i < pageInfo.pages.length; i++) {
    const pageNum = pageInfo.pages[i];
    if (onProgress) onProgress({ step: i + 1, total: pageInfo.pages.length, pageNum, totalPages });
    const page = await pdf.getPage(pageNum);
    const viewport = page.getViewport({ scale: 1.5 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx2d = canvas.getContext('2d');
    await page.render({ canvasContext: ctx2d, viewport }).promise;
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    images.push({
      pageNum,
      mimeType: 'image/jpeg',
      dataUrl,
      base64Data: dataUrl.split(',')[1]
    });
  }
  return { images, pageInfo };
}

async function callGeminiInvoiceVision({ images, accounts, costObjects, pageInfo }) {
  const cfg = getAiConfig();
  if (!cfg.apiKey) throw new Error('Kein KI-API-Key unter „Konten → KI-Einstellungen“ hinterlegt.');
  const body = window.FinInvoices.buildGeminiInvoiceRequest({ images, accounts, costObjects, pageInfo });
  const parts = body?.contents?.[0]?.parts || [];
  const promptText = parts.filter(p => typeof p?.text === 'string').map(p => p.text).join('\n\n');
  const normImages = parts
    .filter(p => p?.inlineData?.data)
    .map(p => ({ mimeType: p.inlineData.mimeType || 'image/jpeg', base64: p.inlineData.data }));

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await aiGenerate({
        prompt: promptText,
        images: normImages,
        jsonMode: true,
        temperature: 0.1,
        maxTokens: 4096,
        timeoutMs: 45000,
        overrideConfig: cfg
      });
      return window.FinInvoices.parseAndValidateInvoiceJson(res.text || '', { accounts, costObjects });
    } catch (e) {
      const msg = String(e?.message || e || '');
      const st = Number(e?.status || 0);
      const transient = st === 429 || st === 503 || st === 500 || /overloaded|exhausted|unavailable|rate limit/i.test(msg);
      if (transient && attempt < 3) {
        await new Promise((r) => setTimeout(r, 1500 * attempt));
        continue;
      }
      throw e;
    }
  }
  throw new Error('KI-Vision konnte keine Antwort liefern.');
}

export function createInvoiceView(ctx) {
  const { sb, $, esc, eur, CARD, INPUT, BTN, toast, fetchAll, getPaymentAccounts, ledger, refreshOpenBadge } = ctx;

  let invoices = [];
  let clearingsByInvoice = new Map();
  let costObjects = [];
  let tableMissing = false;
  let statusFilter = 'open'; // 'open' | 'cleared' | 'all'
  let reviewDraft = null; // { file, fileHash, images, pageInfo, previewIdx, data }
  let clearingModalInvoice = null;
  let attachTargetInvoiceId = null;
  let bookingInFlight = false;
  let clearingInFlight = false;
  let newIoOpen = false;
  let newIoTargetIdx = 0;
  let newIoDraft = { code: '', name: '', parentCcId: '', periodYear: '', periodMonth: '' };
  let newIoSaving = false;

  async function loadInvoicesAndCostObjects() {
    tableMissing = false;
    try {
      const [invRes, clrRes, coRes] = await Promise.all([
        callWithRetry(
          () => sb.from('fin_invoices').select('*').order('invoice_date', { ascending: false }).order('created_at', { ascending: false }),
          { label: 'Eingangsrechnungen laden' }
        ),
        callWithRetry(
          () => sb.from('fin_invoice_clearings').select('*').order('created_at', { ascending: false }),
          { label: 'Rechnungsausgleiche laden' }
        ),
        sb.from('fin_cost_objects').select('id, code, name, type, status, parent_cost_object_id').order('code')
      ]);
      if (invRes.error) throw invRes.error;
      if (clrRes.error) throw clrRes.error;
      invoices = invRes.data || [];
      clearingsByInvoice = new Map();
      for (const c of (clrRes.data || [])) {
        if (!clearingsByInvoice.has(c.invoice_id)) clearingsByInvoice.set(c.invoice_id, []);
        clearingsByInvoice.get(c.invoice_id).push(c);
      }
      costObjects = coRes.error ? [] : (coRes.data || []);
    } catch (e) {
      const msg = String(e?.message || e || '');
      if (/fin_invoices|does not exist|42P01|PGRST205/i.test(msg)) {
        tableMissing = true;
        invoices = [];
        clearingsByInvoice = new Map();
      } else {
        throw e;
      }
    }
  }

  function getBookableGlAccounts() {
    const accounts = ctx.accounts || [];
    const sumIds = window.FinInvoices.getSummaryAccountIds(accounts);
    return accounts.filter((a) =>
      a &&
      a.is_active !== false &&
      /^[14]\d{3}$/.test(String(a.id)) &&
      String(a.id) !== '4990' &&
      !sumIds.has(String(a.id))
    );
  }

  function buildGlPickerOptions() {
    const accounts = ctx.accounts || [];
    const sumIds = window.FinInvoices.getSummaryAccountIds(accounts);
    const byId = new Map(accounts.map((a) => [String(a.id), a]));
    const active = accounts
      .filter((a) => a && a.is_active !== false && /^[14]\d{3}$/.test(String(a.id)) && String(a.id) !== '4990')
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));
    return [{ value: '', label: 'Sachkonto wählen…' }].concat(
      active.map((a) => {
        const id = String(a.id);
        const isSummary = sumIds.has(id);
        const parent = a.parent_id ? byId.get(String(a.parent_id)) : null;
        const groupLabel = parent
          ? `${parent.id} · ${parent.name}`
          : (id.startsWith('1') ? '1xxx · Aktiva / Bestand' : '4xxx · Aufwandskonten');
        return {
          value: id,
          label: `${a.parent_id ? '↳ ' : ''}${id} · ${a.name}`,
          group: groupLabel,
          search: `${id} ${a.name} ${parent?.name || ''}`,
          ...(isSummary
            ? {
                disabled: true,
                badge: 'Sammelkonto',
                disabledReason: `Konto ${id} (${a.name}) ist ein Sammelkonto und darf nicht direkt bebucht werden.`
              }
            : {})
        };
      })
    );
  }

  function buildCostCenterPickerOptions(selectedCode = '') {
    const activeCCs = costObjects.filter((c) => c.type === 'COST_CENTER' && (c.status !== 'CLOSED' || c.code === selectedCode));
    return [{ value: '', label: 'Keine Kostenstelle' }].concat(
      activeCCs.map((c) => ({
        value: c.code,
        label: `${c.code} · ${c.name}${c.status === 'CLOSED' ? ' (abgeschlossen)' : ''}`,
        search: `${c.code} ${c.name}`,
        ...(c.status === 'CLOSED' && c.code !== selectedCode ? { disabled: true, badge: 'Abg.' } : {})
      }))
    );
  }

  function buildInternalOrderPickerOptions(selectedCode = '', parentCcCode = '') {
    const parentCc = parentCcCode
      ? costObjects.find((c) => c.type === 'COST_CENTER' && c.code === parentCcCode)
      : null;
    const ccById = new Map(costObjects.filter((c) => c.type === 'COST_CENTER').map((c) => [c.id, c]));
    const activeIOs = costObjects
      .filter((c) => c.type === 'INTERNAL_ORDER' && (c.status !== 'CLOSED' || c.code === selectedCode))
      .filter((c) => !parentCc || c.parent_cost_object_id === parentCc.id)
      .sort((a, b) => String(b.code || '').localeCompare(String(a.code || ''), 'de', { numeric: true }));
    return [{ value: '', label: parentCc ? `Kein Auftrag (${parentCc.code})` : 'Kein Innenauftrag' }].concat(
      activeIOs.map((c) => {
        const p = c.parent_cost_object_id ? ccById.get(c.parent_cost_object_id) : null;
        return {
          value: c.code,
          label: `${c.code} · ${c.name}`,
          sub: p ? `Kostenstelle: ${p.code} · ${p.name}` : '',
          search: `${c.code} ${c.name} ${p?.code || ''} ${p?.name || ''}`,
          ...(c.status === 'CLOSED' && c.code !== selectedCode ? { disabled: true, badge: 'Abg.' } : {})
        };
      })
    );
  }

  function ensureSplitsInitialized(data) {
    if (!data) return [];
    if (!Array.isArray(data.splits) || data.splits.length === 0) {
      data.splits = [{
        glAccountId: data.suggested_gl_account ? String(data.suggested_gl_account) : '',
        amount: data.total_amount != null && Number(data.total_amount) > 0 ? Number(data.total_amount) : '',
        costCenterCode: data.suggested_cost_center || '',
        internalOrderCode: data.suggested_internal_order || '',
        description: ''
      }];
    }
    return data.splits;
  }

  function syncLegacyFieldsFromFirstSplit(data) {
    const first = Array.isArray(data?.splits) && data.splits[0] ? data.splits[0] : null;
    if (!first) return;
    data.suggested_gl_account = first.glAccountId || '';
    data.suggested_cost_center = first.costCenterCode || '';
    data.suggested_internal_order = first.internalOrderCode || '';
  }

  function snapshotReviewDraft() {
    if (!reviewDraft?.data) return;
    const d = reviewDraft.data;
    const read = (id) => $(id)?.value;
    if ($('inv-f-vendor')) d.vendor_name = read('inv-f-vendor');
    if ($('inv-f-number')) d.invoice_number = read('inv-f-number');
    if ($('inv-f-iban')) d.vendor_iban = read('inv-f-iban');
    if ($('inv-f-ref')) d.payment_reference = read('inv-f-ref');
    if ($('inv-f-date')) d.invoice_date = read('inv-f-date');
    if ($('inv-f-due')) d.due_date = read('inv-f-due');
    if ($('inv-f-total')) d.total_amount = read('inv-f-total') === '' ? null : Number(read('inv-f-total'));
    if ($('inv-f-tax')) d.tax_amount = read('inv-f-tax') === '' ? null : Number(read('inv-f-tax'));
    if ($('inv-f-cur')) d.currency = read('inv-f-cur');
    if ($('inv-f-notes')) d.notes = read('inv-f-notes');

    const splits = ensureSplitsInitialized(d);
    document.querySelectorAll('[data-inv-split-row]').forEach((row) => {
      const idx = Number(row.dataset.invSplitRow);
      if (!Number.isInteger(idx) || !splits[idx]) return;
      const glEl = $(`inv-sp-gl-${idx}`);
      const ccEl = $(`inv-sp-cc-${idx}`);
      const ioEl = $(`inv-sp-io-${idx}`);
      const amtEl = row.querySelector('[data-inv-split-amount]');
      const noteEl = row.querySelector('[data-inv-split-note]');
      if (glEl) splits[idx].glAccountId = glEl.value;
      if (ccEl) splits[idx].costCenterCode = ccEl.value;
      if (ioEl) splits[idx].internalOrderCode = ioEl.value;
      if (amtEl) splits[idx].amount = amtEl.value === '' ? '' : Number(amtEl.value);
      if (noteEl) splits[idx].description = noteEl.value;
    });
    syncLegacyFieldsFromFirstSplit(d);
  }

  function updateSplitSummaryUi() {
    if (!reviewDraft?.data) return;
    const d = reviewDraft.data;
    const splits = ensureSplitsInitialized(d);
    const totalEl = $('inv-f-total');
    const totalVal = totalEl ? (totalEl.value === '' ? 0 : Number(totalEl.value)) : Number(d.total_amount || 0);
    const res = window.FinInvoices.validateInvoiceSplits({
      totalAmount: totalVal,
      splits,
      accounts: ctx.accounts || []
    });

    const sumEl = $('inv-split-sum');
    const totalDispEl = $('inv-split-total');
    const diffBadge = $('inv-split-diff-badge');
    const restBtn = $('inv-split-fill-rest');
    const hintEl = $('inv-split-hint');
    const bookBtn = $('inv-book-btn');

    if (sumEl) sumEl.textContent = eur(res.sum);
    if (totalDispEl) totalDispEl.textContent = eur(res.total);
    if (diffBadge) {
      if (res.balanced) {
        diffBadge.className = 'px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/30';
        diffBadge.textContent = 'Ausgeglichen ✓';
      } else if (res.total <= 0) {
        diffBadge.className = 'px-2.5 py-0.5 rounded-full text-xs font-medium bg-zinc-800 text-zinc-400 border border-zinc-700';
        diffBadge.textContent = 'Rechnungsbetrag fehlt';
      } else if (res.diff > 0) {
        diffBadge.className = 'px-2.5 py-0.5 rounded-full text-xs font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30';
        diffBadge.textContent = `Offen: ${eur(res.diff)}`;
      } else {
        diffBadge.className = 'px-2.5 py-0.5 rounded-full text-xs font-medium bg-rose-500/15 text-rose-300 border border-rose-500/30';
        diffBadge.textContent = `Überzogen: ${eur(res.diff)}`;
      }
    }
    if (restBtn) {
      restBtn.disabled = !(res.total > 0 && !res.balanced);
      restBtn.classList.toggle('hidden', res.balanced);
    }
    if (hintEl) {
      if (!res.ok && res.errors.length > 0 && res.total > 0) {
        hintEl.textContent = res.errors[0];
        hintEl.classList.remove('hidden');
      } else {
        hintEl.textContent = '';
        hintEl.classList.add('hidden');
      }
    }
    if (bookBtn && !bookingInFlight) {
      bookBtn.disabled = !res.ok;
    }
  }

  function openNewIoPanel(targetIdx = 0) {
    snapshotReviewDraft();
    const splits = ensureSplitsInitialized(reviewDraft?.data);
    newIoTargetIdx = Number.isInteger(targetIdx) && splits[targetIdx] ? targetIdx : 0;
    const curCcCode = splits[newIoTargetIdx]?.costCenterCode || reviewDraft?.data?.suggested_cost_center || '';
    const curCc = costObjects.find((c) => c.type === 'COST_CENTER' && c.status !== 'CLOSED' && c.code === curCcCode);
    const dt = String(reviewDraft?.data?.invoice_date || '').match(/^(\d{4})-(\d{2})/);
    newIoDraft = {
      code: window.FinInvoices.nextInternalOrderNumber(costObjects),
      name: '',
      parentCcId: curCc ? curCc.id : '',
      periodYear: dt ? dt[1] : String(new Date().getFullYear()),
      periodMonth: dt ? String(Number(dt[2])) : ''
    };
    newIoOpen = true;
    render();
    setTimeout(() => $('inv-nio-name')?.focus(), 0);
  }

  function findCostObjectId(ccCode, ioCode) {
    if (ioCode) {
      const io = costObjects.find((c) => c.type === 'INTERNAL_ORDER' && c.status !== 'CLOSED' && c.code === ioCode);
      if (io) return io.id;
    }
    if (ccCode) {
      const cc = costObjects.find((c) => c.type === 'COST_CENTER' && c.status !== 'CLOSED' && c.code === ccCode);
      if (cc) return cc.id;
    }
    return null;
  }

  function renderReviewCard() {
    if (!reviewDraft) return '';
    const { images, pageInfo, previewIdx, data } = reviewDraft;
    const payableId = window.FinInvoices.resolvePayableAccountId(ctx.accounts || []);
    const payableAcc = (ctx.accounts || []).find((a) => String(a.id) === payableId);
    const curImg = images[previewIdx] || null;
    const confPct = Math.round((Number(data.confidence) || 0) * 100);
    const confTone = confPct >= 80 ? 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30' : 'text-amber-300 bg-amber-500/15 border-amber-500/30';
    const hasMonths = costObjects.length === 0 || costObjects.some((c) => 'period_year' in c);
    const splits = ensureSplitsInitialized(data);
    const splitVal = window.FinInvoices.validateInvoiceSplits({
      totalAmount: data.total_amount != null ? Number(data.total_amount) : 0,
      splits,
      accounts: ctx.accounts || []
    });

    return `
      <div class="${CARD} border-emerald-500/30 space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="font-medium text-zinc-100">Rechnung prüfen &amp; als Verbindlichkeit buchen</h3>
            <p class="text-xs text-zinc-400">Gegenkonto: <span class="font-mono text-zinc-200">${esc(payableId)} · ${esc(payableAcc?.name || 'Sonstige Verbindlichkeiten')}</span></p>
          </div>
          <div class="flex items-center gap-2">
            <span class="text-[11px] px-2.5 py-0.5 rounded-full border ${confTone}">KI-Sicherheit: ${confPct} %</span>
            <button type="button" id="inv-review-cancel" class="text-xs px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700">Abbrechen</button>
          </div>
        </div>

        ${pageInfo?.truncated ? `<div class="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">Mehrseitiges PDF (${pageInfo.totalPages} Seiten): Es wurden die priorisierten Seiten ${esc(pageInfo.pages.join(', '))} (Anfang &amp; Gesamtsumme) analysiert.</div>` : ''}

        <div class="grid lg:grid-cols-12 gap-4">
          <!-- Vorschau -->
          <div class="lg:col-span-5 space-y-2">
            ${curImg ? `
              <div class="rounded-xl border border-zinc-800 bg-zinc-950 overflow-hidden">
                <img src="${curImg.dataUrl}" alt="Rechnungsvorschau" class="w-full max-h-[440px] object-contain mx-auto">
              </div>
              ${images.length > 1 ? `
                <div class="flex items-center justify-between text-xs text-zinc-400">
                  <button type="button" id="inv-page-prev" class="px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 hover:bg-zinc-800 disabled:opacity-40" ${previewIdx <= 0 ? 'disabled' : ''}>‹ Vorherige</button>
                  <span>Seite ${curImg.pageNum || previewIdx + 1} (${previewIdx + 1}/${images.length})</span>
                  <button type="button" id="inv-page-next" class="px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 hover:bg-zinc-800 disabled:opacity-40" ${previewIdx >= images.length - 1 ? 'disabled' : ''}>Nächste ›</button>
                </div>` : ''}
            ` : '<div class="rounded-xl border border-zinc-800 bg-zinc-950 p-6 text-center text-xs text-zinc-500">Manuelle Erfassung ohne Belegbild</div>'}
          </div>

          <!-- Editierbare JSON-Felder -->
          <div class="lg:col-span-7 space-y-3">
            <div class="grid sm:grid-cols-2 gap-2.5">
              <label class="text-xs text-zinc-400">Lieferant *
                <input id="inv-f-vendor" type="text" value="${esc(data.vendor_name || '')}" class="${INPUT} w-full mt-1 text-sm text-zinc-100">
              </label>
              <label class="text-xs text-zinc-400">Rechnungsnummer
                <input id="inv-f-number" type="text" value="${esc(data.invoice_number || '')}" class="${INPUT} w-full mt-1 text-sm text-zinc-100 font-mono">
              </label>
              <label class="text-xs text-zinc-400">Lieferanten-IBAN
                <input id="inv-f-iban" type="text" value="${esc(data.vendor_iban || '')}" placeholder="DE..." class="${INPUT} w-full mt-1 text-sm text-zinc-100 font-mono">
              </label>
              <label class="text-xs text-zinc-400">Verwendungszweck / Referenz
                <input id="inv-f-ref" type="text" value="${esc(data.payment_reference || '')}" class="${INPUT} w-full mt-1 text-sm text-zinc-100">
              </label>
              <label class="text-xs text-zinc-400">Rechnungsdatum *
                <input id="inv-f-date" type="date" value="${esc(data.invoice_date || new Date().toISOString().slice(0, 10))}" class="${INPUT} w-full mt-1 text-sm text-zinc-100">
              </label>
              <label class="text-xs text-zinc-400">Fälligkeitsdatum
                <input id="inv-f-due" type="date" value="${esc(data.due_date || '')}" class="${INPUT} w-full mt-1 text-sm text-zinc-100">
              </label>
              <label class="text-xs text-zinc-400">Gesamtbetrag (Brutto) *
                <input id="inv-f-total" type="number" step="0.01" min="0.01" value="${data.total_amount != null ? esc(data.total_amount) : ''}" class="${INPUT} w-full mt-1 text-sm text-zinc-100 font-mono">
              </label>
              <div class="grid grid-cols-2 gap-2">
                <label class="text-xs text-zinc-400">MwSt.
                  <input id="inv-f-tax" type="number" step="0.01" min="0" value="${data.tax_amount != null ? esc(data.tax_amount) : ''}" class="${INPUT} w-full mt-1 text-sm text-zinc-100 font-mono">
                </label>
                <label class="text-xs text-zinc-400">Währung
                  <input id="inv-f-cur" type="text" value="${esc(data.currency || 'EUR')}" class="${INPUT} w-full mt-1 text-sm text-zinc-100 font-mono">
                </label>
              </div>
            </div>

            <label class="block text-xs text-zinc-400">Hinweise / Notiz
              <input id="inv-f-notes" type="text" value="${esc(data.notes || '')}" class="${INPUT} w-full mt-1 text-sm text-zinc-100">
            </label>

            ${Array.isArray(data.line_items) && data.line_items.length ? `
              <div class="rounded-lg border border-zinc-800 overflow-hidden">
                <div class="bg-zinc-950 px-3 py-1.5 text-[11px] font-medium text-zinc-400 border-b border-zinc-800">Erkannte Rechnungspositionen (${data.line_items.length})</div>
                <div class="max-h-36 overflow-auto">
                  <table class="w-full text-xs">
                    <tbody class="divide-y divide-zinc-800/70">
                      ${data.line_items.map((it) => `
                        <tr>
                          <td class="py-1.5 px-3 text-zinc-200">${esc(it.description)}</td>
                          <td class="py-1.5 px-2 text-right text-zinc-400 font-mono">${it.quantity != null ? esc(it.quantity) : ''}</td>
                          <td class="py-1.5 px-3 text-right text-zinc-200 font-mono">${it.total_price != null ? eur(it.total_price) : ''}</td>
                        </tr>`).join('')}
                    </tbody>
                  </table>
                </div>
              </div>` : ''}
          </div>
        </div>

        <!-- Kontierungspositionen (Soll-Splits, volle Breite: Desktop-Tabelle / Mobile-Karten) -->
        <div class="rounded-xl border border-zinc-800 bg-zinc-950/60 p-3 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 class="text-sm font-medium text-zinc-100">Kontierungspositionen <span class="text-xs font-normal text-zinc-400">(Soll-Aufteilung)</span></h4>
              <p class="text-[11px] text-zinc-500">Haben: <span class="font-mono text-zinc-300">${esc(payableId)}</span> über Gesamtbetrag · Soll: ${splits.length} Position${splits.length === 1 ? '' : 'en'}</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <button type="button" id="inv-new-io-toggle" class="text-[11px] font-medium text-emerald-400 hover:text-emerald-300 underline decoration-dotted whitespace-nowrap">${newIoOpen ? 'Schließen' : '+ Neuer Innenauftrag'}</button>
              <button type="button" id="inv-split-add" class="px-2.5 py-1.5 min-h-[36px] rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs text-zinc-200 font-medium whitespace-nowrap">+ Zeile hinzufügen</button>
            </div>
          </div>

          ${newIoOpen ? `
            <div id="inv-new-io-panel" class="rounded-xl border border-emerald-500/35 bg-zinc-950/90 p-3 space-y-2.5">
              <div class="flex items-center justify-between gap-2">
                <div class="text-xs font-medium text-emerald-300">Neuen Innenauftrag anlegen (für Zeile ${newIoTargetIdx + 1})</div>
                <button type="button" id="inv-nio-cancel" class="text-xs text-zinc-400 hover:text-zinc-200 px-1.5 py-0.5">Abbrechen</button>
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-6 gap-2">
                <label class="text-[11px] text-zinc-400 sm:col-span-2">ID (ab 10001) *
                  <input id="inv-nio-code" type="text" inputmode="numeric" pattern="[0-9]*" value="${esc(newIoDraft.code)}" placeholder="10001" class="${INPUT} w-full mt-1 text-xs text-zinc-100 font-mono min-h-[44px] sm:min-h-[38px]">
                </label>
                <label class="text-[11px] text-zinc-400 sm:col-span-4">Bezeichnung *
                  <input id="inv-nio-name" type="text" value="${esc(newIoDraft.name)}" placeholder="z. B. Dienstreise Berlin" class="${INPUT} w-full mt-1 text-xs text-zinc-100 min-h-[44px] sm:min-h-[38px]">
                </label>
                <div class="text-[11px] text-zinc-400 sm:col-span-4 space-y-1 min-w-0">
                  <span class="block">Kostenstelle (Pflicht, genau 1) *</span>
                  <div id="inv-nio-cc-slot" class="min-w-0"></div>
                </div>
                ${hasMonths ? `
                <label class="text-[11px] text-zinc-400 sm:col-span-1">Monat
                  <input id="inv-nio-month" type="number" min="1" max="12" value="${esc(newIoDraft.periodMonth)}" placeholder="MM" class="${INPUT} w-full mt-1 text-xs text-zinc-100 font-mono min-h-[44px] sm:min-h-[38px]">
                </label>
                <label class="text-[11px] text-zinc-400 sm:col-span-1">Jahr
                  <input id="inv-nio-year" type="number" min="2000" max="2100" value="${esc(newIoDraft.periodYear)}" placeholder="YYYY" class="${INPUT} w-full mt-1 text-xs text-zinc-100 font-mono min-h-[44px] sm:min-h-[38px]">
                </label>` : ''}
              </div>
              <div class="flex justify-end gap-2 pt-0.5">
                <button type="button" id="inv-nio-save" class="px-3 py-2 min-h-[44px] sm:min-h-[36px] rounded-xl text-xs font-semibold stash-brand-grad transition hover:opacity-90 disabled:opacity-40" ${newIoSaving ? 'disabled' : ''}>${newIoSaving ? 'Speichere…' : 'Innenauftrag anlegen & wählen'}</button>
              </div>
            </div>` : ''}

          <!-- Desktop-Spaltenkopf -->
          <div class="hidden md:grid md:grid-cols-[minmax(190px,1.5fr)_110px_minmax(150px,1fr)_minmax(160px,1.1fr)_minmax(130px,1fr)_36px] md:gap-2 md:px-2 md:pb-1 text-[11px] font-medium text-zinc-400">
            <span>Sachkonto (Soll) *</span>
            <span class="text-right">Betrag (€) *</span>
            <span>Kostenstelle</span>
            <span>Innenauftrag</span>
            <span>Notiz / Positionstext</span>
            <span></span>
          </div>

          <div id="inv-split-rows" class="space-y-2.5 md:space-y-0">
            ${splits.map((sp, idx) => `
              <div data-inv-split-row="${idx}" class="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3 space-y-2.5 md:rounded-none md:border-0 md:border-t md:border-zinc-800/80 md:bg-transparent md:p-2 md:space-y-0 md:grid md:grid-cols-[minmax(190px,1.5fr)_110px_minmax(150px,1fr)_minmax(160px,1.1fr)_minmax(130px,1fr)_36px] md:gap-2 md:items-center">
                <div class="flex items-center justify-between md:hidden">
                  <span class="text-[11px] font-medium text-zinc-400">Position ${idx + 1}</span>
                  ${splits.length >= 2 ? `<button type="button" data-inv-split-del="${idx}" title="Zeile entfernen" aria-label="Position ${idx + 1} entfernen" class="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-zinc-400 hover:text-rose-300 hover:bg-rose-500/10 border border-transparent hover:border-rose-500/30 text-sm">×</button>` : ''}
                </div>
                <div class="min-w-0">
                  <span class="block md:hidden text-[11px] text-zinc-400 mb-1">Sachkonto (Soll) *</span>
                  <div id="inv-sp-gl-slot-${idx}" class="min-w-0"></div>
                </div>
                <div class="min-w-0">
                  <span class="block md:hidden text-[11px] text-zinc-400 mb-1">Betrag (€) *</span>
                  <input type="number" step="0.01" min="0.01" inputmode="decimal" data-inv-split-amount="${idx}" value="${sp.amount !== '' && sp.amount != null ? esc(sp.amount) : ''}" placeholder="0,00" class="${INPUT} w-full text-sm text-zinc-100 font-mono text-right min-h-[44px] md:min-h-[38px]">
                </div>
                <div class="min-w-0">
                  <span class="block md:hidden text-[11px] text-zinc-400 mb-1">Kostenstelle (optional)</span>
                  <div id="inv-sp-cc-slot-${idx}" class="min-w-0"></div>
                </div>
                <div class="min-w-0">
                  <span class="block md:hidden text-[11px] text-zinc-400 mb-1">Innenauftrag (optional)</span>
                  <div id="inv-sp-io-slot-${idx}" class="min-w-0"></div>
                </div>
                <div class="min-w-0">
                  <span class="block md:hidden text-[11px] text-zinc-400 mb-1">Notiz / Positionstext (optional)</span>
                  <input type="text" data-inv-split-note="${idx}" value="${esc(sp.description || '')}" placeholder="z. B. Lebensmittel" class="${INPUT} w-full text-xs text-zinc-100 min-h-[44px] md:min-h-[38px]">
                </div>
                <div class="hidden md:flex items-center justify-center">
                  ${splits.length >= 2 ? `<button type="button" data-inv-split-del="${idx}" title="Zeile entfernen" aria-label="Position ${idx + 1} entfernen" class="w-8 h-8 flex items-center justify-center rounded-lg text-zinc-400 hover:text-rose-300 hover:bg-rose-500/10 border border-transparent hover:border-rose-500/30 text-base leading-none">×</button>` : ''}
                </div>
              </div>`).join('')}
          </div>

          <!-- Live-Summen- und Differenzleiste -->
          <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-800/80">
            <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              <span class="text-zinc-400">Summe Positionen: <strong id="inv-split-sum" class="font-mono text-zinc-100">${eur(splitVal.sum)}</strong></span>
              <span class="text-zinc-400">Rechnungsbetrag: <strong id="inv-split-total" class="font-mono text-zinc-100">${eur(splitVal.total)}</strong></span>
              <span id="inv-split-diff-badge" class="px-2.5 py-0.5 rounded-full text-xs font-medium border ${
                splitVal.balanced
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                  : splitVal.total <= 0
                    ? 'bg-zinc-800 text-zinc-400 border-zinc-700'
                    : splitVal.diff > 0
                      ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                      : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
              }">${
                splitVal.balanced
                  ? 'Ausgeglichen ✓'
                  : splitVal.total <= 0
                    ? 'Rechnungsbetrag fehlt'
                    : splitVal.diff > 0
                      ? `Offen: ${eur(splitVal.diff)}`
                      : `Überzogen: ${eur(splitVal.diff)}`
              }</span>
            </div>
            <div class="flex items-center gap-2">
              <button type="button" id="inv-split-fill-rest" class="px-2.5 py-1.5 min-h-[36px] rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-xs text-amber-200 font-medium disabled:opacity-40 ${splitVal.balanced ? 'hidden' : ''}" ${!(splitVal.total > 0 && !splitVal.balanced) ? 'disabled' : ''}>Restbetrag übernehmen</button>
            </div>
          </div>
          <p id="inv-split-hint" class="text-[11px] text-amber-300 ${(!splitVal.ok && splitVal.errors.length > 0 && splitVal.total > 0) ? '' : 'hidden'}">${esc((!splitVal.ok && splitVal.errors.length > 0 && splitVal.total > 0) ? splitVal.errors[0] : '')}</p>
        </div>

        <div class="flex justify-end gap-2 pt-1">
          <button type="button" id="inv-book-btn" class="${BTN} disabled:opacity-40 disabled:cursor-not-allowed" ${!splitVal.ok ? 'disabled' : ''}>Als Verbindlichkeit buchen</button>
        </div>
      </div>`;
  }

  function renderInvoiceList() {
    const openList = invoices.filter((i) => i.clearing_status === 'open' || i.clearing_status === 'partially_cleared');
    const clearedList = invoices.filter((i) => i.clearing_status === 'cleared');
    const todayIso = new Date().toISOString().slice(0, 10);
    const overdueCount = openList.filter((i) => i.due_date && i.due_date < todayIso).length;
    const openSum = openList.reduce((s, i) => s + Number(i.open_amount || 0), 0);

    const dupGroups = window.FinInvoices?.findDuplicateInvoiceGroups
      ? window.FinInvoices.findDuplicateInvoiceGroups(invoices)
      : [];
    const dupIdSet = new Set();
    for (const g of dupGroups) {
      for (const it of g.items) dupIdSet.add(it.id);
    }

    const activeInvoices = invoices.filter((i) => i.clearing_status !== 'reversed');
    const shown = statusFilter === 'open'
      ? openList
      : statusFilter === 'cleared'
        ? clearedList
        : activeInvoices;

    const pillCls = (active) => active
      ? 'stash-brand-grad font-semibold border-transparent'
      : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:bg-zinc-800';

    const dupBannerHtml = dupGroups.length ? `
      <div class="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
        <div class="text-xs font-medium text-amber-200">⚠ ${dupGroups.length} mögliche(s) Duplikat(e) erkannt</div>
        <div class="space-y-2">
          ${dupGroups.map((g, gi) => {
            const label = `${g.keeper.vendor_name || 'Unbekannt'}${g.keeper.invoice_number ? ` #${g.keeper.invoice_number}` : ''} · ${g.keeper.invoice_date} · ${eur(g.keeper.total_amount)}`;
            const canMerge = Boolean(g.dmsSource && !isValidDmsRef(g.keeper.dms_ref));
            const openDup = g.duplicates.find((d) => d.clearing_status === 'open');
            return `
              <div class="flex flex-wrap items-center justify-between gap-2 text-xs bg-zinc-950/60 border border-amber-500/20 rounded-lg px-2.5 py-2">
                <div class="text-amber-100 min-w-0">
                  <span class="font-medium">${esc(label)}</span>
                  <span class="text-amber-300/80"> (${g.items.length}× vorhanden)</span>
                </div>
                <div class="flex flex-wrap gap-1.5">
                  ${canMerge && openDup ? `<button type="button" data-inv-dup-merge="${gi}" class="px-2.5 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 text-sky-200 border border-sky-500/30 font-medium">Beleg zusammenführen &amp; Duplikat stornieren</button>` : ''}
                  ${openDup ? `<button type="button" data-inv-dup-rev="${esc(openDup.id)}" class="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 border border-rose-500/30 font-medium">Duplikat stornieren</button>` : ''}
                </div>
              </div>`;
          }).join('')}
        </div>
      </div>` : '';

    return `
      <div class="${CARD} space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 class="font-medium text-zinc-100">Eingangsrechnungen &amp; Offene Posten</h3>
            <p class="text-xs text-zinc-400">Offen: <b class="text-amber-300">${eur(openSum)}</b> (${openList.length}) · Überfällig: <b class="${overdueCount ? 'text-rose-400' : 'text-zinc-300'}">${overdueCount}</b></p>
          </div>
          <div class="flex gap-1.5 text-xs">
            <button type="button" data-inv-filter="open" class="px-2.5 py-1 rounded-lg border transition ${pillCls(statusFilter === 'open')}">Offen (${openList.length})</button>
            <button type="button" data-inv-filter="cleared" class="px-2.5 py-1 rounded-lg border transition ${pillCls(statusFilter === 'cleared')}">Ausgeglichen (${clearedList.length})</button>
            <button type="button" data-inv-filter="all" class="px-2.5 py-1 rounded-lg border transition ${pillCls(statusFilter === 'all')}">Alle (${activeInvoices.length})</button>
          </div>
        </div>
        ${dupBannerHtml}

        ${!shown.length ? `<div class="text-xs text-zinc-500 py-4 text-center">Keine Rechnungen in dieser Ansicht.</div>` : `
          <div class="space-y-2.5">
            ${shown.map((inv) => {
              const isOpen = inv.clearing_status === 'open' || inv.clearing_status === 'partially_cleared';
              const isOverdue = isOpen && inv.due_date && inv.due_date < todayIso;
              const hasDms = isValidDmsRef(inv.dms_ref);
              const isDup = dupIdSet.has(inv.id);
              const statusBadge = inv.clearing_status === 'cleared'
                ? '<span class="px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">Ausgeglichen</span>'
                : inv.clearing_status === 'partially_cleared'
                  ? '<span class="px-2 py-0.5 rounded-full text-[11px] bg-sky-500/15 text-sky-300 border border-sky-500/30">Teilbezahlt</span>'
                  : '<span class="px-2 py-0.5 rounded-full text-[11px] bg-amber-500/15 text-amber-300 border border-amber-500/30">Offen</span>';
              const clrs = (clearingsByInvoice.get(inv.id) || []).filter((c) => !c.is_reversed);
              return `
                <div class="rounded-xl border ${isDup ? 'border-amber-500/50' : 'border-zinc-800'} bg-zinc-950/70 p-3 space-y-2">
                  <div class="flex flex-wrap items-start justify-between gap-2">
                    <div class="space-y-0.5 min-w-0">
                      <div class="flex flex-wrap items-center gap-2">
                        <span class="font-medium text-sm text-zinc-100">${esc(inv.vendor_name)}</span>
                        ${inv.invoice_number ? `<button type="button" data-inv-dms="${esc(inv.id)}" class="text-xs font-mono ${hasDms ? 'text-emerald-300 hover:underline' : 'text-zinc-400 hover:text-zinc-200 underline decoration-dotted'}" title="${hasDms ? 'Beleg im DMS öffnen' : 'Beleg im Storage suchen oder zuordnen'}">#${esc(inv.invoice_number)}</button>` : ''}
                        ${statusBadge}
                        ${isDup ? '<span class="px-2 py-0.5 rounded-full text-[11px] bg-amber-500/20 text-amber-200 border border-amber-500/40">Mögliches Duplikat</span>' : ''}
                        ${isOverdue ? '<span class="px-2 py-0.5 rounded-full text-[11px] bg-rose-500/15 text-rose-300 border border-rose-500/30">Überfällig</span>' : ''}
                        ${hasDms
                          ? `<button type="button" data-inv-dms="${esc(inv.id)}" class="px-1.5 py-0.5 rounded text-[10px] bg-emerald-500/10 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/20" title="Supabase Storage: ${esc(inv.dms_ref?.bucket || getDmsBucket())}">DMS</button>`
                          : `<button type="button" data-inv-attach="${esc(inv.id)}" class="px-1.5 py-0.5 rounded text-[10px] bg-zinc-900 text-zinc-400 border border-zinc-700 hover:text-zinc-200 hover:border-zinc-500" title="Kein Storage-Beleg verknüpft – klicken zum Zuordnen/Hochladen">Kein Beleg</button>`}
                      </div>
                      <div class="text-xs text-zinc-400 flex flex-wrap gap-2">
                        <span>Datum: ${esc(inv.invoice_date)}</span>
                        ${inv.due_date ? `<span>· Fällig: ${esc(inv.due_date)}</span>` : ''}
                        <span>· Konto: <code class="text-zinc-300">${esc(inv.gl_account_id)}</code> → <code class="text-zinc-300">${esc(inv.payable_account_id)}</code></span>
                        ${inv.vendor_iban ? `<span class="font-mono">· IBAN: ${esc(inv.vendor_iban)}</span>` : ''}
                      </div>
                    </div>
                    <div class="text-right shrink-0">
                      <div class="font-mono text-sm font-semibold ${isOpen ? 'text-amber-300' : 'text-emerald-400'}">
                        ${isOpen ? `Offen: ${eur(inv.open_amount)}` : eur(inv.total_amount)}
                      </div>
                      ${inv.clearing_status === 'partially_cleared' ? `<div class="text-[11px] text-zinc-500">Gesamt: ${eur(inv.total_amount)}</div>` : ''}
                    </div>
                  </div>

                  <div class="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-zinc-800/70">
                    <div class="flex flex-wrap gap-1.5 text-xs">
                      <button type="button" data-inv-dms="${esc(inv.id)}" class="px-2.5 py-1.5 rounded-lg ${hasDms ? 'bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border-zinc-700' : 'bg-zinc-950 hover:bg-zinc-900 text-zinc-400 border-zinc-800 border-dashed'} border">${hasDms ? 'Beleg öffnen' : 'Beleg zuordnen'}</button>
                      ${isOpen ? `<button type="button" data-inv-clear="${esc(inv.id)}" class="px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 font-medium">Ausgleichen</button>` : ''}
                      ${inv.clearing_status === 'open' && clrs.length === 0 ? `<button type="button" data-inv-rev="${esc(inv.id)}" class="px-2.5 py-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/30">Stornieren</button>` : ''}
                    </div>
                    ${clrs.length ? `
                      <div class="flex flex-wrap gap-1.5 text-[11px] text-zinc-400">
                        ${clrs.map((c) => `
                          <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-zinc-900 border border-zinc-800">
                            <span>${esc(c.clearing_date)}: ${eur(c.amount)}${c.match_score != null ? ` · Score ${c.match_score}` : ''}</span>
                            <button type="button" data-inv-unclr="${esc(c.id)}" data-inv-id="${esc(inv.id)}" class="text-rose-400 hover:text-rose-300 underline" title="Ausgleich lösen">Lösen</button>
                          </span>`).join('')}
                      </div>` : ''}
                  </div>
                </div>`;
            }).join('')}
          </div>`}
      </div>`;
  }

  function renderClearingModal() {
    if (!clearingModalInvoice) return '';
    const inv = clearingModalInvoice;
    const payAccs = getPaymentAccounts();
    const todayIso = new Date().toISOString().slice(0, 10);
    return `
      <div id="inv-clr-modal" class="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
        <div class="stash-card rounded-2xl max-w-md w-full p-5 space-y-4 border border-zinc-700">
          <div class="flex items-start justify-between gap-2">
            <div>
              <h3 class="font-medium text-zinc-100">Rechnung ausgleichen</h3>
              <p class="text-xs text-zinc-400">${esc(inv.vendor_name)}${inv.invoice_number ? ` · #${esc(inv.invoice_number)}` : ''} · Offen: <b class="text-amber-300">${eur(inv.open_amount)}</b></p>
            </div>
            <button type="button" id="inv-clr-close" class="text-zinc-400 hover:text-zinc-200 text-lg leading-none">×</button>
          </div>
          <div class="space-y-3">
            <div class="block text-xs text-zinc-400 space-y-1">
              <span class="block">Zahlungskonto</span>
              <div id="inv-clr-acc-slot" class="min-w-0"></div>
            </div>
            <div class="grid grid-cols-2 gap-2.5">
              <label class="text-xs text-zinc-400">Zahlungsdatum
                <input id="inv-clr-date" type="date" value="${todayIso}" class="${INPUT} w-full mt-1 text-sm text-zinc-100">
              </label>
              <label class="text-xs text-zinc-400">Betrag (Teilzahlung möglich)
                <input id="inv-clr-amt" type="number" step="0.01" min="0.01" value="${esc(inv.open_amount)}" class="${INPUT} w-full mt-1 text-sm text-zinc-100 font-mono">
              </label>
            </div>
            <label class="block text-xs text-zinc-400">Notiz (optional)
              <input id="inv-clr-note" type="text" placeholder="z. B. Überweisung" class="${INPUT} w-full mt-1 text-sm text-zinc-100">
            </label>
          </div>
          <div class="flex justify-end gap-2 pt-1">
            <button type="button" id="inv-clr-cancel" class="px-3 py-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-300">Abbrechen</button>
            <button type="button" id="inv-clr-submit" class="${BTN}">Zahlung buchen &amp; ausgleichen</button>
          </div>
        </div>
      </div>`;
  }

  async function handleInvoiceFile(file) {
    if (!file) return;
    const statusBox = $('inv-extract-status');
    const setStatus = (msg) => {
      if (!statusBox) return;
      statusBox.classList.remove('hidden');
      statusBox.innerHTML = `<span class="inline-block w-2 h-2 rounded-full bg-emerald-400 animate-pulse mr-2"></span>${esc(msg)}`;
    };

    try {
      let images = [];
      let pageInfo = null;
      if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
        setStatus(`Lade PDF „${file.name}“…`);
        const rendered = await renderPdfPagesForVision(file, ({ step, total, pageNum, totalPages }) => {
          setStatus(`Rendere PDF-Seite ${pageNum}/${totalPages} (${step}/${total})…`);
        });
        images = rendered.images;
        pageInfo = rendered.pageInfo;
      } else {
        setStatus(`Lese Foto „${file.name}“…`);
        const img = await fileToBase64(file);
        images = [{ pageNum: 1, ...img }];
      }

      const fileHash = await computeFileHash(file);
      setStatus(`Analysiere ${images.length} Seite(n) mit Gemini Vision…`);
      const data = await callGeminiInvoiceVision({
        images,
        accounts: ctx.accounts || [],
        costObjects,
        pageInfo
      });
      ensureSplitsInitialized(data);
      reviewDraft = { file, fileHash, images, pageInfo, previewIdx: 0, data };
      render();
    } catch (e) {
      if (statusBox) {
        statusBox.classList.remove('hidden');
        statusBox.innerHTML = `<span class="text-amber-300">${esc(e.message || e)}</span>`;
      } else {
        toast(e.message || e);
      }
    }
  }

  function bindEvents() {
    const dz = $('inv-dropzone');
    const captureInvoiceFrom = (source) => {
      triggerCaptureInput(source, {
        allowPdf: true,
        onFile: ({ file }) => { void handleInvoiceFile(file); },
        onError: (msg) => toast(msg)
      });
    };

    if (dz) {
      dz.onclick = async (e) => {
        if (e.target.closest('button')) return;
        const picked = await openCaptureSourceDialog({
          title: 'Eingangsrechnung erfassen',
          subtitle: 'Foto mit Kamera aufnehmen, aus Galerie wählen oder PDF/Scan hochladen.',
          allowPdf: true
        });
        if (picked?.file) await handleInvoiceFile(picked.file);
      };
      dz.ondragover = (e) => { e.preventDefault(); dz.classList.add('border-emerald-500'); };
      dz.ondragleave = () => dz.classList.remove('border-emerald-500');
      dz.ondrop = async (e) => {
        e.preventDefault();
        dz.classList.remove('border-emerald-500');
        const f = e.dataTransfer?.files?.[0];
        if (!f) return;
        const v = validateCaptureFile(f, { allowPdf: true });
        if (!v.ok) { toast(v.error); return; }
        await handleInvoiceFile(f);
      };
    }
    if ($('inv-btn-camera')) $('inv-btn-camera').onclick = () => captureInvoiceFrom('camera');
    if ($('inv-btn-gallery')) $('inv-btn-gallery').onclick = () => captureInvoiceFrom('gallery');
    if ($('inv-btn-files')) $('inv-btn-files').onclick = () => captureInvoiceFrom('document');

    if ($('inv-manual-btn')) {
      $('inv-manual-btn').onclick = () => {
        reviewDraft = {
          file: null,
          images: [],
          pageInfo: null,
          previewIdx: 0,
          data: {
            vendor_name: '',
            vendor_iban: '',
            payment_reference: '',
            invoice_number: '',
            invoice_date: new Date().toISOString().slice(0, 10),
            due_date: '',
            total_amount: null,
            currency: 'EUR',
            tax_amount: null,
            suggested_gl_account: '',
            suggested_cost_center: '',
            suggested_internal_order: '',
            line_items: [],
            confidence: 1,
            notes: '',
            splits: [{ glAccountId: '', amount: '', costCenterCode: '', internalOrderCode: '', description: '' }]
          }
        };
        render();
      };
    }

    if ($('inv-review-cancel')) {
      $('inv-review-cancel').onclick = () => { closePicker(); newIoOpen = false; reviewDraft = null; render(); };
    }
    if ($('inv-page-prev')) {
      $('inv-page-prev').onclick = () => { snapshotReviewDraft(); if (reviewDraft && reviewDraft.previewIdx > 0) { reviewDraft.previewIdx--; render(); } };
    }
    if ($('inv-page-next')) {
      $('inv-page-next').onclick = () => { snapshotReviewDraft(); if (reviewDraft && reviewDraft.previewIdx < reviewDraft.images.length - 1) { reviewDraft.previewIdx++; render(); } };
    }

    // Custom Dark-Theme Pickers & Live-Events für Kontierungspositionen (Splits)
    if (reviewDraft?.data) {
      const d = reviewDraft.data;
      const splits = ensureSplitsInitialized(d);
      const glOpts = buildGlPickerOptions();

      const totalInput = $('inv-f-total');
      if (totalInput) {
        totalInput.addEventListener('input', () => {
          const prevTotal = d.total_amount;
          const nextTotal = totalInput.value === '' ? null : Number(totalInput.value);
          d.total_amount = nextTotal;
          // Bei nur 1 Zeile automatisch synchron halten, solange sie leer ist oder dem alten Kopfbetrag entsprach
          if (splits.length === 1 && nextTotal != null && Number.isFinite(nextTotal) && nextTotal > 0) {
            const curAmt = splits[0].amount;
            const matchesPrev = curAmt === '' || curAmt == null || (prevTotal != null && Math.abs(Number(curAmt) - Number(prevTotal)) < 0.005);
            if (matchesPrev) {
              splits[0].amount = nextTotal;
              const amtEl = document.querySelector('[data-inv-split-amount="0"]');
              if (amtEl) amtEl.value = totalInput.value;
            }
          }
          updateSplitSummaryUi();
        });
      }

      const mountRowCoPickers = (idx) => {
        const sp = splits[idx];
        if (!sp) return;
        const ccSlot = $(`inv-sp-cc-slot-${idx}`);
        const ioSlot = $(`inv-sp-io-slot-${idx}`);
        if (ccSlot) {
          const ccPicker = makePicker({
            id: `inv-sp-cc-${idx}`,
            options: buildCostCenterPickerOptions(sp.costCenterCode || ''),
            value: sp.costCenterCode || '',
            placeholder: 'Keine Kostenstelle',
            surfaceCls: 'bg-zinc-950 border-zinc-800 hover:border-zinc-600 px-2.5 py-2 rounded-lg',
            btnCls: 'text-xs text-zinc-100'
          });
          ccPicker.querySelector('input')?.addEventListener('change', (ev) => {
            sp.costCenterCode = ev.target.value;
            if (sp.internalOrderCode && sp.costCenterCode) {
              const curIo = costObjects.find((c) => c.type === 'INTERNAL_ORDER' && c.code === sp.internalOrderCode);
              const parentCc = costObjects.find((c) => c.type === 'COST_CENTER' && c.code === sp.costCenterCode);
              if (curIo && parentCc && curIo.parent_cost_object_id !== parentCc.id) {
                sp.internalOrderCode = '';
              }
            }
            syncLegacyFieldsFromFirstSplit(d);
            mountRowCoPickers(idx);
          });
          ccSlot.replaceChildren(ccPicker);
        }
        if (ioSlot) {
          const ioPicker = makePicker({
            id: `inv-sp-io-${idx}`,
            options: buildInternalOrderPickerOptions(sp.internalOrderCode || '', sp.costCenterCode || ''),
            value: sp.internalOrderCode || '',
            placeholder: 'Kein Innenauftrag',
            surfaceCls: 'bg-zinc-950 border-zinc-800 hover:border-zinc-600 px-2.5 py-2 rounded-lg',
            btnCls: 'text-xs text-zinc-100'
          });
          ioPicker.querySelector('input')?.addEventListener('change', (ev) => {
            sp.internalOrderCode = ev.target.value;
            if (sp.internalOrderCode) {
              const ioObj = costObjects.find((c) => c.type === 'INTERNAL_ORDER' && c.code === sp.internalOrderCode);
              const pCc = ioObj?.parent_cost_object_id
                ? costObjects.find((c) => c.type === 'COST_CENTER' && c.id === ioObj.parent_cost_object_id)
                : null;
              if (pCc) sp.costCenterCode = pCc.code;
            }
            syncLegacyFieldsFromFirstSplit(d);
            mountRowCoPickers(idx);
          });
          ioSlot.replaceChildren(ioPicker);
        }
      };

      splits.forEach((sp, idx) => {
        const glSlot = $(`inv-sp-gl-slot-${idx}`);
        if (glSlot) {
          const glPicker = makePicker({
            id: `inv-sp-gl-${idx}`,
            options: glOpts,
            value: sp.glAccountId ? String(sp.glAccountId) : '',
            placeholder: 'Sachkonto wählen…',
            surfaceCls: 'bg-zinc-950 border-zinc-800 hover:border-zinc-600 px-2.5 py-2 rounded-lg',
            btnCls: 'text-xs text-zinc-100'
          });
          glPicker.querySelector('input')?.addEventListener('change', (ev) => {
            sp.glAccountId = ev.target.value;
            syncLegacyFieldsFromFirstSplit(d);
            updateSplitSummaryUi();
          });
          glSlot.replaceChildren(glPicker);
        }
        mountRowCoPickers(idx);
      });

      document.querySelectorAll('[data-inv-split-amount]').forEach((inp) => {
        inp.addEventListener('input', () => {
          const idx = Number(inp.dataset.invSplitAmount);
          if (!splits[idx]) return;
          splits[idx].amount = inp.value === '' ? '' : Number(inp.value);
          updateSplitSummaryUi();
        });
      });

      document.querySelectorAll('[data-inv-split-note]').forEach((inp) => {
        inp.addEventListener('input', () => {
          const idx = Number(inp.dataset.invSplitNote);
          if (!splits[idx]) return;
          splits[idx].description = inp.value;
        });
      });

      if ($('inv-split-add')) {
        $('inv-split-add').onclick = () => {
          snapshotReviewDraft();
          splits.push({ glAccountId: '', amount: '', costCenterCode: '', internalOrderCode: '', description: '' });
          render();
        };
      }

      document.querySelectorAll('[data-inv-split-del]').forEach((btn) => {
        btn.onclick = () => {
          snapshotReviewDraft();
          const idx = Number(btn.dataset.invSplitDel);
          if (splits.length <= 1 || !Number.isInteger(idx)) return;
          splits.splice(idx, 1);
          if (newIoTargetIdx >= splits.length) newIoTargetIdx = splits.length - 1;
          syncLegacyFieldsFromFirstSplit(d);
          render();
        };
      });

      if ($('inv-split-fill-rest')) {
        $('inv-split-fill-rest').onclick = () => {
          snapshotReviewDraft();
          const status = window.FinInvoices.calcInvoiceSplitStatus(d.total_amount, splits);
          if (!(status.total > 0) || status.balanced) return;
          const emptyIdx = splits.findIndex((sp) => sp.amount === '' || sp.amount == null || !(Number(sp.amount) > 0));
          const targetIdx = emptyIdx >= 0 ? emptyIdx : splits.length - 1;
          const current = emptyIdx >= 0 ? 0 : (Number(splits[targetIdx].amount) || 0);
          const next = Math.round((current + status.diff) * 100) / 100;
          if (next <= 0) {
            return toast('Restbetrag kann nicht auf diese Zeile übernommen werden (Betrag wäre ≤ 0).');
          }
          splits[targetIdx].amount = next;
          render();
        };
      }

      updateSplitSummaryUi();
    }

    // Inline „+ Neuer Innenauftrag“ Formular in der Bonfoto-Kontierung
    if ($('inv-new-io-toggle')) {
      $('inv-new-io-toggle').onclick = () => {
        if (newIoOpen) {
          snapshotReviewDraft();
          newIoOpen = false;
          render();
        } else {
          openNewIoPanel(newIoTargetIdx);
        }
      };
    }
    if ($('inv-nio-cancel')) {
      $('inv-nio-cancel').onclick = () => {
        snapshotReviewDraft();
        newIoOpen = false;
        render();
      };
    }
    const nioCcSlot = $('inv-nio-cc-slot');
    if (nioCcSlot) {
      const ccOpts = [{ value: '', label: 'Kostenstelle wählen (Pflicht)…' }].concat(
        costObjects
          .filter((c) => c.type === 'COST_CENTER' && c.status !== 'CLOSED')
          .map((c) => ({ value: c.id, label: `${c.code} · ${c.name}`, search: `${c.code} ${c.name}` }))
      );
      const nioCcPicker = makePicker({
        id: 'inv-nio-cc',
        options: ccOpts,
        value: newIoDraft.parentCcId || '',
        placeholder: 'Kostenstelle wählen (Pflicht)…',
        surfaceCls: 'bg-zinc-900 border-zinc-700 hover:border-zinc-500 px-3 py-2 rounded-lg',
        btnCls: 'text-xs text-zinc-100'
      });
      nioCcPicker.querySelector('input')?.addEventListener('change', (ev) => {
        newIoDraft.parentCcId = ev.target.value;
      });
      nioCcSlot.replaceChildren(nioCcPicker);
    }
    if ($('inv-nio-save')) {
      $('inv-nio-save').onclick = async () => {
        if (newIoSaving) return;
        snapshotReviewDraft();
        const code = $('inv-nio-code')?.value.trim() || '';
        const name = $('inv-nio-name')?.value.trim() || '';
        const parentCcId = $('inv-nio-cc')?.value.trim() || newIoDraft.parentCcId || '';
        const yearRaw = $('inv-nio-year')?.value.trim() || '';
        const monthRaw = $('inv-nio-month')?.value.trim() || '';
        newIoDraft = { code, name, parentCcId, periodYear: yearRaw, periodMonth: monthRaw };

        const check = window.FinInvoices.validateNewInternalOrder({
          code,
          name,
          parentCostCenterId: parentCcId,
          costObjects
        });
        if (!check.ok) return toast(check.error);

        const payload = {
          code: check.code,
          name: check.name,
          type: 'INTERNAL_ORDER',
          status: 'ACTIVE',
          parent_cost_object_id: check.parentCostCenter.id
        };
        if (yearRaw && Number.isInteger(Number(yearRaw))) payload.period_year = Number(yearRaw);
        if (monthRaw && Number.isInteger(Number(monthRaw))) payload.period_month = Number(monthRaw);

        newIoSaving = true;
        const btn = $('inv-nio-save');
        if (btn) { btn.disabled = true; btn.textContent = 'Speichere…'; }
        try {
          const { data: saved, error } = await callWithRetry(
            () => sb.from('fin_cost_objects').insert(payload).select().single(),
            { timeoutMs: 12000, retries: 0, label: 'Innenauftrag anlegen' }
          );
          if (error) {
            if (error.code === '23505') return toast(`Innenauftrag ${check.code} existiert bereits.`);
            throw error;
          }
          costObjects = [...costObjects, saved].sort((a, b) => String(a.code).localeCompare(String(b.code)));
          if (reviewDraft?.data) {
            const splits = ensureSplitsInitialized(reviewDraft.data);
            const tIdx = Number.isInteger(newIoTargetIdx) && splits[newIoTargetIdx] ? newIoTargetIdx : 0;
            splits[tIdx].internalOrderCode = saved.code;
            splits[tIdx].costCenterCode = check.parentCostCenter.code;
            syncLegacyFieldsFromFirstSplit(reviewDraft.data);
          }
          newIoOpen = false;
          toast(`Innenauftrag ${saved.code} · ${saved.name} angelegt & vorausgewählt.`);
          render();
        } catch (err) {
          toast(`Innenauftrag konnte nicht angelegt werden: ${err.message || err}`);
        } finally {
          newIoSaving = false;
          if ($('inv-nio-save')) {
            $('inv-nio-save').disabled = false;
            $('inv-nio-save').textContent = 'Innenauftrag anlegen & wählen';
          }
        }
      };
    }

    if ($('inv-book-btn')) {
      $('inv-book-btn').onclick = async (e) => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        if (bookingInFlight) return;
        const btn = $('inv-book-btn');
        snapshotReviewDraft();
        const vendorName = $('inv-f-vendor').value.trim();
        const invoiceDate = $('inv-f-date').value;
        const totalAmount = Number($('inv-f-total').value);
        const splitCheck = window.FinInvoices.validateInvoiceSplits({
          totalAmount,
          splits: reviewDraft?.data?.splits || [],
          accounts: ctx.accounts || []
        });
        if (!vendorName) return toast('Bitte einen Lieferanten angeben.');
        if (!invoiceDate) return toast('Bitte ein Rechnungsdatum angeben.');
        if (!splitCheck.ok) return toast(splitCheck.errors[0] || 'Bitte Kontierungspositionen prüfen.');
        const bookingSplits = splitCheck.normalizedSplits.map((sp) => ({
          glAccountId: sp.glAccountId,
          amount: sp.amount,
          costObjectId: findCostObjectId(sp.costCenterCode, sp.internalOrderCode),
          description: sp.description || ''
        }));

        bookingInFlight = true;
        btn.disabled = true;
        btn.textContent = 'Prüfe…';
        try {
          const invNumber = $('inv-f-number').value.trim() || null;
          const draftHash = String(reviewDraft?.fileHash || '').trim().toLowerCase();
          const dup = invoices.find((i) => {
            if (i.clearing_status === 'reversed') return false;
            const existingHash = String(i.dms_ref?.fileHash || i.file_hash || '').trim().toLowerCase();
            if (draftHash && existingHash && draftHash === existingHash) return true;
            return Math.abs(Number(i.total_amount) - totalAmount) <= 0.01 &&
              (
                (invNumber && i.invoice_number && String(i.invoice_number).trim().toLowerCase() === invNumber.toLowerCase()) ||
                (String(i.vendor_name || '').trim().toLowerCase() === vendorName.toLowerCase() && i.invoice_date === invoiceDate)
              );
          });
          if (dup) {
            const proceed = await confirmDialog({
              title: 'Mögliche doppelte Rechnung',
              message: `Eine Rechnung von „${dup.vendor_name}“${dup.invoice_number ? ` (#${dup.invoice_number})` : ''} über ${eur(dup.total_amount)} wurde bereits gebucht${draftHash && dup.dms_ref?.fileHash === draftHash ? ' (identische Belegdatei erkannt)' : ''}. Trotzdem erneut buchen?`,
              confirmLabel: 'Trotzdem buchen',
              danger: true
            });
            if (!proceed) return;
          }

          btn.textContent = 'Buche…';
          let dmsRef = null;
          if (reviewDraft?.file) {
            try {
              dmsRef = await uploadDmsFile(sb, reviewDraft.file, { dateStr: invoiceDate, fileHash: draftHash });
            } catch (dmsErr) {
              const continueWithoutDms = await confirmDialog({
                title: 'Storage-Upload fehlgeschlagen',
                message: `${dmsErr.message || dmsErr}\n\nSoll die Eingangsrechnung trotzdem ohne verknüpften Beleg gebucht werden?`,
                confirmLabel: 'Ohne Beleg buchen',
                danger: true
              });
              if (!continueWithoutDms) return;
            }
          }
          const payableAccountId = window.FinInvoices.resolvePayableAccountId(ctx.accounts || []);
          await ledger.postInvoiceDocument({
            vendorName,
            vendorIban: window.FinInvoices.normalizeIban($('inv-f-iban').value),
            paymentReference: $('inv-f-ref').value.trim() || null,
            invoiceNumber: $('inv-f-number').value.trim() || null,
            invoiceDate,
            dueDate: $('inv-f-due').value || null,
            totalAmount,
            currency: $('inv-f-cur').value.trim() || 'EUR',
            taxAmount: $('inv-f-tax').value ? Number($('inv-f-tax').value) : null,
            glAccountId: bookingSplits[0].glAccountId,
            payableAccountId,
            costObjectId: bookingSplits[0].costObjectId,
            splits: bookingSplits,
            lineItems: reviewDraft?.data?.line_items || [],
            confidence: reviewDraft?.data?.confidence ?? null,
            notes: $('inv-f-notes').value.trim() || null,
            dmsRef
          });
          reviewDraft = null;
          toast(dmsRef ? 'Eingangsrechnung inkl. DMS-Beleg gebucht.' : 'Eingangsrechnung ohne Beleg-Anhang gebucht.');
          await loadInvoicesAndCostObjects();
          if (typeof refreshOpenBadge === 'function') refreshOpenBadge();
          render();
        } catch (e) {
          toast(`Fehler beim Buchen: ${e.message || e}`);
        } finally {
          bookingInFlight = false;
          if ($('inv-book-btn')) {
            $('inv-book-btn').textContent = 'Als Verbindlichkeit buchen';
            updateSplitSummaryUi();
          }
        }
      };
    }

    const persistInvoiceDmsRef = async (inv, ref) => {
      const { error: invErr } = await callWithRetry(
        () => sb.from('fin_invoices').update({ dms_ref: ref, updated_at: new Date().toISOString() }).eq('id', inv.id),
        { timeoutMs: 12000, retries: 1, label: 'DMS-Referenz auf Rechnung speichern' }
      );
      if (invErr) throw invErr;
      if (inv.document_id && typeof ledger.updateDocumentDmsRef === 'function') {
        await ledger.updateDocumentDmsRef(inv.document_id, ref).catch(() => {});
      }
      inv.dms_ref = ref;
    };

    const attachInvoiceDmsWithDialog = async (inv) => {
      if (!inv) return;
      const title = `${inv.vendor_name || 'Rechnung'}${inv.invoice_number ? ` · #${inv.invoice_number}` : ''}`;
      const picked = await openCaptureSourceDialog({
        title: `Beleg zuordnen: ${title}`,
        subtitle: 'Kamera, Galerie / Fotos oder Dokument (PDF / Scan) für Supabase Storage wählen.',
        allowPdf: true
      });
      if (!picked?.file) return;
      try {
        const fileHash = picked.fileHash || await computeFileHash(picked.file);
        const ref = await uploadDmsFile(sb, picked.file, { docId: inv.document_id || inv.id, dateStr: inv.invoice_date, fileHash });
        await persistInvoiceDmsRef(inv, ref);
        toast('Beleg in Supabase Storage gespeichert & verknüpft.');
        render();
        await openDmsPreviewModal(ref, { sb, title });
      } catch (err) {
        toast(`Beleg-Upload fehlgeschlagen: ${err.message || err}`);
      }
    };

    document.querySelectorAll('[data-inv-attach]').forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const inv = invoices.find((i) => i.id === btn.dataset.invAttach);
        void attachInvoiceDmsWithDialog(inv);
      };
    });

    document.querySelectorAll('[data-inv-filter]').forEach((btn) => {
      btn.onclick = () => { statusFilter = btn.dataset.invFilter; render(); };
    });

    document.querySelectorAll('[data-inv-dms]').forEach((btn) => {
      btn.onclick = async (e) => {
        e.stopPropagation();
        const inv = invoices.find((i) => i.id === btn.dataset.invDms);
        if (!inv) return;
        const title = `${inv.vendor_name || 'Rechnung'}${inv.invoice_number ? ` · #${inv.invoice_number}` : ''}`;
        if (isValidDmsRef(inv.dms_ref)) {
          try {
            await openDmsPreviewModal(inv.dms_ref, { sb, title });
          } catch (err) {
            toast(err.message || err);
          }
          return;
        }
        // Best-Effort-Lookup für Bestandsdaten ohne dms_ref in Supabase Storage
        try {
          const found = await lookupDmsRefInStorage(sb, {
            invoiceNumber: inv.invoice_number,
            dateStr: inv.invoice_date,
            docId: inv.document_id || inv.id,
            fileHash: inv.file_hash || ''
          });
          if (found) {
            await persistInvoiceDmsRef(inv, found);
            toast('Beleg im Supabase Storage wiedergefunden & verknüpft.');
            render();
            await openDmsPreviewModal(found, { sb, title });
            return;
          }
        } catch {}
        const wantUpload = await confirmDialog({
          title: 'Kein Storage-Beleg verknüpft',
          message: `Für „${title}“ liegt keine Verknüpfung im Bucket „${getDmsBucket()}“ vor.\n\nMöchtest du jetzt ein Belegfoto oder PDF hochladen und verknüpfen?`,
          confirmLabel: 'Beleg hochladen / zuordnen',
          danger: false
        });
        if (wantUpload) {
          await attachInvoiceDmsWithDialog(inv);
        }
      };
    });

    document.querySelectorAll('[data-inv-dup-rev]').forEach((btn) => {
      btn.onclick = async () => {
        const inv = invoices.find((i) => i.id === btn.dataset.invDupRev);
        if (!inv) return;
        const ok = await confirmDialog({
          title: 'Duplikat stornieren?',
          message: `Der doppelte Posten „${inv.vendor_name}“${inv.invoice_number ? ` (#${inv.invoice_number})` : ''} über ${eur(inv.total_amount)} wird auditierbar storniert (kein Löschen). Bitte stelle sicher, dass es sich nicht um eine offene Teilrechnung handelt.`,
          confirmLabel: 'Duplikat stornieren',
          danger: true
        });
        if (!ok) return;
        try {
          await ledger.reverseInvoice({ invoice: inv });
          toast('Duplikat storniert.');
          await loadInvoicesAndCostObjects();
          render();
        } catch (e) {
          toast(`Fehler beim Stornieren: ${e.message || e}`);
        }
      };
    });

    document.querySelectorAll('[data-inv-dup-merge]').forEach((btn) => {
      btn.onclick = async () => {
        const groups = window.FinInvoices?.findDuplicateInvoiceGroups
          ? window.FinInvoices.findDuplicateInvoiceGroups(invoices)
          : [];
        const g = groups[Number(btn.dataset.invDupMerge)];
        if (!g || !g.dmsSource) return;
        const dup = g.duplicates.find((d) => d.clearing_status === 'open');
        if (!dup) return toast('Kein offenes Duplikat zum Stornieren vorhanden.');
        const ok = await confirmDialog({
          title: 'Beleg zusammenführen & Duplikat stornieren?',
          message: `Die Storage-Referenz wird auf „${g.keeper.vendor_name}“${g.keeper.invoice_number ? ` (#${g.keeper.invoice_number})` : ''} übernommen (Datei bleibt erhalten) und das offene Duplikat wird auditierbar storniert.`,
          confirmLabel: 'Zusammenführen & stornieren',
          danger: true
        });
        if (!ok) return;
        try {
          await persistInvoiceDmsRef(g.keeper, g.dmsSource.dms_ref);
          await ledger.reverseInvoice({ invoice: dup });
          toast('Beleg zusammengeführt & Duplikat storniert.');
          await loadInvoicesAndCostObjects();
          render();
        } catch (e) {
          toast(`Fehler beim Zusammenführen: ${e.message || e}`);
        }
      };
    });

    document.querySelectorAll('[data-inv-clear]').forEach((btn) => {
      btn.onclick = () => {
        clearingModalInvoice = invoices.find((i) => i.id === btn.dataset.invClear) || null;
        render();
      };
    });

    document.querySelectorAll('[data-inv-rev]').forEach((btn) => {
      btn.onclick = async () => {
        const inv = invoices.find((i) => i.id === btn.dataset.invRev);
        if (!inv) return;
        const ok = await confirmDialog({
          title: 'Rechnung stornieren?',
          message: `Die offene Rechnung „${inv.vendor_name}“${inv.invoice_number ? ` (#${inv.invoice_number})` : ''} über ${eur(inv.total_amount)} wird inkl. Hauptbuch-Beleg storniert.`,
          confirmLabel: 'Stornieren',
          danger: true
        });
        if (!ok) return;
        try {
          await ledger.reverseInvoice({ invoice: inv });
          toast('Eingangsrechnung storniert.');
          await loadInvoicesAndCostObjects();
          render();
        } catch (e) {
          toast(`Fehler beim Stornieren: ${e.message || e}`);
        }
      };
    });

    document.querySelectorAll('[data-inv-unclr]').forEach((btn) => {
      btn.onclick = async () => {
        const inv = invoices.find((i) => i.id === btn.dataset.invId);
        const clrs = clearingsByInvoice.get(btn.dataset.invId) || [];
        const clr = clrs.find((c) => c.id === btn.dataset.invUnclr);
        if (!inv || !clr) return;
        const ok = await confirmDialog({
          title: 'Ausgleich lösen?',
          message: `Der Zahlungsausgleich über ${eur(clr.amount)} wird storniert und der offene Rechnungsbetrag wiederhergestellt.`,
          confirmLabel: 'Ausgleich lösen',
          danger: true
        });
        if (!ok) return;
        try {
          await ledger.reverseInvoiceClearing({ clearing: clr, invoice: inv });
          toast('Ausgleich storniert – Rechnung wieder offen.');
          await loadInvoicesAndCostObjects();
          render();
        } catch (e) {
          toast(`Fehler beim Lösen: ${e.message || e}`);
        }
      };
    });

    const clrAccSlot = $('inv-clr-acc-slot');
    if (clrAccSlot && clearingModalInvoice) {
      const payAccs = getPaymentAccounts();
      const clrPicker = makePicker({
        id: 'inv-clr-acc',
        options: payAccs.map((a) => ({ value: String(a.id), label: `${a.id} · ${a.name}`, search: `${a.id} ${a.name}` })),
        value: payAccs[0] ? String(payAccs[0].id) : '',
        placeholder: 'Zahlungskonto wählen…',
        surfaceCls: 'bg-zinc-950 border-zinc-800 hover:border-zinc-600 px-3 py-2 rounded-lg',
        btnCls: 'text-sm text-zinc-100'
      });
      clrAccSlot.replaceChildren(clrPicker);
    }
    if ($('inv-clr-close')) $('inv-clr-close').onclick = () => { closePicker(); clearingModalInvoice = null; render(); };
    if ($('inv-clr-cancel')) $('inv-clr-cancel').onclick = () => { closePicker(); clearingModalInvoice = null; render(); };
    if ($('inv-clr-submit') && clearingModalInvoice) {
      $('inv-clr-submit').onclick = async (e) => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        if (clearingInFlight) return;
        const btn = $('inv-clr-submit');
        const bankAccountId = $('inv-clr-acc').value;
        const clearingDate = $('inv-clr-date').value;
        const amount = Number($('inv-clr-amt').value);
        const notes = $('inv-clr-note').value.trim() || null;
        if (!bankAccountId) return toast('Bitte ein Zahlungskonto wählen.');
        if (!clearingDate) return toast('Bitte ein Zahlungsdatum angeben.');
        if (!(amount > 0)) return toast('Bitte einen Betrag > 0 eingeben.');

        clearingInFlight = true;
        btn.disabled = true;
        btn.textContent = 'Buche…';
        try {
          await ledger.clearInvoiceWithPayment({
            invoice: clearingModalInvoice,
            bankAccountId,
            amount,
            clearingDate,
            notes
          });
          clearingModalInvoice = null;
          toast('Zahlung gebucht & Rechnung ausgeglichen.');
          await loadInvoicesAndCostObjects();
          render();
        } catch (e) {
          toast(`Fehler beim Ausgleichen: ${e.message || e}`);
        } finally {
          clearingInFlight = false;
          if ($('inv-clr-submit')) {
            $('inv-clr-submit').disabled = false;
            $('inv-clr-submit').textContent = 'Zahlung buchen & ausgleichen';
          }
        }
      };
    }
  }

  function render() {
    const root = $('tab-content');
    if (!root) return;
    if (tableMissing) {
      root.innerHTML = `<div class="${CARD} border-amber-500/40 text-amber-200 text-sm space-y-2">
        <div class="font-medium">Datenbank-Migration fehlt</div>
        <p class="text-xs text-zinc-400">Bitte führe <code class="text-amber-300">supabase/migrations/20261215_invoices_ap.sql</code> im Supabase SQL-Editor aus, um <code class="text-amber-300">fin_invoices</code> und <code class="text-amber-300">fin_invoice_clearings</code> anzulegen.</p>
      </div>`;
      return;
    }

    root.innerHTML = `
      <div class="space-y-4">
        <div class="${CARD} space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 class="font-medium text-zinc-100">Eingangsrechnung erfassen</h2>
              <p class="text-xs text-zinc-400">Foto oder (mehrseitiges) PDF per Gemini Vision auslesen, prüfen und als Verbindlichkeit buchen.</p>
            </div>
            <button type="button" id="inv-manual-btn" class="text-xs px-3 py-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700">Manuell erfassen</button>
          </div>
          <div id="inv-dropzone" class="border-2 border-dashed border-zinc-700 hover:border-emerald-500/70 bg-zinc-950/60 rounded-xl p-5 text-center cursor-pointer transition space-y-3">
            <div>
              <div class="text-sm font-medium text-zinc-200">Rechnungsfoto oder PDF hier ablegen oder Quelle wählen</div>
              <div class="text-xs text-zinc-500 mt-1">Kamera, Galerie/Fotos oder Dokument/PDF (JPEG, PNG, WebP, HEIC, PDF)</div>
            </div>
            <div class="flex flex-wrap justify-center gap-2">
              <button type="button" id="inv-btn-camera" class="min-h-[44px] px-3.5 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-zinc-700 text-xs font-medium">📷 Kamera</button>
              <button type="button" id="inv-btn-gallery" class="min-h-[44px] px-3.5 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-zinc-700 text-xs font-medium">🖼 Galerie / Fotos</button>
              <button type="button" id="inv-btn-files" class="min-h-[44px] px-3.5 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 text-xs font-medium">📁 Dokument / PDF</button>
            </div>
          </div>
          <div id="inv-extract-status" class="hidden text-xs text-zinc-300 flex items-center"></div>
        </div>
        ${renderReviewCard()}
        ${renderInvoiceList()}
      </div>
      ${renderClearingModal()}`;

    bindEvents();
  }

  async function mount() {
    const root = $('tab-content');
    if (root) root.innerHTML = `<div class="${CARD} text-sm text-zinc-400">Lade Eingangsrechnungen…</div>`;
    await loadInvoicesAndCostObjects();
    render();
  }

  return { mount, render };
}
