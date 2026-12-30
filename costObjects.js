// costObjects.js – Stammdatenpflege für Kostenstellen & Innenaufträge (Tab „Kontierung“)
import { confirmDialog } from './confirmDialog.js?v=20261230-004';
import { openTimeLedgerModal } from './timeLedgerModal.js?v=20261230-004';
import { openOrderMergeModal } from './orderMergeModal.js?v=20261230-004';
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
  constructor(supabase, onNotify = null, onMerged = null) {
    this.sb = supabase;
    this.onNotify = onNotify || ((m) => console.log(m));
    this.onMerged = onMerged || null;
    this.objects = [];
    this.usage = new Map();   // cost_object_id -> Anzahl Positionen
    this.usageStats = new Map(); // cost_object_id -> { docIds: Set, posCount, total }
    this.available = true;    // false, solange die Migration fehlt
    this.editId = null;
    this.dialogOpen = false;
    this._onEsc = null;
    this.bulkCostCenterModalOpen = false;
    this.selectedIds = new Set();
    this.lastCheckedOrderId = null;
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
    const validOrderIds = new Set(this.objects.filter(o => o.type === 'INTERNAL_ORDER').map(o => o.id));
    this.selectedIds = new Set([...this.selectedIds].filter(id => validOrderIds.has(id)));

    // Verwendung zählen (seitenweise, damit mehr als 1000 Positionen kein Limit reißen)
    this.usage = new Map();
    this.usageStats = new Map();
    this.usageKnown = false;
    for (let from = 0; ; from += 1000) {
      const { data: rows, error: e2 } = await this.sb
        .from('fin_document_items').select('cost_object_id, document_id, amount, fin_documents!inner(status)')
        .not('cost_object_id', 'is', null)
        .neq('fin_documents.status', 'reversed')
        .order('id').range(from, from + 999);
      if (e2) break; // Spalte fehlt o. Ä.: Verwendung unbekannt, Löschen dann nicht anbieten
      (rows || []).forEach(r => {
        const id = r.cost_object_id;
        this.usage.set(id, (this.usage.get(id) || 0) + 1);
        let st = this.usageStats.get(id);
        if (!st) {
          st = { docIds: new Set(), posCount: 0, total: 0 };
          this.usageStats.set(id, st);
        }
        if (r.document_id) st.docIds.add(r.document_id);
        st.posCount += 1;
        st.total += Number(r.amount || 0);
      });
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
      ${this.bulkCostCenterModalOpen ? this.renderBulkCostCenterModal() : ''}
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

  renderBulkCostCenterModal() {
    const selected = this.getSelectedOrders();
    const costCenters = this.objects.filter(o => o.type === 'COST_CENTER' && o.status !== 'CLOSED');
    const opts = '<option value="">Kostenstelle wählen…</option>' + costCenters
      .map(c => `<option value="${esc(c.id)}">${esc(c.code)} – ${esc(c.name)}</option>`).join('');
    const preview = selected.slice(0, 5).map(o => `${esc(o.code)} · ${esc(o.name)}`).join('<br>');
    const extra = selected.length > 5 ? `<div class="text-zinc-500 mt-1">… und ${selected.length - 5} weitere</div>` : '';
    return `
      <div id="co-bulk-cc-modal" class="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3" role="dialog" aria-modal="true" aria-labelledby="co-bulk-cc-title">
        <div class="bg-zinc-900 border border-zinc-800 rounded-xl w-full max-w-md p-5 text-zinc-100 shadow-2xl">
          <div class="flex items-center justify-between mb-3">
            <h2 id="co-bulk-cc-title" class="font-medium text-base">Kostenstelle ändern (${selected.length})</h2>
            <button type="button" id="co-bulk-cc-close" class="text-zinc-400 hover:text-white text-lg leading-none px-1" aria-label="Schließen">✕</button>
          </div>
          <p class="text-xs text-zinc-400 mb-3">Die gewählte Kostenstelle wird für alle ${selected.length} ausgewählten Innenaufträge gesetzt.</p>
          <div class="text-xs text-zinc-300 bg-zinc-950/70 border border-zinc-800 rounded-lg p-2.5 mb-3 leading-relaxed max-h-32 overflow-y-auto">
            ${preview}${extra}
          </div>
          <label class="block text-xs text-zinc-400 mb-4">Neue Kostenstelle
            <select id="co-bulk-cc-select" class="${INPUT} mt-1">${opts}</select>
          </label>
          <div class="flex justify-end gap-2">
            <button type="button" id="co-bulk-cc-cancel" class="px-3 py-2 text-sm rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300">Abbrechen</button>
            <button type="button" id="co-bulk-cc-save" class="${BTN}">Speichern</button>
          </div>
        </div>
      </div>`;
  }

  renderBulkActionBar() {
    const count = this.selectedIds.size;
    if (!count) return '';
    const selected = this.getSelectedOrders();
    const closedCount = selected.filter(o => o.status === 'CLOSED').length;
    const openCount = selected.length - closedCount;
    const ccDisabled = !this.hasParent;
    return `
      <div id="co-bulk-bar" class="mb-3 px-3 py-2.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2 text-sm font-medium text-emerald-200">
          <span class="font-mono">${count}</span> ausgewählt
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <button type="button" id="co-bulk-reopen" class="text-xs px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-emerald-300 transition disabled:opacity-40 disabled:cursor-not-allowed" ${closedCount === 0 ? 'disabled title="Keine abgeschlossenen Aufträge ausgewählt"' : ''}>Wieder öffnen${closedCount && closedCount < count ? ` (${closedCount})` : ''}</button>
          <button type="button" id="co-bulk-close" class="text-xs px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-amber-300 transition disabled:opacity-40 disabled:cursor-not-allowed" ${openCount === 0 ? 'disabled title="Keine offenen Aufträge ausgewählt"' : ''}>Abschließen${openCount && openCount < count ? ` (${openCount})` : ''}</button>
          <button type="button" id="co-bulk-cc" class="text-xs px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-100 transition disabled:opacity-40 disabled:cursor-not-allowed" ${ccDisabled ? 'disabled title="Kostenstellen-Spalte fehlt in der DB"' : ''}>Kostenstelle ändern</button>
          <button type="button" id="co-bulk-clear" class="text-xs px-2.5 py-1.5 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/70 transition">Auswahl aufheben</button>
        </div>
      </div>`;
  }

  getSelectedOrders() {
    return this.objects.filter(o => o.type === 'INTERNAL_ORDER' && this.selectedIds.has(o.id));
  }

  syncOrderSelectionUI(visibleRows = this.getFilteredOrders()) {
    const master = this.container.querySelector('#co-order-select-all');
    if (master) {
      const visibleCount = visibleRows.length;
      const selectedVisible = visibleRows.filter(o => this.selectedIds.has(o.id)).length;
      master.disabled = visibleCount === 0;
      master.checked = visibleCount > 0 && selectedVisible === visibleCount;
      master.indeterminate = selectedVisible > 0 && selectedVisible < visibleCount;
    }
    const barWrap = this.container.querySelector('#co-bulk-bar-wrap');
    if (barWrap) {
      barWrap.innerHTML = this.renderBulkActionBar();
      this.bindBulkBarActions();
    }
  }

  renderGroup(type, label) {
    const allRows = this.objects.filter(o => o.type === type);
    const isOrder = type === 'INTERNAL_ORDER';
    const rows = isOrder ? this.getFilteredOrders(allRows) : allRows;
    const hasFilter = isOrder && (this.orderFilter.query.trim() || this.orderFilter.month !== '' || this.orderFilter.year !== '' || this.orderFilter.parent !== '' || this.orderFilter.sort !== 'proximity');
    const titleCount = isOrder && rows.length !== allRows.length ? `${rows.length} / ${allRows.length}` : `${allRows.length}`;
    const selectedVisible = isOrder ? rows.filter(o => this.selectedIds.has(o.id)).length : 0;
    const allVisibleSelected = isOrder && rows.length > 0 && selectedVisible === rows.length;
    const headerActions = isOrder
      ? `<div class="flex flex-wrap items-center gap-3">
          ${hasFilter ? '<button type="button" id="co-order-reset" class="text-xs text-zinc-400 hover:text-zinc-200 underline">Filter zurücksetzen</button>' : ''}
          ${allRows.length ? `<label class="inline-flex items-center gap-1.5 text-xs text-zinc-300 cursor-pointer select-none">
            <input type="checkbox" id="co-order-select-all" class="rounded border-zinc-700 bg-zinc-950 text-emerald-500 focus:ring-emerald-500" ${allVisibleSelected ? 'checked' : ''} ${rows.length === 0 ? 'disabled' : ''}>
            <span>Alle sichtbaren auswählen</span>
          </label>` : ''}
        </div>`
      : '';
    const emptyMsg = allRows.length ? 'Keine passenden Innenaufträge gefunden.' : 'Noch keine angelegt.';
    return `
      <div id="co-group-${type}" class="${CARD} mb-4 scroll-mt-16">
        <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
          <h2 id="co-group-title-${type}" class="font-medium">${groupTitle(type, label)} (${titleCount})</h2>
          ${headerActions}
        </div>
        ${isOrder && allRows.length ? this.renderOrderToolbar(allRows) : ''}
        ${isOrder ? `<div id="co-bulk-bar-wrap">${this.renderBulkActionBar()}</div>` : ''}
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
    this.syncOrderSelectionUI(rows);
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
    const isOrder = o.type === 'INTERNAL_ORDER';
    const canMerge = isOrder && this.objects.filter(x => x.type === 'INTERNAL_ORDER').length > 1;
    const isSelected = isOrder && this.selectedIds.has(o.id);
    const transitions = {
      PLANNED: [['ACTIVE', 'Aktivieren']],
      ACTIVE: [['CLOSED', 'Abschließen']],
      CLOSED: [['ACTIVE', 'Wieder öffnen']]
    }[o.status] || [];
    return `
      <div class="py-2.5 flex flex-wrap items-center justify-between gap-2 ${o.status === 'CLOSED' ? 'opacity-60' : ''} ${isSelected ? 'bg-emerald-500/5 -mx-2 px-2 rounded-lg' : ''}" data-co-row="${esc(o.id)}">
        <div class="flex items-start gap-2.5 min-w-0 flex-1">
          ${isOrder ? `<input type="checkbox" class="co-order-cb mt-1 rounded border-zinc-700 bg-zinc-950 text-emerald-500 focus:ring-emerald-500 shrink-0 cursor-pointer" data-id="${esc(o.id)}" aria-label="${esc(o.code)} auswählen" ${isSelected ? 'checked' : ''}>` : ''}
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="font-mono text-sm text-white">${esc(o.code)}</span>
              ${orderPeriod ? `<span class="inline-flex px-2 py-0.5 rounded text-[10px] font-mono border border-sky-500/30 bg-sky-500/10 text-sky-300">${esc(orderPeriod)}</span>` : ''}
              <span class="inline-flex px-2 py-0.5 rounded text-[10px] uppercase border ${st.cls}">${st.label}</span>
            </div>
            <div class="text-xs text-zinc-400 truncate">${esc(o.name)}${budget ? ' · ' + esc(budget) : ''}${period ? ' · ' + period : ''}${parent ? ` · → ${esc(parent.code)}` : ''}${kids ? ` · ${kids} ${kids === 1 ? 'Innenauftrag' : 'Innenaufträge'}` : ''}${used ? ` · ${used} Position${used === 1 ? '' : 'en'}` : ''}</div>
          </div>
        </div>
        <div class="flex gap-1.5 shrink-0">
          ${transitions.map(([to, text]) => `<button class="${btn}" data-co-status="${esc(o.id)}" data-to="${to}">${text}</button>`).join('')}
          ${isOrder ? `<button class="${btn} border-indigo-500/40 text-indigo-300" data-co-time="${esc(o.id)}" title="Kalkulatorische Eigenleistung erfassen (ILV / CO)">Zeit</button>` : ''}
          ${canMerge ? `<button class="${btn} border-amber-500/40 text-amber-300" data-co-merge="${esc(o.id)}" title="Mit anderem Innenauftrag zusammenführen (Harmonisieren)">Harmonisieren</button>` : ''}
          <button class="${btn}" data-co-edit="${esc(o.id)}">Bearbeiten</button>
          ${this.usageKnown && !used && !kids ? `<button class="${btn} text-red-300" data-co-del="${esc(o.id)}">Löschen</button>` : ''}
        </div>
      </div>`;
  }

  bindRowActions(root = this.container) {
    root.querySelectorAll('.co-order-cb').forEach(cb => cb.addEventListener('click', ev => {
      const id = cb.dataset.id;
      const checked = cb.checked;
      if (ev.shiftKey && this.lastCheckedOrderId && this.lastCheckedOrderId !== id) {
        const visible = this.getFilteredOrders();
        const a = visible.findIndex(o => o.id === this.lastCheckedOrderId);
        const b = visible.findIndex(o => o.id === id);
        if (a !== -1 && b !== -1) {
          const [start, end] = a < b ? [a, b] : [b, a];
          for (let i = start; i <= end; i++) {
            const rid = visible[i].id;
            if (checked) this.selectedIds.add(rid);
            else this.selectedIds.delete(rid);
            const rowCb = root.querySelector(`.co-order-cb[data-id="${CSS.escape(rid)}"]`);
            if (rowCb) rowCb.checked = checked;
            const rowEl = rowCb?.closest('[data-co-row]');
            if (rowEl) rowEl.classList.toggle('bg-emerald-500/5', checked);
          }
          this.lastCheckedOrderId = id;
          this.syncOrderSelectionUI(visible);
          return;
        }
      }
      if (checked) this.selectedIds.add(id);
      else this.selectedIds.delete(id);
      const rowEl = cb.closest('[data-co-row]');
      if (rowEl) rowEl.classList.toggle('bg-emerald-500/5', checked);
      this.lastCheckedOrderId = id;
      this.syncOrderSelectionUI();
    }));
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
    root.querySelectorAll('[data-co-merge]').forEach(b => b.onclick = () => {
      const o = this.objects.find(x => x.id === b.dataset.coMerge);
      if (!o) return;
      openOrderMergeModal({
        supabase: this.sb,
        sourceOrder: o,
        objects: this.objects,
        usageStats: this.usageStats,
        onNotify: this.onNotify,
        onSuccess: async (res) => {
          this.selectedIds.delete(o.id);
          if (this.lastCheckedOrderId === o.id) this.lastCheckedOrderId = null;
          await this.load();
          this.render();
          if (typeof this.onMerged === 'function') await this.onMerged(res);
        }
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

  bindBulkBarActions() {
    const $ = id => this.container.querySelector('#' + id);
    $('co-bulk-reopen')?.addEventListener('click', () =>
      this.bulkUpdateStatus('ACTIVE').catch(e => this.onNotify('Wieder öffnen fehlgeschlagen: ' + (e.message || e))));
    $('co-bulk-close')?.addEventListener('click', () =>
      this.bulkUpdateStatus('CLOSED').catch(e => this.onNotify('Abschließen fehlgeschlagen: ' + (e.message || e))));
    $('co-bulk-cc')?.addEventListener('click', () => {
      if (!this.selectedIds.size) return;
      this.bulkCostCenterModalOpen = true;
      this.render();
    });
    $('co-bulk-clear')?.addEventListener('click', () => {
      this.selectedIds.clear();
      this.lastCheckedOrderId = null;
      this.render();
    });
  }

  bind() {
    const $ = id => this.container.querySelector('#' + id);
    if (this._onEsc) { document.removeEventListener('keydown', this._onEsc); this._onEsc = null; }
    $('co-new')?.addEventListener('click', () => {
      this.editId = null;
      this.dialogOpen = true;
      this.render();
    });
    if (this.dialogOpen || this.bulkCostCenterModalOpen) {
      this._onEsc = ev => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          if (this.bulkCostCenterModalOpen) {
            this.bulkCostCenterModalOpen = false;
            this.render();
          } else if (this.dialogOpen) {
            this.closeDialog();
          }
        }
      };
      document.addEventListener('keydown', this._onEsc);
    }
    if (this.dialogOpen) {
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
    if (this.bulkCostCenterModalOpen) {
      const closeModal = () => { this.bulkCostCenterModalOpen = false; this.render(); };
      $('co-bulk-cc-close')?.addEventListener('click', closeModal);
      $('co-bulk-cc-cancel')?.addEventListener('click', closeModal);
      $('co-bulk-cc-modal')?.addEventListener('click', ev => { if (ev.target.id === 'co-bulk-cc-modal') closeModal(); });
      $('co-bulk-cc-save')?.addEventListener('click', () => {
        const ccId = $('co-bulk-cc-select')?.value || '';
        if (!ccId) return this.onNotify('Bitte eine Kostenstelle auswählen.');
        this.bulkUpdateCostCenter(ccId).catch(e => this.onNotify('Kostenstelle konnte nicht geändert werden: ' + (e.message || e)));
      });
      $('co-bulk-cc-select')?.focus();
    }
    this.bindRowActions(this.container);
    this.bindBulkBarActions();
    this.syncOrderSelectionUI();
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
    $('co-order-select-all')?.addEventListener('change', () => {
      const visibleIds = this.getFilteredOrders().map(o => o.id);
      if (!visibleIds.length) return;
      const allSelected = visibleIds.every(id => this.selectedIds.has(id));
      if (allSelected) {
        visibleIds.forEach(id => this.selectedIds.delete(id));
      } else {
        visibleIds.forEach(id => this.selectedIds.add(id));
      }
      this.render();
    });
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

  async bulkUpdateStatus(targetStatus) {
    const selectedOrders = this.getSelectedOrders();
    if (!selectedOrders.length) return;
    const isReopen = targetStatus === 'ACTIVE';
    const toUpdate = selectedOrders
      .filter(o => (isReopen ? o.status === 'CLOSED' : o.status !== 'CLOSED'))
      .map(o => o.id);

    if (!toUpdate.length) {
      this.onNotify(isReopen
        ? 'Alle ausgewählten Aufträge sind bereits offen.'
        : 'Alle ausgewählten Aufträge sind bereits abgeschlossen.');
      return;
    }

    const { error } = await this.sb
      .from('fin_cost_objects')
      .update({ status: targetStatus })
      .in('id', toUpdate);
    if (error) throw error;

    const skipped = selectedOrders.length - toUpdate.length;
    const noun = toUpdate.length === 1 ? 'Auftrag' : 'Aufträge';
    const action = isReopen ? 'wieder geöffnet' : 'abgeschlossen';
    const skipMsg = skipped > 0
      ? ` (${skipped} ${isReopen ? (skipped === 1 ? 'war bereits offen' : 'waren bereits offen') : (skipped === 1 ? 'war bereits abgeschlossen' : 'waren bereits abgeschlossen')})`
      : '';

    this.selectedIds.clear();
    this.lastCheckedOrderId = null;
    await this.load();
    this.render();
    this.onNotify(`${toUpdate.length} ${noun} ${action}${skipMsg}.`);
  }

  async bulkUpdateCostCenter(newCostCenterId) {
    const selectedOrders = this.getSelectedOrders();
    const ids = selectedOrders.map(o => o.id);
    if (!ids.length) return;

    const { error } = await this.sb
      .from('fin_cost_objects')
      .update({ parent_cost_object_id: newCostCenterId })
      .in('id', ids);
    if (error) throw error;

    const noun = ids.length === 1 ? 'Auftrag' : 'Aufträge';
    this.bulkCostCenterModalOpen = false;
    this.selectedIds.clear();
    this.lastCheckedOrderId = null;
    await this.load();
    this.render();
    this.onNotify(`Kostenstelle für ${ids.length} ${noun} geändert.`);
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
