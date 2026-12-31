// journalDetailMatcher.js – Detail-Export-Abgleich (PayPal, Amazon, Myprotein, DB, Booking.com) & Sammelbuchung
import { decodeFileSmart } from './importer.js?v=20261231-007';
import { makePicker } from './picker.js?v=20261231-007';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isDev = () => typeof location !== 'undefined' && /^(localhost|127\.0\.0\.1|::1)$/.test(location.hostname);

function runMatchForResult(ctx, { label, mod, parsed, openDocs, assignedDocs, maxDays }) {
  const parsedDays = Number(maxDays);
  const tolDays = Number.isFinite(parsedDays) && parsedDays >= 0 ? Math.floor(parsedDays) : 5;
  const byId = new Map(openDocs.map(d => [d.id, d]));
  const docText = (d, bank, extra = '') => {
    const clearing = (d.fin_document_items || []).find(i => String(i.account_id ?? '').trim() === '4990');
    return `${d.fin_merchants?.name || ''} ${bank?.description || ''} ${clearing?.description || ''} ${extra}`.trim();
  };
  const openMapped = openDocs.map(d => {
    const bank = ctx.findBankItem(d);
    return {
      id: d.id,
      posting_date: d.posting_date,
      amount: Number(bank.amount) || 0,
      text: docText(d, bank)
    };
  });
  const assignedMapped = assignedDocs.map(d => {
    const bank = ctx.findBankItem(d);
    const items = d.fin_document_items || [];
    const contra = items.find(i => i !== bank && !ctx.isPaymentAccount(i.account_id));
    return {
      id: d.id,
      posting_date: d.posting_date,
      amount: Number(bank.amount) || 0,
      account_id: contra ? String(contra.account_id ?? '').trim() : '',
      text: docText(d, bank, contra?.description || '')
    };
  });

  const res = label === 'PayPal'
    ? mod.matchPayments(parsed.payments, openMapped, { maxDays: tolDays, assignedDocs: assignedMapped })
    : mod.matchPayments(parsed.payments, openMapped);

  const diagnostics = Array.isArray(res.diagnostics) ? res.diagnostics : res.unmatched.map(p => ({
    payment: p,
    reason: 'no_amount',
    reasonLabel: 'Kein 4990-Kandidat',
    shortReason: 'Kein 4990',
    detail: 'Kein offener 4990-Bankumsatz mit passendem Betrag gefunden',
    candidate: null
  }));
  const reasonCounts = res.reasonCounts || {};
  if (!Object.keys(reasonCounts).length && diagnostics.length) {
    for (const dg of diagnostics) {
      reasonCounts[dg.reasonLabel] = (reasonCounts[dg.reasonLabel] || 0) + 1;
    }
  }

  return {
    matches: res.matches.map(m => ({ payment: m.payment, doc: byId.get(m.docId), ambiguous: m.ambiguous, matchMode: m.matchMode || 'primary' })),
    unmatched: res.unmatched,
    diagnostics,
    reasonCounts,
    excluded: Array.isArray(parsed.excluded) ? parsed.excluded : [],
    skipped: parsed.skipped || 0,
    foreignCurrency: parsed.foreignCurrency || 0,
    maxDays: res.maxDays || maxDays || 5,
    label,
    mod,
    parsed,
    openDocs,
    assignedDocs,
    diagOpen: false,
    diagView: 'unmatched', // 'unmatched' | 'excluded'
    diagFilter: 'all'
  };
}

export function rematchDetailResult(ctx, maxDays) {
  const r = ctx.ppResult;
  if (!r || !r.mod || !r.parsed || !r.openDocs) return;
  const prevOpen = r.diagOpen;
  const prevView = r.diagView;
  ctx.ppBatch = { selected: new Set(), accountId: '', coId: '', accrual: 1, busy: false };
  ctx.ppResult = runMatchForResult(ctx, {
    label: r.label,
    mod: r.mod,
    parsed: r.parsed,
    openDocs: r.openDocs,
    assignedDocs: r.assignedDocs || [],
    maxDays: Number(maxDays) || r.maxDays || 5
  });
  ctx.ppResult.diagOpen = prevOpen;
  ctx.ppResult.diagView = prevView;
  ctx.ppResult.diagFilter = 'all';
  ctx.renderList();
}

