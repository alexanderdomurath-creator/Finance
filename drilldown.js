// drilldown.js – Drilldown auf die Einzelbelege hinter einem Kontensaldo oder einem Kontierungsobjekt (liest nur).
// Konto:  alle Positionen der Konten (inkl. Unterkonten), Betrag in natürlicher Richtung.
// Objekt: Aufwandspositionen mit cost_object_id; bei Zeitraum wird der Betrag wie in FinReport.costObjectReport
//         per accrual_months auf Monate verteilt und nur der Anteil im Zeitraum gezählt (Summe = Ist der Auswertung).
const R = window.FinReport;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const dateDe = d => String(d || '').split('-').reverse().join('.');
const PAGE = 1000, MAX_ROWS = 5000;

async function fetchDocs(sb, itemCols, filterCol, ids) {
  const out = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    let q = sb.from('fin_documents')
      .select(`id, posting_date, status, source, fin_merchants ( name ), fin_document_items!inner ( ${itemCols} )`)
      .neq('status', 'reversed');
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

/**
 * opts: { title, subtitle, accountIds?: string[] (Konto-Modus), costObjectIds?: string[] (Objekt-Modus),
 *         accounts: FinReport.accountMap, creditNature?: boolean, range?: { fromMonth, toMonth },
 *         onSelectDoc?: (docId: string) => void }
 */
export async function showDrilldown(sb, opts) {
  const overlay = document.createElement('div');
  overlay.className = 'fixed inset-0 z-[60] bg-black/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4';
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
  const canOpenJournal = typeof opts.onOpenJournal === 'function';
  const shell = body => `
    <div class="bg-zinc-900 border border-zinc-800 rounded-xl w-full max-w-3xl overflow-hidden text-zinc-100 shadow-2xl flex flex-col" style="max-height:92vh;max-height:92dvh">
      <div class="flex justify-between items-start gap-3 p-4 border-b border-zinc-800">
        <div class="min-w-0"><h3 class="truncate text-lg font-semibold text-white">${esc(opts.title)}</h3>
          <p class="text-xs text-zinc-400">${esc(opts.subtitle || '')}</p></div>
        <div class="flex items-center gap-2 shrink-0">
          ${canOpenJournal ? '<button type="button" data-dd-journal class="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-200 whitespace-nowrap">Im Journal filtern</button>' : ''}
          <button type="button" data-dd-close class="text-zinc-400 hover:text-white text-xl leading-none px-1" aria-label="Schließen">✕</button>
        </div>
      </div>
      <div class="overflow-auto p-4">${body}</div>
    </div>`;
  const canSelect = typeof opts.onSelectDoc === 'function';
  const paint = body => {
    overlay.innerHTML = shell(body);
    overlay.querySelector('[data-dd-close]').onclick = close;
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
          opts.onSelectDoc(docId);
        });
      });
    }
  };
  paint('<p class="text-sm text-zinc-400">Lade Belege …</p>');
  document.body.appendChild(overlay);

  try {
    const isCo = !!opts.costObjectIds;
    const isUncoded = !!opts.uncoded;
    const isExpenseMode = isCo || isUncoded;
    const docs = isUncoded
      ? await fetchDocs(sb, 'id, line_no, account_id, amount, description, cost_object_id, accrual_months', null, null)
      : isCo
        ? await fetchDocs(sb, 'id, line_no, account_id, amount, description, cost_object_id, accrual_months', 'cost_object_id', opts.costObjectIds)
        : await fetchDocs(sb, 'id, line_no, account_id, amount, description', 'account_id', opts.accountIds);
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
    const range = opts.range || null;
    const inRange = range ? new Set(R.monthRange(range.fromMonth, range.toMonth)) : null;

    const rows = [];
    for (const d of docs) {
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
        } else {
          if (!idSet.has(it.account_id)) continue;
          const v = opts.creditNature ? -amt : amt;
          rows.push({ d, it, amt: v, share: v, n: 1 });
        }
      }
    }
    rows.sort((a, b) => String(b.d.posting_date).localeCompare(String(a.d.posting_date)));
    const sum = rows.reduce((s, r) => s + r.share, 0);
    const showShare = isExpenseMode && !!range;
    const truncated = docs.length >= MAX_ROWS;

    if (!rows.length) return paint('<p class="text-sm text-zinc-500">Keine Belege vorhanden.</p>');
    paint(`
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
          <td class="pt-2 pr-3" colspan="3">${rows.length} Position${rows.length === 1 ? '' : 'en'}</td>
          ${showShare ? '<td></td>' : ''}
          <td class="pt-2 text-right font-mono" ${showShare ? '' : 'colspan="1"'}>${eur(sum)}</td>
          ${showShare ? '' : ''}
        </tr></tfoot>
      </table>
      ${truncated ? `<p class="text-xs text-amber-400 mt-2">Nur die neuesten ${MAX_ROWS} Belege geladen.</p>` : ''}
      <p class="text-xs text-zinc-500 mt-2">${canSelect ? 'Klick auf eine Zeile öffnet den Beleg im Journal. ' : ''}${isUncoded
        ? 'Aufwandspositionen ohne Kontierung – die Summe entspricht exakt „Ohne Kontierung“ im Zeitraum.'
        : isCo
          ? (range ? 'Betrag im Zeitraum = periodengerecht nach „auf n Monate“ verteilt – die Summe entspricht dem Ist der Auswertung.' : 'Gesamtbetrag aller Aufwandspositionen des Objekts.')
          : 'Alle aktiven Belege; stornierte zählen nie. Oberkonten enthalten ihre Unterkonten.'}</p>`);
  } catch (e) {
    paint(`<p class="text-sm text-amber-400">Belege laden fehlgeschlagen: ${esc(e.message || e)}</p>`);
  }
}
