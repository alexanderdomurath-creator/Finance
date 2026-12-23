// statements.js – Vollständige Bilanz & GuV für Stash (liest nur, bucht nichts). Rechenlogik: report.js (window.FinReport).
import { showDrilldown } from './drilldown.js?v=20261223-004';
const R = window.FinReport;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const dateDe = d => String(d || '').split('-').reverse().join('.');
const CARD = 'bg-zinc-900 border border-zinc-800 rounded-xl p-4';
const SEG_ON = 'stash-brand-grad font-semibold', SEG_OFF = 'text-zinc-400 hover:text-zinc-200';
const KINDS = [['month', 'Monat'], ['quarter', 'Quartal'], ['year', 'Jahr'], ['all', 'Gesamt']];
const VIEWS = [['both', 'Bilanz & GuV'], ['balance', 'Nur Bilanz'], ['pnl', 'Nur GuV']];

const nowMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const deltaHtml = (cur, prev, invert = false) => {
  if (prev == null) return '<span class="text-zinc-600">—</span>';
  const diff = Math.round((cur - prev) * 100) / 100;
  if (Math.abs(diff) < 0.005) return '<span class="text-zinc-500">±0,00 €</span>';
  const good = invert ? diff < 0 : diff > 0;
  const cls = good ? 'text-emerald-400' : 'text-rose-400';
  return `<span class="${cls}">${diff > 0 ? '+' : ''}${esc(eur(diff))}</span>`;
};

export class StatementsController {
  constructor(supabase, toast, onNavigate) {
    this.sb = supabase;
    this.toast = toast;
    this.onNavigate = onNavigate || (() => {});
    this.kind = 'year';
    this.anchor = nowMonth();
    this.view = 'both';
    this.docs = null;
    this.accounts = [];
    this.realAssets = [];
    try { this.includeRealAssets = localStorage.getItem('stash_stmt_real_assets_v1') === '1'; }
    catch { this.includeRealAssets = false; }
  }

  async init(el, accounts) {
    this.el = el;
    this.accounts = accounts || [];
    if (!this.docs) await this.load();
    this.render();
  }

  async load() {
    this.el.innerHTML = `<div class="${CARD} text-sm text-zinc-400">Lade Hauptbuch für Bilanz & GuV…</div>`;
    const [assetRes, docs] = await Promise.all([
      this.sb.from('fin_assets').select('*'),
      (async () => {
        const out = [];
        for (let from = 0; ; from += 1000) {
          const { data, error } = await this.sb
            .from('fin_documents')
            .select('id, posting_date, status, fin_document_items ( account_id, amount )')
            .neq('status', 'reversed')
            .order('posting_date', { ascending: false })
            .order('id')
            .range(from, from + 999);
          if (error) throw error;
          out.push(...data);
          if (data.length < 1000) break;
        }
        return out;
      })()
    ]);
    this.realAssets = assetRes.error ? (window.FinAssets?.readAssetsFromStorage() || []) : (assetRes.data || []);
    this.docs = docs;
  }

  setPeriod(kind) {
    this.kind = kind;
    const cur = nowMonth();
    if (kind === 'all') this.anchor = cur;
    else if (this.anchor > cur) this.anchor = cur;
    this.render();
  }