export async function loadDetailFile(ctx, file) {
  if (!window.FinDetailProviders || !window.Papa) throw new Error('Detail-Abgleichsmodul nicht geladen.');
  const text = await decodeFileSmart(file);
  const { label, mod, parsed } = window.FinDetailProviders.detectAndParse(text, file.name, window.Papa);

  // Datumsbereich aus der CSV bestimmen (+14 Tage Puffer für Out-of-Window-Diagnose),
  // damit ältere Monate (z. B. Juli 2025) nie durch ein hartes limit(1000) abgeschnitten werden.
  const shiftIso = (iso, days) => {
    const d = window.FinParse?.parseDate ? window.FinParse.parseDate(iso) : iso;
    const ms = Date.parse(String(d || '') + 'T00:00:00Z');
    return Number.isFinite(ms) ? new Date(ms + days * 86400000).toISOString().slice(0, 10) : '';
  };
  const payDates = (parsed.payments || [])
    .map(p => (window.FinParse?.parseDate ? window.FinParse.parseDate(p.date) : p.date))
    .filter(Boolean)
    .sort();
  const minDate = payDates.length ? shiftIso(payDates[0], -14) : '';
  const maxDate = payDates.length ? shiftIso(payDates[payDates.length - 1], 14) : '';

  const pageSize = 1000;
  const maxPages = 10; // Sicherheitslimit: bis zu 10.000 Belege im Zeitfenster
  const data = [];
  for (let page = 0; page < maxPages; page++) {
    const fetchChunk = async () => {
      const dmsCol = ctx.hasDmsColumn !== false ? ', dms_ref' : '';
      let q = ctx.sb
        .from('fin_documents')
        .select(`id, doc_date, posting_date, total_amount, status, reversed_by_doc_id, source, ember_receipt_id${dmsCol},
          fin_merchants ( id, name, default_account_id ),
          fin_document_items ( id, line_no, account_id, amount, description )`)
        .neq('status', 'reversed')
        .is('reversed_by_doc_id', null)
        .order('posting_date', { ascending: false })
        .range(page * pageSize, (page + 1) * pageSize - 1);
      if (minDate && maxDate) {
        q = q.gte('posting_date', minDate).lte('posting_date', maxDate);
      }
      return await q;
    };
    let { data: chunk, error } = await fetchChunk();
    if (error && ctx.hasDmsColumn !== false && /\bdms_ref\b/.test(error.message || '')) {
      ctx.hasDmsColumn = false;
      ({ data: chunk, error } = await fetchChunk());
    }
    if (error) {
      if (isDev()) console.warn('[DetailMatcher] Supabase-Abfrage fehlgeschlagen:', error);
      throw error;
    }
    const rows = chunk || [];
    data.push(...rows);
    if (rows.length < pageSize) break;
  }

  const allActive = data.filter(d => String(d.status || '').toLowerCase() !== 'reversed' && !d.reversed_by_doc_id);
  const has4990 = d => (d.fin_document_items || []).some(i => String(i.account_id ?? '').trim() === '4990');
  const hasPaymentAcc = d => (d.fin_document_items || []).some(i => ctx.isPaymentAccount(i.account_id));

  // Nur offene Klärungsbelege (1 Bank- + 1 Klärungszeile 4990) im Kandidatenpool
  const open = allActive.filter(d => {
    const items = d.fin_document_items || [];
    return items.length === 2 && has4990(d) && hasPaymentAcc(d);
  });
  // Bereits geklärte / zugeordnete Belege (nur für Mismatch-Diagnose „Bereits zugeordnet“)
  const assignedDocs = allActive.filter(d => !has4990(d) && hasPaymentAcc(d));

  if (isDev()) {
    console.debug(`[DetailMatcher] ${label}: Zeitraum ${minDate || 'alle'}..${maxDate || 'alle'}, ${allActive.length} Belege geladen, ${open.length} offene 4990-Belege, ${parsed.payments.length} Zahlungen, ${parsed.skipped} übersprungen, ${parsed.foreignCurrency} Fremdwährung.`);
  }

  ctx.ppBatch = { selected: new Set(), accountId: '', coId: '', accrual: 1, busy: false };
  ctx.ppResult = runMatchForResult(ctx, {
    label,
    mod,
    parsed,
    openDocs: open,
    assignedDocs,
    maxDays: label === 'PayPal' ? 5 : 5
  });
  ctx.renderList();
  ctx.onNotify(`${ctx.ppResult.matches.length} ${label}-Zahlung(en) zugeordnet, ${ctx.ppResult.unmatched.length} ohne Treffer.`);
}

function extractDbOrderForDetail(p, doc, bankItem) {
  if (!window.FinBahn) return null;
  const posText = Array.isArray(p?.positions) ? p.positions.map(x => x?.description || '').join(' ') : '';
  const clearingDesc = (doc?.fin_document_items || [])
    .filter(i => String(i.account_id ?? '').trim() === '4990')
    .map(i => i.description || '')
    .join(' ');
  const combined = [
    p?.name || '',
    p?.description || '',
    p?.orderId || '',
    posText,
    doc?.fin_merchants?.name || '',
    bankItem?.description || '',
    clearingDesc
  ].filter(Boolean).join(' ');
  return window.FinBahn.extractOrderNumber(combined);
}

