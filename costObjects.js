// costObjects.js – Stammdatenpflege für Kostenstellen & Innenaufträge (Tab „Kontierung“)
import { confirmDialog } from './confirmDialog.js?v=20261228-006';
import { openTimeLedgerModal } from './timeLedgerModal.js?v=20261228-006';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const CARD = 'bg-zinc-900 border border-zinc-800 rounded-xl p-4';
const INPUT = 'bg-zinc-950 border border-zinc-800 rounded px-3 py-2 text-sm text-white w-full';
const BTN = 'stash-brand-grad font-semibold rounded-xl px-3 py-2 text-sm transition hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed';

const TYPES = { COST_CENTER: 'Kostenstelle', INTERNAL_ORDER: 'Innenauftrag', PROFIT_CENTER: 'Profit Center' };
const groupTitle = (type, label) => type === 'COST_CENTER' ? 'Kostenstellen' : type === 'INTERNAL_ORDER' ? 'Innenaufträge' : label;
const STATUS = {
  PLANNED: { label: 'Geplant', cls: 'bg-zinc-800 text-zinc-300 border-zinc-700' },
  ACTIVE: { label: 'Aktiv', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
  CLOSED: { label: 'Abgeschlossen', cls: 'bg-red-950/40 text-red-300 border-red-900/50' }
};
const CODE_RE = /^[A-Z0-9][A-Z0-9_-]{1,39}$/;
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const formatPeriod = o => window.FinReport?.formatOrderPeriod
  ? window.FinReport.formatOrderPeriod(o)
  : (o?.period_year ? (o.period_month ? `${MONTHS[o.period_month - 1].slice(0, 3)} ${o.period_year}` : String(o.period_year)) : '');

const numOrNull = v => { const n = parseFloat(String(v).replace(',', '.')); return Number.isFinite(n) ? n : null; };

export class CostObjectController {
  constructor(supabase, onNotify = null) {
    this.sb = supabase;
    this.onNotify = onNotify || ((m) => console.log(m));
    this.objects = [];
    this.usage = new Map();   // cost_object_id -> Anzahl Positionen
    this.available = true;    // false, solange die Migration fehlt
    this.editId = null;
    this.dialogOpen = false;
    this._onEsc = null;
    this.bulkCloseOpen = false;
    this.bulkFilter = { year: '', month: '', mode: 'exact', onlyBooked: false, activeSuggestion: '' };
    this.bulkSelected = new Set();
    this.orderFilter = { query: '', month: '', year: '', parent: '', sort: 'proximity' };
  }

  async init(containerEl) {
    this.container = containerEl;
    containerEl.innerHTML = `<div class="text-sm text-zinc-400">Lade…</div>`;
    await this.load();
    this.render();
  }

  async load() {
    const { data, error } = await this.sb.from('fin_cost_objects').select('*').order('code');
    if (error) {
      this.available = false;
      this.error = error.message || String(error);
      this.objects = [];
      return;
    }
    this.available = true;
    this.objects = data || [];

    // Verwendung zählen (seitenweise, damit mehr als 1000 Positionen kein Limit reißen)
    this.usage = new Map();
    this.usageKnown = false;
    for (let from = 0; ; from += 1000) {
      const { data: rows, error: e2 } = await this.sb
        .from('fin_document_items').select('cost_object_id, fin_documents!inner(status)')
        .not('cost_object_id', 'is', null)
        .neq('fin_documents.status', 'reversed')
        .order('id').range(from, from + 999);
      if (e2) break; // Spalte fehlt o. Ä.: Verwendung unbekannt, Löschen dann nicht anbieten
      (rows || []).forEach(r => this.usage.set(r.cost_object_id, (this.usage.get(r.cost_object_id) || 0) + 1));
      if (!rows || rows.length < 1000) { this.usageKnown = true; return; }
    }
    this.usageKnown = false;
  }

  render() {
    if (!this.available) {
      this.container.innerHTML = `<div class="${CARD} text-sm text-amber-400">
        Kontierungsobjekte nicht verfügbar (${esc(this.error)}). Bitte zuerst <span class="font-mono">supabase/co-cost-objects.sql</span> im Supabase SQL-Editor ausführen.</div>`;
      return;
    }
    this.hasAnnual = this.objects.some(o => 'annual_budget' in o);
    this.hasParent = this.objects.some(o => 'parent_cost_object_id' in o);
    this.hasPeriod = this.objects.length === 0 || this.objects.some(o => 'period_year' in o);

    const anchorBar = `
      <nav aria-label="Kontierungsobjekte" class="sticky top-2 z-20 mb-4 flex flex-wrap items-center gap-1.5 p-1.5 rounded-xl bg-zinc-900/95 backdrop-blur border border-zinc-800 shadow-sm">
        <span class="text-xs text-zinc-500 px-2">Springen zu:</span>
        ${Object.entries(TYPES).map(([type, label]) => {
          const count = this.objects.filter(o => o.type === type).length;
          return `<button type="button" data-co-jump="co-group-${type}" class="px-2.5 py-1 rounded-lg text-xs font-medium bg-zinc-800/80 hover:bg-zinc-700 text-zinc-200 border border-zinc-700/70 transition">${groupTitle(type, label)} <span class="text-zinc-400 font-mono">(${count})</span></button>`;
        }).join('')}
        <button type="button" id="co-new" class="ml-auto px-3 py-1.5 rounded-xl text-xs font-semibold stash-brand-grad transition hover:opacity-90">+ Neues Objekt</button>
      </nav>`;

    this.container.innerHTML = `
      ${anchorBar}
      ${Object.entries(TYPES).map(([type, label]) => this.renderGroup(type, label)).join('')}
      ${this.dialogOpen ? this.renderDialog() : ''}
    `;
    this.bind();
  }

  closeDialog() {
    this.dialogOpen = false;
    this.editId = null;
    this.render();
  }

  renderDialog() {
    const e = this.objects.find(o => o.id === this.editId) || null;
    const used = e ? (this.usage.get(e.id) || 0) : 0;
    const typeOpts = Object.entries(TYPES).map(([k, v]) => `<option value="${k}" ${e?.type === k ? 'selected' : ''}>${v}</option>`).join('');
    const curType = e?.type || 'COST_CENTER';
    const hasKids = e ? this.objects.some(o => o.parent_cost_object_id === e.id) : false;
    const parentOpts = '<option value="">Kostenstelle wählen (Pflicht)</option>' + this.objects
      .filter(o => o.type === 'COST_CENTER' && (o.status !== 'CLOSED' || o.id === e?.parent_cost_object_id))
      .map(o => `<option value="${esc(o.id)}" ${e?.parent_cost_object_id === o.id ? 'selected' : ''}>${esc(o.code)} – ${esc(o.name)}</option>`).join('');
    const monthOpts = '<option value="">Monat (optional)</option>' + MONTHS
      .map((m, i) => `<option value="${i + 1}" ${Number(e?.period_month) === i + 1 ? 'selected' : ''}>${String(i + 1).padStart(2, '0')} – ${m}</option>`).join('');
    const statusOpts = Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${(e?.status || 'ACTIVE') === k ? 'selected' : ''}>${v.label}</option>`).join('');

    return `
      <div id="co-modal" class="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3" role="dialog" aria-modal="true" aria-labelledby="co-modal-title">
        <div class="bg-zinc-900 border border-zinc-800 rounded-xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 text-zinc-100 shadow-2xl">
          <div class="flex items-center justify-between mb-3">
            <h2 id="co-modal-title" class="font-medium text-base">${e ? `Bearbeiten: ${esc(e.code)}` : 'Neues Kontierungsobjekt'}</h2>
            <button type="button" id="co-modal-close" class="text-zinc-400 hover:text-white text-lg leading-none px-1" aria-label="Schließen">✕</button>
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-6 gap-2">
            <select id="co-type" class="${INPUT} sm:col-span-2" ${e && (used || hasKids) ? 'disabled' : ''}>${typeOpts}</select>
            <input id="co-code" class="${INPUT} sm:col-span-2 font-mono uppercase" placeholder="${curType === 'INTERNAL_ORDER' ? 'Nummer wird automatisch vergeben' : 'Code (z. B. 1000-WOHNEN)'}" value="${esc(e?.code || '')}" ${(e && used) || curType === 'INTERNAL_ORDER' ? `disabled title="${curType === 'INTERNAL_ORDER' ? 'Auftragsnummer wird von der Datenbank vergeben' : 'Code ist bereits bebucht'}"` : ''}>
            <select id="co-status" class="${INPUT} sm:col-span-2">${statusOpts}</select>
            <input id="co-name" class="${INPUT} col-span-2 sm:col-span-6" placeholder="Bezeichnung" value="${esc(e?.name || '')}">
            ${this.hasParent ? `<label id="co-parent-wrap" class="text-xs text-zinc-400 col-span-2 sm:col-span-6 ${curType === 'INTERNAL_ORDER' ? '' : 'hidden'}">Kostenstelle (Pflicht; der Innenauftrag ist statistischer Drilldown dieser Kostenstelle)<select id="co-parent" class="${INPUT} mt-1">${parentOpts}</select></label>` : ''}
            ${this.hasPeriod ? `<div id="co-period-wrap" class="col-span-2 sm:col-span-6 grid grid-cols-2 gap-2 ${curType === 'INTERNAL_ORDER' ? '' : 'hidden'}">
              <label class="text-xs text-zinc-400">Monat (Innenauftrag)<select id="co-month" class="${INPUT} mt-1">${monthOpts}</select></label>
              <label class="text-xs text-zinc-400">Jahr (Innenauftrag)<input id="co-year" type="number" min="2000" max="2100" class="${INPUT} mt-1 font-mono" placeholder="z. B. ${new Date().getFullYear()}" value="${e?.period_year ?? ''}"></label>
            </div>` : ''}
            <input id="co-monthly" inputmode="decimal" class="${INPUT} sm:col-span-3" placeholder="Monatsbudget € (Kostenstelle)" value="${e?.monthly_budget ?? ''}">
            ${this.hasAnnual ? `<input id="co-annual" inputmode="decimal" class="${INPUT} col-span-2 sm:col-span-6 ${curType === 'COST_CENTER' ? '' : 'hidden'}" title="Ersetzt in der Auswertung das Monatsbudget: Ist im Kalenderjahr vs. Jahresbudget" placeholder="Jahresbudget € (Kostenstelle, optional – ersetzt das Monatsbudget, z. B. für Reisen)" value="${e?.annual_budget ?? ''}">` : ''}
            <input id="co-total" inputmode="decimal" class="${INPUT} sm:col-span-3" placeholder="Gesamtbudget € (Innenauftrag)" value="${e?.total_budget ?? ''}">
            <label class="text-xs text-zinc-400 sm:col-span-3">Gültig ab<input id="co-from" type="date" class="${INPUT} mt-1" value="${esc(e?.valid_from || '')}"></label>
            <label class="text-xs text-zinc-400 sm:col-span-3">Gültig bis<input id="co-to" type="date" class="${INPUT} mt-1" value="${esc(e?.valid_to || '')}"></label>
          </div>
          <div class="mt-4 flex justify-end gap-2">
            <button type="button" id="co-cancel" class="px-3 py-2 text-sm rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300">Abbrechen</button>
            <button type="button" id="co-save" class="${BTN}">${e ? 'Speichern' : 'Anlegen'}</button>
          </div>
        </div>
      </div>`;
  }

  getOrderPeriod(o) {
    if (window.FinReport?.orderPeriodYM) return window.FinReport.orderPeriodYM(o);
    const year = Number(o?.period_year) || null;
    const month = Number(o?.period_month) || null;
    return { year, month: (month >= 1 && month <= 12) ? month : null };
  }

  getFilteredOrders(allOrders = this.objects.filter(o => o.type === 'INTERNAL_ORDER')) {
    const { query, month, year, parent, sort } = this.orderFilter;
    const q = query.trim().toLowerCase();
    let rows = allOrders.filter(o => {
      const p = this.getOrderPeriod(o);
      if (year === 'none') {
        if (p.year != null) return false;
      } else if (year !== '') {
        if (p.year !== Number(year)) return false;
      }
      if (month === 'none') {
        if (p.month != null) return false;
      } else if (month !== '') {
        if (p.month !== Number(month)) return false;
      }
      if (parent === 'none') {
        if (o.parent_cost_object_id) return false;
      } else if (parent !== '') {
        if (o.parent_cost_object_id !== parent) return false;
      }
      if (q) {
        const pObj = o.parent_cost_object_id ? this.objects.find(x => x.id === o.parent_cost_object_id) : null;
        const hay = `${o.code || ''} ${o.name || ''} ${pObj?.code || ''} ${pObj?.name || ''} ${formatPeriod(o)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (sort === 'month_desc' || sort === 'month_asc') {
      const dir = sort === 'month_desc' ? -1 : 1;
      rows = [...rows].sort((a, b) => {
        const pa = this.getOrderPeriod(a), pb = this.getOrderPeriod(b);
        if (pa.year == null && pb.year == null) return String(a.code || '').localeCompare(String(b.code || ''));
        if (pa.year == null) return 1;
        if (pb.year == null) return -1;
        const ka = pa.year * 100 + (pa.month || 0);
        const kb = pb.year * 100 + (pb.month || 0);
        if (ka !== kb) return (ka - kb) * dir;
        return String(a.code || '').localeCompare(String(b.code || ''));
      });
    } else if (sort === 'cost_center') {
      const parentCode = o => {
        const p = o.parent_cost_object_id ? this.objects.find(x => x.id === o.parent_cost_object_id) : null;
        return p ? String(p.code || '') : '\uffff';
      };
      rows = [...rows].sort((a, b) => {
        const ca = parentCode(a), cb = parentCode(b);
        if (ca !== cb) return ca.localeCompare(cb);
        const pa = this.getOrderPeriod(a), pb = this.getOrderPeriod(b);
        if (pa.year != null && pb.year != null) {
          const ka = pa.year * 100 + (pa.month || 0);
          const kb = pb.year * 100 + (pb.month || 0);
          if (ka !== kb) return kb - ka;
        } else if (pa.year != null || pb.year != null) {
          return pa.year != null ? -1 : 1;
        }
        return String(a.code || '').localeCompare(String(b.code || ''));
      });
    } else if (window.FinReport?.sortInternalOrdersByProximity) {
      rows = window.FinReport.sortInternalOrdersByProximity(rows, '');
    }
    return rows;
  }

  renderOrderRows(rows, emptyMsg) {
    if (!rows.length) return `<p class="text-sm text-zinc-500 py-2">${emptyMsg}</p>`;
    if (this.orderFilter.sort !== 'cost_center') return rows.map(o => this.renderRow(o)).join('');
    const groups = new Map();
    rows.forEach(o => {
      const key = o.parent_cost_object_id || '';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(o);
    });
    return [...groups.entries()].map(([pid, groupRows]) => {
      const parent = pid ? this.objects.find(x => x.id === pid) : null;
      const label = parent ? `${esc(parent.code)} · ${esc(parent.name)}` : 'Ohne Kostenstelle';
      return `
        <div class="pt-3 pb-1 px-1 text-xs font-medium text-emerald-400/90 flex items-center justify-between bg-zinc-950/40">
          <span>${label}</span>
          <span class="font-mono text-zinc-400">(${groupRows.length})</span>
        </div>
        ${groupRows.map(o => this.renderRow(o)).join('')}`;
    }).join('');
  }

  renderOrderToolbar(allOrders) {
    const curYear = new Date().getFullYear();
    const yearSet = new Set([curYear]);
    allOrders.forEach(o => {
      const p = this.getOrderPeriod(o);
      if (p.year) yearSet.add(Number(p.year));
    });
    const years = [...yearSet].sort((a, b) => b - a);
    const costCenters = this.objects.filter(o => o.type === 'COST_CENTER');
    const parentOpts = `<option value="" ${this.orderFilter.parent === '' ? 'selected' : ''}>Alle Kostenstellen</option>` +
      `<option value="none" ${this.orderFilter.parent === 'none' ? 'selected' : ''}>Ohne Kostenstelle</option>` +
      costCenters.map(c => `<option value="${esc(c.id)}" ${this.orderFilter.parent === c.id ? 'selected' : ''}>${esc(c.code)} – ${esc(c.name)}</option>`).join('');
    const monthOpts = `<option value="" ${this.orderFilter.month === '' ? 'selected' : ''}>Alle Monate</option>` +
      `<option value="none" ${this.orderFilter.month === 'none' ? 'selected' : ''}>Ohne Monat</option>` +
      MONTHS.map((m, i) => `<option value="${i + 1}" ${String(this.orderFilter.month) === String(i + 1) ? 'selected' : ''}>${String(i + 1).padStart(2, '0')} – ${m}</option>`).join('');
    const yearOpts = `<option value="" ${this.orderFilter.year === '' ? 'selected' : ''}>Alle Jahre</option>` +
      `<option value="none" ${this.orderFilter.year === 'none' ? 'selected' : ''}>Ohne Jahr</option>` +
      years.map(y => `<option value="${y}" ${String(this.orderFilter.year) === String(y) ? 'selected' : ''}>${y}</option>`).join('');
    const sortOpts = [
      ['proximity', 'Sortierung: Standard'],
      ['month_desc', 'Monat: neueste zuerst'],
      ['month_asc', 'Monat: älteste zuerst'],
      ['cost_center', 'Nach Kostenstelle']
    ].map(([v, l]) => `<option value="${v}" ${this.orderFilter.sort === v ? 'selected' : ''}>${l}</option>`).join('');
    return `
      <div class="grid grid-cols-2 sm:grid-cols-12 gap-2 mb-3">
        <input id="co-order-search" type="search" class="${INPUT} col-span-2 sm:col-span-4" placeholder="Auftrag suchen (Nr., Name, Kostenstelle…)" value="${esc(this.orderFilter.query)}">
        <select id="co-order-parent" class="${INPUT} col-span-2 sm:col-span-2">${parentOpts}</select>
        <select id="co-order-month" class="${INPUT} sm:col-span-2">${monthOpts}</select>
        <select id="co-order-year" class="${INPUT} sm:col-span-2">${yearOpts}</select>
        <select id="co-order-sort" class="${INPUT} col-span-2 sm:col-span-2">${sortOpts}</select>
      </div>`;
  }

  renderGroup(type, label) {
    const allRows = this.objects.filter(o => o.type === type);
    const isOrder = type === 'INTERNAL_ORDER';
    const rows = isOrder ? this.getFilteredOrders(allRows) : allRows;
    const openOrders = isOrder ? allRows.filter(o => o.status !== 'CLOSED') : [];
    const hasFilter = isOrder && (this.orderFilter.query.trim() || this.orderFilter.month !== '' || this.orderFilter.year !== '' || this.orderFilter.parent !== '' || this.orderFilter.sort !== 'proximity');
    const titleCount = isOrder && rows.length !== allRows.length ? `${rows.length} / ${allRows.length}` : `${allRows.length}`;
    const bulkBtn = isOrder
      ? `<div class="flex items-center gap-2">
          ${hasFilter ? '<button type="button" id="co-order-reset" class="text-xs text-zinc-400 hover:text-zinc-200 underline">Filter zurücksetzen</button>' : ''}
          <button type="button" id="co-bulk-close-toggle" class="text-xs px-2.5 py-1 rounded-lg border transition ${this.bulkCloseOpen ? 'stash-brand-grad font-semibold border-transparent' : 'border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-zinc-200'} flex items-center gap-1.5">Massenabschluss <span class="font-mono ${this.bulkCloseOpen ? 'opacity-80' : 'text-amber-300'}">(${openOrders.length})</span></button>
        </div>`
      : '';
    const emptyMsg = allRows.length ? 'Keine passenden Innenaufträge gefunden.' : 'Noch keine angelegt.';
    return `
      <div id="co-group-${type}" class="${CARD} mb-4 scroll-mt-16">
        <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
          <h2 id="co-group-title-${type}" class="font-medium">${groupTitle(type, label)} (${titleCount})</h2>
          ${bulkBtn}
        </div>
        ${isOrder && this.bulkCloseOpen ? this.renderBulkClosePanel() : ''}
        ${isOrder && allRows.length ? this.renderOrderToolbar(allRows) : ''}
        <div id="co-group-list-${type}" class="divide-y divide-zinc-800/80">
          ${isOrder ? this.renderOrderRows(rows, emptyMsg) : (rows.length ? rows.map(o => this.renderRow(o)).join('') : `<p class="text-sm text-zinc-500 py-2">${emptyMsg}</p>`)}
        </div>
      </div>`;
  }

  updateOrderList() {
    const allRows = this.objects.filter(o => o.type === 'INTERNAL_ORDER');
    const rows = this.getFilteredOrders(allRows);
    const listEl = this.container.querySelector('#co-group-list-INTERNAL_ORDER');
    const titleEl = this.container.querySelector('#co-group-title-INTERNAL_ORDER');
    if (titleEl) {
      const titleCount = rows.length !== allRows.length ? `${rows.length} / ${allRows.length}` : `${allRows.length}`;
      titleEl.textContent = `Innenaufträge (${titleCount})`;
    }
    if (listEl) {
      const emptyMsg = allRows.length ? 'Keine passenden Innenaufträge gefunden.' : 'Noch keine angelegt.';
      listEl.innerHTML = this.renderOrderRows(rows, emptyMsg);
      this.bindRowActions(listEl);
    }
  }

  getBulkMatches() {
    const todayIso = new Date().toISOString().slice(0, 10);
    if (window.FinReport?.filterOrdersForBulkClose) {
      return window.FinReport.filterOrdersForBulkClose(this.objects, {
        ...this.bulkFilter,
        refDate: todayIso,
        usageMap: this.usage
      });
    }
    return this.objects.filter(o => o.type === 'INTERNAL_ORDER' && o.status !== 'CLOSED');
  }

  selectAllBulkMatches() {
    this.bulkSelected = new Set(this.getBulkMatches().map(o => o.id));
  }

  renderBulkClosePanel() {
    const todayIso = new Date().toISOString().slice(0, 10);
    const curYear = Number(todayIso.slice(0, 4));
    const suggestions = window.FinReport?.buildBulkCloseSuggestions
      ? window.FinReport.buildBulkCloseSuggestions(this.objects, { refDate: todayIso })
      : [];
    const openOrders = this.objects.filter(o => o.type === 'INTERNAL_ORDER' && o.status !== 'CLOSED');
    const yearSet = new Set([curYear]);
    openOrders.forEach(o => {
      const p = window.FinReport?.orderPeriodYM ? window.FinReport.orderPeriodYM(o) : { year: o.period_year };
      if (p.year) yearSet.add(Number(p.year));
    });
    const years = [...yearSet].sort((a, b) => b - a);
    const matches = this.getBulkMatches();
    const selectedCount = matches.filter(m => this.bulkSelected.has(m.id)).length;

    const sugHtml = suggestions.length
      ? `<div class="flex flex-wrap items-center gap-1.5 mb-3">
          <span class="text-xs text-zinc-400 mr-1">Vorschläge:</span>
          ${suggestions.map(s => {
            const active = this.bulkFilter.activeSuggestion === s.id;
            return `<button type="button" data-co-bulk-sug="${esc(s.id)}" title="${esc(s.hint)}" class="text-xs px-2.5 py-1 rounded-full border transition ${active ? 'stash-brand-grad font-semibold border-transparent' : 'border-zinc-700 bg-zinc-800/80 hover:bg-zinc-700 text-zinc-200'}">${esc(s.label)} <span class="font-mono ${active ? 'opacity-80' : 'text-amber-300'}">(${s.count})</span></button>`;
          }).join('')}
        </div>`
      : '';

    const yearOpts = `<option value="" ${this.bulkFilter.year === '' ? 'selected' : ''}>Alle Jahre</option>` +
      `<option value="none" ${this.bulkFilter.year === 'none' ? 'selected' : ''}>Ohne Jahr</option>` +
      years.map(y => `<option value="${y}" ${String(this.bulkFilter.year) === String(y) ? 'selected' : ''}>${y}</option>`).join('');

    const monthOpts = `<option value="" ${this.bulkFilter.month === '' ? 'selected' : ''}>Alle Monate</option>` +
      `<option value="none" ${this.bulkFilter.month === 'none' ? 'selected' : ''}>Ohne Monat</option>` +
      MONTHS.map((m, i) => `<option value="${i + 1}" ${String(this.bulkFilter.month) === String(i + 1) ? 'selected' : ''}>${String(i + 1).padStart(2, '0')} – ${m}</option>`).join('');

    const rowsHtml = matches.length
      ? matches.map(o => {
          const checked = this.bulkSelected.has(o.id);
          const used = this.usage.get(o.id) || 0;
          const st = STATUS[o.status] || STATUS.ACTIVE;
          const orderPeriod = formatPeriod(o);
          const parent = o.parent_cost_object_id ? this.objects.find(x => x.id === o.parent_cost_object_id) : null;
          return `<label class="py-2 px-2 flex items-center justify-between gap-2 hover:bg-zinc-900/70 cursor-pointer">
            <div class="flex items-center gap-2.5 min-w-0">
              <input type="checkbox" class="co-bulk-cb rounded border-zinc-700 bg-zinc-950 text-emerald-500 focus:ring-emerald-500" data-id="${esc(o.id)}" ${checked ? 'checked' : ''}>
              <div class="min-w-0">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="font-mono text-xs text-white">${esc(o.code)}</span>
                  <span class="text-sm text-zinc-200 truncate">${esc(o.name)}</span>
                  ${orderPeriod ? `<span class="inline-flex px-1.5 py-0.5 rounded text-[10px] font-mono border border-sky-500/30 bg-sky-500/10 text-sky-300">${esc(orderPeriod)}</span>` : ''}
                  <span class="inline-flex px-1.5 py-0.5 rounded text-[10px] uppercase border ${st.cls}">${st.label}</span>
                </div>
                <div class="text-[11px] text-zinc-400">${used ? `${used} ${used === 1 ? 'Position' : 'Positionen'}` : '<span class="text-zinc-500">unbebucht</span>'}${parent ? ` · → ${esc(parent.code)}` : ''}</div>
              </div>
            </div>
          </label>`;
        }).join('')
      : '<div class="py-4 text-center text-xs text-zinc-500">Keine offenen Innenaufträge für diese Auswahl.</div>';

    return `
      <div id="co-bulk-panel" class="mb-4 p-3 rounded-xl bg-zinc-950/70 border border-zinc-800">
        <div class="flex flex-wrap items-center justify-between gap-2 mb-2.5">
          <div class="text-sm font-medium text-white">Massenabschluss Innenaufträge</div>
          <button type="button" id="co-bulk-cancel" class="text-xs text-zinc-400 hover:text-zinc-200">Schließen</button>
        </div>
        ${sugHtml}
        <div class="grid grid-cols-2 sm:grid-cols-6 gap-2 mb-3 items-center">
          <select id="co-bulk-month" class="${INPUT} sm:col-span-2">${monthOpts}</select>
          <select id="co-bulk-year" class="${INPUT} sm:col-span-2">${yearOpts}</select>
          <label class="col-span-2 flex items-center gap-2 text-xs text-zinc-300 cursor-pointer px-1">
            <input type="checkbox" id="co-bulk-only-booked" class="rounded border-zinc-700 bg-zinc-950 text-emerald-500" ${this.bulkFilter.onlyBooked ? 'checked' : ''}>
            Nur bebuchte Aufträge
          </label>
        </div>
        <div class="flex items-center justify-between gap-2 text-xs text-zinc-400 mb-1.5 px-1">
          <span id="co-bulk-count">${selectedCount} von ${matches.length} ausgewählt</span>
          <div class="flex gap-2">
            <button type="button" id="co-bulk-all" class="hover:text-emerald-300">Alle auswählen</button>
            <button type="button" id="co-bulk-none" class="hover:text-zinc-200">Keine</button>
          </div>
        </div>
        <div class="max-h-64 overflow-y-auto divide-y divide-zinc-800/60 border border-zinc-800/80 rounded-lg bg-zinc-950/50 mb-3">
          ${rowsHtml}
        </div>
        <div class="flex items-center justify-end gap-2">
          <button type="button" id="co-bulk-run" class="${BTN}" ${selectedCount ? '' : 'disabled'}>${selectedCount} ${selectedCount === 1 ? 'Auftrag' : 'Aufträge'} abschließen</button>
        </div>
      </div>`;
  }

  renderRow(o) {
    const st = STATUS[o.status] || STATUS.ACTIVE;
    const used = this.usage.get(o.id) || 0;
    const budget = o.type === 'COST_CENTER'
      ? (o.annual_budget != null ? `${eur(o.annual_budget)} / Jahr` : o.monthly_budget != null ? `${eur(o.monthly_budget)} / Monat` : '')
      : o.type === 'INTERNAL_ORDER'
        ? (o.total_budget != null ? `${eur(o.total_budget)} gesamt` : '')
        : '';
    const parent = o.parent_cost_object_id ? this.objects.find(x => x.id === o.parent_cost_object_id) : null;
    const kids = this.objects.filter(x => x.parent_cost_object_id === o.id).length;
    const period = (o.valid_from || o.valid_to) ? `${esc(o.valid_from || '…')} – ${esc(o.valid_to || '…')}` : '';
    const orderPeriod = o.type === 'INTERNAL_ORDER' ? formatPeriod(o) : '';
    const btn = 'text-xs px-2 py-1 rounded border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-zinc-200';
    const transitions = {
      PLANNED: [['ACTIVE', 'Aktivieren']],
      ACTIVE: [['CLOSED', 'Abschließen']],
      CLOSED: [['ACTIVE', 'Wieder öffnen']]
    }[o.status] || [];
    return `
      <div class="py-2.5 flex flex-wrap items-center justify-between gap-2 ${o.status === 'CLOSED' ? 'opacity-60' : ''}">
        <div class="min-w-0">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="font-mono text-sm text-white">${esc(o.code)}</span>
            ${orderPeriod ? `<span class="inline-flex px-2 py-0.5 rounded text-[10px] font-mono border border-sky-500/30 bg-sky-500/10 text-sky-300">${esc(orderPeriod)}</span>` : ''}
            <span class="inline-flex px-2 py-0.5 rounded text-[10px] uppercase border ${st.cls}">${st.label}</span>
          </div>
          <div class="text-xs text-zinc-400 truncate">${esc(o.name)}${budget ? ' · ' + esc(budget) : ''}${period ? ' · ' + period : ''}${parent ? ` · → ${esc(parent.code)}` : ''}${kids ? ` · ${kids} ${kids === 1 ? 'Innenauftrag' : 'Innenaufträge'}` : ''}${used ? ` · ${used} Position${used === 1 ? '' : 'en'}` : ''}</div>
        </div>
        <div class="flex gap-1.5 shrink-0">
          ${transitions.map(([to, text]) => `<button class="${btn}" data-co-status="${esc(o.id)}" data-to="${to}">${text}</button>`).join('')}
          ${o.type === 'INTERNAL_ORDER' ? `<button class="${btn} border-indigo-500/40 text-indigo-300" data-co-time="${esc(o.id)}" title="Kalkulatorische Eigenleistung erfassen (ILV / CO)">Zeit</button>` : ''}
          <button class="${btn}" data-co-edit="${esc(o.id)}">Bearbeiten</button>
          ${this.usageKnown && !used && !kids ? `<button class="${btn} text-red-300" data-co-del="${esc(o.id)}">Löschen</button>` : ''}
        </div>
      </div>`;
  }

  bindRowActions(root = this.container) {
    root.querySelectorAll('[data-co-time]').forEach(b => b.onclick = () => {
      const o = this.objects.find(x => x.id === b.dataset.coTime);
      if (!o) return;
      const parent = o.parent_cost_object_id ? this.objects.find(x => x.id === o.parent_cost_object_id) : null;
      openTimeLedgerModal({
        supabase: this.sb,
        internalOrder: o.code,
        orderName: o.name,
        defaultCostCenter: parent ? parent.code : '1000',
        primaryCost: 0,
        onNotify: this.onNotify
      });
    });
    root.querySelectorAll('[data-co-edit]').forEach(b => b.onclick = () => {
      this.editId = b.dataset.coEdit;
      this.dialogOpen = true;
      this.render();
    });
    root.querySelectorAll('[data-co-status]').forEach(b => b.onclick = () =>
      this.setStatus(b.dataset.coStatus, b.dataset.to).catch(e => this.onNotify('Status ändern fehlgeschlagen: ' + (e.message || e))));
    root.querySelectorAll('[data-co-del]').forEach(b => b.onclick = () =>
      this.remove(b.dataset.coDel).catch(e => this.onNotify('Löschen fehlgeschlagen: ' + (e.message || e))));
  }

  bind() {
    const $ = id => this.container.querySelector('#' + id);
    if (this._onEsc) { document.removeEventListener('keydown', this._onEsc); this._onEsc = null; }
    $('co-new')?.addEventListener('click', () => {
      this.editId = null;
      this.dialogOpen = true;
      this.render();
    });
    if (this.dialogOpen) {
      this._onEsc = ev => {
        if (ev.key === 'Escape' && this.dialogOpen) {
          ev.preventDefault();
          this.closeDialog();
        }
      };
      document.addEventListener('keydown', this._onEsc);
      $('co-type')?.addEventListener('change', () => {
        $('co-parent-wrap')?.classList.toggle('hidden', $('co-type').value !== 'INTERNAL_ORDER');
        $('co-period-wrap')?.classList.toggle('hidden', $('co-type').value !== 'INTERNAL_ORDER');
        $('co-annual')?.classList.toggle('hidden', $('co-type').value !== 'COST_CENTER');
        // Innenaufträge: Nummer vergibt die Datenbank, das Codefeld ist dann gesperrt
        const io = $('co-type').value === 'INTERNAL_ORDER', code = $('co-code');
        if (!this.objects.some(o => o.id === this.editId)) { code.disabled = io; if (io) code.value = ''; }
        code.placeholder = io ? 'Nummer wird automatisch vergeben' : 'Code (z. B. 1000-WOHNEN)';
      });
      $('co-month')?.addEventListener('change', () => {
        if ($('co-month').value && $('co-year') && !$('co-year').value) $('co-year').value = String(new Date().getFullYear());
      });
      if ($('co-save')) $('co-save').onclick = () => this.save().catch(e => this.onNotify('Speichern fehlgeschlagen: ' + (e.message || e)));
      $('co-cancel')?.addEventListener('click', () => this.closeDialog());
      $('co-modal-close')?.addEventListener('click', () => this.closeDialog());
      $('co-modal')?.addEventListener('click', ev => { if (ev.target.id === 'co-modal') this.closeDialog(); });
      $('co-name')?.focus();
    }
    this.bindRowActions(this.container);
    this.container.querySelectorAll('[data-co-jump]').forEach(b => b.onclick = () => {
      this.container.querySelector('#' + b.dataset.coJump)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    $('co-order-search')?.addEventListener('input', e => {
      this.orderFilter = { ...this.orderFilter, query: e.target.value };
      this.updateOrderList();
    });
    $('co-order-parent')?.addEventListener('change', e => {
      this.orderFilter = { ...this.orderFilter, parent: e.target.value };
      this.render();
    });
    $('co-order-month')?.addEventListener('change', e => {
      this.orderFilter = { ...this.orderFilter, month: e.target.value };
      this.render();
    });
    $('co-order-year')?.addEventListener('change', e => {
      this.orderFilter = { ...this.orderFilter, year: e.target.value };
      this.render();
    });
    $('co-order-sort')?.addEventListener('change', e => {
      this.orderFilter = { ...this.orderFilter, sort: e.target.value };
      this.render();
    });
    $('co-order-reset')?.addEventListener('click', () => {
      this.orderFilter = { query: '', month: '', year: '', parent: '', sort: 'proximity' };
      this.render();
    });

    $('co-bulk-close-toggle')?.addEventListener('click', () => {
      this.bulkCloseOpen = !this.bulkCloseOpen;
      if (this.bulkCloseOpen) this.selectAllBulkMatches();
      this.render();
    });
    $('co-bulk-cancel')?.addEventListener('click', () => { this.bulkCloseOpen = false; this.render(); });
    $('co-bulk-year')?.addEventListener('change', e => {
      this.bulkFilter = { ...this.bulkFilter, year: e.target.value, mode: 'exact', activeSuggestion: '' };
      this.selectAllBulkMatches();
      this.render();
    });
    $('co-bulk-month')?.addEventListener('change', e => {
      this.bulkFilter = { ...this.bulkFilter, month: e.target.value, mode: 'exact', activeSuggestion: '' };
      this.selectAllBulkMatches();
      this.render();
    });
    $('co-bulk-only-booked')?.addEventListener('change', e => {
      this.bulkFilter = { ...this.bulkFilter, onlyBooked: e.target.checked };
      this.selectAllBulkMatches();
      this.render();
    });
    this.container.querySelectorAll('[data-co-bulk-sug]').forEach(b => b.addEventListener('click', () => {
      const todayIso = new Date().toISOString().slice(0, 10);
      const sugs = window.FinReport?.buildBulkCloseSuggestions
        ? window.FinReport.buildBulkCloseSuggestions(this.objects, { refDate: todayIso })
        : [];
      const sug = sugs.find(s => s.id === b.dataset.coBulkSug);
      if (!sug) return;
      this.bulkFilter = { ...this.bulkFilter, year: sug.year, month: sug.month, mode: sug.mode, activeSuggestion: sug.id };
      this.selectAllBulkMatches();
      this.render();
    }));
    $('co-bulk-all')?.addEventListener('click', () => { this.selectAllBulkMatches(); this.render(); });
    $('co-bulk-none')?.addEventListener('click', () => { this.bulkSelected.clear(); this.render(); });
    this.container.querySelectorAll('.co-bulk-cb').forEach(cb => cb.addEventListener('change', () => {
      if (cb.checked) this.bulkSelected.add(cb.dataset.id);
      else this.bulkSelected.delete(cb.dataset.id);
      const matches = this.getBulkMatches();
      const cnt = matches.filter(m => this.bulkSelected.has(m.id)).length;
      const countEl = $('co-bulk-count');
      if (countEl) countEl.textContent = `${cnt} von ${matches.length} ausgewählt`;
      const runBtn = $('co-bulk-run');
      if (runBtn) {
        runBtn.disabled = cnt === 0;
        runBtn.textContent = `${cnt} ${cnt === 1 ? 'Auftrag' : 'Aufträge'} abschließen`;
      }
    }));
    $('co-bulk-run')?.addEventListener('click', () =>
      this.bulkCloseSelected().catch(e => this.onNotify('Massenabschluss fehlgeschlagen: ' + (e.message || e))));
  }

  async save() {
    const v = id => this.container.querySelector('#' + id).value.trim();
    const e = this.objects.find(o => o.id === this.editId) || null;
    const locked = e && ((this.usage.get(e.id) || 0) > 0 || this.objects.some(o => o.parent_cost_object_id === e.id));
    const type = locked ? e.type : v('co-type');
    // Neuer Innenauftrag: Nummer vergibt die Datenbank (supabase/co-internal-order-numbers.sql); bestehende behalten ihren Code
    const autoNumber = type === 'INTERNAL_ORDER' && !e;
    const code = e ? (locked || type === 'INTERNAL_ORDER' ? e.code : v('co-code').toUpperCase()) : v('co-code').toUpperCase();
    const name = v('co-name');
    if (!autoNumber && !CODE_RE.test(code)) return this.onNotify('Code: 2–40 Zeichen, nur A–Z, 0–9, „-“ und „_“.');
    if (!name) return this.onNotify('Bitte eine Bezeichnung eingeben.');
    const from = v('co-from') || null, to = v('co-to') || null;
    if (from && to && to < from) return this.onNotify('„Gültig bis“ liegt vor „Gültig ab“.');
    if (type === 'INTERNAL_ORDER' && this.hasParent && !v('co-parent')) return this.onNotify('Bitte eine Kostenstelle für den Innenauftrag wählen.');
    let periodYear = null, periodMonth = null;
    if (type === 'INTERNAL_ORDER' && this.hasPeriod) {
      const yrRaw = this.container.querySelector('#co-year')?.value.trim() || '';
      const moRaw = this.container.querySelector('#co-month')?.value.trim() || '';
      if (yrRaw) {
        periodYear = Number(yrRaw);
        if (!Number.isInteger(periodYear) || periodYear < 2000 || periodYear > 2100) return this.onNotify('Jahr bitte zwischen 2000 und 2100 angeben.');
      }
      if (moRaw) {
        periodMonth = Number(moRaw);
        if (!periodYear) return this.onNotify('Bitte auch ein Jahr zum Monat angeben.');
      }
    }
    const payload = {
      ...(autoNumber ? {} : { code }), name, type, status: v('co-status'),
      monthly_budget: type === 'COST_CENTER' ? numOrNull(v('co-monthly')) : null,
      total_budget: type === 'INTERNAL_ORDER' ? numOrNull(v('co-total')) : null,
      valid_from: from, valid_to: to
    };
    if (this.hasAnnual) payload.annual_budget = type === 'COST_CENTER' ? numOrNull(v('co-annual')) : null;
    if (this.hasParent) payload.parent_cost_object_id = type === 'INTERNAL_ORDER' ? (v('co-parent') || null) : null;
    if (this.hasPeriod) { payload.period_year = periodYear; payload.period_month = periodMonth; }
    const q = e ? this.sb.from('fin_cost_objects').update(payload).eq('id', e.id).select().single()
                : this.sb.from('fin_cost_objects').insert(payload).select().single();
    const { data: saved, error } = await q;
    if (error) {
      if (error.code === '23505') return this.onNotify(`Code ${code} existiert bereits.`);
      if (autoNumber && error.code === '23502') return this.onNotify('Auftragsnummer fehlt: bitte supabase/co-internal-order-numbers.sql im Supabase SQL-Editor ausführen.');
      if (/period_year|period_month/i.test(error.message || '')) return this.onNotify('Monat/Jahr fehlt in der DB: bitte supabase/co-internal-order-months.sql im Supabase SQL-Editor ausführen.');
      throw error;
    }
    this.editId = null;
    this.dialogOpen = false;
    await this.load();
    this.render();
    this.onNotify(type === 'INTERNAL_ORDER' ? `Innenauftrag ${saved?.code || code} · ${name} gespeichert` : `${TYPES[type]} ${code} gespeichert`);
  }

  async setStatus(id, status) {
    const { error } = await this.sb.from('fin_cost_objects').update({ status }).eq('id', id);
    if (error) throw error;
    await this.load();
    this.render();
  }

  async bulkCloseSelected() {
    const matches = this.getBulkMatches();
    const targets = matches.filter(m => this.bulkSelected.has(m.id));
    if (!targets.length) return;
    const preview = targets.slice(0, 5).map(t => `${t.code} · ${t.name}`).join('\n');
    const extra = targets.length > 5 ? `\n… und ${targets.length - 5} weitere` : '';
    const ok = await confirmDialog({
      title: `${targets.length} ${targets.length === 1 ? 'Innenauftrag' : 'Innenaufträge'} abschließen?`,
      message: `Folgende Aufträge werden auf „Abgeschlossen“ gesetzt (bestehende Buchungen bleiben erhalten):\n\n${preview}${extra}`,
      confirmLabel: 'Abschließen'
    });
    if (!ok) return;
    const ids = targets.map(t => t.id);
    const { error } = await this.sb.from('fin_cost_objects').update({ status: 'CLOSED' }).in('id', ids);
    if (error) throw error;
    this.bulkSelected.clear();
    this.bulkCloseOpen = false;
    await this.load();
    this.render();
    this.onNotify(`${ids.length} ${ids.length === 1 ? 'Innenauftrag' : 'Innenaufträge'} abgeschlossen`);
  }

  async remove(id) {
    const o = this.objects.find(x => x.id === id);
    if (!o) return;
    if (!await confirmDialog({ title: `${o.code} löschen?`, message: `${o.name}
Das Objekt wird dauerhaft entfernt. Das kann nicht rückgängig gemacht werden.`, confirmLabel: 'Löschen', danger: true })) return;
    // Frische Prüfung direkt vor dem Löschen: bebuchte Objekte nie löschen (nur abschließen)
    const { count, error: cErr } = await this.sb.from('fin_document_items')
      .select('id, fin_documents!inner(status)', { count: 'exact', head: true })
      .eq('cost_object_id', id)
      .neq('fin_documents.status', 'reversed');
    if (cErr) throw cErr;
    if (count) return this.onNotify(`${o.code} ist bebucht (${count} Positionen) – bitte stattdessen abschließen.`);
    const { error } = await this.sb.from('fin_cost_objects').delete().eq('id', id);
    if (error) {
      if (error.code === '23503') return this.onNotify(`${o.code} hat zugeordnete Innenaufträge – bitte zuerst dort die Zuordnung ändern.`);
      throw error;
    }
    await this.load();
    this.render();
    this.onNotify(`${o.code} gelöscht`);
  }
}