  renderGroupList(groups, prevMap, opts = {}) {
    const { creditNature = false, showHeader = true, range = null, emptyText = 'Keine Buchungen im Zeitraum.' } = opts;
    if (!groups.length) return `<p class="text-xs text-zinc-500 py-2">${esc(emptyText)}</p>`;
    const hasPrev = prevMap != null;
    const header = showHeader ? `
      <div class="grid ${hasPrev ? 'grid-cols-[1fr_auto_auto_auto]' : 'grid-cols-[1fr_auto]'} gap-3 text-[11px] uppercase tracking-wide text-zinc-500 pb-1.5 border-b border-zinc-800/80">
        <span>Position / Konto</span>
        <span class="text-right w-24">Aktuell</span>
        ${hasPrev ? '<span class="text-right w-24 hidden sm:block">Vorperiode</span><span class="text-right w-24 hidden md:block">Δ</span>' : ''}
      </div>` : '';

    const hideSal = !!window.FinPrivacy?.isSalaryHidden();
    const mask = window.FinPrivacy?.MASK || '•••• €';
    const rowsHtml = groups.map(g => {
      const prevSum = hasPrev ? g.children.reduce((s, c) => s + (prevMap.get(c.id) || 0), 0) : null;
      const multi = g.children.length > 1 || g.children[0]?.id !== g.id;
      if (!multi) {
        const c = g.children[0];
        const prev = hasPrev ? (prevMap.get(c.id) || 0) : null;
        const isSal = hideSal && window.FinPrivacy?.isSalaryAccount(c.id, c.name);
        return `
          <button type="button" data-acc-id="${esc(c.id)}" data-credit="${creditNature ? '1' : '0'}"
            class="w-full text-left grid ${hasPrev ? 'grid-cols-[1fr_auto_auto_auto]' : 'grid-cols-[1fr_auto]'} gap-3 items-center py-1.5 px-1.5 -mx-1.5 rounded hover:bg-zinc-800/50 transition text-sm">
            <span class="truncate text-zinc-200"><span class="font-mono text-xs text-zinc-500 mr-1.5">${esc(c.id)}</span>${esc(c.name)}</span>
            <span class="font-mono tabular-nums text-right w-24 text-zinc-100">${esc(isSal ? mask : eur(c.amount))}</span>
            ${hasPrev ? `<span class="font-mono tabular-nums text-right w-24 text-zinc-400 hidden sm:block">${esc(isSal ? mask : eur(prev))}</span><span class="font-mono tabular-nums text-right w-24 hidden md:block">${isSal ? '–' : deltaHtml(c.amount, prev, opts.invertDelta)}</span>` : ''}
          </button>`;
      }
      const childrenHtml = g.children.map(c => {
        const prev = hasPrev ? (prevMap.get(c.id) || 0) : null;
        return `
          <button type="button" data-acc-id="${esc(c.id)}" data-credit="${creditNature ? '1' : '0'}"
            class="w-full text-left grid ${hasPrev ? 'grid-cols-[1fr_auto_auto_auto]' : 'grid-cols-[1fr_auto]'} gap-3 items-center py-1 pl-4 pr-1.5 -mx-1.5 rounded hover:bg-zinc-800/50 transition text-xs text-zinc-300">
            <span class="truncate"><span class="font-mono text-zinc-500 mr-1.5">${esc(c.id)}</span>${esc(c.name)}</span>
            <span class="font-mono tabular-nums text-right w-24">${esc(eur(c.amount))}</span>
            ${hasPrev ? `<span class="font-mono tabular-nums text-right w-24 text-zinc-500 hidden sm:block">${esc(eur(prev))}</span><span class="font-mono tabular-nums text-right w-24 hidden md:block">${deltaHtml(c.amount, prev, opts.invertDelta)}</span>` : ''}
          </button>`;
      }).join('');
      return `
        <details open class="group border-b border-zinc-800/40 last:border-b-0 py-1">
          <summary class="cursor-pointer list-none grid ${hasPrev ? 'grid-cols-[1fr_auto_auto_auto]' : 'grid-cols-[1fr_auto]'} gap-3 items-center py-1 px-1.5 -mx-1.5 rounded hover:bg-zinc-800/40 text-sm font-medium text-zinc-200">
            <span class="truncate flex items-center gap-1.5">
              <span class="text-zinc-500 text-xs transition-transform group-open:rotate-90">▸</span>
              <span class="font-mono text-xs text-zinc-500">${esc(g.id)}</span>
              <span>${esc(g.name)}</span>
            </span>
            <span class="font-mono tabular-nums text-right w-24">${esc(eur(g.amount))}</span>
            ${hasPrev ? `<span class="font-mono tabular-nums text-right w-24 text-zinc-400 font-normal hidden sm:block">${esc(eur(prevSum))}</span><span class="font-mono tabular-nums text-right w-24 font-normal hidden md:block">${deltaHtml(g.amount, prevSum, opts.invertDelta)}</span>` : ''}
          </summary>
          <div class="mt-0.5 space-y-0.5">${childrenHtml}</div>
        </details>`;
    }).join('');

    return `${header}<div class="divide-y divide-zinc-800/30">${rowsHtml}</div>`;
  }