export function renderDetailPanel(ctx) {
  const r = ctx.ppResult;
  if (!r) return '';
  const eur = n => `${n >= 0 ? '+' : ''}${n.toFixed(2).replace('.', ',')} €`;
  const withCo = ctx.coAvailable && ctx.hasCoColumn;
  const rows = r.matches.map(m => {
    const p = m.payment, many = p.positions.length > 1;
    const ship = p.shipments > 1 ? ` · ${p.shipments} Lieferungen` : '';
    const bankItem = ctx.findBankItem(m.doc);
    const bankAmt = Number(bankItem?.amount) || 0;
    const displayAmt = (p.noAmount || p.bankAmount != null) && bankAmt ? bankAmt : p.amount;
    const partialNote = (p.bankAmount != null && Math.abs(p.bankAmount - p.amount) > 0.01)
      ? ` · Teilzahlung (Gesamt: ${eur(p.amount)})` : '';
    const shippingBadge = p.shippingDiff > 0
      ? ` <span class="text-[10px] bg-sky-500/15 text-sky-300 border border-sky-500/30 px-1.5 py-0.5 rounded whitespace-nowrap">Match inkl. Versandkosten (+${p.shippingDiff.toFixed(2).replace('.', ',')} €)</span>`
      : (p.discountDiff > 0
        ? ` <span class="text-[10px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 px-1.5 py-0.5 rounded whitespace-nowrap">Match inkl. Rabatt (-${p.discountDiff.toFixed(2).replace('.', ',')} €)</span>`
        : '');
    const amznUrl = p.orderId && window.FinAmazon && (r.label === 'Amazon' || window.FinAmazon.extractOrderNumber(p.orderId))
      ? window.FinAmazon.orderUrl(p.orderId) : '';
    const dbOrder = extractDbOrderForDetail(p, m.doc, bankItem);
    const dbBtn = dbOrder
      ? `<button type="button" data-order="${esc(dbOrder)}" class="db-lookup-btn inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] leading-tight border bg-rose-500/10 text-rose-300 border-rose-500/30 hover:bg-rose-500/20 transition whitespace-nowrap shrink-0" title="Auftragsnummer ${esc(dbOrder)} kopieren &amp; auf bahn.de prüfen">DB ${esc(dbOrder)} ↗</button>`
      : '';
    const dmsRef = m.doc?.dms_ref && typeof m.doc.dms_ref === 'object' ? m.doc.dms_ref : null;
    const docId = String(m.doc.id);
    const dmsBtn = dmsRef
      ? `<button type="button" data-doc-id="${esc(docId)}" class="dms-open-btn inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] leading-tight border bg-sky-500/10 text-sky-300 border-sky-500/30 hover:bg-sky-500/20 transition whitespace-nowrap shrink-0" title="Originalbeleg öffnen: ${esc(dmsRef.fileName || '')}">📄 Beleg</button>`
      : '';
    const headPrefix = [p.date || m.doc.posting_date, p.name || p.type].filter(Boolean).join(' · ');
    const orderHtml = p.orderId
      ? (amznUrl
        ? `<a href="${esc(amznUrl)}" target="_blank" rel="noopener noreferrer" class="text-amber-300 hover:text-amber-200 underline decoration-amber-500/40" title="Amazon-Bestellung ${esc(p.orderId)} öffnen">${esc(p.orderId)} ↗</a>`
        : esc(p.orderId))
      : '';
    const titleHtml = [headPrefix ? esc(headPrefix) : '', orderHtml].filter(Boolean).join(' · ');
    const checked = ctx.ppBatch.selected.has(docId);
    const isReversed = ctx.isDocReversed ? ctx.isDocReversed(m.doc) : Boolean(String(m.doc?.status || '').toLowerCase() === 'reversed' || m.doc?.reversed_by_doc_id);
    const rowAttrs = isReversed
      ? `data-split-row-id="${esc(docId)}" data-split-disabled="true" aria-disabled="true"`
      : `role="button" tabindex="0" data-split-row-id="${esc(docId)}" data-code="${esc(p.code)}" data-date="${esc(p.date)}"`;
    const rowCls = isReversed
      ? 'pp-row flex items-center justify-between gap-3 py-2 px-2 rounded opacity-50'
      : `pp-row flex items-center justify-between gap-3 py-2 px-2 rounded cursor-pointer transition ${checked ? 'bg-sky-500/10 hover:bg-sky-500/15' : 'hover:bg-zinc-800/40'}`;
    return `<div ${rowAttrs} class="${rowCls}">
      <div class="flex items-start gap-2.5 min-w-0">
        <div data-select-col class="flex items-start shrink-0 pt-1">
          <input type="checkbox" data-doc-id="${esc(docId)}" ${isReversed ? 'disabled' : ''} class="pp-select rounded bg-zinc-800 border-zinc-700 text-emerald-500 shrink-0 ${isReversed ? 'opacity-30 cursor-not-allowed' : 'cursor-pointer'}" ${checked ? 'checked' : ''} aria-label="Treffer auswählen">
        </div>
        <div class="min-w-0">
          <div class="text-sm text-zinc-100 truncate">${titleHtml}${esc(ship)}${esc(partialNote)}${shippingBadge}${many ? ` <span class="text-xs text-zinc-400">(${p.positions.length} Positionen)</span>` : ''}${m.ambiguous ? ' <span class="text-[10px] uppercase bg-amber-500/15 text-amber-300 px-1.5 py-0.5 rounded">mehrdeutig – bitte prüfen</span>' : ''}${isReversed ? ' <span class="text-[10px] uppercase bg-red-950 text-red-400 px-1.5 py-0.5 rounded">Storniert</span>' : ''}</div>
          <div class="text-xs text-zinc-400 truncate">${esc(p.positions.map(x => x.description).join(' · '))}</div>
          <div class="text-[11px] text-zinc-500 truncate">Bankumsatz ${esc(m.doc.posting_date)} · ${esc(m.doc.fin_merchants?.name || bankItem.description || '')}</div>
        </div>
      </div>
      <div class="flex flex-wrap items-center justify-end gap-2 shrink-0">
        ${dmsBtn}
        ${dbBtn}
        <span class="font-mono text-sm ${displayAmt >= 0 ? 'text-emerald-400' : 'text-zinc-100'}">${eur(displayAmt)}</span>
        <button type="button" data-split-trigger data-code="${esc(p.code)}" data-date="${esc(p.date)}" ${isReversed ? 'disabled' : ''} class="pp-split text-xs stash-brand-grad font-semibold px-3 py-1.5 rounded-lg transition hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed">Aufteilen</button>
      </div>
    </div>`;
  }).join('');
  const batchBar = r.matches.length ? `<div id="pp-batch-bar" class="mb-2 p-2.5 rounded-lg border border-sky-500/25 bg-zinc-950/60 space-y-2">
    <div class="grid grid-cols-12 gap-2 items-center">
      <label class="col-span-12 sm:col-span-3 flex items-center gap-2 text-xs text-zinc-200 cursor-pointer select-none">
        <input type="checkbox" id="pp-select-all" class="rounded bg-zinc-800 border-zinc-700 text-emerald-500">
        <span id="pp-select-label">Alle wählen</span>
      </label>
      <div id="pp-batch-acc" class="col-span-12 ${withCo ? 'sm:col-span-7' : 'sm:col-span-9'} min-w-0"></div>
      ${withCo ? `<label class="col-span-12 sm:col-span-2 flex items-center sm:justify-end gap-1 text-xs text-zinc-400">auf
        <input id="pp-batch-accrual" type="number" min="1" step="1" value="${Number(ctx.ppBatch.accrual) || 1}" class="w-12 bg-zinc-900 border border-zinc-700 rounded px-1.5 py-1.5 text-xs font-mono text-right text-white">Mon.
      </label>
      <div id="pp-batch-co-slot" class="col-span-12 flex flex-col sm:flex-row sm:flex-wrap gap-1.5 min-w-0">
        <button type="button" id="pp-new-co-btn" class="order-last shrink-0 px-2.5 py-1.5 text-xs rounded border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-emerald-400" title="Kostenstelle, Innenauftrag oder Profit Center neu anlegen">+ Neu</button>
      </div>` : ''}
    </div>
    ${withCo ? ctx.newCoFormHtml('pp-new-co') : ''}
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span id="pp-batch-hint" class="text-[11px] text-zinc-400"></span>
      <div class="flex flex-wrap items-center gap-2">
        <button type="button" id="pp-batch-enrich" class="text-xs bg-zinc-800 hover:bg-zinc-700 text-amber-300 border border-amber-500/30 font-medium disabled:opacity-40 disabled:cursor-not-allowed px-3 py-1.5 rounded-xl transition" disabled title="Übernimmt die Artikelnamen als Belegtext direkt auf das Klärungskonto 4990, ohne schon ein Zielkonto zu buchen">Artikelnamen auf 4990 übernehmen (0)</button>
        <button type="button" id="pp-batch-apply" class="text-xs stash-brand-grad font-semibold disabled:opacity-40 disabled:cursor-not-allowed px-3 py-1.5 rounded-xl transition hover:opacity-90" disabled>Ausgewählte buchen (0)</button>
      </div>
    </div>
    <div id="pp-progress" class="hidden space-y-1">
      <div class="flex justify-between text-[11px] text-zinc-400">
        <span id="pp-progress-label">Wird gebucht…</span>
        <span id="pp-progress-pct" class="font-mono">0 %</span>
      </div>
      <div class="w-full h-2 bg-zinc-900 border border-zinc-800 rounded-full overflow-hidden">
        <div id="pp-progress-bar" class="h-full bg-emerald-500 transition-all duration-150" style="width: 0%"></div>
      </div>
    </div>
  </div>` : '';
  const excludedTotal = (r.skipped || 0) + (r.foreignCurrency || 0);
  const diagCount = (r.diagnostics || []).length;
  const activeFilter = r.diagFilter || 'all';
  const activeView = r.diagView || 'unmatched';
  const reasonEntries = Object.entries(r.reasonCounts || {}).filter(([, c]) => c > 0);
  const filteredDiags = activeFilter === 'all'
    ? (r.diagnostics || [])
    : (r.diagnostics || []).filter(dg => dg.reasonLabel === activeFilter);
  const excludedRows = Array.isArray(r.excluded) ? r.excluded : [];
  const shiftIso = (iso, days) => {
    const ms = Date.parse(String(iso || '') + 'T00:00:00Z');
    return Number.isFinite(ms) ? new Date(ms + days * 86400000).toISOString().slice(0, 10) : '';
  };

  const diagChipsHtml = reasonEntries.length
    ? `<div class="flex flex-wrap items-center gap-1.5 mt-2">
        <button type="button" data-reason="all" class="pp-reason-chip px-2 py-0.5 rounded-full text-[11px] border transition ${activeFilter === 'all' ? 'bg-sky-500/20 border-sky-400/50 text-sky-200' : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:text-zinc-200'}">Alle (${diagCount})</button>
        ${reasonEntries.map(([label, cnt]) => `<button type="button" data-reason="${esc(label)}" class="pp-reason-chip px-2 py-0.5 rounded-full text-[11px] border transition ${activeFilter === label ? 'bg-amber-500/20 border-amber-400/50 text-amber-200' : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:text-zinc-200'}">${esc(label)} (${cnt})</button>`).join('')}
      </div>`
    : '';

  const diagListHtml = activeView === 'excluded'
    ? (excludedRows.length
      ? `<ul class="mt-2 max-h-40 overflow-y-auto divide-y divide-zinc-800/70 rounded-lg border border-zinc-800/80 bg-zinc-950/60">
          ${excludedRows.map(ex => `<li class="px-2.5 py-1.5 text-[11px] text-zinc-300 flex items-center justify-between gap-2 min-w-0" title="${esc([ex.type, ex.status, ex.currency, ex.code].filter(Boolean).join(' · '))}">
            <span class="truncate">${esc(ex.date || '—')} · <span class="font-mono">${esc(ex.currency && ex.currency !== 'EUR' ? `${Number(ex.amount || 0).toFixed(2).replace('.', ',')} ${ex.currency}` : eur(ex.amount || 0))}</span> · ${esc(ex.name || ex.code || '—')} → <span class="text-zinc-400 font-medium">${esc(ex.reason)}</span></span>
          </li>`).join('')}
        </ul>`
      : `<p class="mt-2 text-[11px] text-zinc-500">Keine ausgeschlossenen Zeilen vorhanden (${r.skipped} übersprungen${r.foreignCurrency ? `, ${r.foreignCurrency} Fremdwährung` : ''}).</p>`)
    : (filteredDiags.length
      ? `<ul class="mt-2 max-h-40 overflow-y-auto divide-y divide-zinc-800/70 rounded-lg border border-zinc-800/80 bg-zinc-950/60">
          ${filteredDiags.map(dg => {
            const p = dg.payment;
            const refDate = dg.candidate?.posting_date || p.date || '';
            const hlAmt = Math.abs(Number(dg.candidate?.amount ?? p.bankAmount ?? p.amount) || 0).toFixed(2).replace('.', ',');
            const from = refDate ? shiftIso(refDate, -(r.maxDays || 5)) : '';
            const to = refDate ? shiftIso(refDate, r.maxDays || 5) : '';
            const labelId = p.name || p.description || p.code || '—';
            const u = p.orderId && window.FinAmazon && (r.label === 'Amazon' || window.FinAmazon.extractOrderNumber(p.orderId))
              ? window.FinAmazon.orderUrl(p.orderId) : '';
            const oid = u ? ` <a href="${esc(u)}" target="_blank" rel="noopener noreferrer" class="text-amber-300 hover:text-amber-200 underline decoration-amber-500/40">${esc(p.orderId)} ↗</a>` : '';
            const diagDbOrder = extractDbOrderForDetail(p, null, null);
            const diagDbBtn = diagDbOrder
              ? `<button type="button" data-order="${esc(diagDbOrder)}" class="db-lookup-btn shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] leading-tight border bg-rose-500/10 text-rose-300 border-rose-500/30 hover:bg-rose-500/20 transition whitespace-nowrap" title="Auftragsnummer ${esc(diagDbOrder)} kopieren &amp; auf bahn.de prüfen">DB ${esc(diagDbOrder)} ↗</button>`
              : '';
            return `<li class="px-2.5 py-1.5 text-[11px] text-zinc-300 flex items-center justify-between gap-2 min-w-0" title="${esc(dg.detail || dg.reasonLabel)}">
              <span class="truncate">${esc(p.date || '—')} · <span class="font-mono">${eur(p.bankAmount != null ? p.bankAmount : p.amount)}</span> · ${esc(labelId)}${oid} → <span class="text-amber-300 font-medium">${esc(dg.shortReason || dg.reasonLabel)}</span>${dg.detail ? ` <span class="text-zinc-500 hidden sm:inline">(${esc(dg.detail)})</span>` : ''}</span>
              <span class="flex items-center gap-2 shrink-0">${diagDbBtn}${refDate ? `<button type="button" data-amount="${esc(hlAmt)}" data-from="${esc(from)}" data-to="${esc(to)}" class="pp-highlight shrink-0 text-[10px] text-sky-300 hover:text-sky-200 underline decoration-sky-500/40 whitespace-nowrap">In Tabelle highlighten</button>` : ''}</span>
            </li>`;
          }).join('')}
        </ul>`
      : `<p class="mt-2 text-[11px] text-zinc-500">Keine Einträge für diesen Filter.</p>`);

  const tolHtml = r.label === 'PayPal'
    ? `<label class="inline-flex items-center gap-1 text-[11px] text-zinc-400" title="Datums-Toleranzfenster für den Bankabgleich">
        <span>Toleranz</span>
        <select id="pp-max-days" class="bg-zinc-900 border border-zinc-700 rounded px-1.5 py-0.5 text-[11px] text-zinc-200">
          ${[3, 5, 7].map(d => `<option value="${d}" ${(r.maxDays || 5) === d ? 'selected' : ''}>±${d} Tage</option>`).join('')}
        </select>
      </label>`
    : '';

  return `<div class="mb-4 border border-sky-500/30 bg-sky-500/5 rounded-xl p-3">
    <div class="flex flex-wrap justify-between items-center gap-2 mb-2">
      <div class="flex flex-wrap items-center gap-1.5 text-xs">
        <span class="font-medium text-sky-300 mr-1">${esc(r.label)}-Details</span>
        <button type="button" id="pp-kpi-matches" class="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/25 transition tabular-nums">${r.matches.length} Treffer</button>
        <button type="button" id="pp-kpi-unmatched" class="px-2 py-0.5 rounded-full ${r.unmatched.length ? 'bg-amber-500/15 border-amber-500/35 text-amber-300 hover:bg-amber-500/25' : 'bg-zinc-900 border-zinc-700 text-zinc-400'} border transition tabular-nums">${r.unmatched.length} Ohne Bankumsatz (4990)</button>
        <button type="button" id="pp-kpi-excluded" class="px-2 py-0.5 rounded-full bg-zinc-900 border border-zinc-700 text-zinc-400 hover:text-zinc-200 transition tabular-nums">${excludedTotal} Ausgeschlossen</button>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        ${tolHtml}
        <button type="button" id="pp-diag-toggle" class="text-xs px-2.5 py-1 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 transition">${r.diagOpen ? 'Diagnose ausblenden' : 'Diagnose anzeigen'}</button>
        <button type="button" id="pp-close" class="text-xs text-zinc-400 hover:text-white px-2 py-1">Schließen</button>
      </div>
    </div>
    ${r.diagOpen ? `<div id="pp-diag-panel" class="mb-2.5 p-2.5 rounded-lg border border-zinc-800 bg-zinc-950/50">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-1.5 text-[11px]">
          <button type="button" data-view="unmatched" class="pp-diag-tab px-2 py-0.5 rounded border transition ${activeView === 'unmatched' ? 'bg-amber-500/15 border-amber-500/40 text-amber-200' : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:text-zinc-200'}">Ohne Bankumsatz (${r.unmatched.length})</button>
          <button type="button" data-view="excluded" class="pp-diag-tab px-2 py-0.5 rounded border transition ${activeView === 'excluded' ? 'bg-zinc-700/60 border-zinc-500 text-zinc-100' : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:text-zinc-200'}">Ausgeschlossen (${excludedTotal})</button>
        </div>
        ${r.foreignCurrency ? `<span class="text-[11px] text-zinc-500">davon ${r.foreignCurrency} Fremdwährung</span>` : ''}
      </div>
      ${activeView === 'unmatched' ? diagChipsHtml : ''}
      ${diagListHtml}
    </div>` : ''}
    ${batchBar}
    <div id="pp-matches-list" class="divide-y divide-zinc-800/80">${rows || '<p class="text-sm text-zinc-400 py-2">Keine Zahlung konnte einem offenen Klärungsumsatz (4990) zugeordnet werden.</p>'}</div>
  </div>`;
}

