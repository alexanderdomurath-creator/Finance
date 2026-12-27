// drilldown.js – Drilldown auf die Einzelbelege hinter einem Kontensaldo oder einem Kontierungsobjekt (liest nur).
// Konto:  alle Positionen der Konten (inkl. Unterkonten), Betrag in natürlicher Richtung.
// Objekt: Aufwandspositionen mit cost_object_id; bei Zeitraum wird der Betrag wie in FinReport.costObjectReport
//         per accrual_months auf Monate verteilt und nur der Anteil im Zeitraum gezählt (Summe = Ist der Auswertung).
const R = window.FinReport;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const dateDe = d => String(d || '').split('-').reverse().join('.');
const PAGE = 1000, MAX_ROWS = 5000;

async function fetchDocs(sb, itemCols, filterCol, ids, dateRange = null) {
  const out = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    let q = sb.from('fin_documents')
      .select(`id, posting_date, status, reversed_by_doc_id, source, fin_merchants ( name ), fin_document_items!inner ( ${itemCols} )`)
      .neq('status', 'reversed')
      .is('reversed_by_doc_id', null);
    if (dateRange?.from) q = q.gte('posting_date', dateRange.from);
    if (dateRange?.to) q = q.lte('posting_date', dateRange.to);
    q = filterCol ? q.in(`fin_document_items.${filterCol}`, ids) : q.is('fin_document_items.cost_object_id', null);
    const { data, error } = await q
      .order('posting_date', { ascending: false }).order('id')
      .range(from, from + PAGE - 1);
    if (error) throw error;
    out.push(...data);
    if (data.length < PAGE) break;
  }
  return out;
}

/** Normalisiert einen Zeitraum-Filter auf { from, to, label } oder null bei „Gesamt“. */
function normalizeRange(range, rangeLabel) {
  if (!range || range.kind === 'all') return null;
  const from = range.from || (range.fromMonth ? `${range.fromMonth}-01` : null);
  const to = range.to || (range.toMonth ? R.monthEnd(range.toMonth) : null);
  if (!from || !to) return null;
  const fallbackLabel = range.fromMonth && range.toMonth
    ? `${R.monthLabel(range.fromMonth)}${range.fromMonth === range.toMonth ? '' : ' – ' + R.monthLabel(range.toMonth)}`
    : `${dateDe(from)} – ${dateDe(to)}`;
  return {
    from,
    to,
    fromMonth: range.fromMonth || from.slice(0, 7),
    toMonth: range.toMonth || to.slice(0, 7),
    label: rangeLabel || range.label || fallbackLabel
  };
}

/**
 * opts: { title, subtitle, accountIds?: string[] (Konto-Modus), costObjectIds?: string[] (Objekt-Modus),
 *         accounts: FinReport.accountMap, creditNature?: boolean,
 *         range?: { kind?, label?, from?, to?, fromMonth?, toMonth? }, rangeLabel?: string,
 *         expectedAmount?: number, expectedCount?: number,
 *         onSelectDoc?: (docId: string) => void, onOpenJournal?: () => void }
 */