  exportCsv(pnl, bs, range) {
    const hideSal = !!window.FinPrivacy?.isSalaryHidden();
    const isSal = (r) => hideSal && !!window.FinPrivacy?.isSalaryAccount(r.id, r.name);
    const incRows = pnl.incomeRows.filter(r => !isSal(r));
    const incTotal = hideSal ? incRows.reduce((s, r) => s + Number(r.amount || 0), 0) : pnl.incomeTotal;
    const netRes = hideSal ? incTotal - pnl.expenseTotal : pnl.netResult;
    const rows = [
      ['Bericht', 'Typ', 'Konto', 'Bezeichnung', 'Betrag EUR', 'Zeitraum / Stichtag'],
      ...incRows.map(r => ['GuV', 'Ertrag', r.id, r.name, r.amount.toFixed(2), `${range.from} bis ${range.to}`]),
      ['GuV', 'Summe Erträge', '', '', incTotal.toFixed(2), `${range.from} bis ${range.to}`],
      ...pnl.expenseRows.map(r => ['GuV', 'Aufwand', r.id, r.name, r.amount.toFixed(2), `${range.from} bis ${range.to}`]),
      ['GuV', 'Summe Aufwendungen', '', '', pnl.expenseTotal.toFixed(2), `${range.from} bis ${range.to}`],
      ['GuV', 'Periodenergebnis', '', '', netRes.toFixed(2), `${range.from} bis ${range.to}`],
      ...bs.assetRows.map(r => ['Bilanz', 'Aktiva', r.id, r.name, r.amount.toFixed(2), bs.asOfDate]),
      ['Bilanz', 'Summe Aktiva', '', '', bs.assetsTotal.toFixed(2), bs.asOfDate],
      ...bs.equityRows.map(r => ['Bilanz', 'Passiva / Eigenkapital', r.id, r.name, r.amount.toFixed(2), bs.asOfDate]),
      ['Bilanz', 'Passiva / Eigenkapital', '', 'Ergebnis Vorjahre', bs.priorYearsResult.toFixed(2), bs.asOfDate],
      ['Bilanz', 'Passiva / Eigenkapital', '', 'Laufendes Ergebnis', bs.currentYearResult.toFixed(2), bs.asOfDate],
      ...(bs.revaluationReserve ? [['Bilanz', 'Passiva / Eigenkapital', '', 'Sachwert-Bewertungsdifferenz', bs.revaluationReserve.toFixed(2), bs.asOfDate]] : []),
      ...bs.liabilityRows.map(r => ['Bilanz', 'Passiva / Fremdkapital', r.id, r.name, r.amount.toFixed(2), bs.asOfDate]),
      ['Bilanz', 'Summe Passiva', '', '', bs.passivaTotal.toFixed(2), bs.asOfDate]
    ];
    const csv = '\uFEFF' + R.toCsv(rows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `stash-bilanz-guv-${bs.asOfDate || 'gesamt'}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  render() {
    const docs = window.FinPrivacy?.filterDocs ? window.FinPrivacy.filterDocs(this.docs || []) : (this.docs || []);
    const accounts = window.FinPrivacy?.filterAccounts ? window.FinPrivacy.filterAccounts(this.accounts || []) : (this.accounts || []);
    const minDate = docs.reduce((m, d) => (!m || d.posting_date < m ? d.posting_date : m), null);
    const range = R.periodRange(this.kind, this.anchor, minDate);
    const prevRange = R.previousRange(range);
    const pnl = R.incomeStatement(docs, accounts, range);
    const prevPnl = prevRange ? R.incomeStatement(docs, accounts, prevRange) : null;
    const realParam = this.includeRealAssets ? this.realAssets : null;
    const bs = R.balanceSheet(docs, accounts, range.to, realParam);
    const prevBs = prevRange ? R.balanceSheet(docs, accounts, prevRange.to, realParam) : null;

    const prevIncMap = prevPnl ? new Map(prevPnl.incomeRows.map(r => [r.id, r.amount])) : null;
    const prevExpMap = prevPnl ? new Map(prevPnl.expenseRows.map(r => [r.id, r.amount])) : null;
    const prevAstMap = prevBs ? new Map(prevBs.assetRows.map(r => [r.id, r.amount])) : null;
    const prevLiaMap = prevBs ? new Map(prevBs.liabilityRows.map(r => [r.id, r.amount])) : null;
    const balanced = Math.abs(bs.diff) < 0.01;
    const canShift = this.kind !== 'all';

    const controls = `
      <div class="${CARD} flex flex-wrap items-center gap-3 justify-between">
        <div class="flex flex-wrap items-center gap-2">
          <div class="inline-flex bg-zinc-950 border border-zinc-800 rounded-lg p-0.5 text-xs">
            ${VIEWS.map(([v, lbl]) => `<button type="button" data-stmt-view="${v}" class="px-2.5 py-1 rounded-md transition ${this.view === v ? SEG_ON : SEG_OFF}">${esc(lbl)}</button>`).join('')}
          </div>
          <div class="inline-flex bg-zinc-950 border border-zinc-800 rounded-lg p-0.5 text-xs">
            ${KINDS.map(([k, lbl]) => `<button type="button" data-stmt-kind="${k}" class="px-2.5 py-1 rounded-md transition ${this.kind === k ? SEG_ON : SEG_OFF}">${esc(lbl)}</button>`).join('')}
          </div>
          <div class="flex items-center gap-1">
            <button type="button" id="stmt-prev" ${canShift ? '' : 'disabled'} class="px-2 py-1 rounded bg-zinc-950 border border-zinc-800 text-zinc-300 hover:bg-zinc-800 disabled:opacity-30 text-xs">‹</button>
            <span class="text-sm font-medium text-zinc-100 px-2">${esc(range.label)}</span>
            <button type="button" id="stmt-next" ${canShift ? '' : 'disabled'} class="px-2 py-1 rounded bg-zinc-950 border border-zinc-800 text-zinc-300 hover:bg-zinc-800 disabled:opacity-30 text-xs">›</button>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-3 text-xs">
          <label class="inline-flex items-center gap-1.5 text-zinc-300 cursor-pointer select-none">
            <input type="checkbox" id="stmt-real-assets" ${this.includeRealAssets ? 'checked' : ''} class="rounded border-zinc-700 bg-zinc-950 text-emerald-500">
            <span>Sachwerte (Nebenbuch)</span>
          </label>
          <button type="button" id="stmt-csv" class="px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-300 hover:bg-zinc-800">CSV-Export</button>
          <button type="button" id="stmt-reload" class="px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-300 hover:bg-zinc-800">Aktualisieren</button>
        </div>
      </div>`;

    const bsHtml = `
      <section class="space-y-3" data-stmt-section="balance">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 class="text-base font-semibold text-zinc-100">Bilanz zum ${esc(dateDe(bs.asOfDate))}</h2>
            <p class="text-xs text-zinc-400">Alle aktiven Belege bis einschließlich Stichtag${prevBs ? ` · Vergleich: ${esc(dateDe(prevBs.asOfDate))}` : ''}</p>
          </div>
          <span class="text-xs px-2.5 py-1 rounded-full border ${balanced ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300' : 'bg-amber-500/10 border-amber-500/30 text-amber-300'}">
            ${balanced ? '✓ Ausgeglichen (Aktiva = Passiva)' : `Abweichung: ${esc(eur(bs.diff))}`}
          </span>
        </div>
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
          <div class="${CARD} space-y-3">
            <div class="flex items-center justify-between border-b border-zinc-800 pb-2">
              <h3 class="text-sm font-semibold text-emerald-300">Aktiva (Mittelverwendung)</h3>
              <span class="font-mono tabular-nums text-sm font-semibold text-zinc-100">${esc(eur(bs.assetsTotal))}</span>
            </div>
            ${this.renderGroupList(bs.assetGroups, prevAstMap, { creditNature: false, emptyText: 'Keine Aktivbestände.' })}
            <div class="flex items-center justify-between pt-2 border-t border-zinc-700 text-sm font-semibold">
              <span>Summe Aktiva</span>
              <span class="font-mono tabular-nums text-zinc-100">${esc(eur(bs.assetsTotal))}</span>
            </div>
          </div>

          <div class="${CARD} space-y-4">
            <div class="flex items-center justify-between border-b border-zinc-800 pb-2">
              <h3 class="text-sm font-semibold text-sky-300">Passiva (Mittelherkunft)</h3>
              <span class="font-mono tabular-nums text-sm font-semibold text-zinc-100">${esc(eur(bs.passivaTotal))}</span>
            </div>

            <div class="space-y-2">
              <div class="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-zinc-400">
                <span>Eigenkapital</span>
                <span class="font-mono tabular-nums text-zinc-200">${esc(eur(bs.equityTotal))}</span>
              </div>
              <div class="space-y-1 text-sm">
                ${bs.equityRows.map(r => `
                  <button type="button" data-acc-id="${esc(r.id)}" data-credit="1" class="w-full text-left flex items-center justify-between py-1 px-1.5 -mx-1.5 rounded hover:bg-zinc-800/50">
                    <span class="truncate text-zinc-200"><span class="font-mono text-xs text-zinc-500 mr-1.5">${esc(r.id)}</span>${esc(r.name)}</span>
                    <span class="font-mono tabular-nums text-zinc-100">${esc(eur(r.amount))}</span>
                  </button>`).join('')}
                <div class="flex items-center justify-between py-1 text-zinc-300">
                  <span>Ergebnis Vorjahre</span>
                  <span class="font-mono tabular-nums">${esc(eur(bs.priorYearsResult))}</span>
                </div>
                <div class="flex items-center justify-between py-1 text-zinc-300">
                  <span>Laufendes Ergebnis (${esc(bs.asOfDate.slice(0, 4))})</span>
                  <span class="font-mono tabular-nums ${bs.currentYearResult >= 0 ? 'text-emerald-300' : 'text-rose-300'}">${esc(eur(bs.currentYearResult))}</span>
                </div>
                ${bs.revaluationReserve ? `
                  <div class="flex items-center justify-between py-1 text-zinc-400 text-xs">
                    <span>Sachwert-Bewertungsdifferenz (Nebenbuch vs. 15xx)</span>
                    <span class="font-mono tabular-nums">${esc(eur(bs.revaluationReserve))}</span>
                  </div>` : ''}
              </div>
            </div>

            <div class="space-y-2 pt-2 border-t border-zinc-800">
              <div class="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-zinc-400">
                <span>Fremdkapital / Verbindlichkeiten</span>
                <span class="font-mono tabular-nums text-zinc-200">${esc(eur(bs.liabilitiesTotal))}</span>
              </div>
              ${this.renderGroupList(bs.liabilityGroups, prevLiaMap, { creditNature: true, invertDelta: true, showHeader: false, emptyText: 'Keine Verbindlichkeiten.' })}
            </div>

            <div class="flex items-center justify-between pt-2 border-t border-zinc-700 text-sm font-semibold">
              <span>Summe Passiva</span>
              <span class="font-mono tabular-nums text-zinc-100">${esc(eur(bs.passivaTotal))}</span>
            </div>
          </div>
        </div>
      </section>`;

    const pnlHtml = `
      <section class="space-y-3" data-stmt-section="pnl">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 class="text-base font-semibold text-zinc-100">Gewinn- und Verlustrechnung (GuV) · ${esc(range.label)}</h2>
            <p class="text-xs text-zinc-400">${esc(dateDe(range.from))} bis ${esc(dateDe(range.to))}${prevRange ? ` · Vergleich: ${esc(prevRange.label)}` : ''}</p>
          </div>
          ${pnl.unclear > 0 ? `
            <button type="button" id="stmt-open-4990" class="text-xs px-2.5 py-1 rounded-full bg-amber-500/10 border border-amber-500/30 text-amber-300 hover:bg-amber-500/20">
              ⚠ ${esc(eur(pnl.unclear))} auf Klärung (4990) → im Journal prüfen
            </button>` : ''}
        </div>

        <div class="${CARD} space-y-4">
          <div class="space-y-2">
            <div class="flex items-center justify-between border-b border-zinc-800 pb-1.5">
              <h3 class="text-sm font-semibold text-emerald-300">Erträge</h3>
              <div class="flex items-center gap-4 text-sm font-mono tabular-nums">
                <span class="font-semibold text-emerald-300">${esc(eur(pnl.incomeTotal))}</span>
                ${prevPnl ? `<span class="text-xs text-zinc-400 hidden sm:inline">Vorperiode: ${esc(eur(prevPnl.incomeTotal))} (${deltaHtml(pnl.incomeTotal, prevPnl.incomeTotal)})</span>` : ''}
              </div>
            </div>
            ${this.renderGroupList(pnl.incomeGroups, prevIncMap, { creditNature: true, range, emptyText: 'Keine Erträge im Zeitraum.' })}
          </div>

          <div class="space-y-2 pt-2 border-t border-zinc-800">
            <div class="flex items-center justify-between border-b border-zinc-800 pb-1.5">
              <h3 class="text-sm font-semibold text-rose-300">Aufwendungen</h3>
              <div class="flex items-center gap-4 text-sm font-mono tabular-nums">
                <span class="font-semibold text-rose-300">${esc(eur(pnl.expenseTotal))}</span>
                ${prevPnl ? `<span class="text-xs text-zinc-400 hidden sm:inline">Vorperiode: ${esc(eur(prevPnl.expenseTotal))} (${deltaHtml(pnl.expenseTotal, prevPnl.expenseTotal, true)})</span>` : ''}
              </div>
            </div>
            ${this.renderGroupList(pnl.expenseGroups, prevExpMap, { creditNature: false, invertDelta: true, range, emptyText: 'Keine Aufwendungen im Zeitraum.' })}
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-zinc-700 text-sm font-semibold">
            <span>Periodenergebnis (Überschuss / Fehlbetrag)</span>
            <div class="flex items-center gap-4 font-mono tabular-nums">
              <span class="${pnl.netResult >= 0 ? 'text-emerald-300' : 'text-rose-300'}">${esc(eur(pnl.netResult))}</span>
              ${prevPnl ? `<span class="text-xs font-normal text-zinc-400 hidden sm:inline">Vorperiode: ${esc(eur(prevPnl.netResult))} (${deltaHtml(pnl.netResult, prevPnl.netResult)})</span>` : ''}
            </div>
          </div>
        </div>
      </section>`;

    this.el.innerHTML = `<div class="space-y-5">${controls}${this.view !== 'pnl' ? bsHtml : ''}${this.view !== 'balance' ? pnlHtml : ''}</div>`;

    this.el.querySelectorAll('[data-stmt-view]').forEach(b => b.onclick = () => { this.view = b.dataset.stmtView; this.render(); });
    this.el.querySelectorAll('[data-stmt-kind]').forEach(b => b.onclick = () => this.setPeriod(b.dataset.stmtKind));
    const prevBtn = this.el.querySelector('#stmt-prev');
    const nextBtn = this.el.querySelector('#stmt-next');
    if (prevBtn) prevBtn.onclick = () => { this.anchor = R.shiftAnchor(this.kind, this.anchor, -1); this.render(); };
    if (nextBtn) nextBtn.onclick = () => { this.anchor = R.shiftAnchor(this.kind, this.anchor, 1); this.render(); };
    const raChk = this.el.querySelector('#stmt-real-assets');
    if (raChk) raChk.onchange = () => {
      this.includeRealAssets = raChk.checked;
      try { localStorage.setItem('stash_stmt_real_assets_v1', raChk.checked ? '1' : '0'); } catch { /* ignore */ }
      this.render();
    };
    const csvBtn = this.el.querySelector('#stmt-csv');
    if (csvBtn) csvBtn.onclick = () => this.exportCsv(pnl, bs, range);
    const reloadBtn = this.el.querySelector('#stmt-reload');
    if (reloadBtn) reloadBtn.onclick = async () => { this.docs = null; await this.init(this.el, this.accounts); };
    const clrBtn = this.el.querySelector('#stmt-open-4990');
    if (clrBtn) clrBtn.onclick = () => this.onNavigate('tx', { filter: 'unassigned' });

    const accMap = R.accountMap(accounts);
    this.el.querySelectorAll('[data-acc-id]').forEach(b => {
      b.onclick = () => {
        const id = b.dataset.accId;
        const info = accMap.get(id) || { id, name: id };
        const inPnl = Boolean(b.closest('[data-stmt-section="pnl"]'));
        showDrilldown(this.sb, {
          title: `${info.id} · ${info.name}`,
          subtitle: inPnl ? `GuV-Zeitraum: ${range.label}` : `Bilanz-Buchungen bis ${dateDe(bs.asOfDate)}`,
          accountIds: [id],
          accounts: accMap,
          creditNature: b.dataset.credit === '1',
          range: inPnl ? { fromMonth: range.fromMonth, toMonth: range.toMonth } : undefined,
          onSelectDoc: (docId) => this.onNavigate('tx', { docId, returnTo: 'statements' })
        });
      };
    });
  }
}