export function mountDetailBatchBar(ctx) {
  const bar = ctx.container?.querySelector('#pp-batch-bar');
  if (!bar || !ctx.ppResult?.matches.length) return;
  const matches = ctx.ppResult.matches;
  const validIds = new Set(matches.map(m => String(m.doc.id)));
  for (const id of [...ctx.ppBatch.selected]) {
    if (!validIds.has(id)) ctx.ppBatch.selected.delete(id);
  }

  const summaryIds = ctx.getSummaryIds();
  const pickValidAcc = sg => (sg && ctx.accounts.some(a => a.id === sg.account_id) && !summaryIds.has(sg.account_id) && sg.account_id !== '4990' ? sg.account_id : '');
  const suggestFor = (m, desc) => (window.FinRules && ctx.hasRules
    ? pickValidAcc(window.FinRules.suggest(`${m.doc.fin_merchants?.name || ''} ${desc || ''}`, ctx.rules))
    : '');

  const withCo = ctx.coAvailable && ctx.hasCoColumn;
  const accOpts = [{ value: '', label: ctx.hasRules ? 'Konto (oder per Regel)…' : 'Konto wählen…' }]
    .concat(ctx.groupedAccountOptions({ exclude: ['4990'] }));
  const aPicker = makePicker({ cls: 'pp-batch-account', options: accOpts, value: ctx.ppBatch.accountId, wrapCls: `col-span-12 ${withCo ? 'sm:col-span-7' : 'sm:col-span-9'} min-w-0`, btnCls: 'text-xs text-white' });
  bar.querySelector('#pp-batch-acc')?.replaceWith(aPicker);
  aPicker.addEventListener('change', e => { ctx.ppBatch.accountId = e.target.value; updateUi(); });

  if (withCo) {
    const coSlot = bar.querySelector('#pp-batch-co-slot');
    const coCtrl = coSlot ? ctx.mountCoTriplePickers(coSlot, {
      coId: ctx.ppBatch.coId,
      onChange: id => { ctx.ppBatch.coId = id; updateUi(); }
    }) : null;
    ctx.bindNewCoForm(bar.querySelector('.pp-new-co'), bar.querySelector('#pp-new-co-btn'), {
      onCreated: co => {
        ctx.ppBatch.coId = co.id;
        coCtrl?.setCoId(co.id);
        updateUi();
      }
    });
    bar.querySelector('#pp-batch-accrual')?.addEventListener('input', e => {
      ctx.ppBatch.accrual = Math.max(1, parseInt(e.target.value, 10) || 1);
    });
  }

  const selectAllEl = bar.querySelector('#pp-select-all');
  const selectLbl = bar.querySelector('#pp-select-label');
  const hintEl = bar.querySelector('#pp-batch-hint');
  const enrichBtn = bar.querySelector('#pp-batch-enrich');
  const applyBtn = bar.querySelector('#pp-batch-apply');
  const eur = n => `${n >= 0 ? '+' : ''}${n.toFixed(2).replace('.', ',')} €`;

  const updateUi = () => {
    const selMatches = matches.filter(m => ctx.ppBatch.selected.has(String(m.doc.id)));
    const n = selMatches.length;
    if (selectAllEl) {
      selectAllEl.checked = n > 0 && n === matches.length;
      selectAllEl.indeterminate = n > 0 && n < matches.length;
    }
    if (selectLbl) selectLbl.textContent = n ? `${n} von ${matches.length} gewählt` : 'Alle wählen';

    let missingRule = 0;
    let sum = 0;
    for (const m of selMatches) {
      const bankAmt = Number(ctx.findBankItem(m.doc)?.amount) || 0;
      sum += bankAmt;
      if (!ctx.ppBatch.accountId) {
        const p = m.payment;
        if (p.positions.length > 1 && !p.unsplit) {
          if (p.positions.some(pos => !suggestFor(m, pos.description))) missingRule++;
        } else {
          const desc = p.positions.map(x => x.description).filter(Boolean).join(' · ') || p.name || '';
          if (!suggestFor(m, desc)) missingRule++;
        }
      }
    }

    if (hintEl) {
      if (!n) {
        hintEl.textContent = 'Treffer anhaken, um mehrere Positionen gemeinsam einem Konto / Auftrag zuzuordnen.';
        hintEl.className = 'text-[11px] text-zinc-400';
      } else if (!ctx.ppBatch.accountId && missingRule > 0) {
        hintEl.textContent = `${n} gewählt (${eur(sum)}) · Für ${missingRule} Position(en) greift keine Regel – bitte Konto wählen.`;
        hintEl.className = 'text-[11px] text-amber-300';
      } else {
        hintEl.textContent = `${n} gewählt · Summe ${eur(sum)}${!ctx.ppBatch.accountId ? ' · Konto per Regel' : ''}`;
        hintEl.className = 'text-[11px] text-zinc-300';
      }
    }

    if (enrichBtn) {
      enrichBtn.textContent = ctx.ppBatch.busy ? 'Übernehme…' : `Artikelnamen auf 4990 übernehmen (${n})`;
      enrichBtn.disabled = ctx.ppBatch.busy || n === 0;
    }
    if (applyBtn) {
      applyBtn.textContent = ctx.ppBatch.busy ? 'Buche…' : `Ausgewählte buchen (${n})`;
      applyBtn.disabled = ctx.ppBatch.busy || n === 0 || (!ctx.ppBatch.accountId && missingRule > 0);
    }
  };

  selectAllEl?.addEventListener('change', e => {
    if (ctx.ppBatch.busy) return;
    const checked = e.target.checked;
    for (const m of matches) {
      const id = String(m.doc.id);
      if (checked) ctx.ppBatch.selected.add(id);
      else ctx.ppBatch.selected.delete(id);
    }
    ctx.container.querySelectorAll('.pp-select').forEach(cb => {
      cb.checked = checked;
      cb.closest('.pp-row')?.classList.toggle('bg-sky-500/10', checked);
      cb.closest('.pp-row')?.classList.toggle('rounded', checked);
    });
    updateUi();
  });

  ctx.container.querySelectorAll('.pp-select').forEach(cb => cb.addEventListener('change', e => {
    if (ctx.ppBatch.busy) { e.target.checked = !e.target.checked; return; }
    const id = String(e.target.dataset.docId || '');
    if (e.target.checked) ctx.ppBatch.selected.add(id);
    else ctx.ppBatch.selected.delete(id);
    e.target.closest('.pp-row')?.classList.toggle('bg-sky-500/10', e.target.checked);
    e.target.closest('.pp-row')?.classList.toggle('rounded', e.target.checked);
    updateUi();
  }));

  enrichBtn?.addEventListener('click', () => {
    applyDetailBatch(ctx, suggestFor, { enrichOnly: true }).catch(e => {
      ctx.ppBatch.busy = false;
      ctx.onNotify('Übernahme auf 4990 fehlgeschlagen: ' + (e.message || e));
      ctx.renderList();
    });
  });

  applyBtn?.addEventListener('click', () => {
    applyDetailBatch(ctx, suggestFor).catch(e => {
      ctx.ppBatch.busy = false;
      ctx.onNotify('Sammelbuchung fehlgeschlagen: ' + (e.message || e));
      ctx.renderList();
    });
  });

  updateUi();
}

