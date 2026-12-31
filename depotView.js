// depotView.js – Erweiterter Depot-Tab (#depot) mit Nebenbuch, DKB-PDF-Importer, Marktwert-Pflege & optionaler ETF-Kursabfrage
import { QUOTE_PROVIDERS, loadQuoteConfig, saveQuoteConfig, fetchLiveQuotes } from './portfolioPrices.js?v=20261231-012';
import { confirmDialog } from './confirmDialog.js?v=20261231-012';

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

async function extractPdfText(arrayBuffer) {
  const pdfjs = await loadPdfJs();
  if (window.FinPayslip?.extractPdfText) {
    return window.FinPayslip.extractPdfText(arrayBuffer, pdfjs);
  }
  const doc = await pdfjs.getDocument({ data: arrayBuffer }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const rows = [];
    for (const item of content.items || []) {
      const str = String(item.str || '').trim();
      if (!str) continue;
      const x = item.transform ? item.transform[4] : 0;
      const y = item.transform ? item.transform[5] : 0;
      let row = rows.find(r => Math.abs(r.y - y) <= 2.0);
      if (!row) { row = { y, items: [] }; rows.push(row); }
      row.items.push({ x, str });
    }
    rows.sort((a, b) => b.y - a.y);
    pages.push(rows.map(r => r.items.sort((a, b) => a.x - b.x).map(it => it.str).join(' ').replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n'));
  }
  return pages.join('\n');
}

export function createDepotView(ctx) {
  const { sb, ledger, $, esc, eur, CARD, INPUT, BTN, toast, fetchAll, openDocumentInJournal, supabaseUrl, supabaseAnonKey, onBalanceChanged } = ctx;
  const FP = () => window.FinPortfolio;

  let positionsRaw = [];
  let txnsRaw = [];
  let ledger1120 = 0;
  let showTxns = false;
  let lastQuoteStatus = null; // { ok, text, details: [] }

  const fmtQty = n => Number(n || 0).toLocaleString('de-DE', { minimumFractionDigits: 0, maximumFractionDigits: 4 });
  const fmtPrice = n => (n === null || n === undefined || !Number.isFinite(Number(n)))
    ? '—'
    : Number(n).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 4 }) + ' €';
  const fmtPct = n => (n === null || n === undefined || !Number.isFinite(Number(n)))
    ? '—'
    : `${Number(n) > 0 ? '+' : ''}${Number(n).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} %`;
  const fmtShortDate = iso => {
    if (!iso) return '—';
    const d = String(iso).slice(0, 10);
    return FP()?.formatDeDate ? FP().formatDeDate(d) : d;
  };
  const fmtAgeBadge = (iso, source) => {
    if (!iso) return `<span class="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] border border-zinc-700 bg-zinc-800/70 text-zinc-400">kein Kurs</span>`;
    const datePart = fmtShortDate(iso);
    const isApi = source === 'api';
    const cls = isApi
      ? 'border-sky-500/35 bg-sky-500/10 text-sky-300'
      : 'border-zinc-700 bg-zinc-800/70 text-zinc-400';
    return `<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] border ${cls}" title="Aktualisiert am ${esc(datePart)} (${isApi ? 'API' : 'manuell'})">${isApi ? 'API' : 'manuell'} · ${esc(datePart)}</span>`;
  };

  function removeModal(id) {
    document.getElementById(id)?.remove();
  }

  function createSheetModal(id, title, bodyHtml, { wide = false } = {}) {
    removeModal(id);
    const wrap = document.createElement('div');
    wrap.id = id;
    wrap.className = 'fixed inset-0 z-[75] flex justify-center bg-black/70 backdrop-blur-sm stash-modal-backdrop';
    wrap.innerHTML = `
      <div class="stash-sheet w-full ${wide ? 'max-w-3xl' : 'max-w-xl'} max-h-[90vh] flex flex-col bg-zinc-900 border border-zinc-800 shadow-2xl shadow-black/70 overflow-hidden">
        <div class="flex items-center justify-between gap-3 px-4 py-3 border-b border-zinc-800 shrink-0">
          <h3 class="text-sm font-semibold text-zinc-100 truncate">${esc(title)}</h3>
          <button type="button" data-close-modal class="w-8 h-8 rounded-full flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition" aria-label="Schließen">✕</button>
        </div>
        <div class="p-4 overflow-y-auto flex-1 space-y-4">${bodyHtml}</div>
      </div>`;
    wrap.addEventListener('click', (e) => {
      if (e.target === wrap) removeModal(id);
    });
    wrap.querySelector('[data-close-modal]').onclick = () => removeModal(id);
    document.body.appendChild(wrap);
    return wrap;
  }

  async function loadLedger1120() {
    try {
      const docs = await fetchAll(() =>
        sb.from('fin_documents')
          .select('id, status, fin_document_items!inner ( account_id, amount )')
          .neq('status', 'reversed')
          .eq('fin_document_items.account_id', '1120')
      );
      let sum = 0;
      for (const d of docs || []) {
        for (const it of d.fin_document_items || []) {
          if (String(it.account_id) === '1120') sum += Number(it.amount || 0);
        }
      }
      return FP().round(sum, 2);
    } catch {
      return 0;
    }
  }

  async function loadDepotData() {
    const [posRes, txnRes, gl1120] = await Promise.all([
      fetchAll(() => sb.from('fin_portfolio_positions').select('*').order('isin')),
      fetchAll(() => sb.from('fin_portfolio_txns').select('*').order('trade_date', { ascending: false }).order('created_at', { ascending: false })),
      loadLedger1120()
    ]);
    positionsRaw = posRes || [];
    txnsRaw = txnRes || [];
    ledger1120 = gl1120;
  }

  async function upsertPositionStub({ isin, name, broker }) {
    const cleanIsin = String(isin || '').trim().toUpperCase();
    if (!cleanIsin) return;
    const existing = positionsRaw.find(p => String(p.isin || '').toUpperCase() === cleanIsin);
    if (existing) return;
    const { error } = await sb.from('fin_portfolio_positions').upsert({
      isin: cleanIsin,
      name: String(name || cleanIsin).trim(),
      broker: broker || 'DKB',
      currency: 'EUR',
      price_source: 'manual'
    }, { onConflict: 'user_id,isin' });
    if (error) throw error;
  }

  async function bookJournalSuggestion(suggestion, txn) {
    if (!suggestion?.canBook || !ledger || !suggestion.items?.length) return null;
    const postingDate = txn.trade_date || new Date().toISOString().slice(0, 10);
    const desc = suggestion.description || `${FP().TXN_TYPES[txn.txn_type] || txn.txn_type} ${txn.isin}`;
    const res = await ledger.postDocument({
      docType: suggestion.doc_type || 'BK',
      postingDate,
      docDate: postingDate,
      description: desc,
      source: 'portfolio_pdf',
      status: 'cleared',
      items: suggestion.items
    });
    if (typeof onBalanceChanged === 'function') onBalanceChanged();
    return res?.id || res?.doc_id || (typeof res === 'string' ? res : null);
  }

  function openManualTxnModal() {
    const today = new Date().toISOString().slice(0, 10);
    const body = `
      <form id="dep-txn-form" class="space-y-3 text-sm">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label class="block">
            <span class="text-xs text-zinc-400">Transaktionsart</span>
            <select name="txn_type" class="${INPUT} w-full mt-1 text-sm">
              <option value="buy">Kauf</option>
              <option value="sell">Verkauf</option>
              <option value="dividend">Ausschüttung / Dividende</option>
              <option value="transfer_in">Einbuchung / Übertrag</option>
              <option value="transfer_out">Ausbuchung / Übertrag</option>
            </select>
          </label>
          <label class="block">
            <span class="text-xs text-zinc-400">Broker</span>
            <select name="broker" class="${INPUT} w-full mt-1 text-sm">
              <option value="DKB">DKB</option>
              <option value="Trade Republic">Trade Republic</option>
            </select>
          </label>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <label class="block">
            <span class="text-xs text-zinc-400">ISIN</span>
            <input name="isin" required placeholder="IE00BK5BQT80" class="${INPUT} w-full mt-1 text-sm font-mono uppercase">
          </label>
          <label class="block sm:col-span-2">
            <span class="text-xs text-zinc-400">Wertpapierbezeichnung</span>
            <input name="name" required placeholder="Vanguard FTSE All-World" class="${INPUT} w-full mt-1 text-sm">
          </label>
        </div>
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <label class="block">
            <span class="text-xs text-zinc-400">Datum</span>
            <input name="trade_date" type="date" required value="${today}" class="${INPUT} w-full mt-1 text-sm">
          </label>
          <label class="block">
            <span class="text-xs text-zinc-400">Stückzahl</span>
            <input name="shares" inputmode="decimal" placeholder="10,00" class="${INPUT} w-full mt-1 text-sm font-mono text-right">
          </label>
          <label class="block">
            <span class="text-xs text-zinc-400">Kurs (€)</span>
            <input name="price_per_share" inputmode="decimal" placeholder="120,50" class="${INPUT} w-full mt-1 text-sm font-mono text-right">
          </label>
          <label class="block">
            <span class="text-xs text-zinc-400">Gebühren (€)</span>
            <input name="fees" inputmode="decimal" placeholder="1,50" class="${INPUT} w-full mt-1 text-sm font-mono text-right">
          </label>
        </div>
        <label class="block">
          <span class="text-xs text-zinc-400">Gesamtbetrag (€)</span>
          <input name="total_amount" inputmode="decimal" placeholder="Wird sonst automatisch berechnet" class="${INPUT} w-full mt-1 text-sm font-mono text-right">
        </label>
        <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-800">
          <label class="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
            <input type="checkbox" name="book_gl" class="accent-emerald-500">
            <span>Hauptbuch-Beleg vorschlagen &amp; direkt buchen</span>
          </label>
          <div class="flex gap-2">
            <button type="button" data-cancel class="px-3 py-1.5 text-xs rounded-xl border border-zinc-700 text-zinc-300 hover:bg-zinc-800">Abbrechen</button>
            <button type="submit" class="${BTN} text-xs">Speichern</button>
          </div>
        </div>
      </form>`;

    const modal = createSheetModal('depot-txn-modal', 'Depot-Transaktion erfassen', body);
    modal.querySelector('[data-cancel]').onclick = () => removeModal('depot-txn-modal');
    modal.querySelector('#dep-txn-form').onsubmit = async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.currentTarget);
      const isin = String(fd.get('isin') || '').trim().toUpperCase();
      const name = String(fd.get('name') || '').trim();
      const txn_type = String(fd.get('txn_type') || 'buy');
      const broker = String(fd.get('broker') || 'DKB');
      const trade_date = String(fd.get('trade_date') || '').trim();
      const shares = FP().parseNumber(fd.get('shares')) ?? 0;
      const price_per_share = FP().parseNumber(fd.get('price_per_share')) ?? 0;
      const fees = Math.abs(FP().parseNumber(fd.get('fees')) ?? 0);
      let total_amount = FP().parseNumber(fd.get('total_amount'));
      if (total_amount === null || total_amount === 0) {
        const gross = shares * price_per_share;
        total_amount = txn_type === 'sell' ? Math.max(0, gross - fees) : gross + fees;
      }
      total_amount = FP().round(Math.abs(total_amount), 2);

      const candidate = { isin, name, txn_type, shares, price_per_share, fees, total_amount, trade_date, broker };
      const dup = FP().findDuplicateTxn(candidate, txnsRaw);
      if (dup) {
        const proceed = await confirmDialog({
          title: 'Mögliche Dublette erkannt',
          message: `Eine identische Transaktion existiert bereits (${fmtShortDate(dup.trade_date)}, ${dup.isin}, ${fmtQty(dup.shares)} Stk., ${eur(dup.total_amount)}).\n\nTrotzdem speichern?`,
          confirmLabel: 'Trotzdem speichern',
          danger: true
        });
        if (!proceed) return;
      }

      const btn = ev.currentTarget.querySelector('button[type="submit"]');
      btn.disabled = true;
      try {
        let journal_entry_id = null;
        if (fd.get('book_gl') === 'on') {
          const suggestion = FP().suggestJournalEntry(candidate, ctx.accounts || []);
          if (suggestion.canBook) {
            journal_entry_id = await bookJournalSuggestion(suggestion, candidate);
          } else {
            toast(`Hinweis: ${suggestion.reason}`);
          }
        }
        await upsertPositionStub(candidate);
        const { error } = await sb.from('fin_portfolio_txns').insert({ ...candidate, journal_entry_id });
        if (error) throw error;
        removeModal('depot-txn-modal');
        toast(journal_entry_id ? 'Transaktion & Hauptbuch-Beleg gespeichert' : 'Transaktion gespeichert');
        await renderDepot();
      } catch (err) {
        toast('Speichern fehlgeschlagen: ' + (err.message || err));
        btn.disabled = false;
      }
    };
  }

  function openPdfPreviewModal(parsedList) {
    const items = parsedList.map((p, idx) => ({
      idx,
      selected: !FP().findDuplicateTxn(p.data, txnsRaw),
      duplicate: FP().findDuplicateTxn(p.data, txnsRaw),
      fileName: p.fileName,
      data: { ...p.data }
    }));

    const buildRowsHtml = () => items.map((it, i) => {
      const d = it.data;
      const suggestion = FP().suggestJournalEntry(d, ctx.accounts || []);
      const dupBadge = it.duplicate
        ? `<span class="px-1.5 py-0.5 rounded text-[10px] border border-amber-500/40 bg-amber-500/15 text-amber-300">Dublette</span>`
        : `<span class="px-1.5 py-0.5 rounded text-[10px] border border-emerald-500/35 bg-emerald-500/10 text-emerald-300">Neu</span>`;
      const glHint = suggestion.canBook
        ? `Hauptbuch-Vorschlag: <b>Soll ${esc(suggestion.debit)}</b> / <b>Haben ${esc(suggestion.credit)}</b> (${eur(suggestion.amount)})`
        : `${esc(suggestion.reason || '')}`;
      return `
        <div data-pdf-item="${i}" class="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3 space-y-2.5">
          <div class="flex items-center justify-between gap-2">
            <label class="inline-flex items-center gap-2 text-xs font-medium text-zinc-200 cursor-pointer min-w-0">
              <input type="checkbox" data-f="selected" ${it.selected ? 'checked' : ''} class="accent-emerald-500">
              <span class="truncate">${esc(it.fileName)}</span>
            </label>
            ${dupBadge}
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-6 gap-2 text-xs">
            <label class="col-span-1 sm:col-span-2">
              <span class="text-zinc-500">Art</span>
              <select data-f="txn_type" class="${INPUT} w-full mt-0.5 text-xs py-1.5">
                ${Object.entries(FP().TXN_TYPES).map(([k, lbl]) => `<option value="${k}" ${d.txn_type === k ? 'selected' : ''}>${esc(lbl)}</option>`).join('')}
              </select>
            </label>
            <label class="col-span-1 sm:col-span-2">
              <span class="text-zinc-500">ISIN</span>
              <input data-f="isin" value="${esc(d.isin)}" class="${INPUT} w-full mt-0.5 text-xs py-1.5 font-mono uppercase">
            </label>
            <label class="col-span-2 sm:col-span-2">
              <span class="text-zinc-500">Datum</span>
              <input data-f="trade_date" type="date" value="${esc(d.trade_date)}" class="${INPUT} w-full mt-0.5 text-xs py-1.5">
            </label>
            <label class="col-span-2 sm:col-span-3">
              <span class="text-zinc-500">Wertpapierbezeichnung</span>
              <input data-f="name" value="${esc(d.name)}" class="${INPUT} w-full mt-0.5 text-xs py-1.5">
            </label>
            <label class="col-span-1 sm:col-span-1">
              <span class="text-zinc-500">Stück</span>
              <input data-f="shares" value="${esc(String(d.shares).replace('.', ','))}" inputmode="decimal" class="${INPUT} w-full mt-0.5 text-xs py-1.5 font-mono text-right">
            </label>
            <label class="col-span-1 sm:col-span-1">
              <span class="text-zinc-500">Kurs (€)</span>
              <input data-f="price_per_share" value="${esc(String(d.price_per_share).replace('.', ','))}" inputmode="decimal" class="${INPUT} w-full mt-0.5 text-xs py-1.5 font-mono text-right">
            </label>
            <label class="col-span-2 sm:col-span-1">
              <span class="text-zinc-500">Betrag (€)</span>
              <input data-f="total_amount" value="${esc(String(d.total_amount).replace('.', ','))}" inputmode="decimal" class="${INPUT} w-full mt-0.5 text-xs py-1.5 font-mono text-right">
            </label>
          </div>
          <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400 pt-1 border-t border-zinc-800/80">
            <span>${glHint}</span>
            ${suggestion.canBook ? `
              <label class="inline-flex items-center gap-1.5 text-zinc-300 cursor-pointer">
                <input type="checkbox" data-f="book_gl" class="accent-emerald-500">
                <span>Im Hauptbuch buchen</span>
              </label>` : ''}
          </div>
        </div>`;
    }).join('');

    const body = `
      <p class="text-xs text-zinc-400">Prüfe und korrigiere die erkannten DKB-Wertpapierabrechnungen vor dem Speichern. Dubletten (Datum, ISIN, Stückzahl, Betrag) werden automatisch abgewählt.</p>
      <div id="dep-pdf-list" class="space-y-2.5">${buildRowsHtml()}</div>
      <div class="flex items-center justify-end gap-2 pt-2 border-t border-zinc-800">
        <button type="button" data-cancel class="px-3 py-1.5 text-xs rounded-xl border border-zinc-700 text-zinc-300 hover:bg-zinc-800">Abbrechen</button>
        <button type="button" id="dep-pdf-save" class="${BTN} text-xs">Ausgewählte importieren</button>
      </div>`;

    const modal = createSheetModal('depot-pdf-modal', `DKB-PDF-Vorschau (${items.length})`, body, { wide: true });
    modal.querySelector('[data-cancel]').onclick = () => removeModal('depot-pdf-modal');

    modal.querySelector('#dep-pdf-save').onclick = async () => {
      const btn = modal.querySelector('#dep-pdf-save');
      btn.disabled = true;
      let saved = 0;
      let booked = 0;
      let skippedDup = 0;
      const errors = [];

      for (const el of modal.querySelectorAll('[data-pdf-item]')) {
        const selected = el.querySelector('[data-f="selected"]')?.checked;
        if (!selected) continue;
        const candidate = {
          txn_type: el.querySelector('[data-f="txn_type"]').value,
          isin: el.querySelector('[data-f="isin"]').value.trim().toUpperCase(),
          trade_date: el.querySelector('[data-f="trade_date"]').value.trim(),
          name: el.querySelector('[data-f="name"]').value.trim() || 'Wertpapier',
          shares: FP().parseNumber(el.querySelector('[data-f="shares"]').value) ?? 0,
          price_per_share: FP().parseNumber(el.querySelector('[data-f="price_per_share"]').value) ?? 0,
          total_amount: Math.abs(FP().parseNumber(el.querySelector('[data-f="total_amount"]').value) ?? 0),
          fees: items[Number(el.dataset.pdfItem)]?.data?.fees || 0,
          broker: items[Number(el.dataset.pdfItem)]?.data?.broker || 'DKB',
          source_ref: items[Number(el.dataset.pdfItem)]?.data?.source_ref || null
        };
        if (!candidate.isin || !candidate.trade_date) {
          errors.push(`Unvollständig: ${candidate.name}`);
          continue;
        }
        if (FP().findDuplicateTxn(candidate, txnsRaw)) {
          skippedDup += 1;
          continue;
        }
        try {
          let journal_entry_id = null;
          if (el.querySelector('[data-f="book_gl"]')?.checked) {
            const sug = FP().suggestJournalEntry(candidate, ctx.accounts || []);
            if (sug.canBook) {
              journal_entry_id = await bookJournalSuggestion(sug, candidate);
              if (journal_entry_id) booked += 1;
            }
          }
          await upsertPositionStub(candidate);
          const { error } = await sb.from('fin_portfolio_txns').insert({ ...candidate, journal_entry_id });
          if (error) throw error;
          txnsRaw.push(candidate);
          saved += 1;
        } catch (err) {
          errors.push(`${candidate.isin}: ${err.message || err}`);
        }
      }

      removeModal('depot-pdf-modal');
      const parts = [`${saved} Transaktion(en) importiert`];
      if (booked) parts.push(`${booked} Hauptbuch-Beleg(e) erstellt`);
      if (skippedDup) parts.push(`${skippedDup} Dublette(n) übersprungen`);
      if (errors.length) parts.push(`Fehler: ${errors.join('; ')}`);
      toast(parts.join(' · '));
      await renderDepot();
    };
  }

  async function handlePdfFiles(fileList) {
    const files = [...(fileList || [])].filter(f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
    if (!files.length) return toast('Bitte eine oder mehrere PDF-Dateien auswählen.');
    toast('Lese DKB-PDF(s)…');
    const parsed = [];
    for (const file of files) {
      try {
        const buf = await file.arrayBuffer();
        const text = await extractPdfText(buf);
        const data = FP().parseDkbPdfText(text, file.name);
        parsed.push({ fileName: file.name, data });
      } catch (err) {
        toast(`PDF „${file.name}“ fehlgeschlagen: ${err.message || err}`);
      }
    }
    if (parsed.length) openPdfPreviewModal(parsed);
  }

  function openPriceUpdateModal(computed) {
    const cfg = loadQuoteConfig();
    const active = computed.positions.filter(p => p.shares > 1e-6);
    const totalCurrent = computed.totals.market_value || computed.totals.cost_basis || 0;

    const rowsHtml = active.length
      ? active.map(p => `
        <div data-pos-row="${esc(p.isin)}" class="rounded-xl border border-zinc-800 bg-zinc-950/70 p-2.5 space-y-2">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <div class="text-xs font-medium text-zinc-100 truncate">${esc(p.name)}</div>
              <div class="text-[11px] text-zinc-500 font-mono">${esc(p.isin)} · ${fmtQty(p.shares)} Stk.</div>
            </div>
            ${fmtAgeBadge(p.price_updated_at, p.price_source)}
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
            <label>
              <span class="text-zinc-500">Aktueller Kurs (€)</span>
              <input data-f="price" value="${p.current_price !== null ? esc(String(p.current_price).replace('.', ',')) : ''}" inputmode="decimal" placeholder="z. B. 124,50" class="${INPUT} w-full mt-0.5 text-xs py-1.5 font-mono text-right">
            </label>
            <label>
              <span class="text-zinc-500">Ticker-Symbol (optional)</span>
              <input data-f="ticker" value="${esc(p.ticker_symbol || '')}" placeholder="z. B. VWCE.DE" class="${INPUT} w-full mt-0.5 text-xs py-1.5 font-mono uppercase">
            </label>
            <label>
              <span class="text-zinc-500">Währung</span>
              <input data-f="currency" value="${esc(p.currency || 'EUR')}" maxlength="5" class="${INPUT} w-full mt-0.5 text-xs py-1.5 font-mono uppercase">
            </label>
          </div>
        </div>`).join('')
      : `<div class="text-xs text-zinc-500 py-2">Noch keine offenen Positionen vorhanden.</div>`;

    const body = `
      <div class="space-y-3">
        <div class="rounded-xl border border-zinc-800 bg-zinc-950/60 p-3 space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div class="text-xs font-semibold text-zinc-200">Optionale automatische ETF-Kursabfrage</div>
              <div class="text-[11px] text-zinc-500">Nur manuell ausgelöst – kein Hintergrund-Polling. API-Keys bleiben lokal im Browser.</div>
            </div>
            <button type="button" id="dep-fetch-live" class="px-3 py-1.5 rounded-xl border border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20 text-xs font-medium transition">Live-Kurse abrufen</button>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
            <select id="dep-quote-provider" class="${INPUT} text-xs py-1.5">
              ${QUOTE_PROVIDERS.map(pr => `<option value="${pr.id}" ${cfg.provider === pr.id ? 'selected' : ''}>${esc(pr.label)}</option>`).join('')}
            </select>
            <input id="dep-quote-key" type="password" value="${esc(cfg.apiKey)}" placeholder="Eigener API-Key (nur bei Twelve Data / Alpha Vantage)" class="${INPUT} text-xs py-1.5 font-mono ${cfg.provider === 'twelvedata' || cfg.provider === 'alphavantage' ? '' : 'hidden'}">
          </div>
          <div id="dep-live-msg" class="text-[11px] hidden"></div>
        </div>

        <div class="space-y-2">${rowsHtml}</div>

        ${active.length ? `
          <div class="rounded-xl border border-zinc-800 bg-zinc-950/60 p-3 flex flex-wrap items-end justify-between gap-2">
            <label class="text-xs flex-1 min-w-[12rem]">
              <span class="text-zinc-400">Schnell-Abgleich: Depot-Gesamtwert (€)</span>
              <input id="dep-total-override" inputmode="decimal" placeholder="${esc(totalCurrent.toFixed(2).replace('.', ','))}" class="${INPUT} w-full mt-1 text-xs py-1.5 font-mono text-right">
            </label>
            <button type="button" id="dep-apply-total" class="px-3 py-1.5 rounded-xl border border-zinc-700 hover:bg-zinc-800 text-xs text-zinc-200">Proportional verteilen</button>
          </div>` : ''}

        <div class="flex items-center justify-end gap-2 pt-2 border-t border-zinc-800">
          <button type="button" data-cancel class="px-3 py-1.5 text-xs rounded-xl border border-zinc-700 text-zinc-300 hover:bg-zinc-800">Abbrechen</button>
          <button type="button" id="dep-save-prices" class="${BTN} text-xs">Kurse speichern</button>
        </div>
      </div>`;

    const modal = createSheetModal('depot-price-modal', 'Kurse & Ticker aktualisieren', body, { wide: true });
    modal.querySelector('[data-cancel]').onclick = () => removeModal('depot-price-modal');

    const provSel = modal.querySelector('#dep-quote-provider');
    const keyInp = modal.querySelector('#dep-quote-key');
    provSel.onchange = () => {
      const needsKey = provSel.value === 'twelvedata' || provSel.value === 'alphavantage';
      keyInp.classList.toggle('hidden', !needsKey);
      saveQuoteConfig({ provider: provSel.value, apiKey: keyInp.value });
    };
    keyInp.onchange = () => saveQuoteConfig({ provider: provSel.value, apiKey: keyInp.value });

    modal.querySelector('#dep-fetch-live')?.addEventListener('click', async () => {
      const btn = modal.querySelector('#dep-fetch-live');
      const msgEl = modal.querySelector('#dep-live-msg');
      const nextCfg = saveQuoteConfig({ provider: provSel.value, apiKey: keyInp.value });
      // Aktuelle Ticker-Eingaben aus dem Formular übernehmen
      const currentInputs = [...modal.querySelectorAll('[data-pos-row]')].map(el => ({
        isin: el.dataset.posRow,
        name: el.querySelector('.text-zinc-100')?.textContent || el.dataset.posRow,
        ticker_symbol: el.querySelector('[data-f="ticker"]').value.trim().toUpperCase(),
        currency: el.querySelector('[data-f="currency"]').value.trim().toUpperCase() || 'EUR'
      }));
      btn.disabled = true;
      msgEl.className = 'text-[11px] text-zinc-400';
      msgEl.textContent = 'Rufe Kurse ab…';
      msgEl.classList.remove('hidden');

      try {
        const res = await fetchLiveQuotes(currentInputs, {
          config: nextCfg,
          supabaseUrl,
          supabaseAnonKey
        });
        for (const u of res.updated) {
          const row = modal.querySelector(`[data-pos-row="${CSS.escape(u.isin)}"]`);
          if (row) {
            row.querySelector('[data-f="price"]').value = String(u.price).replace('.', ',');
            row.querySelector('[data-f="price"]').dataset.source = 'api';
            row.querySelector('[data-f="price"]').dataset.updatedAt = u.timestamp;
            if (u.currency) row.querySelector('[data-f="currency"]').value = u.currency;
          }
        }
        const summary = [];
        if (res.updated.length) summary.push(`${res.updated.length} aktualisiert`);
        if (res.failed.length) summary.push(`${res.failed.length} fehlgeschlagen (${res.failed.map(f => f.symbol).join(', ')})`);
        if (res.skipped.length) summary.push(`${res.skipped.length} ohne Ticker`);
        const tone = res.updated.length ? 'text-emerald-400' : 'text-amber-300';
        msgEl.className = `text-[11px] ${tone}`;
        msgEl.textContent = [summary.join(' · '), res.fallbackHint].filter(Boolean).join(' — ');
      } catch (err) {
        msgEl.className = 'text-[11px] text-amber-300';
        msgEl.textContent = `Fehler: ${err.message || err}. Gespeicherte Kurse bleiben unverändert.`;
      } finally {
        btn.disabled = false;
      }
    });

    modal.querySelector('#dep-apply-total')?.addEventListener('click', () => {
      const target = FP().parseNumber(modal.querySelector('#dep-total-override').value);
      if (!target || target <= 0) return toast('Bitte einen positiven Gesamtwert eingeben.');
      const base = active.reduce((s, p) => s + (p.market_value ?? p.cost_basis ?? 0), 0);
      if (base <= 0) return toast('Keine Bewertungsbasis für die Verteilung vorhanden.');
      const factor = target / base;
      for (const p of active) {
        const refVal = (p.market_value ?? p.cost_basis ?? 0) * factor;
        const newPrice = p.shares > 0 ? refVal / p.shares : 0;
        const row = modal.querySelector(`[data-pos-row="${CSS.escape(p.isin)}"]`);
        if (row && newPrice > 0) {
          row.querySelector('[data-f="price"]').value = newPrice.toFixed(4).replace('.', ',');
          row.querySelector('[data-f="price"]').dataset.source = 'manual';
        }
      }
      toast('Gesamtwert proportional auf Positionen verteilt – bitte mit „Kurse speichern“ bestätigen.');
    });

    modal.querySelector('#dep-save-prices').onclick = async () => {
      const btn = modal.querySelector('#dep-save-prices');
      btn.disabled = true;
      const nowIso = new Date().toISOString();
      try {
        for (const el of modal.querySelectorAll('[data-pos-row]')) {
          const isin = el.dataset.posRow;
          const orig = active.find(p => p.isin === isin);
          const priceInp = el.querySelector('[data-f="price"]');
          const parsedPrice = FP().parseNumber(priceInp.value);
          const ticker = el.querySelector('[data-f="ticker"]').value.trim().toUpperCase() || null;
          const currency = el.querySelector('[data-f="currency"]').value.trim().toUpperCase() || 'EUR';

          // Bestehende Kurse niemals mit null/ungültigen Werten überschreiben
          const payload = {
            isin,
            name: orig?.name || isin,
            broker: orig?.broker || 'DKB',
            ticker_symbol: ticker,
            currency,
            updated_at: nowIso
          };
          if (parsedPrice !== null && parsedPrice > 0) {
            payload.current_price = parsedPrice;
            payload.price_source = priceInp.dataset.source === 'api' ? 'api' : 'manual';
            payload.price_updated_at = priceInp.dataset.updatedAt || nowIso;
          }
          const { error } = await sb.from('fin_portfolio_positions').upsert(payload, { onConflict: 'user_id,isin' });
          if (error) throw error;
        }
        removeModal('depot-price-modal');
        toast('Kurse & Ticker gespeichert');
        await renderDepot();
      } catch (err) {
        toast('Kurse speichern fehlgeschlagen: ' + (err.message || err));
        btn.disabled = false;
      }
    };
  }

  async function runQuickLiveRefresh(computed) {
    const active = computed.positions.filter(p => p.shares > 1e-6);
    const cfg = loadQuoteConfig();
    if (!active.some(p => p.ticker_symbol)) {
      openPriceUpdateModal(computed);
      return;
    }
    toast('Rufe Live-Kurse ab…');
    const res = await fetchLiveQuotes(active, { config: cfg, supabaseUrl, supabaseAnonKey });
    let saved = 0;
    for (const u of res.updated) {
      const { error } = await sb.from('fin_portfolio_positions')
        .update({
          current_price: u.price,
          currency: u.currency || 'EUR',
          price_source: 'api',
          price_updated_at: u.timestamp || new Date().toISOString(),
          updated_at: new Date().toISOString()
        })
        .eq('isin', u.isin);
      if (!error) saved += 1;
    }
    lastQuoteStatus = {
      ok: saved > 0 && res.failed.length === 0,
      text: saved
        ? `${saved} Kurs(e) via API aktualisiert${res.failed.length ? `, ${res.failed.length} fehlgeschlagen` : ''}.`
        : (res.fallbackHint || 'Keine Kurse aktualisiert. Bestehende Kurse wurden beibehalten.')
    };
    toast(lastQuoteStatus.text);
    await renderDepot();
  }

  async function renderDepot() {
    const root = $('tab-content');
    root.innerHTML = `<div class="${CARD} text-sm text-zinc-400">Lade Depot…</div>`;
    try {
      await loadDepotData();
    } catch (e) {
      const msg = String(e.message || e);
      if (/does not exist|schema cache|fin_portfolio_/i.test(msg)) {
        root.innerHTML = `
          <div class="${CARD} space-y-2 text-sm">
            <h2 class="font-semibold text-zinc-100">Depot-Nebenbuch einrichten</h2>
            <p class="text-zinc-400">Die Tabellen <code class="text-zinc-300 font-mono">fin_portfolio_positions</code> und <code class="text-zinc-300 font-mono">fin_portfolio_txns</code> sind noch nicht angelegt.</p>
            <p class="text-xs text-zinc-500">Führe die Migration <code class="text-zinc-300 font-mono">supabase/migrations/20261231_portfolio_ledger.sql</code> im Supabase SQL-Editor aus und lade die App neu.</p>
          </div>`;
        return;
      }
      root.innerHTML = `<div class="${CARD} text-amber-400 text-sm">${esc(msg)}</div>`;
      return;
    }

    const computed = FP().computePositions(txnsRaw, positionsRaw);
    const active = computed.positions.filter(p => p.shares > 1e-6);
    const recon = FP().reconcileWithLedger(computed.totals.cost_basis, ledger1120);
    const pnlCls = v => (v === null || v === undefined || Math.abs(v) < 0.005) ? 'text-zinc-400' : (v > 0 ? 'text-emerald-400' : 'text-red-400');

    const reconBanner = recon.matches
      ? `<div class="rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-3 py-2 text-xs text-emerald-300 flex flex-wrap items-center justify-between gap-2">
          <span>✓ Nebenbuch-Einstand stimmt mit Hauptbuch-Konto <b class="font-mono">1120</b> überein.</span>
          <span class="font-mono tabular-nums">${eur(recon.ledger)}</span>
        </div>`
      : `<div class="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-300 flex flex-wrap items-center justify-between gap-2">
          <span>Abgleich-Hinweis: Einstandswert im Nebenbuch (<b>${eur(recon.subledger)}</b>) weicht vom Saldo des Kontos <b class="font-mono">1120</b> (<b>${eur(recon.ledger)}</b>) ab.</span>
          <span class="font-mono tabular-nums font-semibold">Differenz: ${recon.diff > 0 ? '+' : ''}${eur(recon.diff)}</span>
        </div>`;

    const quoteBanner = lastQuoteStatus
      ? `<div class="rounded-xl border ${lastQuoteStatus.ok ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' : 'border-amber-500/35 bg-amber-500/10 text-amber-300'} px-3 py-2 text-xs flex items-center justify-between gap-2">
          <span>${esc(lastQuoteStatus.text)}</span>
          <button type="button" id="dep-dismiss-qstatus" class="opacity-70 hover:opacity-100">✕</button>
        </div>`
      : '';

    const kpiCards = `
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div class="${CARD}">
          <div class="text-xs text-zinc-400">Aktueller Marktwert</div>
          <div class="text-lg sm:text-xl font-semibold font-mono tabular-nums text-zinc-100 mt-1">${eur(computed.totals.market_value)}</div>
          ${computed.totals.missing_price_count ? `<div class="text-[11px] text-amber-300 mt-0.5">${computed.totals.missing_price_count} Pos. zum Einstand</div>` : `<div class="text-[11px] text-zinc-500 mt-0.5">${computed.totals.active_count} Position(en)</div>`}
        </div>
        <div class="${CARD}">
          <div class="text-xs text-zinc-400">Einstandswert (FIFO)</div>
          <div class="text-lg sm:text-xl font-semibold font-mono tabular-nums text-zinc-100 mt-1">${eur(computed.totals.cost_basis)}</div>
          <div class="text-[11px] text-zinc-500 mt-0.5">Konto 1120: <span class="font-mono">${eur(ledger1120)}</span></div>
        </div>
        <div class="${CARD}">
          <div class="text-xs text-zinc-400">Unrealisierter G/V</div>
          <div class="text-lg sm:text-xl font-semibold font-mono tabular-nums mt-1 ${pnlCls(computed.totals.unrealized_pnl)}">${computed.totals.unrealized_pnl > 0 ? '+' : ''}${eur(computed.totals.unrealized_pnl)}</div>
          <div class="text-[11px] font-mono tabular-nums mt-0.5 ${pnlCls(computed.totals.unrealized_pct)}">${fmtPct(computed.totals.unrealized_pct)}</div>
        </div>
        <div class="${CARD}">
          <div class="text-xs text-zinc-400">Ausschüttungen</div>
          <div class="text-lg sm:text-xl font-semibold font-mono tabular-nums text-zinc-100 mt-1">${eur(computed.totals.dividends)}</div>
          <div class="text-[11px] text-zinc-500 mt-0.5">Nur Nebenbuch-Info</div>
        </div>
      </div>`;

    const desktopTable = `
      <div class="hidden md:block overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="text-left text-xs text-zinc-500 border-b border-zinc-800">
              <th class="pb-2 pr-3 font-medium">Wertpapier</th>
              <th class="pb-2 pr-3 font-medium text-right">Stück</th>
              <th class="pb-2 pr-3 font-medium text-right">Ø Einstand</th>
              <th class="pb-2 pr-3 font-medium text-right">Einstandswert</th>
              <th class="pb-2 pr-3 font-medium text-right">Kurs / Stand</th>
              <th class="pb-2 pr-3 font-medium text-right">Marktwert</th>
              <th class="pb-2 font-medium text-right">Unrealisierter G/V</th>
            </tr>
          </thead>
          <tbody>
            ${active.map(p => `
              <tr class="border-t border-zinc-800/80 hover:bg-zinc-800/40 transition">
                <td class="py-2.5 pr-3">
                  <div class="font-medium text-zinc-100">${esc(p.name)}</div>
                  <div class="text-xs text-zinc-500 font-mono flex items-center gap-1.5 mt-0.5">
                    <span>${esc(p.isin)}</span>
                    ${p.ticker_symbol ? `<span class="px-1.5 py-0.2 rounded bg-zinc-800 text-zinc-300 text-[10px]">${esc(p.ticker_symbol)}</span>` : ''}
                    <span class="text-zinc-600">· ${esc(p.broker || 'DKB')}</span>
                  </div>
                </td>
                <td class="py-2.5 pr-3 text-right font-mono tabular-nums text-zinc-200">${fmtQty(p.shares)}</td>
                <td class="py-2.5 pr-3 text-right font-mono tabular-nums text-zinc-400">${fmtPrice(p.avg_cost)}</td>
                <td class="py-2.5 pr-3 text-right font-mono tabular-nums text-zinc-200">${eur(p.cost_basis)}</td>
                <td class="py-2.5 pr-3 text-right">
                  <div class="font-mono tabular-nums text-zinc-200">${fmtPrice(p.current_price)}</div>
                  <div class="mt-0.5">${fmtAgeBadge(p.price_updated_at, p.price_source)}</div>
                </td>
                <td class="py-2.5 pr-3 text-right font-mono tabular-nums font-medium text-zinc-100">${p.market_value !== null ? eur(p.market_value) : `<span class="text-zinc-500">—</span>`}</td>
                <td class="py-2.5 text-right font-mono tabular-nums ${pnlCls(p.unrealized_pnl)}">
                  ${p.unrealized_pnl !== null ? `<div>${p.unrealized_pnl > 0 ? '+' : ''}${eur(p.unrealized_pnl)}</div><div class="text-xs opacity-80">${fmtPct(p.unrealized_pct)}</div>` : '<span class="text-zinc-500">—</span>'}
                </td>
              </tr>`).join('') || `<tr><td colspan="7" class="py-6 text-center text-zinc-500 text-sm">Noch keine Bestände im Depot. Importiere eine DKB-PDF-Abrechnung oder erfasse eine Transaktion.</td></tr>`}
          </tbody>
          ${active.length ? `
            <tfoot>
              <tr class="border-t-2 border-zinc-800 bg-zinc-950/60 font-semibold text-sm">
                <td class="py-2.5 pr-3 text-zinc-200">Gesamt</td>
                <td colspan="2"></td>
                <td class="py-2.5 pr-3 text-right font-mono tabular-nums text-zinc-100">${eur(computed.totals.cost_basis)}</td>
                <td></td>
                <td class="py-2.5 pr-3 text-right font-mono tabular-nums text-zinc-100">${eur(computed.totals.market_value)}</td>
                <td class="py-2.5 text-right font-mono tabular-nums ${pnlCls(computed.totals.unrealized_pnl)}">
                  ${computed.totals.unrealized_pnl > 0 ? '+' : ''}${eur(computed.totals.unrealized_pnl)}
                  <div class="text-xs font-normal opacity-80">${fmtPct(computed.totals.unrealized_pct)}</div>
                </td>
              </tr>
            </tfoot>` : ''}
        </table>
      </div>`;

    const mobileCards = `
      <div class="md:hidden space-y-2.5">
        ${active.map(p => `
          <div class="rounded-xl border border-zinc-800 bg-zinc-950/60 p-3 space-y-2">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="text-sm font-medium text-zinc-100 truncate">${esc(p.name)}</div>
                <div class="text-[11px] text-zinc-500 font-mono mt-0.5">${esc(p.isin)}${p.ticker_symbol ? ` · ${esc(p.ticker_symbol)}` : ''}</div>
              </div>
              ${fmtAgeBadge(p.price_updated_at, p.price_source)}
            </div>
            <div class="grid grid-cols-2 gap-x-3 gap-y-1 text-xs pt-1 border-t border-zinc-800/80">
              <div class="text-zinc-500">Stück</div><div class="text-right font-mono tabular-nums text-zinc-200">${fmtQty(p.shares)}</div>
              <div class="text-zinc-500">Einstandswert</div><div class="text-right font-mono tabular-nums text-zinc-200">${eur(p.cost_basis)}</div>
              <div class="text-zinc-500">Marktwert</div><div class="text-right font-mono tabular-nums font-medium text-zinc-100">${p.market_value !== null ? eur(p.market_value) : '—'}</div>
              <div class="text-zinc-500">Unrealisierter G/V</div>
              <div class="text-right font-mono tabular-nums ${pnlCls(p.unrealized_pnl)}">
                ${p.unrealized_pnl !== null ? `${p.unrealized_pnl > 0 ? '+' : ''}${eur(p.unrealized_pnl)} (${fmtPct(p.unrealized_pct)})` : '—'}
              </div>
            </div>
          </div>`).join('') || `<div class="py-4 text-center text-zinc-500 text-xs">Noch keine Bestände im Depot.</div>`}
      </div>`;

    const txnsSection = showTxns ? `
      <div class="${CARD} space-y-3">
        <div class="flex items-center justify-between gap-2">
          <h3 class="text-sm font-semibold text-zinc-200">Transaktionen (${txnsRaw.length})</h3>
          <button type="button" id="dep-hide-txns" class="text-xs text-zinc-400 hover:text-zinc-200">Ausblenden</button>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-xs">
            <thead>
              <tr class="text-left text-zinc-500 border-b border-zinc-800">
                <th class="pb-1.5 pr-2">Datum</th>
                <th class="pb-1.5 pr-2">Art</th>
                <th class="pb-1.5 pr-2">Wertpapier</th>
                <th class="pb-1.5 pr-2 text-right">Stück</th>
                <th class="pb-1.5 pr-2 text-right">Kurs</th>
                <th class="pb-1.5 pr-2 text-right">Betrag</th>
                <th class="pb-1.5 text-right">Aktion</th>
              </tr>
            </thead>
            <tbody>
              ${txnsRaw.map(t => `
                <tr class="border-t border-zinc-800/70">
                  <td class="py-2 pr-2 font-mono text-zinc-400 whitespace-nowrap">${esc(fmtShortDate(t.trade_date))}</td>
                  <td class="py-2 pr-2 whitespace-nowrap"><span class="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">${esc(FP().TXN_TYPES[t.txn_type] || t.txn_type)}</span></td>
                  <td class="py-2 pr-2"><div class="text-zinc-200">${esc(t.name)}</div><div class="text-[10px] text-zinc-500 font-mono">${esc(t.isin)} · ${esc(t.broker)}</div></td>
                  <td class="py-2 pr-2 text-right font-mono tabular-nums text-zinc-300">${fmtQty(t.shares)}</td>
                  <td class="py-2 pr-2 text-right font-mono tabular-nums text-zinc-400">${fmtPrice(t.price_per_share)}</td>
                  <td class="py-2 pr-2 text-right font-mono tabular-nums text-zinc-200">${eur(t.total_amount)}</td>
                  <td class="py-2 text-right whitespace-nowrap space-x-2">
                    ${t.journal_entry_id && typeof openDocumentInJournal === 'function' ? `<button type="button" data-open-doc="${esc(t.journal_entry_id)}" class="text-emerald-400 hover:underline">Beleg</button>` : ''}
                    <button type="button" data-del-txn="${esc(t.id)}" class="text-zinc-500 hover:text-red-400">Löschen</button>
                  </td>
                </tr>`).join('') || `<tr><td colspan="7" class="py-4 text-center text-zinc-500">Keine Transaktionen vorhanden.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>` : '';

    root.innerHTML = `
      <div class="space-y-4">
        <div class="${CARD} flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 class="text-base font-semibold text-zinc-100">Depot</h2>
            <p class="text-xs text-zinc-400 mt-0.5">Nebenbuch für Bestände &amp; Marktwerte · Buchgewinne beeinflussen weder GuV noch Sparquote.</p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <input id="dep-pdf-input" type="file" accept=".pdf,application/pdf" multiple class="hidden">
            <button type="button" id="dep-btn-pdf" class="px-3 py-1.5 rounded-xl border border-zinc-700 bg-zinc-950 hover:bg-zinc-800 text-xs font-medium text-zinc-200 transition">PDF importieren</button>
            <button type="button" id="dep-btn-prices" class="px-3 py-1.5 rounded-xl border border-zinc-700 bg-zinc-950 hover:bg-zinc-800 text-xs font-medium text-zinc-200 transition">Kurse aktualisieren</button>
            <button type="button" id="dep-btn-live" class="px-3 py-1.5 rounded-xl border border-sky-500/40 bg-sky-500/10 hover:bg-sky-500/20 text-xs font-medium text-sky-300 transition">Live-Kurse abrufen</button>
            <button type="button" id="dep-btn-add" class="${BTN} text-xs py-1.5 px-3">+ Transaktion</button>
          </div>
        </div>

        ${quoteBanner}
        ${reconBanner}
        ${kpiCards}

        <div class="${CARD} space-y-3">
          <div class="flex items-center justify-between gap-2">
            <h3 class="text-sm font-semibold text-zinc-200">Bestände (${active.length})</h3>
            <button type="button" id="dep-toggle-txns" class="text-xs text-zinc-400 hover:text-emerald-400 transition">
              ${showTxns ? 'Transaktionen ausblenden' : `Transaktionen anzeigen (${txnsRaw.length})`}
            </button>
          </div>
          ${desktopTable}
          ${mobileCards}
        </div>

        ${txnsSection}
      </div>`;

    $('dep-btn-pdf').onclick = () => $('dep-pdf-input').click();
    $('dep-pdf-input').onchange = (e) => {
      handlePdfFiles(e.target.files);
      e.target.value = '';
    };
    $('dep-btn-prices').onclick = () => openPriceUpdateModal(computed);
    $('dep-btn-live').onclick = () => runQuickLiveRefresh(computed);
    $('dep-btn-add').onclick = () => openManualTxnModal();
    $('dep-dismiss-qstatus')?.addEventListener('click', () => { lastQuoteStatus = null; renderDepot(); });
    $('dep-toggle-txns')?.addEventListener('click', () => { showTxns = !showTxns; renderDepot(); });
    $('dep-hide-txns')?.addEventListener('click', () => { showTxns = false; renderDepot(); });

    root.querySelectorAll('[data-open-doc]').forEach(btn => {
      btn.onclick = () => openDocumentInJournal(btn.dataset.openDoc);
    });
    root.querySelectorAll('[data-del-txn]').forEach(btn => {
      btn.onclick = async () => {
        const ok = await confirmDialog({
          title: 'Transaktion löschen?',
          message: 'Die Transaktion wird aus dem Depot-Nebenbuch entfernt. Ein eventuell verknüpfter Hauptbuch-Beleg bleibt unverändert.',
          confirmLabel: 'Löschen',
          danger: true
        });
        if (!ok) return;
        const { error } = await sb.from('fin_portfolio_txns').delete().eq('id', btn.dataset.delTxn);
        if (error) return toast('Löschen fehlgeschlagen: ' + error.message);
        toast('Transaktion entfernt');
        await renderDepot();
      };
    });
  }

  return { renderDepot };
}