export async function showDrilldown(sb, opts) {
  if (!opts && sb && typeof sb === 'object' && !sb.from) {
    opts = sb;
    sb = null;
  }
  const overlay = document.createElement('div');
  overlay.className = 'fixed inset-0 z-[60] bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4';
  let closed = false;
  let showAll = false;
  let loadSeq = 0;
  const close = () => { closed = true; overlay.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });

  const hasPreloadedRows = Array.isArray(opts.rows);
  const isCo = !!opts.costObjectIds;
  const isUncoded = !!opts.uncoded;
  const isExpenseMode = isCo || isUncoded;
  const strictRange = hasPreloadedRows ? null : normalizeRange(opts.range, opts.rangeLabel);
  const canToggleAll = !hasPreloadedRows && !isExpenseMode && !!strictRange;
  const onSelectDocFn = typeof opts.onSelectDoc === 'function' ? opts.onSelectDoc : (typeof opts.onOpenDoc === 'function' ? opts.onOpenDoc : null);
  const canOpenJournal = typeof opts.onOpenJournal === 'function';
  const canSelect = !!onSelectDocFn;
  const hasExpected = Number.isFinite(opts.expectedAmount);
  const hasExpectedCount = Number.isFinite(opts.expectedCount);

  const filterChipsHtml = () => {
    const periodText = isExpenseMode
      ? (strictRange ? strictRange.label : 'Alle Zeiten')
      : (strictRange && !showAll ? strictRange.label : 'Alle Jahre');
    const periodCls = strictRange && !showAll
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
      : 'bg-zinc-800 text-zinc-300 border-zinc-700';
    return `<div class="flex flex-wrap items-center gap-1.5 mt-1.5">
      <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] border bg-zinc-800/90 text-zinc-200 border-zinc-700">${esc(opts.title)}</span>
      <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] border ${periodCls}">Zeitraum: ${esc(periodText)}</span>
      ${canToggleAll ? `<button type="button" data-dd-toggle-all class="px-2 py-0.5 rounded-full text-[11px] border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 hover:text-white transition-colors">${showAll ? `Nur ${esc(strictRange.label)}` : 'Alle Jahre einblenden'}</button>` : ''}
    </div>`;
  };

  const shell = body => `
    <div class="bg-zinc-900 border border-zinc-800 rounded-t-2xl sm:rounded-2xl w-full sm:max-w-2xl lg:max-w-3xl overflow-hidden text-zinc-100 shadow-2xl flex flex-col max-h-[85vh] sm:max-h-[90vh]">
      <div class="flex justify-between items-start gap-3 p-4 border-b border-zinc-800 shrink-0">
        <div class="min-w-0">
          <h3 class="truncate text-lg font-semibold text-white">${esc(opts.title)}</h3>
          <p class="text-xs text-zinc-400">${esc(showAll && strictRange ? `Alle gebuchten Belegpositionen (Filter „${strictRange.label}“ pausiert)` : (opts.subtitle || ''))}</p>
          ${hasPreloadedRows ? '' : filterChipsHtml()}
        </div>
        <div class="flex items-center gap-2 shrink-0">
          ${canOpenJournal ? '<button type="button" data-dd-journal class="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-200 whitespace-nowrap">Im Journal filtern</button>' : ''}
          <button type="button" data-dd-close class="text-zinc-400 hover:text-white text-xl leading-none px-1" aria-label="Schließen">✕</button>
        </div>
      </div>
      <div class="overflow-y-auto overflow-x-auto p-4">${body}</div>
    </div>`;

  const paint = body => {
    if (closed) return;
    overlay.innerHTML = shell(body);
    overlay.querySelector('[data-dd-close]').onclick = close;
    overlay.querySelector('[data-dd-toggle-all]')?.addEventListener('click', () => {
      showAll = !showAll;
      loadAndRender();
    });
    if (canOpenJournal) {
      overlay.querySelector('[data-dd-journal]')?.addEventListener('click', () => {
        close();
        opts.onOpenJournal();
      });
    }
    if (canSelect) {
      overlay.querySelectorAll('[data-dd-doc]').forEach(tr => {
        tr.addEventListener('click', () => {
          const docId = tr.dataset.ddDoc;
          if (!docId) return;
          close();
          onSelectDocFn(docId);
        });
      });
    }
  };

  document.body.appendChild(overlay);

  const renderPreloadedRows = () => {
    const pRows = opts.rows || [];
    const sum = Math.round((pRows.reduce((s, r) => s + Number(r.amount || 0), 0) + Number.EPSILON) * 100) / 100;
    const countText = `${pRows.length} Buchung${pRows.length === 1 ? '' : 'en'}`;
    const summaryBar = `<div class="mb-3 rounded-xl border border-zinc-800 bg-zinc-950/70 px-3.5 py-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="text-xs text-zinc-400"><span class="font-medium text-zinc-200">Summe:</span> ${countText}</div>
        <span class="font-mono text-base font-semibold tabular-nums ${sum < 0 ? 'text-emerald-400' : 'text-zinc-100'}">${eur(sum)}</span>
      </div>
    </div>`;
    if (!pRows.length) {
      return paint(`${summaryBar}
        <div class="rounded-xl border border-zinc-800/80 bg-zinc-950/40 p-6 text-center">
          <p class="text-sm text-zinc-300">Keine Buchungen vorhanden.</p>
        </div>`);
    }
    paint(`${summaryBar}
      <div class="hidden sm:block">
        <table class="w-full text-sm">
          <thead><tr class="text-left text-xs text-zinc-500">
            <th class="pb-2 pr-3 font-normal">Datum</th>
            <th class="pb-2 pr-3 font-normal">Text / Details</th>
            <th class="pb-2 font-normal text-right">Betrag</th>
          </tr></thead>
          <tbody>${pRows.map(r => {
            const amt = Number(r.amount || 0);
            const hasDoc = canSelect && r.docId;
            return `<tr ${hasDoc ? `data-dd-doc="${esc(r.docId)}" title="Beleg im Journal öffnen"` : ''} class="border-t border-zinc-800/80 align-top${hasDoc ? ' hover:bg-zinc-800/60 cursor-pointer transition-colors group' : ''}">
              <td class="py-1.5 pr-3 text-xs text-zinc-400 whitespace-nowrap">${esc(dateDe(r.date))}</td>
              <td class="py-1.5 pr-3 min-w-0">
                <div class="text-zinc-200${hasDoc ? ' group-hover:text-emerald-300 transition-colors' : ''}">${esc(r.merchant || '–')}</div>
                ${r.desc ? `<div class="text-xs text-zinc-500">${esc(r.desc)}</div>` : ''}
              </td>
              <td class="py-1.5 text-right font-mono tabular-nums whitespace-nowrap ${amt < 0 ? 'text-emerald-400' : 'text-zinc-200'}">${eur(amt)}</td>
            </tr>`;
          }).join('')}</tbody>
          <tfoot><tr class="border-t border-zinc-700 font-semibold">
            <td class="pt-2 pr-3" colspan="2">${countText}</td>
            <td class="pt-2 text-right font-mono tabular-nums">${eur(sum)}</td>
          </tr></tfoot>
        </table>
      </div>
      <div class="sm:hidden divide-y divide-zinc-800/80">
        ${pRows.map(r => {
          const amt = Number(r.amount || 0);
          const hasDoc = canSelect && r.docId;
          return `<div ${hasDoc ? `data-dd-doc="${esc(r.docId)}"` : ''} class="py-2.5 flex items-start justify-between gap-3${hasDoc ? ' active:bg-zinc-800/60 cursor-pointer' : ''}">
            <div class="min-w-0 flex-1">
              <div class="text-[11px] text-zinc-500">${esc(dateDe(r.date))}</div>
              <div class="text-sm text-zinc-100 leading-snug">${esc(r.merchant || '–')}</div>
              ${r.desc ? `<div class="text-[11px] text-zinc-400 mt-0.5 leading-snug">${esc(r.desc)}</div>` : ''}
            </div>
            <div class="font-mono text-sm font-semibold tabular-nums shrink-0 ${amt < 0 ? 'text-emerald-400' : 'text-zinc-100'}">${eur(amt)}</div>
          </div>`;
        }).join('')}
      </div>
      ${canSelect ? '<p class="text-xs text-zinc-500 mt-2">Antippen/Klicken auf eine Zeile öffnet den Beleg im Journal.</p>' : ''}`);
  };

  if (hasPreloadedRows) {
    renderPreloadedRows();
    return;
  }

  const loadAndRender = async () => {
    const seq = ++loadSeq;
    paint('<p class="text-sm text-zinc-400">Lade Belege …</p>');
    try {
      const activeRange = showAll ? null : strictRange;
      const queryRange = !isExpenseMode ? activeRange : null; // Bei CO/Unkontiert kann accrual_months ältere Belege anteilig einbringen
      const docs = isUncoded
        ? await fetchDocs(sb, 'id, line_no, account_id, amount, description, cost_object_id, accrual_months', null, null, null)
        : isCo
          ? await fetchDocs(sb, 'id, line_no, account_id, amount, description, cost_object_id, accrual_months', 'cost_object_id', opts.costObjectIds, null)
          : await fetchDocs(sb, 'id, line_no, account_id, amount, description', 'account_id', opts.accountIds, queryRange);
      if (closed || seq !== loadSeq) return;

      const idSet = new Set(isCo ? opts.costObjectIds : (opts.accountIds || []));
      const accFilterSet = isCo && opts.accountIds?.length ? new Set(opts.accountIds.map(String)) : null;
      const map = opts.accounts;
      const accName = id => map?.get(id)?.name || id;
      const hideVape = !!window.FinPrivacy?.isVapeHidden();
      let vapeExcludedDocIds = null;
      if (hideVape && !isExpenseMode && docs.length) {
        const vapeIds = window.FinPrivacy?.getVapeAccountIds ? window.FinPrivacy.getVapeAccountIds() : ['4550'];
        if (vapeIds.length) {
          vapeExcludedDocIds = new Set();
          const docIds = docs.map(d => d.id);
          for (let i = 0; i < docIds.length; i += 500) {
            const { data: vRows } = await sb.from('fin_document_items')
              .select('document_id')
              .in('document_id', docIds.slice(i, i + 500))
              .in('account_id', vapeIds);
            for (const r of (vRows || [])) vapeExcludedDocIds.add(String(r.document_id));
          }
        }
      }
      if (closed || seq !== loadSeq) return;

      const inRange = activeRange && isExpenseMode ? new Set(R.monthRange(activeRange.fromMonth, activeRange.toMonth)) : null;

      const rows = [];
      const docIdSet = new Set();
      for (const d of docs) {
        if (!d || d.status === 'reversed' || d.reversed_by_doc_id) continue;
        if (!isExpenseMode && activeRange && (d.posting_date < activeRange.from || d.posting_date > activeRange.to)) continue;
        if (vapeExcludedDocIds && vapeExcludedDocIds.has(String(d.id))) continue;
        if (hideVape && window.FinPrivacy?.isVapeDoc(d)) continue;
        for (const it of d.fin_document_items || []) {
          if (hideVape && window.FinPrivacy?.isVapeAccount(it.account_id, accName(it.account_id))) continue;
          const amt = Number(it.amount) || 0;
          if (isExpenseMode) {
            if (isUncoded ? it.cost_object_id : !idSet.has(it.cost_object_id)) continue;
            if (R.classify(map?.get(it.account_id) || { id: it.account_id }) !== 'expense') continue;
            if (accFilterSet && !accFilterSet.has(String(it.account_id))) continue;
            const n = Number(it.accrual_months) || 1;
            let share = amt;
            if (inRange) {
              const start = String(d.posting_date).slice(0, 7);
              share = R.spreadAmount(amt, n).reduce((s, p, i) => (inRange.has(R.addMonths(start, i)) ? s + p : s), 0);
              if (Math.abs(share) < 0.005) continue;
            }
            rows.push({ d, it, amt, share, n });
            docIdSet.add(String(d.id));
          } else {
            if (!idSet.has(it.account_id)) continue;
            const v = opts.creditNature ? -amt : amt;
            rows.push({ d, it, amt: v, share: v, n: 1 });
            docIdSet.add(String(d.id));
          }
        }
      }
      rows.sort((a, b) => String(b.d.posting_date).localeCompare(String(a.d.posting_date)));
      const sum = Math.round((rows.reduce((s, r) => s + r.share, 0) + Number.EPSILON) * 100) / 100;
      const docCount = docIdSet.size;
      const showShare = isExpenseMode && !!activeRange;
      const truncated = docs.length >= MAX_ROWS;

      const countText = docCount !== rows.length
        ? `${rows.length} Position${rows.length === 1 ? '' : 'en'} · ${docCount} Beleg${docCount === 1 ? '' : 'e'}`
        : `${rows.length} Beleg${rows.length === 1 ? '' : 'e'}`;

      let reconHtml = '';
      if (hasExpected && !showAll) {
        const expected = Number(opts.expectedAmount);
        const delta = Math.round((sum - expected + Number.EPSILON) * 100) / 100;
        const countMismatch = hasExpectedCount && rows.length !== Number(opts.expectedCount);
        if (Math.abs(delta) < 0.005 && !countMismatch) {
          reconHtml = `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">✓ Entspricht Ausgangsbetrag</span>`;
        } else {
          const deltaStr = `${delta > 0 ? '+' : ''}${eur(delta)}`;
          reconHtml = `<div class="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            <span class="font-medium">Abgleich-Hinweis:</span> Referenz: <span class="font-mono font-semibold">${eur(expected)}</span>${countMismatch ? ` (${opts.expectedCount}×)` : ''} · Abweichung: <span class="font-mono font-semibold">${deltaStr}</span>
            <div class="text-[11px] text-amber-300/80 mt-0.5">Mögliche Ursache: Rundung, Split-/Gegenbuchung, aktiver Filter oder Zeitraumabweichung.</div>
          </div>`;
        }
      } else if (hasExpected && showAll && strictRange) {
        reconHtml = `<div class="mt-2 rounded-lg border border-zinc-700 bg-zinc-800/60 px-3 py-1.5 text-[11px] text-zinc-300">
          Alle Jahre eingeblendet · Referenz für <span class="font-medium">${esc(strictRange.label)}</span>: <span class="font-mono">${eur(opts.expectedAmount)}</span>${hasExpectedCount ? ` (${opts.expectedCount}×)` : ''}
        </div>`;
      }

      const summaryBar = `<div class="mb-3 rounded-xl border border-zinc-800 bg-zinc-950/70 px-3.5 py-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="text-xs text-zinc-400">
            <span class="font-medium text-zinc-200">Summe:</span> ${countText}
          </div>
          <div class="flex items-center gap-2">
            ${reconHtml && !reconHtml.startsWith('<div') ? reconHtml : ''}
            <span class="font-mono text-base font-semibold ${sum < 0 ? 'text-emerald-400' : 'text-zinc-100'}">${eur(sum)}</span>
          </div>
        </div>
        ${reconHtml.startsWith('<div') ? reconHtml : ''}
      </div>`;

      if (!rows.length) {
        const emptyFilterHint = activeRange ? ` im Zeitraum „${esc(activeRange.label)}“` : '';
        return paint(`${summaryBar}
          <div class="rounded-xl border border-zinc-800/80 bg-zinc-950/40 p-6 text-center">
            <p class="text-sm text-zinc-300">Keine Belege für <span class="font-medium">${esc(opts.title)}</span>${emptyFilterHint} vorhanden.</p>
            ${canToggleAll && !showAll ? `<button type="button" data-dd-empty-all class="mt-3 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-200">Alle Jahre einblenden</button>` : ''}
          </div>`);
      }

      paint(`${summaryBar}
        <table class="w-full text-sm">
          <thead><tr class="text-left text-xs text-zinc-500">
            <th class="pb-2 pr-3 font-normal">Datum</th><th class="pb-2 pr-3 font-normal">Händler / Text</th>
            <th class="pb-2 pr-3 font-normal">Konto</th>
            <th class="pb-2 pr-3 font-normal text-right">${showShare ? 'Beleg' : 'Betrag'}</th>
            ${showShare ? '<th class="pb-2 font-normal text-right">im Zeitraum</th>' : ''}
          </tr></thead>
          <tbody>${rows.map(r => {
            const m = r.d.fin_merchants?.name || '';
            const txt = r.it.description || '';
            const tag = r.d.source === 'ember_receipt' ? ' <span class="text-[10px] uppercase bg-sky-500/15 text-sky-300 px-1.5 py-0.5 rounded">Kassenbon</span>' : '';
            const acc = `<td class="py-1.5 pr-3 text-xs text-zinc-400 whitespace-nowrap"><span class="font-mono text-zinc-500">${esc(r.it.account_id)}</span> ${esc(accName(r.it.account_id))}</td>`;
            const accrual = isExpenseMode && r.n > 1 ? ` <span class="text-[10px] text-zinc-500">auf ${r.n} Monate</span>` : '';
            return `<tr ${canSelect ? `data-dd-doc="${esc(r.d.id)}" title="Beleg im Journal öffnen"` : ''} class="border-t border-zinc-800/80 align-top${canSelect ? ' hover:bg-zinc-800/60 cursor-pointer transition-colors group' : ''}">
              <td class="py-1.5 pr-3 text-xs text-zinc-400 whitespace-nowrap">${esc(dateDe(r.d.posting_date))}</td>
              <td class="py-1.5 pr-3 min-w-0"><div class="text-zinc-200 truncate max-w-[18rem]${canSelect ? ' group-hover:text-emerald-300 transition-colors' : ''}">${esc(m || txt || '–')}${tag}</div>${m && txt ? `<div class="text-xs text-zinc-500 truncate max-w-[18rem]">${esc(txt)}</div>` : ''}</td>
              ${acc}
              <td class="py-1.5 pr-3 text-right font-mono whitespace-nowrap ${r.amt < 0 ? 'text-emerald-400' : 'text-zinc-200'}">${eur(r.amt)}${accrual}</td>
              ${showShare ? `<td class="py-1.5 text-right font-mono whitespace-nowrap ${r.share < 0 ? 'text-emerald-400' : 'text-zinc-200'}">${eur(r.share)}</td>` : ''}
            </tr>`;
          }).join('')}</tbody>
          <tfoot><tr class="border-t border-zinc-700 font-semibold">
            <td class="pt-2 pr-3" colspan="3">${countText}</td>
            ${showShare ? '<td></td>' : ''}
            <td class="pt-2 text-right font-mono">${eur(sum)}</td>
          </tr></tfoot>
        </table>
        ${truncated ? `<p class="text-xs text-amber-400 mt-2">Nur die neuesten ${MAX_ROWS} Belege geladen.</p>` : ''}
        <p class="text-xs text-zinc-500 mt-2">${canSelect ? 'Klick auf eine Zeile öffnet den Beleg im Journal. ' : ''}${isUncoded
          ? 'Aufwandspositionen ohne Kontierung – die Summe entspricht exakt „Ohne Kontierung“ im Zeitraum.'
          : isCo
            ? (activeRange ? 'Betrag im Zeitraum = periodengerecht nach „auf n Monate“ verteilt – die Summe entspricht dem Ist der Auswertung.' : 'Gesamtbetrag aller Aufwandspositionen des Objekts.')
            : `Nur aktive Belege${activeRange ? ` im Zeitraum ${esc(activeRange.label)}` : ''}; stornierte zählen nie. Oberkonten enthalten ihre Unterkonten.`}</p>`);
    } catch (e) {
      if (closed || seq !== loadSeq) return;
      paint(`<p class="text-sm text-amber-400">Belege laden fehlgeschlagen: ${esc(e.message || e)}</p>`);
    }
  };

  overlay.addEventListener('click', e => {
    if (e.target.closest('[data-dd-empty-all]')) {
      showAll = true;
      loadAndRender();
    }
  });

  await loadAndRender();
}