function buildBankDescription(bankItem, payment) {
  const orig = String(bankItem?.description || '').trim();
  const base = (orig && orig !== 'Split-Buchung Bankseite') ? orig : '';
  const oid = payment?.orderId ? String(payment.orderId).trim() : '';
  if (!oid) return base || 'Split-Buchung Bankseite';
  if (base.toUpperCase().includes(oid.toUpperCase())) return base;
  return base ? `${base} · ${oid}` : oid;
}

export async function applyDetailBatch(ctx, suggestFor, { enrichOnly = false } = {}) {
  if (ctx.ppBatch.busy || !ctx.ppResult?.matches.length) return;
  const selMatches = ctx.ppResult.matches.filter(m => ctx.ppBatch.selected.has(String(m.doc.id)));
  if (!selMatches.length) return;

  ctx.ppBatch.busy = true;
  const enrichBtn = ctx.container?.querySelector('#pp-batch-enrich');
  const applyBtn = ctx.container?.querySelector('#pp-batch-apply');
  const progWrap = ctx.container?.querySelector('#pp-progress');
  const progLbl = ctx.container?.querySelector('#pp-progress-label');
  const progPct = ctx.container?.querySelector('#pp-progress-pct');
  const progBar = ctx.container?.querySelector('#pp-progress-bar');
  const total = selMatches.length;
  const setProgress = (done, label) => {
    const pct = total ? Math.round((done / total) * 100) : 0;
    if (progWrap) progWrap.classList.remove('hidden');
    if (progLbl) progLbl.textContent = label;
    if (progPct) progPct.textContent = `${pct} %`;
    if (progBar) progBar.style.width = `${pct}%`;
    if (enrichBtn) enrichBtn.disabled = true;
    if (applyBtn) {
      applyBtn.disabled = true;
      applyBtn.textContent = `Buche ${done}/${total}…`;
    }
  };
  setProgress(0, enrichOnly ? `Übernehme Artikelnamen für ${total} Beleg(e)…` : `Buche ${total} Beleg(e)…`);

  const coId = (!enrichOnly && ctx.coAvailable && ctx.hasCoColumn && ctx.ppBatch.coId) ? ctx.ppBatch.coId : null;
  const accrual = (!enrichOnly && ctx.coAvailable && ctx.hasCoColumn) ? (Math.max(1, parseInt(ctx.ppBatch.accrual, 10) || 1)) : 1;
  let booked = 0, skipped = 0, done = 0;
  const learnRows = new Map();
  const batchNewDocIds = [];
  const batchRevertedSnaps = [];

  for (const m of selMatches) {
    const freshDoc = ctx.rawDocuments.find(d => d.id === m.doc.id) || m.doc;
    if (freshDoc.status === 'reversed') {
      ctx.ppResult.matches = ctx.ppResult.matches.filter(x => x.doc.id !== m.doc.id);
      ctx.ppBatch.selected.delete(String(m.doc.id));
      skipped++;
      done++;
      setProgress(done, `Beleg ${done} / ${total} verarbeitet…`);
      continue;
    }
    const bankItem = ctx.findBankItem(freshDoc);
    const bankAmt = Number(bankItem?.amount) || 0;
    const sign = bankAmt < 0 ? 1 : -1;
    const p = m.payment;
    const fallbackDesc = (freshDoc.fin_document_items || []).find(i => i.account_id === '4990')?.description
      || bankItem?.description || '';
    const bankDescription = buildBankDescription(bankItem, p);
    let splits = [];

    if (p.positions.length > 1 && !p.unsplit) {
      splits = p.positions.map(pos => {
        const desc = (pos.description || '').trim() || fallbackDesc;
        const acc = enrichOnly ? '4990' : (pos.account_id || ctx.ppBatch.accountId || suggestFor(m, desc));
        return {
          account_id: acc,
          amount: sign * Math.abs(Number(pos.amount) || 0),
          description: desc,
          cost_object_id: pos.cost_object_id || coId,
          accrual_months: accrual
        };
      });
      const sum = splits.reduce((s, x) => s + x.amount, 0);
      if (enrichOnly && Math.abs(sum + bankAmt) > 0.01) {
        const joined = p.positions.map(x => x.description).filter(Boolean).join(' · ') || p.description || fallbackDesc;
        splits = [{
          account_id: '4990',
          amount: sign * Math.abs(bankAmt),
          description: joined,
          cost_object_id: null,
          accrual_months: 1
        }];
      } else if (splits.some(s => !s.account_id) || Math.abs(sum + bankAmt) > 0.01) {
        skipped++;
        done++;
        setProgress(done, `Beleg ${done} / ${total} verarbeitet…`);
        continue;
      }
    } else {
      const desc = p.positions.map(x => x.description).filter(Boolean).join(' · ') || p.description || fallbackDesc;
      const acc = enrichOnly ? '4990' : (ctx.ppBatch.accountId || suggestFor(m, desc));
      if (!acc) {
        skipped++;
        done++;
        setProgress(done, `Beleg ${done} / ${total} verarbeitet…`);
        continue;
      }
      splits = [{
        account_id: acc,
        amount: sign * Math.abs(bankAmt),
        description: desc,
        cost_object_id: coId,
        accrual_months: accrual
      }];
    }

    try {
      const snap = ctx.snapshotDoc(freshDoc, freshDoc.id);
      const newDocId = await ctx.ledger.reclassifyOrSplitDocument(
        freshDoc.id,
        bankItem.account_id,
        bankAmt,
        splits,
        { notes: freshDoc.notes, preserveOpen: enrichOnly, bankDescription }
      );
      if (newDocId) batchNewDocIds.push(newDocId);
      if (snap) batchRevertedSnaps.push(snap);
      if (!enrichOnly) ctx.recordRecentInternalOrders(splits.map(sp => sp.cost_object_id));
      booked++;
      ctx.ppResult.matches = ctx.ppResult.matches.filter(x => x.doc.id !== freshDoc.id);
      ctx.ppBatch.selected.delete(String(freshDoc.id));
      if (!enrichOnly && ctx.hasRules && window.FinRules) {
        for (const sp of splits) {
          if (!sp.account_id || sp.account_id === '4990') continue;
          for (const r of window.FinRules.learn(sp.description, sp.account_id, ctx.rules)) {
            learnRows.set(r.keyword + '|' + r.account_id, r);
          }
        }
      }
    } catch (e) {
      if (/^Beleg gebucht|^Beleg wurde bereits storniert|^Beleg wird bereits umgebucht/i.test(e.message || '')) {
        ctx.ppResult.matches = ctx.ppResult.matches.filter(x => x.doc.id !== freshDoc.id);
        ctx.ppBatch.selected.delete(String(freshDoc.id));
        skipped++;
      } else {
        throw e;
      }
    }
    done++;
    setProgress(done, `Beleg ${done} / ${total} verarbeitet…`);
  }

  if (learnRows.size) {
    setProgress(total, 'Aktualisiere Stichwortregeln…');
    try { await ctx.saveRuleRows([...learnRows.values()]); }
    catch (e) { console.warn('Regeln lernen fehlgeschlagen:', e); }
  }

  setProgress(total, 'Ansicht wird aktualisiert…');
  ctx.ppBatch.busy = false;
  if (batchRevertedSnaps.length) {
    ctx.pushUndo({
      label: batchRevertedSnaps.length === 1 ? 'Beleg umgebucht' : `${batchRevertedSnaps.length} Belege umgebucht`,
      reverseDocIds: batchNewDocIds,
      recreateDocs: batchRevertedSnaps
    });
  }
  ctx.onNotify(`${booked} Beleg(e) gebucht${skipped ? `, ${skipped} übersprungen (bitte einzeln prüfen)` : ''}.`);
  await ctx.refresh();
}
