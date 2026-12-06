// journalView.js – Buchungsjournal & Split-Editor für Stash
import { decodeFileSmart } from './importer.js?v=93';
import { confirmDialog } from './confirmDialog.js?v=93';
import { getAiConfig, suggestWithAi } from './aiSuggest.js?v=20261206-125';
import { makePicker, closePicker } from './picker.js?v=20261206-121';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const FILTER_STORAGE_KEY = 'stash_journal_visible_filters_v2';
const LOAD_LIMIT_STORAGE_KEY = 'stash_journal_load_limit_v1';
const GROUP_STORAGE_KEY = 'stash_journal_group_by_v1';
const RECENT_IO_STORAGE_KEY = 'stash_recent_internal_orders_v1';
const RECENT_IO_LIMIT = 15;
const VALID_LOAD_LIMITS = new Set(['300', '1000', '3000', 'all']);
const DEFAULT_VISIBLE_FILTERS = ['creditor', 'purpose', 'amount', 'category', 'accountClass', 'costCenter', 'internalOrder', 'profitCenter', 'year', 'dateFrom', 'dateTo'];
const FILTER_DEFS = [
  { key: 'creditor', label: 'Geschäftspartner' },
  { key: 'purpose', label: 'Verwendungszweck' },
  { key: 'amount', label: 'Betrag' },
  { key: 'account', label: 'Konto' },
  { key: 'category', label: 'Gegenkonto' },
  { key: 'accountClass', label: 'Kontoart' },
  { key: 'costCenter', label: 'Kostenstelle' },
  { key: 'internalOrder', label: 'Innenauftrag' },
  { key: 'profitCenter', label: 'Profit Center' },
  { key: 'year', label: 'Jahr' },
  { key: 'dateFrom', label: 'Datum von' },
  { key: 'dateTo', label: 'Datum bis' }
];

export class JournalController {
  constructor(supabase, ledgerService, onNotify = null) {
    this.sb = supabase;
    this.ledger = ledgerService;
    this.onNotify = onNotify || ((msg) => console.log(msg));
    this.accounts = [];
    this.rawDocuments = [];
    this.documents = [];
    this.activeDoc = null;
    this.filterMode = 'active'; // 'active' | 'unassigned' | 'all'
    this.loadLimit = this.loadLoadLimit(); // '300' | '1000' | '3000' | 'all'
    this.filters = { creditor: '', purpose: '', amount: '', year: '', dateFrom: '', dateTo: '', account: [], accountExclude: false, category: [], categoryExclude: false, accountClass: '', costCenter: '', internalOrder: '', profitCenter: '' };
    this.visibleFilters = this.loadVisibleFilters();
    this.filterConfigOpen = false;
    this.mobileFiltersOpen = false;
    this.actionsMenuOpen = false;
    this.groupBy = this.loadGroupBy();
    this.recentIoIds = this.loadRecentIoIds();
    this.collapsedGroups = new Set();
    this.hasMoreDocs = false;
    this.loadingAll = false;
    this.fetchToken = 0;
    this.costObjects = [];          // fin_cost_objects (leer, solange die Tabelle fehlt)
    this.mass = { open: false, merchants: null, merchantIds: [], sourceAccountIds: [], purposeFilter: '', dateFrom: '', dateTo: '', accountId: '', coId: '', accrual: 1, overwrite: false, setDefault: false, preview: null, token: 0 };
    this.coAvailable = false;       // true, sobald fin_cost_objects lesbar ist (auch ohne Einträge)
    this.hasCoColumn = true;        // false, falls fin_document_items.cost_object_id noch nicht existiert
    this.hasNotesColumn = true;     // false, falls fin_documents.notes noch nicht existiert
    this.ppResult = null;           // PayPal-/Amazon-Abgleich: { label, matches: [{ payment, doc, ambiguous }], unmatched, skipped, foreignCurrency }
    this.ppBatch = { selected: new Set(), accountId: '', coId: '', accrual: 1, busy: false };
    this.dedupe = null;             // Dublettenprüfung: { groups, keepByGroup, reversing } | null
    this.rules = [];                // fin_category_rules (leer, solange die Tabelle fehlt)
    this.hasRules = false;
    this.showRules = false;
    this.ppPending = null;          // PayPal-/Amazon-Zahlung (code, date), deren Vorschlag gerade im Split-Editor offen ist
    this.historyIndex = null;       // Zwischenspeicher für Historien-Vorschläge (FinSuggest)
    this.selectedDocIds = new Set();
    this.lastSelectedDocId = null;
    this._lastShiftClick = false;
    this._bulkReversing = false;
    this._bulkAssigning = false;
    this.bulkAccountId = '';
    this.bulkCoId = '';
    this.undoStack = [];
    this._undoing = false;
    this.pendingDocId = null;
    this.pendingFilters = null;
    this.returnTo = null;
    this.bindModalEvents();
    if (typeof document !== 'undefined') {
      document.addEventListener('keydown', (e) => {
        const modal = document.getElementById('doc-modal');
        const modalOpen = modal && !modal.classList.contains('hidden');
        if (modalOpen && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
          if (document.querySelector('[role="alertdialog"]')) return;
          const el = document.activeElement;
          const tag = el?.tagName;
          if (tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;
          if (tag === 'INPUT' && !['checkbox', 'button', 'submit', 'reset'].includes(el.type)) return;
          e.preventDefault();
          this.navigateModal(e.key === 'ArrowLeft' ? -1 : 1);
          return;
        }
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') {
          const tag = document.activeElement?.tagName;
          if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return;
          const journalVisible = this.container && this.container.offsetParent !== null;
          if (modalOpen || !journalVisible || !this.undoStack.length || this._undoing) return;
          e.preventDefault();
          this.undoLastAction().catch(err => this.onNotify('Rückgängig fehlgeschlagen: ' + (err.message || err)));
        }
      });
      document.addEventListener('click', (e) => {
        if (this.filterConfigOpen && !e.target.closest('#filter-config-wrap')) {
          this.filterConfigOpen = false;
          this.container?.querySelector('#filter-config-popover')?.classList.add('hidden');
        }
        if (this.actionsMenuOpen && !e.target.closest('#actions-menu-wrap')) {
          this.actionsMenuOpen = false;
          this.container?.querySelector('#actions-menu-popover')?.classList.add('hidden');
        }
      });
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('scroll', () => this.updateBackToTop(), { passive: true });
    }
  }

  updateBackToTop() {
    const btn = this.container?.querySelector('#btn-back-to-top');
    if (!btn) return;
    const scrollY = window.scrollY || document.documentElement?.scrollTop || 0;
    btn.classList.toggle('hidden', scrollY <= 400);
  }

  loadVisibleFilters() {
    const valid = new Set(FILTER_DEFS.map(f => f.key));
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(FILTER_STORAGE_KEY) : null;
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) return new Set(arr.filter(k => valid.has(k)));
      }
    } catch (_) {}
    return new Set(DEFAULT_VISIBLE_FILTERS);
  }

  saveVisibleFilters() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(FILTER_STORAGE_KEY, JSON.stringify([...this.visibleFilters]));
      }
    } catch (_) {}
  }

  availableFilterDefs() {
    const hasCo = this.costObjects.length > 0 && this.hasCoColumn;
    const coKeys = new Set(['costCenter', 'internalOrder', 'profitCenter']);
    return FILTER_DEFS.filter(f => !coKeys.has(f.key) || hasCo);
  }

  availableGroupDefs() {
    const defs = window.FinParse?.GROUP_DEFS || [];
    const hasCo = this.costObjects.length > 0 && this.hasCoColumn;
    return defs.filter(d => !d.co || hasCo);
  }

  loadGroupBy() {
    const valid = new Set((window.FinParse?.GROUP_DEFS || []).map(d => d.key));
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(GROUP_STORAGE_KEY) : null;
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          const seen = new Set();
          return arr.filter(k => valid.has(k) && !seen.has(k) && seen.add(k));
        }
      }
    } catch (_) {}
    return [];
  }

  saveGroupBy() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(GROUP_STORAGE_KEY, JSON.stringify(this.groupBy));
      }
    } catch (_) {}
  }

  loadRecentIoIds() {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(RECENT_IO_STORAGE_KEY) : null;
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          const seen = new Set();
          return arr.filter(id => typeof id === 'string' && id && !seen.has(id) && seen.add(id)).slice(0, RECENT_IO_LIMIT);
        }
      }
    } catch (_) {}
    return [];
  }

  recordRecentInternalOrders(ids) {
    const ioSet = new Set(this.costObjects.filter(c => c.type === 'INTERNAL_ORDER').map(c => c.id));
    const fresh = (ids || []).filter(id => id && ioSet.has(id));
    if (!fresh.length) return;
    const seen = new Set();
    const merged = [];
    for (const id of [...fresh, ...this.recentIoIds]) {
      if (seen.has(id)) continue;
      seen.add(id);
      merged.push(id);
      if (merged.length >= RECENT_IO_LIMIT) break;
    }
    this.recentIoIds = merged;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(RECENT_IO_STORAGE_KEY, JSON.stringify(this.recentIoIds));
      }
    } catch (_) {}
  }

  getGroupTree() {
    if (!window.FinParse?.buildDocumentGroups) return null;
    const avail = new Set(this.availableGroupDefs().map(d => d.key));
    const keys = this.groupBy.filter(k => avail.has(k));
    if (!keys.length) return null;
    return window.FinParse.buildDocumentGroups(this.documents, keys, {
      findBankItem: (d) => this.findBankItem(d),
      getDisplayDate: (d, bankItem) => this.getDisplayDate(d, bankItem),
      getAccountName: (id) => this.getAccountName(id),
      isPaymentAccount: (id) => this.isPaymentAccount(id),
      costObjects: this.costObjects,
      costObjectLabel: (id) => this.costObjectLabel(id)
    });
  }

  getSummaryIds() {
    return window.FinReport.summaryAccountIds(this.accounts);
  }

  isPaymentAccount(accountId) {
    const id = String(accountId || '');
    if (this.getSummaryIds().has(id) || id === '1900') return false;
    if (['1010', '1020', '1110', '1200', '2110'].includes(id)) return true;
    return /^(10|11|12|21)\d{2}$/.test(id);
  }

  findBankItem(doc) {
    const items = doc.fin_document_items || [];
    return items.find(i => this.isPaymentAccount(i.account_id)) || items[0] || { id: '', account_id: '', amount: 0, description: '' };
  }

  applyExternalFilters(f = {}) {
    this.filters = {
      creditor: '', purpose: '', amount: '', year: '', dateFrom: '', dateTo: '',
      account: [], accountExclude: false, category: [], categoryExclude: false,
      accountClass: '', costCenter: '', internalOrder: '', profitCenter: ''
    };
    if (f.dateFrom) { this.filters.dateFrom = f.dateFrom; this.visibleFilters.add('dateFrom'); }
    if (f.dateTo) { this.filters.dateTo = f.dateTo; this.visibleFilters.add('dateTo'); }
    if (f.category?.length) { this.filters.category = f.category.map(String); this.visibleFilters.add('category'); }
    if (f.costCenter) { this.filters.costCenter = f.costCenter; this.visibleFilters.add('costCenter'); }
    if (f.internalOrder) { this.filters.internalOrder = f.internalOrder; this.visibleFilters.add('internalOrder'); }
    this.filterMode = 'active';
  }

  async init(containerEl) {
    this.container = containerEl;
    await this.loadAccounts();
    await this.loadCostObjects();
    await this.loadRules();
    if (this.pendingFilters) {
      this.applyExternalFilters(this.pendingFilters);
      this.pendingFilters = null;
    }
    await this.refresh();
    if (this.pendingDocId) {
      const targetId = this.pendingDocId;
      this.pendingDocId = null;
      await this.focusDocument(targetId);
    }
  }

  async focusDocument(docId) {
    if (!docId) return;
    const idStr = String(docId);
    let doc = this.rawDocuments.find(d => String(d.id) === idStr);
    if (!doc) {
      const coCol = this.hasCoColumn && this.coAvailable ? ', cost_object_id, accrual_months' : '';
      const { data, error } = await this.sb
        .from('fin_documents')
        .select(`
          id, doc_date, posting_date, total_amount, status, source, ember_receipt_id,
          fin_merchants ( id, name, default_account_id ),
          fin_document_items ( id, line_no, account_id, amount, description${coCol} )
        `)
        .eq('id', docId)
        .maybeSingle();
      if (error) {
        this.onNotify('Beleg konnte nicht geladen werden: ' + (error.message || error));
        return;
      }
      doc = data;
    }
    if (!doc) {
      this.onNotify('Beleg nicht gefunden.');
      return;
    }
    if (doc.status === 'reversed') {
      this.onNotify('Dieser Beleg wurde bereits storniert.');
      return;
    }
    const escId = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(idStr) : idStr.replace(/"/g, '\\"');
    const row = this.container?.querySelector(`.doc-row[data-doc-id="${escId}"]`);
    if (row) {
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
      row.classList.add('ring-2', 'ring-emerald-500/80', 'bg-zinc-800/60');
      setTimeout(() => row.classList.remove('ring-2', 'ring-emerald-500/80', 'bg-zinc-800/60'), 2500);
    }
    this.openModal(doc);
  }

  async loadCostObjects() {
    const { data, error } = await this.sb.from('fin_cost_objects').select('*').order('code');
    if (error) { console.warn('Kontierungsobjekte nicht verfügbar:', error.message); this.costObjects = []; this.coAvailable = false; return; }
    this.costObjects = data || [];
    this.coAvailable = true;
    this.hasCoPeriod = this.costObjects.length === 0 || this.costObjects.some(c => 'period_year' in c);
  }

  orderPeriodText(co, numeric = false) {
    if (!co) return '';
    if (window.FinReport?.formatOrderPeriod) return window.FinReport.formatOrderPeriod(co, { numeric });
    const y = Number(co.period_year) || 0, m = Number(co.period_month) || 0;
    if (!y) return '';
    return m ? `${String(m).padStart(2, '0')}/${y}` : String(y);
  }

  /** Legt direkt aus dem Split-Editor ein Kontierungsobjekt an (Status ACTIVE, sofort bebuchbar). */
  async createCostObject({ type, code, name, budget, parentId, periodYear = null, periodMonth = null }) {
    const isCC = type === 'COST_CENTER';
    const isIO = type === 'INTERNAL_ORDER';
    code = String(code || '').trim().toUpperCase();
    name = String(name || '').trim();
    // Innenaufträge: Nummer (ab 10001) vergibt die Datenbank, Kostenstelle ist Pflicht
    if (isIO && !parentId) throw new Error('Bitte eine Kostenstelle für den Innenauftrag wählen.');
    if (!isIO && !/^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(code)) throw new Error('Code: 2–40 Zeichen, nur A–Z, 0–9, „-“ und „_“.');
    if (!name) throw new Error('Bitte eine Bezeichnung eingeben.');
    const yNum = periodYear != null && String(periodYear).trim() !== '' ? Number(periodYear) : null;
    const mNum = periodMonth != null && String(periodMonth).trim() !== '' ? Number(periodMonth) : null;
    if (isIO && yNum !== null && (!Number.isInteger(yNum) || yNum < 2000 || yNum > 2100)) {
      throw new Error('Jahr bitte zwischen 2000 und 2100 angeben.');
    }
    if (isIO && mNum !== null && !yNum) {
      throw new Error('Bitte auch ein Jahr zum Monat angeben.');
    }
    const b = parseFloat(String(budget ?? '').replace(',', '.'));
    const { data, error } = await this.sb.from('fin_cost_objects').insert({
      ...(!isIO ? { code } : {}), name, type, status: 'ACTIVE',
      monthly_budget: isCC && Number.isFinite(b) ? b : null,
      total_budget: isIO && Number.isFinite(b) ? b : null,
      ...(isIO && parentId ? { parent_cost_object_id: parentId } : {}),
      ...(isIO && this.hasCoPeriod && yNum !== null ? { period_year: yNum, period_month: mNum } : {})
    }).select().single();
    if (error) throw new Error(error.code === '23505' ? `Code ${code} existiert bereits.`
      : error.code === '23502' ? 'Auftragsnummer fehlt: bitte supabase/co-internal-order-numbers.sql im Supabase SQL-Editor ausführen.'
      : /period_year|period_month/i.test(error.message || '') ? 'Monat/Jahr fehlt in der DB: bitte supabase/co-internal-order-months.sql im Supabase SQL-Editor ausführen.'
      : (error.message || error));
    this.costObjects = [...this.costObjects, data].sort((a, b2) => a.code.localeCompare(b2.code));
    return data;
  }

  classifyAccount(acc) {
    if (window.FinReport?.classify) return window.FinReport.classify(acc);
    if (String(acc?.id) === '2000' || /eigenkapital|eröffnungsbilanz/i.test(String(acc?.name || ''))) return 'equity';
    const c = String(acc?.account_class || '').toLowerCase();
    if (/income|revenue|ertrag|erlös/.test(c)) return 'income';
    if (/expense|aufwand/.test(c)) return 'expense';
    if (/liab|passiv|verbindl/.test(c)) return 'liability';
    if (/asset|aktiv|vermög/.test(c)) return 'asset';
    if (/equity|eigenkap/.test(c)) return 'equity';
    const d = String(acc?.id || '')[0];
    if (d === '1') return 'asset';
    if (d === '2') return 'liability';
    if (d === '3') return 'income';
    if (d >= '4' && d <= '9') return 'expense';
    return 'other';
  }

  accountGroup(acc) {
    const cls = this.classifyAccount(acc);
    if (cls === 'income' || cls === 'expense') return 'Ergebniskonten';
    if (cls === 'asset' || cls === 'liability' || cls === 'equity') return 'Bilanzkonten';
    return 'Sonstige Konten';
  }

  groupedAccountOptions({ exclude = [] } = {}) {
    const summaryIds = this.getSummaryIds();
    const skip = new Set(exclude);
    const items = this.accounts
      .filter(a => !summaryIds.has(a.id) && !skip.has(a.id))
      .map(a => ({ value: a.id, label: `${a.id} – ${a.name}`, group: this.accountGroup(a) }));
    const order = { 'Ergebniskonten': 0, 'Bilanzkonten': 1, 'Sonstige Konten': 2 };
    return items.sort((a, b) => (order[a.group] ?? 9) - (order[b.group] ?? 9));
  }

  groupedCoOptions(emptyLabel = 'Kontierungsobjekt (optional)…', refDate = '') {
    const openCo = this.costObjects.filter(c => c.status !== 'CLOSED');
    const ios = window.FinReport?.sortInternalOrdersByProximity
      ? window.FinReport.sortInternalOrdersByProximity(openCo.filter(c => c.type === 'INTERNAL_ORDER'), refDate)
      : openCo.filter(c => c.type === 'INTERNAL_ORDER');
    const ccById = new Map(openCo.filter(c => c.type === 'COST_CENTER').map(c => [c.id, c]));
    return [{ value: '', label: emptyLabel }]
      .concat(openCo.filter(c => c.type === 'COST_CENTER').map(c => ({ value: c.id, label: `${c.code} – ${c.name}`, group: 'Kostenstellen' })))
      .concat(ios.map(c => {
        const p = this.orderPeriodText(c);
        const pNum = this.orderPeriodText(c, true);
        const parent = c.parent_cost_object_id ? ccById.get(c.parent_cost_object_id) : null;
        return {
          value: c.id,
          label: `${c.code} · ${c.name}`,
          sub: [p, parent?.code].filter(Boolean).join(' · '),
          search: pNum,
          group: 'Innenaufträge'
        };
      }))
      .concat(openCo.filter(c => c.type === 'PROFIT_CENTER').map(c => ({ value: c.id, label: `${c.code} – ${c.name}`, group: 'Profit Center' })))
      .concat(openCo.filter(c => c.type !== 'COST_CENTER' && c.type !== 'INTERNAL_ORDER' && c.type !== 'PROFIT_CENTER').map(c => ({ value: c.id, label: `${c.code} – ${c.name}`, group: 'Sonstige' })));
  }

  // Drei getrennte Kontierungs-Picker (Kostenstelle, Innenauftrag, Profit Center) in slot einhängen.
  // Gibt { setCoId(id), getCoId() } zurück.
  mountCoTriplePickers(slot, { coId = '', refDate = '', onChange = null, allowClosed = false, wrapCls = 'flex-1 min-w-[7.5rem]' } = {}) {
    const byId = id => this.costObjects.find(c => c.id === id);
    const state = { cc: '', io: '', pc: '' };
    const setFromId = (id) => {
      state.cc = ''; state.io = ''; state.pc = '';
      const cur = id ? byId(id) : null;
      if (cur?.type === 'INTERNAL_ORDER') { state.io = cur.id; state.cc = cur.parent_cost_object_id || ''; }
      else if (cur?.type === 'PROFIT_CENTER') state.pc = cur.id;
      else if (id) state.cc = id;
    };
    setFromId(coId);
    const getCoId = () => state.io || state.cc || state.pc || '';
    const emit = () => { if (onChange) onChange(getCoId()); };

    const render = () => {
      slot.querySelector('.cc-wrap')?.remove();
      slot.querySelector('.io-wrap')?.remove();
      slot.querySelector('.pc-wrap')?.remove();
      const closedTag = c => c.status === 'CLOSED' ? ' (abgeschlossen)' : '';
      const isAllowed = (c, selectedId) => c.status !== 'CLOSED' || (allowClosed && c.id === selectedId);
      const ccOpts = [{ value: '', label: 'Keine Kostenstelle' }].concat(this.costObjects
        .filter(c => c.type === 'COST_CENTER' && isAllowed(c, state.cc))
        .map(c => ({ value: c.id, label: `${c.code} – ${c.name}${closedTag(c)}` })));
      const ioOpts = window.FinReport?.buildInternalOrderOptions
        ? window.FinReport.buildInternalOrderOptions(this.costObjects, { selectedId: allowClosed ? state.io : '', parentCcId: state.cc, refDate })
        : [{ value: '', label: 'Kein Innenauftrag' }].concat(this.costObjects
            .filter(c => c.type === 'INTERNAL_ORDER' && isAllowed(c, state.io) && (!state.cc || c.parent_cost_object_id === state.cc || c.id === state.io))
            .map(c => ({ value: c.id, label: `${c.code} · ${c.name}${closedTag(c)}` })));
      const pcOpts = [{ value: '', label: 'Kein Profit Center' }].concat(this.costObjects
        .filter(c => c.type === 'PROFIT_CENTER' && isAllowed(c, state.pc))
        .map(c => ({ value: c.id, label: `${c.code} – ${c.name}${closedTag(c)}` })));
      const ccP = makePicker({ cls: 'co-cc', options: ccOpts, value: state.cc, wrapCls: `cc-wrap ${wrapCls}`, btnCls: 'text-xs text-sky-200' });
      const ioP = makePicker({ cls: 'co-io', options: ioOpts, value: state.io, wrapCls: `io-wrap ${wrapCls}`, btnCls: 'text-xs text-sky-200' });
      const pcP = makePicker({ cls: 'co-pc', options: pcOpts, value: state.pc, wrapCls: `pc-wrap ${wrapCls}`, btnCls: 'text-xs text-sky-200' });
      ccP.querySelector('input').addEventListener('change', ev => {
        state.cc = ev.target.value;
        if (state.cc) state.pc = '';
        if (state.io && state.cc && byId(state.io)?.parent_cost_object_id !== state.cc) state.io = '';
        render();
        emit();
      });
      ioP.querySelector('input').addEventListener('change', ev => {
        state.io = ev.target.value;
        if (state.io) { state.cc = byId(state.io)?.parent_cost_object_id || ''; state.pc = ''; }
        render();
        emit();
      });
      pcP.querySelector('input').addEventListener('change', ev => {
        state.pc = ev.target.value;
        if (state.pc) { state.cc = ''; state.io = ''; }
        render();
        emit();
      });
      slot.prepend(pcP);
      slot.prepend(ioP);
      slot.prepend(ccP);
    };
    render();
    return { setCoId: (id) => { setFromId(id); render(); }, getCoId };
  }

  orderMonthSelectHtml(cls, selectedMonth = '') {
    const months = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
    return `<select class="${cls}">` +
      '<option value="">Monat (opt.)</option>' +
      months.map((m, i) => `<option value="${i + 1}" ${Number(selectedMonth) === i + 1 ? 'selected' : ''}>${String(i + 1).padStart(2, '0')} – ${m.slice(0, 3)}</option>`).join('') +
      '</select>';
  }

  newCoFormHtml(extraCls = '') {
    const cls = 'bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs text-white min-w-0';
    return `<div class="new-co hidden ${extraCls} grid grid-cols-6 gap-1.5 border border-zinc-800 rounded-lg p-2 bg-zinc-900/60">
      <select class="nc-type ${cls} col-span-3 sm:col-span-2"><option value="INTERNAL_ORDER">Innenauftrag</option><option value="COST_CENTER">Kostenstelle</option><option value="PROFIT_CENTER">Profit Center</option></select>
      <input class="nc-code ${cls} col-span-3 sm:col-span-2 font-mono uppercase" placeholder="Nummer wird automatisch vergeben" disabled>
      <input class="nc-budget ${cls} col-span-6 sm:col-span-2" inputmode="decimal" placeholder="Budget € (optional)">
      <input class="nc-name ${cls} col-span-6" placeholder="Bezeichnung">
      <select class="nc-parent ${cls} col-span-6 sm:col-span-3"><option value="">Kostenstelle wählen (Pflicht)</option>${this.costObjects.filter(c => c.type === 'COST_CENTER' && c.status !== 'CLOSED').map(c => `<option value="${esc(c.id)}">${esc(c.code)} – ${esc(c.name)}</option>`).join('')}</select>
      ${this.orderMonthSelectHtml(`nc-month ${cls} col-span-3 sm:col-span-2`)}
      <input type="number" min="2000" max="2100" class="nc-year ${cls} col-span-3 sm:col-span-1 font-mono" placeholder="Jahr">
      <div class="col-span-6 flex justify-end gap-1.5">
        <button type="button" class="nc-cancel px-2.5 py-1.5 text-xs rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300">Abbrechen</button>
        <button type="button" class="nc-save px-2.5 py-1.5 text-xs rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium">Anlegen &amp; wählen</button>
      </div>
    </div>`;
  }

  bindNewCoForm(form, toggleBtn, { onCreated } = {}) {
    if (!form) return;
    const q = sel => form.querySelector(sel);
    const refreshParents = (keepVal = '') => {
      const np = q('.nc-parent');
      if (!np) return;
      const keep = keepVal || np.value;
      np.innerHTML = '<option value="">Kostenstelle wählen (Pflicht)</option>' +
        this.costObjects.filter(c => c.type === 'COST_CENTER' && c.status !== 'CLOSED')
          .map(c => `<option value="${esc(c.id)}">${esc(c.code)} – ${esc(c.name)}</option>`).join('');
      if (keep) np.value = keep;
    };
    toggleBtn?.addEventListener('click', () => {
      refreshParents();
      form.classList.toggle('hidden');
      if (!form.classList.contains('hidden')) q('.nc-name').focus();
    });
    q('.nc-type').addEventListener('change', () => {
      const t = q('.nc-type').value;
      const io = t === 'INTERNAL_ORDER';
      const pc = t === 'PROFIT_CENTER';
      q('.nc-parent').classList.toggle('hidden', !io);
      q('.nc-month')?.classList.toggle('hidden', !io);
      q('.nc-year')?.classList.toggle('hidden', !io);
      q('.nc-budget').classList.toggle('hidden', pc);
      q('.nc-code').disabled = io;
      q('.nc-code').placeholder = io ? 'Nummer wird automatisch vergeben' : pc ? 'Code, z. B. PC_BERUF' : 'Code, z. B. 1000-WOHNEN';
      if (io) q('.nc-code').value = '';
      if (pc) q('.nc-budget').value = '';
    });
    q('.nc-month')?.addEventListener('change', () => {
      if (q('.nc-month').value && q('.nc-year') && !q('.nc-year').value) q('.nc-year').value = String(new Date().getFullYear());
    });
    q('.nc-cancel').addEventListener('click', () => form.classList.add('hidden'));
    q('.nc-save').addEventListener('click', async () => {
      const btn = q('.nc-save');
      btn.disabled = true;
      try {
        const co = await this.createCostObject({
          type: q('.nc-type').value,
          code: q('.nc-code').value,
          name: q('.nc-name').value,
          budget: q('.nc-budget').value,
          parentId: q('.nc-parent').value,
          periodYear: q('.nc-year')?.value,
          periodMonth: q('.nc-month')?.value
        });
        form.classList.add('hidden');
        ['.nc-code', '.nc-name', '.nc-budget', '.nc-year', '.nc-month'].forEach(sel => { if (q(sel)) q(sel).value = ''; });
        refreshParents(co.type === 'COST_CENTER' ? co.id : '');
        this.onNotify(co.type === 'INTERNAL_ORDER' ? `Innenauftrag ${co.code} · ${co.name} angelegt` : `${co.type === 'PROFIT_CENTER' ? 'Profit Center' : 'Kostenstelle'} ${co.code} angelegt`);
        onCreated?.(co);
      } catch (e) {
        this.onNotify(e.message || String(e));
      } finally { btn.disabled = false; }
    });
  }

  costObjectLabel(id) {
    const co = this.costObjects.find(c => c.id === id);
    if (!co) return '';
    if (co.type !== 'INTERNAL_ORDER') return co.code;
    const p = this.orderPeriodText(co);
    return p ? `${co.code} · ${co.name} (${p})` : `${co.code} · ${co.name}`;
  }

  async loadAccounts() {
    const { data, error } = await this.sb
      .from('fin_accounts')
      .select('*')
      .order('id');
    if (error) throw error;
    this.accounts = (data || []).filter(a => a.is_active !== false);
  }

  hasActiveSearch() {
    const f = this.filters;
    const has = v => Array.isArray(v) ? v.length > 0 : Boolean(v);
    return !!(
      f.creditor.trim() || f.purpose.trim() || f.amount.trim() ||
      f.year || f.dateFrom || f.dateTo || has(f.account) || has(f.category) || f.accountClass ||
      f.costCenter || f.internalOrder || f.profitCenter
    );
  }

  loadLoadLimit() {
    try {
      const val = typeof localStorage !== 'undefined' ? localStorage.getItem(LOAD_LIMIT_STORAGE_KEY) : null;
      return VALID_LOAD_LIMITS.has(val) ? val : '300';
    } catch {
      return '300';
    }
  }

  setLoadLimit(val) {
    this.loadLimit = VALID_LOAD_LIMITS.has(val) ? val : '300';
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(LOAD_LIMIT_STORAGE_KEY, this.loadLimit);
    } catch {}
  }

  async fetchDocuments(loadAll = false) {
    const coCol = this.hasCoColumn && this.coAvailable ? ', cost_object_id, accrual_months' : '';
    const notesCol = this.hasNotesColumn ? ', notes' : '';
    const buildQuery = () => {
      let q = this.sb
        .from('fin_documents')
        .select(`
          id, doc_date, posting_date, total_amount, status, source, ember_receipt_id${notesCol},
          fin_merchants ( id, name, default_account_id ),
          fin_document_items ( id, line_no, account_id, amount, description${coCol} )
        `)
        .order('posting_date', { ascending: false })
        .order('created_at', { ascending: false });
      if (this.filterMode !== 'all') q = q.neq('status', 'reversed');
      return q;
    };

    const handleCoError = (error) => {
      if (error && coCol && /cost_object_id|accrual_months/.test(error.message || '')) {
        // Migration supabase/co-cost-objects.sql noch nicht eingespielt: ohne CO-Spalten weiterarbeiten
        this.hasCoColumn = false;
        return true;
      }
      if (error && notesCol && /\bnotes\b/.test(error.message || '')) {
        // Migration supabase/doc-notes.sql noch nicht eingespielt: ohne notes weiterarbeiten
        this.hasNotesColumn = false;
        return true;
      }
      return false;
    };

    const fetchAll = loadAll || this.loadLimit === 'all';
    const target = fetchAll ? Infinity : (Number(this.loadLimit) || 300);
    const out = [];
    let mayHaveMore = false;
    for (let from = 0; out.length < target; ) {
      const pageSize = Math.min(1000, target - out.length);
      const { data, error } = await buildQuery().range(from, from + pageSize - 1);
      if (handleCoError(error)) return this.fetchDocuments(loadAll);
      if (error) throw error;
      const rows = data || [];
      out.push(...rows);
      if (rows.length < pageSize) {
        mayHaveMore = false;
        break;
      }
      from += rows.length;
      if (out.length >= target) {
        mayHaveMore = true;
        break;
      }
    }
    this.hasMoreDocs = !fetchAll && mayHaveMore;
    return out;
  }

  async refresh() {
    const token = ++this.fetchToken;
    const wasAllLoaded = !this.hasMoreDocs && this.rawDocuments.length > (Number(this.loadLimit) || 300);
    this.loadingAll = false;
    this.historyIndex = null;
    const data = await this.fetchDocuments(this.hasActiveSearch() || wasAllLoaded);
    if (token !== this.fetchToken) return;
    this.rawDocuments = data;
    const activeDocIds = new Set(data.filter(d => d.status !== 'reversed').map(d => String(d.id)));
    for (const id of this.selectedDocIds) {
      if (!activeDocIds.has(id)) this.selectedDocIds.delete(id);
    }
    this.applyFilters(false);
    this.renderList();
  }

  async ensureAllDocumentsLoaded() {
    if (!this.hasMoreDocs || this.loadingAll) return;
    const token = this.fetchToken;
    this.loadingAll = true;
    const countEl = this.container?.querySelector('#doc-count');
    if (countEl) countEl.textContent = 'Lade alle Belege…';
    try {
      const data = await this.fetchDocuments(true);
      if (token !== this.fetchToken) return;
      this.rawDocuments = data;
      const yearSel = this.container?.querySelector('#f-year');
      if (yearSel) yearSel.innerHTML = this.renderYearOptions();
      this.applyFilters(true);
    } finally {
      if (token === this.fetchToken) this.loadingAll = false;
    }
  }

  applyFilters(updateDom = true) {
    let docs = this.rawDocuments;
    if (window.FinParse?.filterDocumentsByCostObjects) {
      docs = window.FinParse.filterDocumentsByCostObjects(docs, this.filters, this.costObjects, (id) => this.isPaymentAccount(id));
    }
    if (this.filterMode === 'unassigned') {
      docs = docs.filter(d => (d.fin_document_items || []).some(i => i.account_id === '4990'));
    }
    if (window.FinParse?.filterDocuments) {
      const filters = { ...this.filters };
      const catIds = Array.isArray(this.filters.category)
        ? this.filters.category
        : (this.filters.category ? [this.filters.category] : []);
      if (catIds.length && window.FinParse.expandAccountIds) {
        const merged = new Set();
        for (const id of catIds) {
          for (const exp of window.FinParse.expandAccountIds(id, this.accounts)) merged.add(exp);
        }
        filters.categoryIds = merged;
      }
      if (this.filters.accountClass) {
        filters.accountClassIds = new Set(
          this.accounts
            .filter(a => this.classifyAccount(a) === this.filters.accountClass)
            .map(a => String(a.id))
        );
      }
      docs = window.FinParse.filterDocuments(docs, filters, (d) => this.findBankItem(d));
    }
    docs = [...docs].sort((a, b) => {
      const da = this.getDisplayDate(a);
      const db = this.getDisplayDate(b);
      return db.localeCompare(da) || String(b.posting_date || '').localeCompare(String(a.posting_date || ''));
    });
    this.documents = docs;
    if (updateDom) this.renderRowsOnly();
  }

  getDisplayDate(doc, bankItem = null) {
    if (window.FinParse?.effectiveDocDate) {
      return window.FinParse.effectiveDocDate(doc, bankItem || this.findBankItem(doc)) || doc.posting_date || '';
    }
    return doc.posting_date || '';
  }

  renderYearOptions() {
    const years = new Set(
      this.rawDocuments.map(d => String(this.getDisplayDate(d) || '').slice(0, 4)).filter(y => /^\d{4}$/.test(y))
    );
    if (this.filters.year) years.add(this.filters.year);
    const sorted = [...years].sort((a, b) => b.localeCompare(a));
    return `<option value="">Alle Jahre</option>${sorted.map(y =>
      `<option value="${esc(y)}" ${this.filters.year === y ? 'selected' : ''}>${esc(y)}</option>`
    ).join('')}`;
  }

  renderAccountOptions() {
    const accs = this.accounts.filter(a => this.isPaymentAccount(a.id));
    return `<option value="">Alle Konten</option>${accs.map(a =>
      `<option value="${esc(a.id)}" ${this.filters.account === a.id ? 'selected' : ''}>${esc(a.id)} ${esc(a.name)}</option>`
    ).join('')}`;
  }

  renderCategoryOptions() {
    const sumIds = this.getSummaryIds();
    const opt = a => `<option value="${esc(a.id)}" ${this.filters.category === a.id ? 'selected' : ''}>${esc(a.id)} ${esc(a.name)}${sumIds.has(a.id) ? ' (Sammelkonto)' : ''}</option>`;
    const groups = new Map([['Ergebniskonten', []], ['Bilanzkonten', []], ['Sonstige Konten', []]]);
    for (const a of this.accounts) groups.get(this.accountGroup(a)).push(a);
    return `<option value="">Alle Gegenkonten</option>` + [...groups.entries()]
      .filter(([, list]) => list.length)
      .map(([g, list]) => `<optgroup label="${esc(g)}">${list.map(opt).join('')}</optgroup>`)
      .join('');
  }

  renderAccountClassOptions() {
    const defs = [
      ['expense', 'Aufwand'],
      ['income', 'Ertrag'],
      ['asset', 'Aktiva'],
      ['liability', 'Passiva'],
      ['equity', 'Eigenkapital'],
    ];
    if (this.accounts.some(a => this.classifyAccount(a) === 'other')) {
      defs.push(['other', 'Sonstige']);
    }
    return `<option value="">Alle Kontoarten</option>${defs.map(([k, label]) =>
      `<option value="${esc(k)}" ${this.filters.accountClass === k ? 'selected' : ''}>${esc(label)}</option>`
    ).join('')}`;
  }

  renderCostCenterOptions() {
    const ccs = this.costObjects.filter(c => c.type === 'COST_CENTER');
    return `<option value="">Alle Kostenstellen</option>
      <option value="none" ${this.filters.costCenter === 'none' ? 'selected' : ''}>Ohne Kostenstelle</option>
      ${ccs.map(c => `<option value="${esc(c.id)}" ${this.filters.costCenter === c.id ? 'selected' : ''}>${esc(c.code)} – ${esc(c.name)}${c.status === 'CLOSED' ? ' (abgeschlossen)' : ''}</option>`).join('')}`;
  }

  renderInternalOrderOptions() {
    const iosRaw = this.costObjects.filter(c => c.type === 'INTERNAL_ORDER');
    const ios = window.FinReport?.sortInternalOrdersByProximity ? window.FinReport.sortInternalOrdersByProximity(iosRaw, '') : iosRaw;
    return `<option value="">Alle Innenaufträge</option>
      <option value="none" ${this.filters.internalOrder === 'none' ? 'selected' : ''}>Ohne Innenauftrag</option>
      ${ios.map(c => {
        const p = this.orderPeriodText(c);
        return `<option value="${esc(c.id)}" ${this.filters.internalOrder === c.id ? 'selected' : ''}>${esc(c.code)} – ${esc(c.name)}${p ? ` (${esc(p)})` : ''}${c.status === 'CLOSED' ? ' (abgeschlossen)' : ''}</option>`;
      }).join('')}`;
  }

  renderProfitCenterOptions() {
    const pcs = this.costObjects.filter(c => c.type === 'PROFIT_CENTER');
    return `<option value="">Alle Profit Center</option>
      <option value="none" ${this.filters.profitCenter === 'none' ? 'selected' : ''}>Ohne Profit Center</option>
      ${pcs.map(c => `<option value="${esc(c.id)}" ${this.filters.profitCenter === c.id ? 'selected' : ''}>${esc(c.code)} – ${esc(c.name)}${c.status === 'CLOSED' ? ' (abgeschlossen)' : ''}</option>`).join('')}`;
  }

  renderFilterField(key) {
    switch (key) {
      case 'creditor':
        return `<div>
          <label for="f-creditor" class="block text-[11px] text-zinc-400 mb-1">Geschäftspartner</label>
          <input id="f-creditor" type="text" value="${esc(this.filters.creditor)}" placeholder="Name…" class="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-500">
        </div>`;
      case 'purpose':
        return `<div>
          <label for="f-purpose" class="block text-[11px] text-zinc-400 mb-1">Verwendungszweck</label>
          <input id="f-purpose" type="text" value="${esc(this.filters.purpose)}" placeholder="Verwendungszweck…" class="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-500">
        </div>`;
      case 'amount':
        return `<div>
          <label for="f-amount" class="block text-[11px] text-zinc-400 mb-1">Betrag</label>
          <input id="f-amount" type="text" inputmode="decimal" value="${esc(this.filters.amount)}" placeholder="49,90 · >50 · 10-50" class="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-500">
        </div>`;
      case 'account':
        return `<div>
          <div class="flex items-center justify-between gap-1 mb-1">
            <span class="block text-[11px] text-zinc-400">Konto</span>
            <button id="btn-account-exclude" type="button" title="Zwischen Einschließen und Ausschließen wechseln"
              class="px-1.5 py-0.5 rounded border text-[10px] leading-none transition ${this.filters.accountExclude ? 'bg-rose-950/70 border-rose-500/60 text-rose-300' : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:text-zinc-200'}">${this.filters.accountExclude ? 'exkl.' : 'inkl.'}</button>
          </div>
          <div id="f-account-slot"></div>
        </div>`;
      case 'category':
        return `<div>
          <div class="flex items-center justify-between gap-1 mb-1">
            <span class="block text-[11px] text-zinc-400">Gegenkonto</span>
            <button id="btn-category-exclude" type="button" title="Zwischen Einschließen und Ausschließen wechseln"
              class="px-1.5 py-0.5 rounded border text-[10px] leading-none transition ${this.filters.categoryExclude ? 'bg-rose-950/70 border-rose-500/60 text-rose-300' : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:text-zinc-200'}">${this.filters.categoryExclude ? 'exkl.' : 'inkl.'}</button>
          </div>
          <div id="f-category-slot"></div>
        </div>`;
      case 'accountClass':
        return `<div>
          <label for="f-account-class" class="block text-[11px] text-zinc-400 mb-1">Kontoart</label>
          <select id="f-account-class" class="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100">${this.renderAccountClassOptions()}</select>
        </div>`;
      case 'costCenter':
        return `<div>
          <label for="f-cost-center" class="block text-[11px] text-zinc-400 mb-1">Kostenstelle</label>
          <select id="f-cost-center" class="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100">${this.renderCostCenterOptions()}</select>
        </div>`;
      case 'internalOrder':
        return `<div>
          <label for="f-internal-order" class="block text-[11px] text-zinc-400 mb-1">Innenauftrag</label>
          <select id="f-internal-order" class="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100">${this.renderInternalOrderOptions()}</select>
        </div>`;
      case 'profitCenter':
        return `<div>
          <label for="f-profit-center" class="block text-[11px] text-zinc-400 mb-1">Profit Center</label>
          <select id="f-profit-center" class="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100">${this.renderProfitCenterOptions()}</select>
        </div>`;
      case 'year':
        return `<div>
          <label for="f-year" class="block text-[11px] text-zinc-400 mb-1">Jahr</label>
          <select id="f-year" class="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100">${this.renderYearOptions()}</select>
        </div>`;
      case 'dateFrom':
        return `<div>
          <label for="f-date-from" class="block text-[11px] text-zinc-400 mb-1">Datum von</label>
          <input id="f-date-from" type="date" value="${esc(this.filters.dateFrom)}" class="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-2 py-1.5 text-xs text-zinc-100">
        </div>`;
      case 'dateTo':
        return `<div>
          <label for="f-date-to" class="block text-[11px] text-zinc-400 mb-1">Datum bis</label>
          <input id="f-date-to" type="date" value="${esc(this.filters.dateTo)}" class="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-2 py-1.5 text-xs text-zinc-100">
        </div>`;
      default:
        return '';
    }
  }

  activeFilterCount() {
    return this.availableFilterDefs()
      .filter(f => {
        const v = this.filters[f.key];
        return Array.isArray(v) ? v.length > 0 : !!v;
      })
      .length;
  }

  renderFilterBar() {
    const defs = this.availableFilterDefs();
    const activeDefs = defs.filter(f => this.visibleFilters.has(f.key));
    return `
      <div class="${this.mobileFiltersOpen ? 'block' : 'hidden sm:block'} mb-3 sm:mb-4 p-2.5 sm:p-3 bg-zinc-950/70 border border-zinc-800 rounded-lg">
        ${this.hasActiveSearch() ? `
        <div class="flex sm:hidden items-center justify-end mb-2 pb-1.5 border-b border-zinc-800/80">
          <button id="btn-filter-reset-mobile" type="button" title="Filter zurücksetzen" class="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-300">Filter zurücksetzen</button>
        </div>` : ''}
        <div id="filter-fields-wrap" class="flex flex-wrap items-end gap-2">
          ${activeDefs.length
            ? `<div class="flex-1 min-w-0 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 items-end">${activeDefs.map(f => this.renderFilterField(f.key)).join('')}</div>`
            : '<div class="flex-1 text-xs text-zinc-500 py-1">Keine Filter eingeblendet – über das Zahnrad aktivieren.</div>'}
          <div id="filter-config-wrap" class="relative flex items-center gap-1.5 shrink-0 ml-auto">
            <button id="btn-filter-reset" type="button" title="Filter zurücksetzen" class="${this.hasActiveSearch() ? '' : 'hidden '}hidden sm:inline-flex px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-300 shrink-0">✕</button>
            <button id="btn-filter-config" type="button" title="Filter anpassen" aria-label="Filter anpassen" class="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border ${this.filterConfigOpen ? 'border-emerald-500 text-emerald-400' : 'border-zinc-700 text-zinc-300'} transition shrink-0">
              <svg class="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="10" cy="10" r="2.75"/>
                <path d="M16.2 12.1a1.3 1.3 0 0 0 .26 1.43l.05.05a1.58 1.58 0 1 1-2.23 2.23l-.05-.05a1.3 1.3 0 0 0-1.43-.26 1.3 1.3 0 0 0-.79 1.19v.14a1.58 1.58 0 1 1-3.16 0v-.07a1.3 1.3 0 0 0-.85-1.19 1.3 1.3 0 0 0-1.43.26l-.05.05a1.58 1.58 0 1 1-2.23-2.23l.05-.05a1.3 1.3 0 0 0 .26-1.43 1.3 1.3 0 0 0-1.19-.79h-.14a1.58 1.58 0 1 1 0-3.16h.07a1.3 1.3 0 0 0 1.19-.85 1.3 1.3 0 0 0-.26-1.43l-.05-.05a1.58 1.58 0 1 1 2.23-2.23l.05.05a1.3 1.3 0 0 0 1.43.26h.06a1.3 1.3 0 0 0 .79-1.19v-.14a1.58 1.58 0 1 1 3.16 0v.07a1.3 1.3 0 0 0 .79 1.19 1.3 1.3 0 0 0 1.43-.26l.05-.05a1.58 1.58 0 1 1 2.23 2.23l-.05.05a1.3 1.3 0 0 0-.26 1.43v.06a1.3 1.3 0 0 0 1.19.79h.14a1.58 1.58 0 1 1 0 3.16h-.07a1.3 1.3 0 0 0-1.19.79z"/>
              </svg>
            </button>
            <div id="filter-config-popover" class="${this.filterConfigOpen ? '' : 'hidden '}absolute right-0 top-full mt-2 w-56 z-40 bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl p-3">
              <div class="flex items-center justify-between mb-2 pb-1.5 border-b border-zinc-800">
                <span class="text-xs font-semibold text-zinc-200">Sichtbare Filter</span>
                <button id="btn-filter-defaults" type="button" class="text-[11px] text-emerald-400 hover:text-emerald-300">Standard</button>
              </div>
              <div class="space-y-1.5 max-h-64 overflow-y-auto">
                ${defs.map(f => `
                  <label class="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-zinc-800/70 cursor-pointer text-xs text-zinc-200">
                    <input type="checkbox" data-filter-key="${esc(f.key)}" ${this.visibleFilters.has(f.key) ? 'checked' : ''} class="rounded border-zinc-600 bg-zinc-950 text-emerald-500 focus:ring-0">
                    <span>${esc(f.label)}</span>
                  </label>
                `).join('')}
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  countLabel() {
    if (this.loadingAll) return 'Lade alle Belege…';
    if (this.hasActiveSearch() || this.filterMode === 'unassigned') {
      return `${this.documents.length} von ${this.rawDocuments.length} Belegen`;
    }
    return this.hasMoreDocs ? `Letzte ${this.documents.length} Belege` : `${this.documents.length} Belege`;
  }

  renderGroupBar() {
    const defs = this.availableGroupDefs();
    if (!defs.length) return '';
    const defMap = new Map(defs.map(d => [d.key, d]));
    const activeLevels = this.groupBy.filter(k => defMap.has(k));
    const activeSet = new Set(activeLevels);
    const remainingDefs = defs.filter(d => !activeSet.has(d.key));

    const pillsHtml = activeLevels.map((key, idx) => {
      const def = defMap.get(key);
      return `
        <span class="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-xs text-emerald-200">
          <span class="text-[10px] text-emerald-400 font-mono">${idx + 1}.</span>
          <span class="font-medium">${esc(def.label)}</span>
          ${activeLevels.length > 1 ? `
            <button type="button" data-idx="${idx}" data-dir="-1" ${idx === 0 ? 'disabled' : ''} title="Ebene nach vorne" class="group-move-btn px-0.5 text-zinc-400 hover:text-white disabled:opacity-25 disabled:cursor-not-allowed">←</button>
            <button type="button" data-idx="${idx}" data-dir="1" ${idx === activeLevels.length - 1 ? 'disabled' : ''} title="Ebene nach hinten" class="group-move-btn px-0.5 text-zinc-400 hover:text-white disabled:opacity-25 disabled:cursor-not-allowed">→</button>
          ` : ''}
          <button type="button" data-idx="${idx}" title="Ebene entfernen" aria-label="${esc(def.label)} entfernen" class="group-remove-btn ml-0.5 text-zinc-400 hover:text-red-300 leading-none">×</button>
        </span>
      `;
    }).join('<span class="text-zinc-600 text-xs">›</span>');

    return `
      <div class="mb-3 px-2.5 sm:px-3 py-2 bg-zinc-950/60 border border-zinc-800 rounded-lg flex flex-wrap items-center gap-2">
        <span class="text-[11px] uppercase tracking-wide text-zinc-400 font-medium shrink-0">Gruppierung</span>
        ${pillsHtml}
        ${remainingDefs.length ? `
          <select id="group-add-select" aria-label="Gruppierungsebene hinzufügen" class="bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1 text-xs text-zinc-200 focus:outline-none focus:border-emerald-500">
            <option value="">${activeLevels.length ? '+ Ebene hinzufügen…' : 'Keine (flache Liste)'}</option>
            ${remainingDefs.map(d => `<option value="${esc(d.key)}">${esc(d.label)}</option>`).join('')}
          </select>
        ` : ''}
        ${activeLevels.length ? `
          <div class="flex items-center gap-1.5 ml-auto">
            <button id="btn-groups-expand-all" type="button" class="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-[11px] text-zinc-300 transition">Alle auf</button>
            <button id="btn-groups-collapse-all" type="button" class="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-[11px] text-zinc-300 transition">Alle zu</button>
            <button id="btn-groups-clear" type="button" title="Gruppierung aufheben" class="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-[11px] text-zinc-300 transition">✕</button>
          </div>
        ` : ''}
      </div>
    `;
  }

  bindGroupBar() {
    const refreshGroupView = () => {
      const bar = this.container?.querySelector('#journal-group-bar');
      if (bar) {
        bar.innerHTML = this.renderGroupBar();
        this.bindGroupBar();
      }
      this.renderRowsOnly();
    };

    this.container?.querySelector('#group-add-select')?.addEventListener('change', (e) => {
      const key = e.target.value;
      if (!key) return;
      if (!this.groupBy.includes(key)) {
        this.groupBy = [...this.groupBy, key];
        this.collapsedGroups.clear();
        this.saveGroupBy();
      }
      refreshGroupView();
    });

    this.container?.querySelectorAll('.group-move-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.idx);
        const dir = Number(btn.dataset.dir);
        const target = idx + dir;
        if (target < 0 || target >= this.groupBy.length) return;
        const next = [...this.groupBy];
        [next[idx], next[target]] = [next[target], next[idx]];
        this.groupBy = next;
        this.collapsedGroups.clear();
        this.saveGroupBy();
        refreshGroupView();
      });
    });

    this.container?.querySelectorAll('.group-remove-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.idx);
        this.groupBy = this.groupBy.filter((_, i) => i !== idx);
        this.collapsedGroups.clear();
        this.saveGroupBy();
        refreshGroupView();
      });
    });

    this.container?.querySelector('#btn-groups-expand-all')?.addEventListener('click', () => {
      this.collapsedGroups.clear();
      this.renderRowsOnly();
    });

    this.container?.querySelector('#btn-groups-collapse-all')?.addEventListener('click', () => {
      const tree = this.getGroupTree();
      if (tree) {
        const walk = (nodes) => {
          for (const n of nodes) {
            this.collapsedGroups.add(n.path);
            if (n.children) walk(n.children);
          }
        };
        walk(tree);
      }
      this.renderRowsOnly();
    });

    this.container?.querySelector('#btn-groups-clear')?.addEventListener('click', () => {
      this.groupBy = [];
      this.collapsedGroups.clear();
      this.saveGroupBy();
      refreshGroupView();
    });
  }

  renderDocListHtml() {
    if (!this.documents.length) {
      return '<p class="text-sm text-zinc-500 py-4">Keine Belege für diesen Filter vorhanden.</p>';
    }
    const tree = this.getGroupTree();
    if (!tree) {
      return this.documents.map(doc => this.renderRow(doc)).join('');
    }
    const renderNodes = (nodes) => nodes.map(node => {
      const isCollapsed = this.collapsedGroups.has(node.path);
      const indentPx = node.level * 16;
      const roundedSum = Math.round((Number(node.sum) || 0) * 100) / 100 || 0;
      const sumText = `${roundedSum >= 0 ? '+' : '-'}${Math.abs(roundedSum).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
      const sumColor = node.sum >= 0 ? 'text-emerald-400' : 'text-zinc-200';
      const bgCls = node.level === 0
        ? 'bg-zinc-950/90 border-y border-zinc-800/90'
        : 'bg-zinc-900/60 border-b border-zinc-800/60';
      const headerHtml = `
        <button type="button" data-group-path="${esc(node.path)}" style="padding-left: ${8 + indentPx}px"
          class="group-header w-full text-left pr-2 py-2 ${bgCls} hover:bg-zinc-800/70 flex items-center justify-between gap-2 transition">
          <div class="flex items-center gap-2 min-w-0">
            <span class="text-[10px] text-zinc-400 w-3 shrink-0">${isCollapsed ? '▶' : '▼'}</span>
            <span class="text-[11px] text-zinc-500 shrink-0">${esc(node.colLabel)}:</span>
            <span class="text-xs sm:text-sm font-semibold text-zinc-100 truncate">${esc(node.label)}</span>
            <span class="text-[11px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 shrink-0 tabular-nums">${node.count}</span>
          </div>
          <span class="font-mono text-xs sm:text-sm font-semibold shrink-0 tabular-nums ${sumColor}">${sumText}</span>
        </button>
      `;
      if (isCollapsed) return headerHtml;
      const bodyHtml = node.children
        ? renderNodes(node.children)
        : `<div style="padding-left: ${indentPx + 12}px" class="divide-y divide-zinc-800/70">${node.docs.map(doc => this.renderRow(doc)).join('')}</div>`;
      return headerHtml + bodyHtml;
    }).join('');
    return renderNodes(tree);
  }

  renderRowsOnly() {
    const countEl = this.container?.querySelector('#doc-count');
    if (countEl) countEl.textContent = this.countLabel();
    const hasSearch = this.hasActiveSearch();
    const resetBtn = this.container?.querySelector('#btn-filter-reset');
    if (resetBtn) resetBtn.classList.toggle('hidden', !hasSearch);
    const resetMobileBtn = this.container?.querySelector('#btn-filter-reset-mobile');
    if (resetMobileBtn) resetMobileBtn.classList.toggle('hidden', !hasSearch);
    const mobileFilterBtn = this.container?.querySelector('#btn-mobile-filters');
    if (mobileFilterBtn) {
      const activeCount = this.activeFilterCount();
      const span = mobileFilterBtn.querySelector('span');
      if (span) span.textContent = `Filter${activeCount > 0 ? ` (${activeCount})` : ''}`;
      mobileFilterBtn.classList.toggle('border-emerald-500/60', activeCount > 0);
      mobileFilterBtn.classList.toggle('text-emerald-300', activeCount > 0);
      mobileFilterBtn.classList.toggle('border-zinc-700', activeCount === 0);
      mobileFilterBtn.classList.toggle('text-zinc-300', activeCount === 0);
    }
    const listEl = this.container?.querySelector('#doc-list');
    if (!listEl) return;
    listEl.innerHTML = this.renderDocListHtml();
    this.bindRowClicks();
    this.updateSelectionUi();
  }

  bindRowClicks() {
    this.container?.querySelectorAll('.group-header').forEach(btn => {
      btn.addEventListener('click', () => {
        const path = btn.dataset.groupPath;
        if (!path) return;
        if (this.collapsedGroups.has(path)) this.collapsedGroups.delete(path);
        else this.collapsedGroups.add(path);
        this.renderRowsOnly();
      });
    });
    this.container?.querySelectorAll('.doc-row').forEach(row => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('.doc-select-wrap')) return;
        if (e.target.closest('.amzn-link')) { e.stopPropagation(); return; }
        const dbBtn = e.target.closest('.db-lookup-btn');
        if (dbBtn) {
          e.stopPropagation();
          this.openDbLookup(dbBtn.dataset.order);
          return;
        }
        const doc = this.documents.find(d => String(d.id) === row.dataset.docId);
        if (doc && doc.status !== 'reversed') this.openModal(doc);
      });
    });
    this.container?.querySelectorAll('.doc-select-wrap').forEach(wrap => {
      wrap.addEventListener('mousedown', (e) => {
        this._lastShiftClick = !!e.shiftKey;
      });
    });
    this.container?.querySelectorAll('.doc-select').forEach(cb => {
      cb.addEventListener('change', () => {
        const isShift = this._lastShiftClick;
        this._lastShiftClick = false;
        const id = String(cb.dataset.docId || '');
        if (!id) return;
        const checked = cb.checked;
        const checkboxes = [...(this.container?.querySelectorAll('.doc-select:not(:disabled)') || [])];
        const anchorIdx = isShift && this.lastSelectedDocId
          ? checkboxes.findIndex(el => String(el.dataset.docId || '') === this.lastSelectedDocId)
          : -1;
        const currentIdx = checkboxes.indexOf(cb);

        if (isShift && anchorIdx >= 0 && currentIdx >= 0) {
          const [from, to] = anchorIdx <= currentIdx ? [anchorIdx, currentIdx] : [currentIdx, anchorIdx];
          for (let i = from; i <= to; i++) {
            const itemCb = checkboxes[i];
            const itemId = String(itemCb.dataset.docId || '');
            if (!itemId) continue;
            itemCb.checked = checked;
            if (checked) this.selectedDocIds.add(itemId);
            else this.selectedDocIds.delete(itemId);
            itemCb.closest('.doc-row')?.classList.toggle('bg-zinc-800/60', checked);
          }
          window.getSelection()?.removeAllRanges();
        } else {
          if (checked) this.selectedDocIds.add(id);
          else this.selectedDocIds.delete(id);
          cb.closest('.doc-row')?.classList.toggle('bg-zinc-800/60', checked);
          this.lastSelectedDocId = id;
        }
        this.updateSelectionUi();
      });
    });
  }

  updateSelectionUi(progressText = '') {
    const selectableDocs = this.documents.filter(d => d.status !== 'reversed');
    const allVisibleSelected = selectableDocs.length > 0 && selectableDocs.every(d => this.selectedDocIds.has(String(d.id)));
    const someVisibleSelected = selectableDocs.some(d => this.selectedDocIds.has(String(d.id)));
    const busy = this._bulkReversing || this._bulkAssigning;

    const selectAll = this.container?.querySelector('#select-all-docs');
    if (selectAll) {
      selectAll.checked = allVisibleSelected;
      selectAll.indeterminate = !allVisibleSelected && someVisibleSelected;
      selectAll.disabled = selectableDocs.length === 0 || busy;
    }

    const bar = this.container?.querySelector('#bulk-action-bar');
    if (!bar) return;
    const count = this.selectedDocIds.size;
    if (count === 0 && !busy) {
      bar.innerHTML = '';
      return;
    }

    const visibleIdSet = new Set(selectableDocs.map(d => String(d.id)));
    let hiddenCount = 0;
    for (const id of this.selectedDocIds) {
      if (!visibleIdSet.has(id)) hiddenCount++;
    }
    const withCo = this.coAvailable && this.hasCoColumn;

    bar.innerHTML = `
      <div class="mb-3 px-3 py-2.5 rounded-lg bg-zinc-950 border border-zinc-700 space-y-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2 text-xs sm:text-sm text-zinc-200">
            <span class="font-medium">${count} ${count === 1 ? 'Beleg' : 'Belege'} ausgewählt</span>
            ${hiddenCount > 0 ? `<span class="text-xs text-zinc-400">(${hiddenCount} durch Filter ausgeblendet)</span>` : ''}
            ${progressText ? `<span id="bulk-reverse-status" class="text-xs text-amber-300 font-medium">${esc(progressText)}</span>` : ''}
          </div>
          <div class="flex items-center gap-2">
            <button id="btn-bulk-clear" type="button" ${busy ? 'disabled' : ''} class="px-2.5 py-1.5 rounded-lg text-xs text-zinc-300 hover:text-white bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 disabled:opacity-50 transition">
              Auswahl aufheben
            </button>
            <button id="btn-bulk-reverse" type="button" ${busy || count === 0 ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium text-white bg-red-600 hover:bg-red-500 disabled:opacity-50 transition">
              ${this._bulkReversing ? 'Wird storniert…' : `Ausgewählte stornieren (${count})`}
            </button>
          </div>
        </div>
        <div class="pt-2 border-t border-zinc-800 flex flex-col sm:flex-row sm:items-center gap-2">
          <span class="text-xs text-zinc-400 shrink-0">Konto zuordnen:</span>
          <div id="bulk-acc-slot" class="flex-1 min-w-0"></div>
          <button id="btn-bulk-assign-acc" type="button" ${busy || !this.bulkAccountId || count === 0 ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium text-white bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed transition shrink-0">
            ${this._bulkAssigning ? 'Wird zugeordnet…' : `Auf Konto zuordnen (${count})`}
          </button>
        </div>
        ${withCo ? `
        <div class="pt-2 border-t border-zinc-800 flex flex-col sm:flex-row sm:items-center gap-2">
          <span class="text-xs text-zinc-400 shrink-0">Kontierung zuordnen:</span>
          <div id="bulk-co-slot" class="flex flex-col sm:flex-row sm:flex-wrap gap-1.5 flex-1 min-w-0">
            <button type="button" id="bulk-new-co-btn" ${busy ? 'disabled' : ''} class="order-last shrink-0 px-2.5 py-1.5 text-xs rounded border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-emerald-400 disabled:opacity-50" title="Kostenstelle, Innenauftrag oder Profit Center neu anlegen">+ Neu</button>
          </div>
          <button id="btn-bulk-assign-co" type="button" ${busy || !this.bulkCoId || count === 0 ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium text-white bg-sky-600 hover:bg-sky-500 disabled:opacity-40 disabled:cursor-not-allowed transition shrink-0">
            ${this._bulkAssigning ? 'Wird zugeordnet…' : `Auf Kontierung zuordnen (${count})`}
          </button>
        </div>
        ${this.newCoFormHtml('bulk-new-co')}` : ''}
      </div>
    `;

    bar.querySelector('#btn-bulk-clear')?.addEventListener('click', () => {
      if (this._bulkReversing || this._bulkAssigning) return;
      this.selectedDocIds.clear();
      this.lastSelectedDocId = null;
      this.bulkAccountId = '';
      this.bulkCoId = '';
      this.container?.querySelectorAll('.doc-select').forEach(cb => {
        cb.checked = false;
        cb.closest('.doc-row')?.classList.remove('bg-zinc-800/60');
      });
      this.updateSelectionUi();
    });

    bar.querySelector('#btn-bulk-reverse')?.addEventListener('click', () => {
      this.reverseSelectedDocuments().catch(e => this.onNotify('Massenstorno fehlgeschlagen: ' + (e.message || e)));
    });

    const accSlot = bar.querySelector('#bulk-acc-slot');
    const assignAccBtn = bar.querySelector('#btn-bulk-assign-acc');
    if (accSlot) {
      const accOpts = [{ value: '', label: 'Zielkonto wählen…' }].concat(this.groupedAccountOptions());
      const accPicker = makePicker({
        cls: 'bulk-account',
        options: accOpts,
        value: this.bulkAccountId,
        wrapCls: 'flex-1 min-w-0',
        btnCls: 'text-xs text-white'
      });
      accSlot.replaceWith(accPicker);
      accPicker.addEventListener('change', e => {
        this.bulkAccountId = e.target.value;
        if (assignAccBtn) assignAccBtn.disabled = this._bulkReversing || this._bulkAssigning || !this.bulkAccountId || this.selectedDocIds.size === 0;
      });
    }
    assignAccBtn?.addEventListener('click', () => {
      this.assignSelectedToAccount().catch(e => this.onNotify('Konto-Zuordnung fehlgeschlagen: ' + (e.message || e)));
    });

    if (withCo) {
      const slot = bar.querySelector('#bulk-co-slot');
      const assignBtn = bar.querySelector('#btn-bulk-assign-co');
      let coCtrl = null;
      if (slot) {
        const rawById = new Map(this.rawDocuments.map(d => [String(d.id), d]));
        let refDate = '';
        for (const id of this.selectedDocIds) {
          const pd = String(rawById.get(id)?.posting_date || '').slice(0, 10);
          if (pd && pd > refDate) refDate = pd;
        }
        coCtrl = this.mountCoTriplePickers(slot, {
          coId: this.bulkCoId,
          refDate,
          onChange: (id) => {
            this.bulkCoId = id;
            if (assignBtn) assignBtn.disabled = this._bulkReversing || this._bulkAssigning || !this.bulkCoId || this.selectedDocIds.size === 0;
          }
        });
      }
      this.bindNewCoForm(bar.querySelector('.bulk-new-co'), bar.querySelector('#bulk-new-co-btn'), {
        onCreated: co => {
          this.bulkCoId = co.id;
          coCtrl?.setCoId(co.id);
          if (assignBtn) assignBtn.disabled = this._bulkReversing || this._bulkAssigning || !this.bulkCoId || this.selectedDocIds.size === 0;
        }
      });
      assignBtn?.addEventListener('click', () => {
        this.assignSelectedToCostObject().catch(e => this.onNotify('Kontierungs-Zuordnung fehlgeschlagen: ' + (e.message || e)));
      });
    }
  }

  async assignSelectedToAccount() {
    if (this._bulkReversing || this._bulkAssigning) return;
    const accountId = this.bulkAccountId;
    if (!accountId) return;

    const rawById = new Map(this.rawDocuments.map(d => [String(d.id), d]));
    const selectedDocs = [...this.selectedDocIds]
      .map(id => rawById.get(id))
      .filter(doc => doc && doc.status !== 'reversed');

    if (!selectedDocs.length) {
      this.selectedDocIds.clear();
      this.lastSelectedDocId = null;
      this.updateSelectionUi();
      return;
    }

    const targets = [];
    for (const doc of selectedDocs) {
      const bankItem = this.findBankItem(doc);
      const counterItems = (doc.fin_document_items || []).filter(i => i.id !== bankItem.id);
      if (!counterItems.length) continue;
      if (counterItems.every(i => i.account_id === accountId)) continue;
      targets.push({ doc, bankItem, counterItems });
    }

    const accLabel = this.getAccountName(accountId);
    if (!targets.length) {
      this.onNotify(`Alle ausgewählten Belege sind bereits auf Konto ${accLabel} gebucht.`);
      return;
    }

    this._bulkAssigning = true;
    const n = targets.length;
    let done = 0;
    let ok = 0;
    let already = 0;
    let failed = 0;
    let firstErr = null;
    let nextIdx = 0;
    const newDocIds = [];
    const revertedSnaps = [];

    this.updateSelectionUi(`Ordne 0 von ${n} Belegen zu…`);
    this.setJournalProgress(0, `Ordne 0 von ${n} Belegen zu…`);
    const workers = Math.min(4, n);
    try {
      await Promise.all(Array.from({ length: workers }, async () => {
        while (nextIdx < n) {
          const { doc, bankItem, counterItems } = targets[nextIdx++];
          const docId = String(doc.id);
          const snap = this.snapshotDoc(doc, doc.id);
          const newSplits = counterItems.map(i => ({
            account_id: accountId,
            amount: Number(i.amount),
            description: i.description || '',
            cost_object_id: i.cost_object_id || null,
            accrual_months: i.accrual_months || 1
          }));
          try {
            const newDocId = await this.ledger.reclassifyOrSplitDocument(
              doc.id,
              bankItem.account_id,
              Number(bankItem.amount),
              newSplits,
              { notes: doc.notes }
            );
            this.selectedDocIds.delete(docId);
            if (newDocId) newDocIds.push(newDocId);
            if (snap) revertedSnaps.push(snap);
            ok++;
          } catch (e) {
            if (/bereits storniert oder umgebucht|already reversed/i.test(e?.message || '')) {
              this.selectedDocIds.delete(docId);
              already++;
            } else {
              failed++;
              if (!firstErr) firstErr = e;
            }
          } finally {
            done++;
            this.updateSelectionUi(`Ordne ${done} von ${n}…`);
            this.setJournalProgress(Math.round((done / n) * 90), `Ordne ${done} von ${n} Belegen zu…`);
          }
        }
      }));

      if (revertedSnaps.length) {
        this.pushUndo({
          label: `${revertedSnaps.length} ${revertedSnaps.length === 1 ? 'Beleg' : 'Belege'} → ${accLabel}`,
          reverseDocIds: newDocIds,
          recreateDocs: revertedSnaps
        });
      }
      if (failed === 0) this.bulkAccountId = '';
      this.setJournalProgress(95, 'Belege werden aktualisiert…');
      await this.refresh();
      if (failed === 0) {
        const extra = already > 0 ? ` (${already} bereits umgebucht)` : '';
        this.onNotify(`${ok} ${ok === 1 ? 'Beleg' : 'Belege'} auf ${accLabel} zugeordnet.${extra}`);
      } else {
        this.onNotify(`${ok} zugeordnet, ${failed} fehlgeschlagen: ${firstErr?.message || firstErr}`);
      }
    } finally {
      this._bulkAssigning = false;
      this.setJournalProgress(null);
      this.updateSelectionUi();
    }
  }

  async assignSelectedToCostObject() {
    if (this._bulkReversing || this._bulkAssigning) return;
    const coId = this.bulkCoId;
    if (!coId) return;
    const co = this.costObjects.find(c => c.id === coId);
    if (!co) return;

    const rawById = new Map(this.rawDocuments.map(d => [String(d.id), d]));
    const selectedDocs = [...this.selectedDocIds]
      .map(id => rawById.get(id))
      .filter(doc => doc && doc.status !== 'reversed');

    if (!selectedDocs.length) {
      this.selectedDocIds.clear();
      this.lastSelectedDocId = null;
      this.updateSelectionUi();
      return;
    }

    const targetItems = [];
    for (const doc of selectedDocs) {
      const bankItem = this.findBankItem(doc);
      const counterItems = (doc.fin_document_items || []).filter(i => i.id !== bankItem.id);
      for (const item of counterItems) {
        if ((item.cost_object_id || '') !== coId) {
          targetItems.push(item);
        }
      }
    }

    if (!targetItems.length) {
      this.onNotify(`Alle ausgewählten Positionen sind bereits auf ${this.costObjectLabel(coId) || co.code} kontiert.`);
      return;
    }

    this._bulkAssigning = true;
    const total = targetItems.length;
    const coRestores = targetItems.map(i => ({
      id: i.id,
      cost_object_id: i.cost_object_id || null,
      accrual_months: i.accrual_months || 1
    }));

    this.updateSelectionUi(`Ordne ${total} Position${total === 1 ? '' : 'en'} zu…`);
    this.setJournalProgress(0, `Ordne ${total} Position${total === 1 ? '' : 'en'} zu…`);

    try {
      const targetIds = targetItems.map(i => i.id);
      for (let i = 0; i < targetIds.length; i += 100) {
        const chunk = targetIds.slice(i, i + 100);
        const { error } = await this.sb
          .from('fin_document_items')
          .update({ cost_object_id: coId })
          .in('id', chunk);
        if (error) throw error;
        const done = Math.min(i + 100, targetIds.length);
        this.updateSelectionUi(`Ordne ${done} von ${total}…`);
        this.setJournalProgress(Math.round((done / total) * 90), `Ordne ${done} von ${total} Positionen zu…`);
      }

      const label = this.costObjectLabel(coId) || co.code;
      this.recordRecentInternalOrders([coId]);
      this.pushUndo({
        label: `${total} Position${total === 1 ? '' : 'en'} → ${label}`,
        restoreCoItems: coRestores
      });

      this.selectedDocIds.clear();
      this.lastSelectedDocId = null;
      this.bulkCoId = '';
      this.setJournalProgress(95, 'Belege werden aktualisiert…');
      await this.refresh();
      this.onNotify(`${total} Position${total === 1 ? '' : 'en'} auf ${label} zugeordnet.`);
    } finally {
      this._bulkAssigning = false;
      this.setJournalProgress(null);
      this.updateSelectionUi();
    }
  }

  async reverseSelectedDocuments() {
    if (this._bulkReversing) return;
    const rawById = new Map(this.rawDocuments.map(d => [String(d.id), d]));
    const ids = [...this.selectedDocIds].filter(id => {
      const doc = rawById.get(id);
      return !doc || doc.status !== 'reversed';
    });
    if (!ids.length) {
      this.selectedDocIds.clear();
      this.lastSelectedDocId = null;
      this.updateSelectionUi();
      return;
    }

    const n = ids.length;
    if (!await confirmDialog({
      title: n === 1 ? 'Beleg stornieren?' : `${n} Belege stornieren?`,
      message: n === 1
        ? 'Der ausgewählte Beleg wird storniert und zählt danach in keiner Auswertung mehr. Der Vorgang bleibt als Storno nachvollziehbar.'
        : `Alle ${n} ausgewählten Belege werden storniert und zählen danach in keiner Auswertung mehr. Die Vorgänge bleiben als Storno nachvollziehbar.`,
      confirmLabel: n === 1 ? 'Stornieren' : `${n} Belege stornieren`,
      danger: true
    })) return;

    this._bulkReversing = true;
    let done = 0;
    let ok = 0;
    let already = 0;
    let failed = 0;
    let firstErr = null;
    let nextIdx = 0;
    const revertedSnaps = [];

    this.updateSelectionUi(`Storniere 0 von ${n}…`);
    this.setJournalProgress(0, `Storniere 0 von ${n} Belegen…`);
    const workers = Math.min(4, n);
    try {
      await Promise.all(Array.from({ length: workers }, async () => {
        while (nextIdx < n) {
          const id = ids[nextIdx++];
          const docSnap = rawById.get(id) ? this.snapshotDoc(rawById.get(id)) : null;
          try {
            await this.ledger.reverseDocument(id);
            this.selectedDocIds.delete(id);
            if (docSnap) revertedSnaps.push(docSnap);
            ok++;
          } catch (e) {
            if (/bereits storniert|already reversed/i.test(e?.message || '')) {
              this.selectedDocIds.delete(id);
              already++;
            } else {
              failed++;
              if (!firstErr) firstErr = e;
            }
          } finally {
            done++;
            this.updateSelectionUi(`Storniere ${done} von ${n}…`);
            this.setJournalProgress(Math.round((done / n) * 90), `Storniere ${done} von ${n} Belegen…`);
          }
        }
      }));
      this.setJournalProgress(95, 'Belege werden aktualisiert…');
    } finally {
      this._bulkReversing = false;
    }

    if (revertedSnaps.length) {
      this.pushUndo({
        label: revertedSnaps.length === 1 ? 'Beleg storniert' : `${revertedSnaps.length} Belege storniert`,
        recreateDocs: revertedSnaps
      });
    }
    await this.refresh();
    this.setJournalProgress(null);
    if (failed === 0) {
      const extra = already > 0 ? ` (${already} bereits storniert)` : '';
      this.onNotify(`${ok} ${ok === 1 ? 'Beleg' : 'Belege'} storniert.${extra}`);
    } else {
      this.onNotify(`${ok} storniert, ${failed} fehlgeschlagen: ${firstErr?.message || firstErr}`);
    }
  }

  getAccountName(id) {
    const acc = this.accounts.find(a => a.id === id);
    return acc ? `${acc.id} ${acc.name}` : id;
  }

  snapshotDoc(doc, replacedDocId = null) {
    if (!doc) return null;
    const items = [...(doc.fin_document_items || [])]
      .sort((a, b) => (a.line_no ?? 0) - (b.line_no ?? 0))
      .map(i => ({
        line_no: i.line_no ?? 0,
        account_id: i.account_id,
        amount: Number(i.amount),
        description: i.description || '',
        cost_object_id: i.cost_object_id || null,
        accrual_months: i.accrual_months || 1
      }));
    return {
      doc_date: doc.doc_date,
      posting_date: doc.posting_date,
      merchant_id: doc.merchant_id ?? doc.fin_merchants?.id ?? null,
      total_amount: doc.total_amount,
      status: doc.status === 'open' ? 'open' : 'cleared',
      source: doc.source || 'csv',
      ember_receipt_id: doc.ember_receipt_id || null,
      notes: doc.notes || null,
      replaced_doc_id: replacedDocId || null,
      items
    };
  }

  pushUndo(entry) {
    if (!entry) return;
    this.undoStack.push(entry);
    if (this.undoStack.length > 20) this.undoStack.shift();
    this.updateUndoUi();
  }

  updateUndoUi() {
    const count = this.undoStack.length;
    const last = count ? this.undoStack[count - 1] : null;
    const title = this._undoing
      ? 'Wird rückgängig gemacht…'
      : last ? `Rückgängig: ${last.label} (Strg+Z)` : 'Nichts zum Rückgängigmachen';
    const desktopBtn = this.container?.querySelector('#btn-undo');
    if (desktopBtn) {
      desktopBtn.disabled = this._undoing || count === 0;
      desktopBtn.title = title;
      desktopBtn.textContent = this._undoing ? 'Rückgängig…' : (count > 0 ? `↩ Rückgängig (${count})` : '↩ Rückgängig');
    }
    const mobileBtn = this.container?.querySelector('#btn-undo-mobile');
    if (mobileBtn) {
      mobileBtn.disabled = this._undoing || count === 0;
      mobileBtn.title = title;
      const countSpan = mobileBtn.querySelector('.undo-count');
      if (countSpan) countSpan.textContent = count > 0 ? String(count) : '';
    }
  }

  async undoLastAction() {
    if (this._undoing || !this.undoStack.length) return;
    const entry = this.undoStack[this.undoStack.length - 1];
    const bulkCount = Math.max(entry.recreateDocs?.length || 0, entry.reverseDocIds?.length || 0);
    if (bulkCount > 1) {
      const ok = await confirmDialog({
        title: 'Massenaktion rückgängig machen?',
        message: `„${entry.label}“ betrifft ${bulkCount} Belege und stellt ggf. stornierte Belege wieder her. Fortfahren?`,
        confirmLabel: 'Rückgängig machen',
        danger: true
      });
      if (!ok) return;
    }
    this._undoing = true;
    this.updateUndoUi();
    try {
      const revIds = entry.reverseDocIds || [];
      const recDocs = entry.recreateDocs || [];
      const coItems = entry.restoreCoItems || [];
      const total = Math.max(1, revIds.length + recDocs.length + coItems.length);
      let done = 0;
      const step = (msg) => {
        done++;
        this.setJournalProgress(Math.min(95, Math.round((done / total) * 95)), msg);
      };

      this.setJournalProgress(0, `Rückgängig: ${entry.label}…`);

      for (const id of revIds) {
        try {
          await this.ledger.reverseDocument(id);
        } catch (e) {
          if (!/bereits storniert|already reversed/i.test(e?.message || '')) throw e;
        }
        step('Neue Buchung storniert…');
      }

      for (const snap of recDocs) {
        await this.ledger.restoreDocument(snap);
        step('Ursprungsbeleg wiederhergestellt…');
      }

      for (const item of coItems) {
        const { error } = await this.sb
          .from('fin_document_items')
          .update({ cost_object_id: item.cost_object_id || null, accrual_months: item.accrual_months || 1 })
          .eq('id', item.id);
        if (error) throw error;
        step('Kontierung zurückgesetzt…');
      }

      this.undoStack.pop();
      this.setJournalProgress(98, 'Belege werden aktualisiert…');
      await this.refresh();
      this.onNotify(`Rückgängig gemacht: ${entry.label}`);
    } finally {
      this._undoing = false;
      this.setJournalProgress(null);
      this.updateUndoUi();
    }
  }

  renderList() {
    const activeFilterCount = this.activeFilterCount();
    const unassignedCount = this.rawDocuments.filter(d =>
      d.status !== 'reversed' && (d.fin_document_items || []).some(i => i.account_id === '4990')
    ).length;

    this.container.innerHTML = `
      ${this.returnTo ? `<div class="mb-3"><button type="button" id="btn-journal-return" class="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-zinc-800 transition-colors">← Zurück zu ${esc(this.returnTo.label)}</button></div>` : ''}
      <div class="bg-zinc-900/90 border border-zinc-800 rounded-xl p-3 sm:p-5">
        <div class="flex flex-wrap justify-between items-center gap-2 sm:gap-3 mb-2.5 sm:mb-4">
          <div class="flex flex-wrap items-center gap-1.5 sm:gap-2 w-full sm:w-auto">
            <div class="flex items-center justify-between gap-2 w-full sm:w-auto">
              <div class="flex items-center gap-1.5 sm:gap-2 min-w-0">
                <span id="doc-count" class="text-xs sm:text-sm text-zinc-300 font-medium truncate">${this.countLabel()}</span>
                <select id="doc-load-limit" aria-label="Anzahl zu ladender Belege" class="bg-zinc-950 border border-zinc-800 rounded-lg px-2 py-1 text-xs text-zinc-300 focus:outline-none focus:border-emerald-500 shrink-0">
                  <option value="300" ${this.loadLimit === '300' ? 'selected' : ''}>Letzte 300</option>
                  <option value="1000" ${this.loadLimit === '1000' ? 'selected' : ''}>Letzte 1.000</option>
                  <option value="3000" ${this.loadLimit === '3000' ? 'selected' : ''}>Letzte 3.000</option>
                  <option value="all" ${this.loadLimit === 'all' ? 'selected' : ''}>Alle laden</option>
                </select>
              </div>
              <div id="actions-menu-wrap" class="relative sm:hidden shrink-0">
                <button id="btn-actions-menu" type="button" aria-label="Weitere Aktionen" class="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 border ${this.actionsMenuOpen || this.mass.open || this.showRules ? 'border-emerald-500 text-emerald-300' : 'border-zinc-700 text-zinc-200'} text-xs font-bold leading-none transition">⋯</button>
                <div id="actions-menu-popover" class="${this.actionsMenuOpen ? '' : 'hidden '}absolute right-0 top-full mt-1.5 w-56 z-40 bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl p-1 space-y-0.5">
                  ${this.hasRules ? `<button type="button" data-action="rules" class="journal-action-btn w-full text-left px-3 py-2 rounded-lg text-xs ${this.showRules ? 'bg-zinc-800 text-white' : 'text-zinc-200 hover:bg-zinc-800'} flex items-center justify-between"><span>Regeln</span><span class="text-zinc-400">${this.rules.length}</span></button>` : ''}
                  <button type="button" data-action="undo" id="btn-undo-mobile" ${this._undoing || !this.undoStack.length ? 'disabled' : ''} class="journal-action-btn w-full text-left px-3 py-2 rounded-lg text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-between"><span>↩ Rückgängig</span><span class="undo-count text-zinc-400">${this.undoStack.length || ''}</span></button>
                  <button type="button" data-action="paypal" class="journal-action-btn w-full text-left px-3 py-2 rounded-lg text-xs text-sky-300 hover:bg-zinc-800">PayPal / Amazon / DB / Myprotein</button>
                  <button type="button" data-action="mass" class="journal-action-btn w-full text-left px-3 py-2 rounded-lg text-xs ${this.mass.open ? 'bg-zinc-800 text-white' : 'text-sky-300 hover:bg-zinc-800'}">Massenzuordnung</button>
                  <button type="button" data-action="dedupe" class="journal-action-btn w-full text-left px-3 py-2 rounded-lg text-xs ${this.dedupe ? 'bg-zinc-800 text-white' : 'text-amber-300 hover:bg-zinc-800'}">Dubletten prüfen</button>
                  <button type="button" data-action="reconcile" class="journal-action-btn w-full text-left px-3 py-2 rounded-lg text-xs text-emerald-400 hover:bg-zinc-800 font-medium">Umbuchungen abgleichen</button>
                </div>
              </div>
            </div>
            <div class="flex items-center justify-between gap-1.5 w-full sm:w-auto">
              <div class="flex bg-zinc-950 p-1 rounded-lg border border-zinc-800 text-xs">
                <button data-filter="active" class="filter-btn px-2 sm:px-2.5 py-1 rounded ${this.filterMode === 'active' ? 'bg-emerald-600 text-white' : 'text-zinc-400 hover:text-white'}">Aktiv</button>
                <button data-filter="unassigned" class="filter-btn px-2 sm:px-2.5 py-1 rounded ${this.filterMode === 'unassigned' ? 'bg-amber-600 text-white' : 'text-zinc-400 hover:text-white'}">
                  <span class="sm:hidden">4990 (${unassignedCount})</span><span class="hidden sm:inline">Klärung 4990 (${unassignedCount})</span>
                </button>
                <button data-filter="all" class="filter-btn px-2 sm:px-2.5 py-1 rounded ${this.filterMode === 'all' ? 'bg-zinc-700 text-white' : 'text-zinc-400 hover:text-white'}">
                  <span class="sm:hidden">Alle</span><span class="hidden sm:inline">Inkl. Stornos</span>
                </button>
              </div>
              <button id="btn-mobile-filters" type="button" class="sm:hidden flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-800/90 hover:bg-zinc-700 border ${activeFilterCount > 0 || this.mobileFiltersOpen ? 'border-emerald-500/60 text-emerald-300' : 'border-zinc-700 text-zinc-300'} text-xs font-medium shrink-0 transition">
                <span>Filter${activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}</span>
                <span class="text-[10px] text-zinc-400">${this.mobileFiltersOpen ? '▲' : '▼'}</span>
              </button>
            </div>
          </div>
          <div class="hidden sm:flex flex-wrap gap-2 w-auto">
            <button data-action="undo" id="btn-undo" type="button" ${this._undoing || !this.undoStack.length ? 'disabled' : ''} title="${esc(this.undoStack.length ? `Rückgängig: ${this.undoStack[this.undoStack.length - 1].label} (Strg+Z)` : 'Nichts zum Rückgängigmachen')}" class="journal-action-btn bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 disabled:cursor-not-allowed text-zinc-200 border border-zinc-700 text-sm font-medium px-3 py-2 rounded-lg transition">${this._undoing ? 'Rückgängig…' : (this.undoStack.length ? `↩ Rückgängig (${this.undoStack.length})` : '↩ Rückgängig')}</button>
            ${this.hasRules ? `<button data-action="rules" id="btn-rules" class="journal-action-btn bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700 text-sm font-medium px-3 py-2 rounded-lg transition">Regeln (${this.rules.length})</button>` : ''}
            <button data-action="paypal" id="btn-paypal" class="journal-action-btn bg-zinc-800 hover:bg-zinc-700 text-sky-300 border border-zinc-700 text-sm font-medium px-4 py-2 rounded-lg transition">
              PayPal / Amazon / DB / Myprotein
            </button>
            <button data-action="mass" id="btn-mass" class="journal-action-btn bg-zinc-800 hover:bg-zinc-700 ${this.mass.open ? 'text-white border-sky-600' : 'text-sky-300 border-zinc-700'} border text-sm font-medium px-3 py-2 rounded-lg transition">Massenzuordnung</button>
            <button data-action="dedupe" id="btn-dedupe" class="journal-action-btn bg-zinc-800 hover:bg-zinc-700 ${this.dedupe ? 'text-white border-amber-500' : 'text-amber-300 border-zinc-700'} border text-sm font-medium px-3 py-2 rounded-lg transition">Dubletten prüfen</button>
            <button data-action="reconcile" id="btn-reconcile-transfers" class="journal-action-btn bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium px-4 py-2 rounded-lg transition">
              Umbuchungen abgleichen
            </button>
          </div>
          <input id="pp-file" type="file" accept=".csv,.json,text/csv,application/json" class="hidden">
        </div>
        <div id="journal-filter-bar">${this.renderFilterBar()}</div>
        <div id="journal-group-bar">${this.renderGroupBar()}</div>
        <div id="journal-progress" class="hidden mb-3 p-2.5 rounded-lg border border-zinc-800 bg-zinc-950/70 space-y-1">
          <div class="flex justify-between text-[11px] text-zinc-400">
            <span id="journal-progress-label">Wird verarbeitet…</span>
            <span id="journal-progress-pct" class="font-mono">0 %</span>
          </div>
          <div class="w-full h-2 bg-zinc-900 border border-zinc-800 rounded-full overflow-hidden">
            <div id="journal-progress-bar" class="h-full bg-emerald-500 transition-all duration-150" style="width: 0%"></div>
          </div>
        </div>
        ${this.renderRulesPanel()}
        ${this.mass.open ? '<div id="mass-panel"></div>' : ''}
        ${this.renderPaypalPanel()}
        <div id="bulk-action-bar"></div>

        <div class="flex items-center justify-between gap-2 sm:gap-4 px-2 pb-2 text-[11px] uppercase tracking-wide text-zinc-500 border-b border-zinc-800">
          <div class="flex items-center gap-2 sm:gap-4 min-w-0">
            <label class="flex items-center gap-2 shrink-0 cursor-pointer" title="Alle sichtbaren Belege auswählen">
              <input id="select-all-docs" type="checkbox" class="rounded border-zinc-600 bg-zinc-950 text-emerald-500 focus:ring-0 cursor-pointer">
              <span class="sm:hidden">Alle</span>
            </label>
            <span class="hidden sm:block w-[5.5rem] shrink-0">Datum</span>
            <span class="hidden sm:block w-24 shrink-0">Konto</span>
            <span class="hidden sm:block w-48 shrink-0">Geschäftspartner</span>
            <span class="hidden sm:inline">Verwendungszweck</span>
          </div>
          <div class="flex items-center gap-3 shrink-0">
            <span class="hidden sm:block w-56 text-right">Gegenkonto</span>
            <span class="sm:w-24 sm:text-right shrink-0 pr-1">Betrag</span>
          </div>
        </div>
        <div id="doc-list" class="divide-y divide-zinc-800/80">
          ${this.renderDocListHtml()}
        </div>
      </div>
      <button id="btn-back-to-top" type="button" aria-label="Nach oben scrollen" title="Nach oben"
        class="hidden fixed bottom-24 right-5 z-30 w-11 h-11 rounded-full bg-zinc-900/90 hover:bg-zinc-800 border border-zinc-700 hover:border-emerald-500/60 text-zinc-200 hover:text-emerald-300 shadow-lg shadow-black/50 backdrop-blur-sm flex items-center justify-center transition-all duration-200">
        <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 15l-6-6-6 6"/></svg>
      </button>
    `;

    this.container.querySelector('#btn-back-to-top')?.addEventListener('click', () => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    this.updateBackToTop();

    this.container.querySelector('#doc-load-limit')?.addEventListener('change', (e) => {
      this.setLoadLimit(e.target.value);
      const countEl = this.container?.querySelector('#doc-count');
      if (countEl) countEl.textContent = 'Lade Belege…';
      this.refresh().catch(err => this.onNotify('Fehler beim Laden: ' + (err.message || err)));
    });

    this.container.querySelectorAll('.filter-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.filterMode = btn.dataset.filter;
        this.refresh().catch(e => this.onNotify('Fehler beim Laden: ' + (e.message || e)));
      });
    });

    this.container.querySelector('#btn-journal-return')?.addEventListener('click', () => this.triggerReturn());
    const ppFile = this.container.querySelector('#pp-file');
    ppFile?.addEventListener('change', () => {
      const f = ppFile.files[0];
      if (f) this.loadPaypalFile(f).catch(e => this.onNotify('Detail-Abgleich fehlgeschlagen: ' + (e.message || e)));
    });
    this.container.querySelector('#btn-actions-menu')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.actionsMenuOpen = !this.actionsMenuOpen;
      this.container.querySelector('#actions-menu-popover')?.classList.toggle('hidden', !this.actionsMenuOpen);
    });
    this.container.querySelectorAll('.journal-action-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.actionsMenuOpen = false;
        this.container.querySelector('#actions-menu-popover')?.classList.add('hidden');
        switch (btn.dataset.action) {
          case 'undo': this.undoLastAction().catch(e => this.onNotify('Rückgängig fehlgeschlagen: ' + (e.message || e))); break;
          case 'rules': this.showRules = !this.showRules; this.renderList(); break;
          case 'paypal': ppFile?.click(); break;
          case 'mass': this.mass.open = !this.mass.open; this.renderList(); break;
          case 'dedupe': this.checkDuplicates().catch(e => this.onNotify('Dublettenprüfung fehlgeschlagen: ' + (e.message || e))); break;
          case 'reconcile': this.reconcileTransfers().catch(e => this.onNotify('Abgleich fehlgeschlagen: ' + (e.message || e))); break;
        }
      });
    });
    this.bindRulesPanel();
    this.container.querySelector('#pp-close')?.addEventListener('click', () => { this.ppResult = null; this.ppBatch.selected.clear(); this.renderList(); });
    this.mountPaypalBatchBar();
    this.container.querySelectorAll('.pp-split').forEach(btn => btn.addEventListener('click', () => {
      const m = this.ppResult?.matches.find(x => x.payment.code === btn.dataset.code && x.payment.date === btn.dataset.date);
      if (!m) return;
      const freshDoc = this.rawDocuments.find(d => d.id === m.doc.id) || m.doc;
      if (freshDoc.status === 'reversed') {
        this.onNotify('Beleg wurde bereits umgebucht.');
        this.ppResult.matches = this.ppResult.matches.filter(x => x.doc.id !== m.doc.id);
        this.renderList();
        return;
      }
      this.openModal(freshDoc, m.payment);
    }));
    if (this.mass.open) this.mountMassPanel();

    this.container.querySelector('#btn-mobile-filters')?.addEventListener('click', () => {
      this.mobileFiltersOpen = !this.mobileFiltersOpen;
      this.renderList();
    });

    this.bindFilterBar();
    this.bindGroupBar();
    this.bindRowClicks();
    this.container.querySelector('#select-all-docs')?.addEventListener('change', (e) => {
      if (this._bulkReversing) return;
      this.lastSelectedDocId = null;
      const checked = e.target.checked;
      for (const doc of this.documents) {
        if (doc.status === 'reversed') continue;
        const id = String(doc.id);
        if (checked) this.selectedDocIds.add(id);
        else this.selectedDocIds.delete(id);
      }
      this.container?.querySelectorAll('.doc-select:not(:disabled)').forEach(cb => {
        cb.checked = checked;
        cb.closest('.doc-row')?.classList.toggle('bg-zinc-800/60', checked);
      });
      this.updateSelectionUi();
    });
    this.updateSelectionUi();
  }

  bindFilterBar() {
    const onSearchChange = () => {
      this.applyFilters(true);
      if (this.hasActiveSearch() && this.hasMoreDocs) {
        this.ensureAllDocumentsLoaded().catch(err => this.onNotify('Fehler beim Laden: ' + (err.message || err)));
      }
    };
    const bindSearch = (id, key, evt = 'input') => {
      this.container.querySelector(id)?.addEventListener(evt, (e) => {
        this.filters[key] = e.target.value;
        onSearchChange();
      });
    };
    bindSearch('#f-creditor', 'creditor', 'input');
    bindSearch('#f-purpose', 'purpose', 'input');
    bindSearch('#f-amount', 'amount', 'input');
    bindSearch('#f-account-class', 'accountClass', 'change');
    bindSearch('#f-cost-center', 'costCenter', 'change');
    bindSearch('#f-internal-order', 'internalOrder', 'change');
    bindSearch('#f-profit-center', 'profitCenter', 'change');
    bindSearch('#f-year', 'year', 'change');
    bindSearch('#f-date-from', 'dateFrom', 'change');
    bindSearch('#f-date-to', 'dateTo', 'change');

    const accSlot = this.container.querySelector('#f-account-slot');
    if (accSlot) {
      const accOpts = this.accounts
        .filter(a => this.isPaymentAccount(a.id))
        .map(a => ({ value: String(a.id), label: `${a.id} ${a.name}` }));
      const accPicker = makePicker({
        id: 'f-account',
        options: accOpts,
        value: Array.isArray(this.filters.account) ? this.filters.account : (this.filters.account ? [this.filters.account] : []),
        placeholder: this.filters.accountExclude ? 'Ausschließen…' : 'Alle Konten',
        surfaceCls: 'bg-zinc-900 border-zinc-800 hover:border-zinc-700 px-2.5 py-1.5 rounded-lg',
        btnCls: 'text-xs text-zinc-100',
        multi: true,
      });
      accSlot.replaceWith(accPicker);
      accPicker.addEventListener('change', () => {
        this.filters.account = accPicker.getValues();
        onSearchChange();
      });
    }

    const catSlot = this.container.querySelector('#f-category-slot');
    if (catSlot) {
      const sumIds = this.getSummaryIds();
      const catOpts = this.accounts.map(a => ({
        value: String(a.id),
        label: `${a.id} ${a.name}${sumIds.has(a.id) ? ' (Sammelkonto)' : ''}`,
        group: this.accountGroup(a),
      }));
      const catPicker = makePicker({
        id: 'f-category',
        options: catOpts,
        value: Array.isArray(this.filters.category) ? this.filters.category : (this.filters.category ? [this.filters.category] : []),
        placeholder: this.filters.categoryExclude ? 'Ausschließen…' : 'Alle Gegenkonten',
        surfaceCls: 'bg-zinc-900 border-zinc-800 hover:border-zinc-700 px-2.5 py-1.5 rounded-lg',
        btnCls: 'text-xs text-zinc-100',
        multi: true,
      });
      catSlot.replaceWith(catPicker);
      catPicker.addEventListener('change', () => {
        this.filters.category = catPicker.getValues();
        onSearchChange();
      });
    }

    const refreshFilterBar = () => {
      const bar = this.container.querySelector('#journal-filter-bar');
      if (!bar) return;
      bar.innerHTML = this.renderFilterBar();
      this.bindFilterBar();
    };

    this.container.querySelector('#btn-account-exclude')?.addEventListener('click', () => {
      this.filters.accountExclude = !this.filters.accountExclude;
      refreshFilterBar();
      if (this.filters.account.length) onSearchChange();
    });
    this.container.querySelector('#btn-category-exclude')?.addEventListener('click', () => {
      this.filters.categoryExclude = !this.filters.categoryExclude;
      refreshFilterBar();
      if (this.filters.category.length) onSearchChange();
    });

    const resetFilters = () => {
      this.filters = { creditor: '', purpose: '', amount: '', year: '', dateFrom: '', dateTo: '', account: [], accountExclude: false, category: [], categoryExclude: false, accountClass: '', costCenter: '', internalOrder: '', profitCenter: '' };
      refreshFilterBar();
      this.applyFilters(true);
    };
    this.container.querySelector('#btn-filter-reset')?.addEventListener('click', resetFilters);
    this.container.querySelector('#btn-filter-reset-mobile')?.addEventListener('click', resetFilters);

    this.container.querySelector('#btn-filter-config')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.filterConfigOpen = !this.filterConfigOpen;
      this.container.querySelector('#filter-config-popover')?.classList.toggle('hidden', !this.filterConfigOpen);
      this.container.querySelector('#btn-filter-config')?.classList.toggle('border-emerald-500', this.filterConfigOpen);
      this.container.querySelector('#btn-filter-config')?.classList.toggle('text-emerald-400', this.filterConfigOpen);
    });

    this.container.querySelector('#btn-filter-defaults')?.addEventListener('click', () => {
      this.visibleFilters = new Set(DEFAULT_VISIBLE_FILTERS);
      this.saveVisibleFilters();
      // Versteckte Filter zurücksetzen
      for (const def of this.availableFilterDefs()) {
        if (!this.visibleFilters.has(def.key)) {
          this.filters[def.key] = (def.key === 'account' || def.key === 'category') ? [] : '';
          if (def.key === 'account') this.filters.accountExclude = false;
          if (def.key === 'category') this.filters.categoryExclude = false;
        }
      }
      refreshFilterBar();
      this.applyFilters(true);
    });

    this.container.querySelectorAll('[data-filter-key]').forEach(cb => {
      cb.addEventListener('change', () => {
        const key = cb.dataset.filterKey;
        if (cb.checked) {
          this.visibleFilters.add(key);
        } else {
          this.visibleFilters.delete(key);
          this.filters[key] = (key === 'account' || key === 'category') ? [] : '';
          if (key === 'account') this.filters.accountExclude = false;
          if (key === 'category') this.filters.categoryExclude = false;
        }
        this.saveVisibleFilters();
        refreshFilterBar();
        this.applyFilters(true);
      });
    });
  }

  // --- DB-Auftragssuche: Auftragsnummer kopieren & bahn.de Auftragssuche öffnen ---

  openDbLookup(orderNo) {
    if (!orderNo) return;
    navigator.clipboard?.writeText(orderNo).catch(() => {});
    window.open('https://www.bahn.de/buchung/reiseuebersicht/', '_blank', 'noopener');
    this.onNotify(`Auftragsnummer ${orderNo} kopiert – DB Auftragssuche geöffnet.`);
  }

  // --- PayPal-/Amazon-/DB-/Booking.com-Details: Export (CSV/JSON) einlesen, offenen 4990-Umsätzen zuordnen, Split-Editor vorbefüllen ---

  async loadPaypalFile(file) {
    if (!window.FinPayPal || !window.FinAmazon || !window.FinBahn || !window.Papa) throw new Error('Detail-Abgleichsmodul nicht geladen.');
    const text = (await decodeFileSmart(file)).replace(/^\uFEFF/, '');
    const trimmed = text.trim();
    const isJson = file.name.toLowerCase().endsWith('.json') || trimmed.startsWith('{') || trimmed.startsWith('[');
    let mod, label, parsed;
    if (isJson) {
      if (window.FinBooking && window.FinBooking.isBookingJson(trimmed)) {
        mod = window.FinBooking;
        label = 'Booking.com';
        parsed = window.FinBooking.parseJson(trimmed);
      } else {
        mod = window.FinBahn;
        label = 'Deutsche Bahn';
        parsed = window.FinBahn.parseJson(trimmed);
      }
    } else {
      const rows = window.Papa.parse(text, { skipEmptyLines: true }).data;
      // Quelle an der Kopfzeile erkennen
      mod = window.FinPayPal.findHeader(rows) >= 0 ? window.FinPayPal
        : window.FinMyprotein && window.FinMyprotein.findHeader(rows) >= 0 ? window.FinMyprotein
        : window.FinBooking && window.FinBooking.findHeader(rows) >= 0 ? window.FinBooking
        : window.FinAmazon.findHeader(rows) >= 0 ? window.FinAmazon
        : window.FinBahn.findHeader(rows) >= 0 ? window.FinBahn : null;
      if (!mod) throw new Error('Weder PayPal-, Amazon-, Myprotein-, DB- noch Booking.com-Export erkannt.');
      label = mod === window.FinMyprotein ? 'Myprotein'
        : mod === window.FinBooking ? 'Booking.com'
        : mod === window.FinAmazon ? 'Amazon'
        : mod === window.FinBahn ? 'Deutsche Bahn' : 'PayPal';
      parsed = mod.parseRows(rows);
    }

    const { data, error } = await this.sb
      .from('fin_documents')
      .select(`id, doc_date, posting_date, total_amount, status, source, ember_receipt_id,
        fin_merchants ( id, name, default_account_id ),
        fin_document_items ( id, line_no, account_id, amount, description )`)
      .neq('status', 'reversed')
      .order('posting_date', { ascending: false })
      .limit(1000);
    if (error) throw error;

    // Nur offene Klärungsbelege (1 Bank- + 1 Klärungszeile 4990)
    const open = (data || []).filter(d => {
      const items = d.fin_document_items || [];
      return items.length === 2 && items.some(i => i.account_id === '4990') && items.some(i => this.isPaymentAccount(i.account_id));
    });
    const byId = new Map(open.map(d => [d.id, d]));
    const res = mod.matchPayments(parsed.payments, open.map(d => {
      const bank = this.findBankItem(d);
      return { id: d.id, posting_date: d.posting_date, amount: Number(bank.amount) || 0,
        text: `${d.fin_merchants?.name || ''} ${bank.description || ''}` };
    }));
    this.ppBatch = { selected: new Set(), accountId: '', coId: '', accrual: 1, busy: false };
    this.ppResult = {
      matches: res.matches.map(m => ({ payment: m.payment, doc: byId.get(m.docId), ambiguous: m.ambiguous })),
      unmatched: res.unmatched, skipped: parsed.skipped, foreignCurrency: parsed.foreignCurrency, label
    };
    this.renderList();
    this.onNotify(`${res.matches.length} ${label}-Zahlung(en) zugeordnet, ${res.unmatched.length} ohne Treffer.`);
  }

  // --- Stichwortregeln (fin_category_rules): Konto-Vorschläge für PayPal-/Amazon-Positionen ---

  async loadRules() {
    const { data, error } = await this.sb.from('fin_category_rules').select('*').order('account_id').order('keyword');
    if (error) { console.warn('Stichwortregeln nicht verfügbar:', error.message); this.rules = []; this.hasRules = false; return; }
    this.rules = data || [];
    this.hasRules = true;
  }

  async saveRuleRows(rows) {
    if (!this.hasRules || !rows.length) return;
    let res = await this.sb.from('fin_category_rules')
      .upsert(rows, { onConflict: 'user_id,keyword,account_id' }).select();
    if (res.error && /manual_cost_object/.test(res.error.message || '')) {
      const stripped = rows.map(({ manual_cost_object, ...rest }) => rest);
      res = await this.sb.from('fin_category_rules')
        .upsert(stripped, { onConflict: 'user_id,keyword,account_id' }).select();
      if (!res.error && rows.some(r => r.manual_cost_object)) {
        this.onNotify('Regel gespeichert, aber „Kontierung manuell“ benötigt Migration supabase/category-rules-manual-co.sql.');
      }
    }
    if (res.error) throw res.error;
    for (const r of res.data || []) {
      const i = this.rules.findIndex(x => x.keyword === r.keyword && x.account_id === r.account_id);
      if (i >= 0) this.rules[i] = r; else this.rules.push(r);
    }
    this.rules.sort((a, b) => a.account_id.localeCompare(b.account_id) || a.keyword.localeCompare(b.keyword));
  }

  renderRulesPanel() {
    if (!this.hasRules || !this.showRules) return '';
    const byAcc = new Map();
    for (const r of this.rules) (byAcc.get(r.account_id) || byAcc.set(r.account_id, []).get(r.account_id)).push(r);
    const groups = [...byAcc.entries()].map(([acc, list]) => `<div class="py-2 px-2">
      <div class="text-xs font-medium text-zinc-300 mb-1">${esc(this.getAccountName(acc))}</div>
      <div class="flex flex-wrap gap-1.5">${list.map(r => `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs border ${r.source === 'manual' ? 'bg-sky-500/10 text-sky-300 border-sky-500/30' : 'bg-zinc-800 text-zinc-300 border-zinc-700'}" title="${r.source === 'manual' ? 'manuell' : 'gelernt'}, ${Number(r.hits)}× bestätigt">
        ${esc(r.keyword)}${r.manual_cost_object ? ' <span class="text-[10px] text-amber-300">· CO manuell</span>' : ''}${r.source === 'manual' ? '' : ` <span class="text-zinc-500">${Number(r.hits)}</span>`}
        <button type="button" class="rule-del text-zinc-500 hover:text-red-400" data-id="${esc(r.id)}" aria-label="Regel löschen">✕</button></span>`).join('')}</div>
    </div>`).join('');
    return `<div class="mb-4 border border-zinc-700 bg-zinc-950/60 rounded-xl p-3">
      <div class="flex justify-between items-center mb-1">
        <span class="text-sm font-medium text-zinc-200">Stichwortregeln (${this.rules.length})</span>
        <button type="button" id="rules-close" class="text-xs text-zinc-400 hover:text-white px-2 py-1">Schließen</button>
      </div>
      <p class="text-[11px] text-zinc-500 mb-2">Gelernte Wörter entstehen automatisch, wenn du eine PayPal-/Amazon-Aufteilung buchst. Eigene Regeln (blau) gelten für Teiltexte (Händler oder Verwendungszweck) beim Bank-Import und im Split-Editor.</p>
      <div class="divide-y divide-zinc-800/80">${groups || '<p class="text-sm text-zinc-500 py-2">Noch keine Regeln.</p>'}</div>
      <div class="mt-3 pt-3 border-t border-zinc-800 grid grid-cols-12 gap-2 items-center">
        <input id="rule-keyword" type="text" placeholder="Stichwort, z. B. db vertrieb gmbh" class="col-span-12 sm:col-span-5 bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs text-zinc-200">
        <div class="rule-acc-slot col-span-8 sm:col-span-5"></div>
        <button type="button" id="rule-add" class="col-span-4 sm:col-span-2 text-xs bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 rounded-lg">Hinzufügen</button>
        <label class="col-span-12 flex items-center gap-2 text-xs text-zinc-400 cursor-pointer pt-0.5">
          <input id="rule-manual-co" type="checkbox" class="rounded bg-zinc-900 border-zinc-700 text-emerald-500">
          <span>Kontierungsobjekt manuell (nie automatisch zuordnen/vorschlagen)</span>
        </label>
      </div>
    </div>`;
  }

  bindRulesPanel() {
    const slot = this.container.querySelector('.rule-acc-slot');
    if (slot) slot.replaceWith(makePicker({
      cls: 'rule-account', wrapCls: 'col-span-8 sm:col-span-5 min-w-0', btnCls: 'text-xs text-white',
      options: this.groupedAccountOptions()
    }));
    this.container.querySelector('#rules-close')?.addEventListener('click', () => { this.showRules = false; this.renderList(); });
    this.container.querySelector('#rule-add')?.addEventListener('click', async () => {
      const keyword = this.container.querySelector('#rule-keyword').value.trim().toLowerCase();
      const account = this.container.querySelector('.rule-account')?.value;
      const manualCo = Boolean(this.container.querySelector('#rule-manual-co')?.checked);
      if (!keyword || !account) { this.onNotify('Bitte Stichwort und Konto angeben.'); return; }
      try {
        await this.saveRuleRows([{ keyword, account_id: account, hits: 1, source: 'manual', manual_cost_object: manualCo }]);
        this.renderList();
      } catch (e) { this.onNotify('Regel speichern fehlgeschlagen: ' + (e.message || e)); }
    });
    this.container.querySelectorAll('.rule-del').forEach(btn => btn.addEventListener('click', async () => {
      const { error } = await this.sb.from('fin_category_rules').delete().eq('id', btn.dataset.id);
      if (error) { this.onNotify('Regel löschen fehlgeschlagen: ' + error.message); return; }
      this.rules = this.rules.filter(r => String(r.id) !== btn.dataset.id);
      this.renderList();
    }));
  }

  // --- Dublettenprüfung im Bestand (gleiches Zahlungskonto, Betrag ±0,01 €, Datum ±2 Tage) ---
  async checkDuplicates() {
    if (this._deduping) return;
    this._deduping = true;
    const btn = this.container?.querySelector('#btn-dedupe');
    if (btn) btn.disabled = true;
    try {
      const allActive = [];
      const seenIds = new Set();
      const coCol = this.hasCoColumn && this.coAvailable ? ', cost_object_id, accrual_months' : '';
      for (let from = 0; ; from += 1000) {
        const { data, error } = await this.sb
          .from('fin_documents')
          .select(`id, created_at, posting_date, doc_date, total_amount, status, source, raw_hash, merchant_id, ember_receipt_id, fin_merchants(name), fin_document_items(id, line_no, account_id, amount, description${coCol})`)
          .neq('status', 'reversed')
          .order('posting_date', { ascending: false })
          .order('id', { ascending: true })
          .range(from, from + 999);
        if (error) throw error;
        for (const doc of data || []) {
          const key = String(doc.id);
          if (seenIds.has(key)) continue;
          seenIds.add(key);
          allActive.push(doc);
        }
        if (!data || data.length < 1000) break;
      }

      const groups = window.FinParse.findDuplicateGroups(allActive, d => this.findBankItem(d), { maxDays: 2, amountTol: 0.01 });
      if (!groups.length) {
        this.dedupe = null;
        this.onNotify('Keine potenziellen Dubletten im Bestand gefunden.');
        this.renderDedupeModal();
        return;
      }

      const keepByGroup = new Map();
      groups.forEach((g, idx) => keepByGroup.set(idx, String(g.keepId)));
      this.dedupe = { groups, keepByGroup, reversing: false, progress: null, search: '', filter: 'all' };
      this.renderDedupeModal();
    } finally {
      this._deduping = false;
      if (btn) btn.disabled = false;
    }
  }

  async reverseDuplicateIds(docIds) {
    if (!this.dedupe || this.dedupe.reversing || !docIds.length) return;
    this.dedupe.reversing = true;
    this.dedupe.progress = { done: 0, total: docIds.length };
    this.renderDedupeModal();
    let done = 0;
    const revertedSnaps = [];
    const docById = new Map();
    for (const g of this.dedupe.groups) for (const d of g.docs) docById.set(String(d.id), d);
    try {
      for (const id of docIds) {
        const snap = docById.get(String(id)) ? this.snapshotDoc(docById.get(String(id))) : null;
        const { error } = await this.sb.rpc('fin_reverse_document', { p_doc_id: id });
        if (error) throw error;
        if (snap) revertedSnaps.push(snap);
        done++;
        if (this.dedupe) {
          this.dedupe.progress = { done, total: docIds.length };
          this.updateDedupeProgress();
        }
      }
      const reversedSet = new Set(docIds.map(String));
      const nextGroups = [];
      const nextKeep = new Map();
      for (let i = 0; i < this.dedupe.groups.length; i++) {
        const g = this.dedupe.groups[i];
        const remaining = g.docs.filter(d => !reversedSet.has(String(d.id)));
        if (remaining.length >= 2) {
          const prevKeep = this.dedupe.keepByGroup.get(i);
          const keepId = remaining.some(d => String(d.id) === prevKeep) ? prevKeep : String(remaining[0].id);
          nextKeep.set(nextGroups.length, keepId);
          nextGroups.push({
            ...g,
            docs: remaining,
            keepId,
            reverseIds: remaining.filter(d => String(d.id) !== keepId).map(d => d.id)
          });
        }
      }
      this.dedupe = nextGroups.length
        ? {
            groups: nextGroups,
            keepByGroup: nextKeep,
            reversing: false,
            progress: null,
            search: this.dedupe.search || '',
            filter: this.dedupe.filter || 'all'
          }
        : null;
      if (revertedSnaps.length) {
        this.pushUndo({
          label: revertedSnaps.length === 1 ? 'Dublette storniert' : `${revertedSnaps.length} Dubletten storniert`,
          recreateDocs: revertedSnaps
        });
      }
      this.onNotify(`${done} Dublette(n) storniert.`);
      this.renderDedupeModal();
      await this.refresh();
    } catch (e) {
      if (this.dedupe) {
        this.dedupe.reversing = false;
        this.dedupe.progress = null;
      }
      this.renderDedupeModal();
      throw e;
    }
  }

  closeDedupeModal() {
    if (this.dedupe?.reversing) return;
    this.dedupe = null;
    this.renderDedupeModal();
  }

  getDedupeGroupFlags(g) {
    let hasSplit = false;
    let has4990 = false;
    let hasCo = false;
    for (const doc of g.docs) {
      const items = doc.fin_document_items || [];
      if (items.some(i => i.description === 'Split-Buchung Bankseite')) hasSplit = true;
      if (items.some(i => String(i.account_id) === '4990')) has4990 = true;
      if (items.some(i => i.cost_object_id)) hasCo = true;
    }
    return { hasSplit, has4990, hasCo };
  }

  getFilteredDedupeGroups() {
    const d = this.dedupe;
    if (!d) return [];
    const q = (d.search || '').trim().toLowerCase();
    const coMap = new Map(this.costObjects.map(c => [c.id, c]));
    const out = [];
    for (let gIdx = 0; gIdx < d.groups.length; gIdx++) {
      const g = d.groups[gIdx];
      const flags = this.getDedupeGroupFlags(g);
      if (d.filter === 'split' && !flags.hasSplit) continue;
      if (d.filter === '4990' && !flags.has4990) continue;
      if (d.filter === 'co' && !flags.hasCo) continue;
      if (q) {
        const accName = this.getAccountName(g.account_id) || '';
        const amtStr = Number(g.amount || 0).toFixed(2).replace('.', ',');
        const hit = g.account_id.toLowerCase().includes(q)
          || accName.toLowerCase().includes(q)
          || amtStr.includes(q)
          || g.docs.some(doc => {
            if ((doc.posting_date || '').includes(q)) return true;
            if ((doc.fin_merchants?.name || '').toLowerCase().includes(q)) return true;
            if ((doc.source || '').toLowerCase().includes(q)) return true;
            return (doc.fin_document_items || []).some(i => {
              const co = i.cost_object_id ? coMap.get(i.cost_object_id) : null;
              return (i.description || '').toLowerCase().includes(q)
                || String(i.account_id || '').toLowerCase().includes(q)
                || (this.getAccountName(i.account_id) || '').toLowerCase().includes(q)
                || (co && `${co.code} ${co.name}`.toLowerCase().includes(q));
            });
          });
        if (!hit) continue;
      }
      out.push({ group: g, gIdx });
    }
    return out;
  }

  updateDedupeProgress() {
    const modal = document.getElementById('dedupe-modal');
    const prog = this.dedupe?.progress;
    if (!modal || !prog) return;
    const pct = prog.total ? Math.round((prog.done / prog.total) * 100) : 0;
    const lbl = modal.querySelector('#dedupe-progress-label');
    const pctEl = modal.querySelector('#dedupe-progress-pct');
    const bar = modal.querySelector('#dedupe-progress-bar');
    if (lbl) lbl.textContent = `Storniere ${prog.done} / ${prog.total}…`;
    if (pctEl) pctEl.textContent = `${pct} %`;
    if (bar) bar.style.width = `${pct}%`;
  }

  renderDedupeGroupsHtml(filtered) {
    const d = this.dedupe;
    if (!d) return '';
    if (!filtered.length) {
      return '<div class="max-w-6xl mx-auto py-12 text-center text-sm text-zinc-500">Keine Gruppen entsprechen dem aktuellen Filter.</div>';
    }
    const eur = n => `${n >= 0 ? '+' : ''}${Number(n || 0).toFixed(2).replace('.', ',')} €`;
    const coMap = new Map(this.costObjects.map(c => [c.id, c]));

    const groupsHtml = filtered.map(({ group: g, gIdx }) => {
      const keepId = d.keepByGroup.get(gIdx);
      const span = g.minDate === g.maxDate ? g.minDate : `${g.minDate} bis ${g.maxDate}`;
      const rowsHtml = g.docs.map(doc => {
        const docId = String(doc.id);
        const isKeep = docId === keepId;
        const bank = this.findBankItem(doc);
        const counters = (doc.fin_document_items || []).filter(i => i.id !== bank.id);
        const has4990 = counters.some(i => String(i.account_id) === '4990');
        const isSplit = bank.description === 'Split-Buchung Bankseite';
        const catLabel = counters.map(i => `${i.account_id} ${this.getAccountName(i.account_id)}`).join(', ') || '–';
        const coIds = [...new Set(counters.map(i => i.cost_object_id).filter(Boolean))];
        const coBadges = coIds.map(id => {
          const co = coMap.get(id);
          return co ? `<span class="px-1.5 py-0.5 rounded text-[10px] bg-sky-500/15 text-sky-300 border border-sky-500/30">${esc(co.code)} · ${esc(co.name)}</span>` : '';
        }).join('');
        const party = doc.fin_merchants?.name || bank.description || '–';
        const purpose = counters.map(i => i.description).filter(Boolean).join(' · ') || bank.description || '';
        const createdLabel = doc.created_at
          ? new Date(doc.created_at).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
          : '';
        return `
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 py-2.5 px-3 rounded-lg ${isKeep ? 'bg-emerald-500/10 border border-emerald-500/35' : 'bg-zinc-950/70 border border-zinc-800 hover:border-zinc-700'}">
            <label class="flex items-start gap-3 min-w-0 cursor-pointer flex-1">
              <input type="radio" name="dedupe-keep-${gIdx}" value="${esc(docId)}" data-group="${gIdx}" class="dedupe-keep-radio mt-1 text-emerald-500 bg-zinc-900 border-zinc-600 focus:ring-0" ${isKeep ? 'checked' : ''} ${d.reversing ? 'disabled' : ''}>
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-1.5 text-xs">
                  <span class="font-mono text-zinc-200">${esc(doc.posting_date)}</span>
                  <span class="px-1.5 py-0.5 rounded text-[10px] ${has4990 ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30' : 'bg-zinc-800 text-zinc-300 border border-zinc-700'}">${esc(catLabel)}</span>
                  ${coBadges}
                  ${isSplit ? '<span class="px-1.5 py-0.5 rounded text-[10px] bg-purple-500/15 text-purple-300 border border-purple-500/30">Split-Buchung</span>' : ''}
                  ${doc.source ? `<span class="text-[10px] text-zinc-500">${esc(doc.source)}</span>` : ''}
                  ${createdLabel ? `<span class="text-[10px] text-zinc-500 font-mono">· ${esc(createdLabel)}</span>` : ''}
                  ${doc.raw_hash ? '<span class="text-[10px] text-zinc-500">· CSV-Hash</span>' : ''}
                  ${isKeep ? '<span class="text-[11px] font-medium text-emerald-400">✓ Behalten</span>' : ''}
                </div>
                <div class="text-sm font-medium text-zinc-100 mt-0.5 break-words">${esc(party)}</div>
                ${purpose && purpose !== party ? `<div class="text-xs text-zinc-400 break-words">${esc(purpose)}</div>` : ''}
              </div>
            </label>
            <div class="flex items-center justify-end gap-3 shrink-0">
              <span class="font-mono text-sm ${Number(bank.amount) >= 0 ? 'text-emerald-400' : 'text-zinc-200'}">${eur(bank.amount)}</span>
              ${!isKeep ? `<button type="button" data-doc-id="${esc(docId)}" ${d.reversing ? 'disabled' : ''} class="dedupe-reverse-one px-3 py-1.5 rounded-lg bg-red-600/85 hover:bg-red-500 disabled:opacity-50 text-white text-xs font-medium transition">Stornieren</button>` : '<span class="w-[74px] hidden sm:inline-block"></span>'}
            </div>
          </div>`;
      }).join('');

      return `
        <div class="border border-zinc-800 rounded-xl p-3 bg-zinc-900/75 space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400 px-1">
            <span><span class="font-mono text-zinc-500 mr-1.5">#${gIdx + 1}</span><b class="text-zinc-200">${esc(g.account_id)} ${esc(this.getAccountName(g.account_id))}</b> · ${esc(span)} · ${g.docs.length} Belege</span>
            <span class="font-mono font-semibold text-zinc-200">${eur(g.amount)}</span>
          </div>
          <div class="space-y-1.5">${rowsHtml}</div>
        </div>`;
    }).join('');

    return `<div class="max-w-6xl mx-auto space-y-3">${groupsHtml}</div>`;
  }

  bindDedupeGroupEvents(modal) {
    modal.querySelectorAll('.dedupe-keep-radio').forEach(radio => {
      radio.addEventListener('change', () => {
        const gIdx = Number(radio.dataset.group);
        this.dedupe.keepByGroup.set(gIdx, radio.value);
        this.refreshDedupeBody();
      });
    });
    modal.querySelectorAll('.dedupe-reverse-one').forEach(btn => {
      btn.addEventListener('click', async () => {
        const docId = btn.dataset.docId;
        const ok = await confirmDialog({
          title: 'Dublette stornieren?',
          message: 'Der Beleg wird storniert (status = reversed). Ein eventueller CSV-Hash bleibt als Duplikatsperre erhalten.',
          confirmLabel: 'Stornieren',
          danger: true
        });
        if (!ok) return;
        this.reverseDuplicateIds([docId]).catch(e => this.onNotify('Storno fehlgeschlagen: ' + (e.message || e)));
      });
    });
  }

  refreshDedupeBody() {
    const modal = document.getElementById('dedupe-modal');
    const d = this.dedupe;
    if (!modal || !d) return;
    const filtered = this.getFilteredDedupeGroups();
    const wrap = modal.querySelector('#dedupe-groups-wrap');
    if (wrap) {
      const scrollTop = wrap.scrollTop;
      wrap.innerHTML = this.renderDedupeGroupsHtml(filtered);
      wrap.scrollTop = scrollTop;
      this.bindDedupeGroupEvents(modal);
    }
    const filteredToReverse = filtered.reduce((sum, { group, gIdx }) => {
      const keepId = d.keepByGroup.get(gIdx);
      return sum + group.docs.filter(doc => String(doc.id) !== keepId).length;
    }, 0);
    const revAllBtn = modal.querySelector('#dedupe-reverse-all');
    if (revAllBtn) {
      const hasFilter = (d.search || '').trim() !== '' || d.filter !== 'all';
      revAllBtn.classList.toggle('hidden', filteredToReverse === 0);
      revAllBtn.textContent = d.reversing
        ? 'Storniere…'
        : hasFilter
          ? `Gefilterte stornieren (${filteredToReverse})`
          : `Alle vorgeschlagenen stornieren (${filteredToReverse})`;
    }
  }

  renderDedupeModal() {
    let modal = document.getElementById('dedupe-modal');
    const d = this.dedupe;
    if (!d) {
      if (modal) modal.remove();
      document.body.style.overflow = '';
      if (this._dedupeEscHandler) {
        document.removeEventListener('keydown', this._dedupeEscHandler);
        this._dedupeEscHandler = null;
      }
      return;
    }

    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'dedupe-modal';
      modal.className = 'fixed inset-0 z-50 bg-zinc-950/95 backdrop-blur-sm flex flex-col text-zinc-100';
      document.body.appendChild(modal);
    }
    document.body.style.overflow = 'hidden';
    if (!this._dedupeEscHandler) {
      this._dedupeEscHandler = (e) => {
        if (e.key === 'Escape' && this.dedupe && !this.dedupe.reversing) {
          this.closeDedupeModal();
        }
      };
      document.addEventListener('keydown', this._dedupeEscHandler);
    }

    const totalDocs = d.groups.reduce((s, g) => s + g.docs.length, 0);
    const totalToReverse = d.groups.reduce((sum, g, idx) => {
      const keepId = d.keepByGroup.get(idx);
      return sum + g.docs.filter(doc => String(doc.id) !== keepId).length;
    }, 0);
    let splitCount = 0;
    let count4990 = 0;
    let countCo = 0;
    for (const g of d.groups) {
      const f = this.getDedupeGroupFlags(g);
      if (f.hasSplit) splitCount++;
      if (f.has4990) count4990++;
      if (f.hasCo) countCo++;
    }

    const filtered = this.getFilteredDedupeGroups();
    const filteredToReverse = filtered.reduce((sum, { group, gIdx }) => {
      const keepId = d.keepByGroup.get(gIdx);
      return sum + group.docs.filter(doc => String(doc.id) !== keepId).length;
    }, 0);
    const hasFilter = (d.search || '').trim() !== '' || d.filter !== 'all';
    const filterBtnCls = (key) => d.filter === key
      ? 'px-2.5 py-1 rounded-lg text-xs font-medium bg-amber-500/20 text-amber-300 border border-amber-500/40'
      : 'px-2.5 py-1 rounded-lg text-xs text-zinc-400 hover:text-zinc-200 bg-zinc-900 border border-zinc-800 hover:border-zinc-700';

    const prevScroll = modal.querySelector('#dedupe-groups-wrap')?.scrollTop || 0;
    const prog = d.progress;
    const progPct = prog?.total ? Math.round((prog.done / prog.total) * 100) : 0;

    modal.innerHTML = `
      <div class="shrink-0 border-b border-zinc-800 bg-zinc-900/95 px-4 sm:px-6 py-3.5">
        <div class="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div>
            <div class="flex flex-wrap items-center gap-2">
              <h2 class="text-base sm:text-lg font-semibold text-amber-300">Dublettenprüfung</h2>
              <span class="px-2 py-0.5 rounded-full text-xs bg-amber-500/15 text-amber-300 border border-amber-500/30">${d.groups.length} Gruppen</span>
              <span class="px-2 py-0.5 rounded-full text-xs bg-zinc-800 text-zinc-300 border border-zinc-700">${totalDocs} Belege</span>
              <span class="px-2 py-0.5 rounded-full text-xs bg-red-500/15 text-red-300 border border-red-500/30">${totalToReverse} zum Stornieren</span>
            </div>
            <p class="text-xs text-zinc-400 mt-0.5">Kriterium: gleiches Zahlungskonto, Betrag ±0,01 €, Datum ±2 Tage, gleicher Text. Wähle je Gruppe den Beleg zum Behalten.</p>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" id="dedupe-reverse-all" ${d.reversing ? 'disabled' : ''} class="${filteredToReverse > 0 ? '' : 'hidden '}px-3.5 py-2 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white text-xs sm:text-sm font-medium transition">
              ${d.reversing ? 'Storniere…' : hasFilter ? `Gefilterte stornieren (${filteredToReverse})` : `Alle vorgeschlagenen stornieren (${filteredToReverse})`}
            </button>
            <button type="button" id="dedupe-close" ${d.reversing ? 'disabled' : ''} class="px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 text-xs sm:text-sm transition">
              Schließen
            </button>
          </div>
        </div>
        <div id="dedupe-progress" class="${d.reversing ? '' : 'hidden '}max-w-6xl mx-auto mt-3 space-y-1">
          <div class="flex justify-between text-[11px] text-zinc-400">
            <span id="dedupe-progress-label">${prog ? `Storniere ${prog.done} / ${prog.total}…` : 'Wird verarbeitet…'}</span>
            <span id="dedupe-progress-pct" class="font-mono">${progPct} %</span>
          </div>
          <div class="w-full h-2 bg-zinc-950 border border-zinc-800 rounded-full overflow-hidden">
            <div id="dedupe-progress-bar" class="h-full bg-red-500 transition-all duration-150" style="width: ${progPct}%"></div>
          </div>
        </div>
      </div>

      <div class="shrink-0 border-b border-zinc-800/80 bg-zinc-900/60 px-4 sm:px-6 py-2.5">
        <div class="max-w-6xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <input type="search" id="dedupe-search" value="${esc(d.search || '')}" ${d.reversing ? 'disabled' : ''} placeholder="Suche nach Händler, Verwendungszweck, Konto, Betrag oder Datum…" class="w-full sm:max-w-md px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-amber-500/60">
          <div class="flex flex-wrap items-center gap-1.5">
            <button type="button" data-dedupe-filter="all" ${d.reversing ? 'disabled' : ''} class="${filterBtnCls('all')}">Alle (${d.groups.length})</button>
            <button type="button" data-dedupe-filter="split" ${d.reversing ? 'disabled' : ''} class="${filterBtnCls('split')}">Split-Buchungen (${splitCount})</button>
            <button type="button" data-dedupe-filter="4990" ${d.reversing ? 'disabled' : ''} class="${filterBtnCls('4990')}">Mit 4990 (${count4990})</button>
            <button type="button" data-dedupe-filter="co" ${d.reversing ? 'disabled' : ''} class="${filterBtnCls('co')}">Mit Kostenträger (${countCo})</button>
          </div>
        </div>
      </div>

      <div id="dedupe-groups-wrap" class="flex-1 overflow-y-auto overscroll-contain px-4 sm:px-6 py-4">
        ${this.renderDedupeGroupsHtml(filtered)}
      </div>
    `;

    const wrap = modal.querySelector('#dedupe-groups-wrap');
    if (wrap && prevScroll) wrap.scrollTop = prevScroll;

    modal.querySelector('#dedupe-close')?.addEventListener('click', () => this.closeDedupeModal());
    modal.querySelector('#dedupe-search')?.addEventListener('input', (e) => {
      this.dedupe.search = e.target.value;
      this.refreshDedupeBody();
    });
    modal.querySelectorAll('[data-dedupe-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.dedupe.filter = btn.dataset.dedupeFilter;
        this.renderDedupeModal();
      });
    });
    this.bindDedupeGroupEvents(modal);
    modal.querySelector('#dedupe-reverse-all')?.addEventListener('click', async () => {
      const activeFiltered = this.getFilteredDedupeGroups();
      const ids = [];
      for (const { group, gIdx } of activeFiltered) {
        const keepId = this.dedupe.keepByGroup.get(gIdx);
        for (const doc of group.docs) {
          if (String(doc.id) !== keepId) ids.push(doc.id);
        }
      }
      if (!ids.length) return;
      const ok = await confirmDialog({
        title: `${ids.length} Dublette(n) stornieren?`,
        message: 'Alle nicht zum Behalten markierten Belege in der aktuellen Ansicht werden storniert (status = reversed).',
        confirmLabel: `${ids.length} stornieren`,
        danger: true
      });
      if (!ok) return;
      this.reverseDuplicateIds(ids).catch(e => this.onNotify('Storno fehlgeschlagen: ' + (e.message || e)));
    });
  }

  renderPaypalPanel() {
    const r = this.ppResult;
    if (!r) return '';
    const eur = n => `${n >= 0 ? '+' : ''}${n.toFixed(2).replace('.', ',')} €`;
    const withCo = this.coAvailable && this.hasCoColumn;
    const rows = r.matches.map(m => {
      const p = m.payment, many = p.positions.length > 1;
      const ship = p.shipments > 1 ? ` · ${p.shipments} Lieferungen` : '';
      const bankItem = this.findBankItem(m.doc);
      const bankAmt = Number(bankItem?.amount) || 0;
      const displayAmt = (p.noAmount || p.bankAmount != null) && bankAmt ? bankAmt : p.amount;
      const partialNote = (p.bankAmount != null && Math.abs(p.bankAmount - p.amount) > 0.01)
        ? ` · Teilzahlung (Gesamt: ${eur(p.amount)})` : '';
      const amznUrl = p.orderId && window.FinAmazon && (r.label === 'Amazon' || window.FinAmazon.extractOrderNumber(p.orderId))
        ? window.FinAmazon.orderUrl(p.orderId) : '';
      const headPrefix = [p.date || m.doc.posting_date, p.name || p.type].filter(Boolean).join(' · ');
      const orderHtml = p.orderId
        ? (amznUrl
          ? `<a href="${esc(amznUrl)}" target="_blank" rel="noopener noreferrer" class="text-amber-300 hover:text-amber-200 underline decoration-amber-500/40" title="Amazon-Bestellung ${esc(p.orderId)} öffnen">${esc(p.orderId)} ↗</a>`
          : esc(p.orderId))
        : '';
      const titleHtml = [headPrefix ? esc(headPrefix) : '', orderHtml].filter(Boolean).join(' · ');
      const docId = String(m.doc.id);
      const checked = this.ppBatch.selected.has(docId);
      return `<div class="pp-row flex items-center justify-between gap-3 py-2 px-2 ${checked ? 'bg-sky-500/10 rounded' : ''}">
        <div class="flex items-start gap-2.5 min-w-0">
          <input type="checkbox" data-doc-id="${esc(docId)}" class="pp-select mt-1 rounded bg-zinc-800 border-zinc-700 text-emerald-500 shrink-0 cursor-pointer" ${checked ? 'checked' : ''} aria-label="Treffer auswählen">
          <div class="min-w-0">
            <div class="text-sm text-zinc-100 truncate">${titleHtml}${esc(ship)}${esc(partialNote)}${many ? ` <span class="text-xs text-zinc-400">(${p.positions.length} Positionen)</span>` : ''}${m.ambiguous ? ' <span class="text-[10px] uppercase bg-amber-500/15 text-amber-300 px-1.5 py-0.5 rounded">mehrdeutig – bitte prüfen</span>' : ''}</div>
            <div class="text-xs text-zinc-400 truncate">${esc(p.positions.map(x => x.description).join(' · '))}</div>
            <div class="text-[11px] text-zinc-500 truncate">Bankumsatz ${esc(m.doc.posting_date)} · ${esc(m.doc.fin_merchants?.name || bankItem.description || '')}</div>
          </div>
        </div>
        <div class="flex items-center gap-3 shrink-0">
          <span class="font-mono text-sm ${displayAmt >= 0 ? 'text-emerald-400' : 'text-zinc-100'}">${eur(displayAmt)}</span>
          <button type="button" data-code="${esc(p.code)}" data-date="${esc(p.date)}" class="pp-split text-xs bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 rounded-lg">Aufteilen</button>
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
          <input id="pp-batch-accrual" type="number" min="1" step="1" value="${Number(this.ppBatch.accrual) || 1}" class="w-12 bg-zinc-900 border border-zinc-700 rounded px-1.5 py-1.5 text-xs font-mono text-right text-white">Mon.
        </label>
        <div id="pp-batch-co-slot" class="col-span-12 flex flex-col sm:flex-row sm:flex-wrap gap-1.5 min-w-0">
          <button type="button" id="pp-new-co-btn" class="order-last shrink-0 px-2.5 py-1.5 text-xs rounded border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-emerald-400" title="Kostenstelle, Innenauftrag oder Profit Center neu anlegen">+ Neu</button>
        </div>` : ''}
      </div>
      ${withCo ? this.newCoFormHtml('pp-new-co') : ''}
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span id="pp-batch-hint" class="text-[11px] text-zinc-400"></span>
        <button type="button" id="pp-batch-apply" class="text-xs bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-medium px-3 py-1.5 rounded-lg" disabled>Ausgewählte buchen (0)</button>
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
    return `<div class="mb-4 border border-sky-500/30 bg-sky-500/5 rounded-xl p-3">
      <div class="flex justify-between items-center mb-2">
        <span class="text-sm font-medium text-sky-300">${esc(r.label)}-Details: ${r.matches.length} Treffer · ${r.unmatched.length} ohne offenen Bankumsatz</span>
        <button type="button" id="pp-close" class="text-xs text-zinc-400 hover:text-white px-2 py-1">Schließen</button>
      </div>
      ${batchBar}
      <div class="divide-y divide-zinc-800/80">${rows || '<p class="text-sm text-zinc-400 py-2">Keine Zahlung konnte einem offenen Klärungsumsatz (4990) zugeordnet werden.</p>'}</div>
      ${r.unmatched.length ? `<details class="mt-2 text-xs text-zinc-400"><summary class="cursor-pointer">Ohne Treffer (${r.unmatched.length})</summary>
        <ul class="mt-1 space-y-0.5">${r.unmatched.map(p => {
          const u = p.orderId && window.FinAmazon && (r.label === 'Amazon' || window.FinAmazon.extractOrderNumber(p.orderId))
            ? window.FinAmazon.orderUrl(p.orderId) : '';
          const oid = u ? ` · <a href="${esc(u)}" target="_blank" rel="noopener noreferrer" class="text-amber-300 hover:text-amber-200 underline decoration-amber-500/40">${esc(p.orderId)} ↗</a>` : '';
          return `<li>${esc(p.date)} · ${esc(p.description || p.name)}${oid} · ${eur(p.amount)}</li>`;
        }).join('')}</ul></details>` : ''}
      <p class="mt-2 text-[11px] text-zinc-500">Nicht berücksichtigt: ${r.skipped} Zeilen (Umrechnung, Ausstehendes, Storniertes, Einbehalte …)${r.foreignCurrency ? `, ${r.foreignCurrency} Zahlung(en) in Fremdwährung` : ''}.</p>
    </div>`;
  }

  mountPaypalBatchBar() {
    const bar = this.container?.querySelector('#pp-batch-bar');
    if (!bar || !this.ppResult?.matches.length) return;
    const matches = this.ppResult.matches;
    const validIds = new Set(matches.map(m => String(m.doc.id)));
    for (const id of [...this.ppBatch.selected]) {
      if (!validIds.has(id)) this.ppBatch.selected.delete(id);
    }

    const summaryIds = this.getSummaryIds();
    const pickValidAcc = sg => (sg && this.accounts.some(a => a.id === sg.account_id) && !summaryIds.has(sg.account_id) && sg.account_id !== '4990' ? sg.account_id : '');
    const suggestFor = (m, desc) => (window.FinRules && this.hasRules
      ? pickValidAcc(window.FinRules.suggest(`${m.doc.fin_merchants?.name || ''} ${desc || ''}`, this.rules))
      : '');

    const withCo = this.coAvailable && this.hasCoColumn;
    const accOpts = [{ value: '', label: this.hasRules ? 'Konto (oder per Regel)…' : 'Konto wählen…' }]
      .concat(this.groupedAccountOptions({ exclude: ['4990'] }));
    const aPicker = makePicker({ cls: 'pp-batch-account', options: accOpts, value: this.ppBatch.accountId, wrapCls: `col-span-12 ${withCo ? 'sm:col-span-7' : 'sm:col-span-9'} min-w-0`, btnCls: 'text-xs text-white' });
    bar.querySelector('#pp-batch-acc')?.replaceWith(aPicker);
    aPicker.addEventListener('change', e => { this.ppBatch.accountId = e.target.value; updateUi(); });

    if (withCo) {
      const coSlot = bar.querySelector('#pp-batch-co-slot');
      const coCtrl = coSlot ? this.mountCoTriplePickers(coSlot, {
        coId: this.ppBatch.coId,
        onChange: id => { this.ppBatch.coId = id; updateUi(); }
      }) : null;
      this.bindNewCoForm(bar.querySelector('.pp-new-co'), bar.querySelector('#pp-new-co-btn'), {
        onCreated: co => {
          this.ppBatch.coId = co.id;
          coCtrl?.setCoId(co.id);
          updateUi();
        }
      });
      bar.querySelector('#pp-batch-accrual')?.addEventListener('input', e => {
        this.ppBatch.accrual = Math.max(1, parseInt(e.target.value, 10) || 1);
      });
    }

    const selectAllEl = bar.querySelector('#pp-select-all');
    const selectLbl = bar.querySelector('#pp-select-label');
    const hintEl = bar.querySelector('#pp-batch-hint');
    const applyBtn = bar.querySelector('#pp-batch-apply');
    const eur = n => `${n >= 0 ? '+' : ''}${n.toFixed(2).replace('.', ',')} €`;

    const updateUi = () => {
      const selMatches = matches.filter(m => this.ppBatch.selected.has(String(m.doc.id)));
      const n = selMatches.length;
      if (selectAllEl) {
        selectAllEl.checked = n > 0 && n === matches.length;
        selectAllEl.indeterminate = n > 0 && n < matches.length;
      }
      if (selectLbl) selectLbl.textContent = n ? `${n} von ${matches.length} gewählt` : 'Alle wählen';

      let missingRule = 0;
      let sum = 0;
      for (const m of selMatches) {
        const bankAmt = Number(this.findBankItem(m.doc)?.amount) || 0;
        sum += bankAmt;
        if (!this.ppBatch.accountId) {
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
        } else if (!this.ppBatch.accountId && missingRule > 0) {
          hintEl.textContent = `${n} gewählt (${eur(sum)}) · Für ${missingRule} Position(en) greift keine Regel – bitte Konto wählen.`;
          hintEl.className = 'text-[11px] text-amber-300';
        } else {
          hintEl.textContent = `${n} gewählt · Summe ${eur(sum)}${!this.ppBatch.accountId ? ' · Konto per Regel' : ''}`;
          hintEl.className = 'text-[11px] text-zinc-300';
        }
      }

      if (applyBtn) {
        applyBtn.textContent = this.ppBatch.busy ? 'Buche…' : `Ausgewählte buchen (${n})`;
        applyBtn.disabled = this.ppBatch.busy || n === 0 || (!this.ppBatch.accountId && missingRule > 0);
      }
    };

    selectAllEl?.addEventListener('change', e => {
      if (this.ppBatch.busy) return;
      const checked = e.target.checked;
      for (const m of matches) {
        const id = String(m.doc.id);
        if (checked) this.ppBatch.selected.add(id);
        else this.ppBatch.selected.delete(id);
      }
      this.container.querySelectorAll('.pp-select').forEach(cb => {
        cb.checked = checked;
        cb.closest('.pp-row')?.classList.toggle('bg-sky-500/10', checked);
        cb.closest('.pp-row')?.classList.toggle('rounded', checked);
      });
      updateUi();
    });

    this.container.querySelectorAll('.pp-select').forEach(cb => cb.addEventListener('change', e => {
      if (this.ppBatch.busy) { e.target.checked = !e.target.checked; return; }
      const id = String(e.target.dataset.docId || '');
      if (e.target.checked) this.ppBatch.selected.add(id);
      else this.ppBatch.selected.delete(id);
      e.target.closest('.pp-row')?.classList.toggle('bg-sky-500/10', e.target.checked);
      e.target.closest('.pp-row')?.classList.toggle('rounded', e.target.checked);
      updateUi();
    }));

    applyBtn?.addEventListener('click', () => {
      this.applyPaypalBatch(suggestFor).catch(e => {
        this.ppBatch.busy = false;
        this.onNotify('Sammelbuchung fehlgeschlagen: ' + (e.message || e));
        this.renderList();
      });
    });

    updateUi();
  }

  async applyPaypalBatch(suggestFor) {
    if (this.ppBatch.busy || !this.ppResult?.matches.length) return;
    const selMatches = this.ppResult.matches.filter(m => this.ppBatch.selected.has(String(m.doc.id)));
    if (!selMatches.length) return;

    this.ppBatch.busy = true;
    const applyBtn = this.container?.querySelector('#pp-batch-apply');
    const progWrap = this.container?.querySelector('#pp-progress');
    const progLbl = this.container?.querySelector('#pp-progress-label');
    const progPct = this.container?.querySelector('#pp-progress-pct');
    const progBar = this.container?.querySelector('#pp-progress-bar');
    const total = selMatches.length;
    const setProgress = (done, label) => {
      const pct = total ? Math.round((done / total) * 100) : 0;
      if (progWrap) progWrap.classList.remove('hidden');
      if (progLbl) progLbl.textContent = label;
      if (progPct) progPct.textContent = `${pct} %`;
      if (progBar) progBar.style.width = `${pct}%`;
      if (applyBtn) {
        applyBtn.disabled = true;
        applyBtn.textContent = `Buche ${done}/${total}…`;
      }
    };
    setProgress(0, `Buche ${total} Beleg(e)…`);

    const coId = (this.coAvailable && this.hasCoColumn && this.ppBatch.coId) ? this.ppBatch.coId : null;
    const accrual = (this.coAvailable && this.hasCoColumn) ? (Math.max(1, parseInt(this.ppBatch.accrual, 10) || 1)) : 1;
    let booked = 0, skipped = 0, done = 0;
    const learnRows = new Map();
    const batchNewDocIds = [];
    const batchRevertedSnaps = [];

    for (const m of selMatches) {
      const freshDoc = this.rawDocuments.find(d => d.id === m.doc.id) || m.doc;
      if (freshDoc.status === 'reversed') {
        this.ppResult.matches = this.ppResult.matches.filter(x => x.doc.id !== m.doc.id);
        this.ppBatch.selected.delete(String(m.doc.id));
        skipped++;
        done++;
        setProgress(done, `Beleg ${done} / ${total} verarbeitet…`);
        continue;
      }
      const bankItem = this.findBankItem(freshDoc);
      const bankAmt = Number(bankItem?.amount) || 0;
      const sign = bankAmt < 0 ? 1 : -1;
      const p = m.payment;
      let splits = [];

      if (p.positions.length > 1 && !p.unsplit) {
        splits = p.positions.map(pos => {
          const desc = pos.description || '';
          const acc = this.ppBatch.accountId || suggestFor(m, desc);
          return {
            account_id: acc,
            amount: sign * Math.abs(Number(pos.amount) || 0),
            description: desc,
            cost_object_id: coId,
            accrual_months: accrual
          };
        });
        const sum = splits.reduce((s, x) => s + x.amount, 0);
        if (splits.some(s => !s.account_id) || Math.abs(sum + bankAmt) > 0.01) {
          skipped++;
          done++;
          setProgress(done, `Beleg ${done} / ${total} verarbeitet…`);
          continue;
        }
      } else {
        const desc = p.positions.map(x => x.description).filter(Boolean).join(' · ') || p.name || '';
        const acc = this.ppBatch.accountId || suggestFor(m, desc);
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
        const snap = this.snapshotDoc(freshDoc, freshDoc.id);
        const newDocId = await this.ledger.reclassifyOrSplitDocument(freshDoc.id, bankItem.account_id, bankAmt, splits, { notes: freshDoc.notes });
        if (newDocId) batchNewDocIds.push(newDocId);
        if (snap) batchRevertedSnaps.push(snap);
        this.recordRecentInternalOrders(splits.map(sp => sp.cost_object_id));
        booked++;
        this.ppResult.matches = this.ppResult.matches.filter(x => x.doc.id !== freshDoc.id);
        this.ppBatch.selected.delete(String(freshDoc.id));
        if (this.hasRules && window.FinRules) {
          for (const sp of splits) {
            if (!sp.account_id || sp.account_id === '4990') continue;
            for (const r of window.FinRules.learn(sp.description, sp.account_id, this.rules)) {
              learnRows.set(r.keyword + '|' + r.account_id, r);
            }
          }
        }
      } catch (e) {
        if (/^Beleg gebucht|^Beleg wurde bereits storniert|^Beleg wird bereits umgebucht/i.test(e.message || '')) {
          this.ppResult.matches = this.ppResult.matches.filter(x => x.doc.id !== freshDoc.id);
          this.ppBatch.selected.delete(String(freshDoc.id));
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
      try { await this.saveRuleRows([...learnRows.values()]); }
      catch (e) { console.warn('Regeln lernen fehlgeschlagen:', e); }
    }

    setProgress(total, 'Ansicht wird aktualisiert…');
    this.ppBatch.busy = false;
    if (batchRevertedSnaps.length) {
      this.pushUndo({
        label: batchRevertedSnaps.length === 1 ? 'Beleg umgebucht' : `${batchRevertedSnaps.length} Belege umgebucht`,
        reverseDocIds: batchNewDocIds,
        recreateDocs: batchRevertedSnaps
      });
    }
    this.onNotify(`${booked} Beleg(e) gebucht${skipped ? `, ${skipped} übersprungen (bitte einzeln prüfen)` : ''}.`);
    await this.refresh();
  }

  // ---------- Massenzuordnung: Positionen eines Händlers einem Konto und/oder Kontierungsobjekt zuordnen ----------
  async loadMassMerchants() {
    if (this.mass.merchants) return;
    const rows = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await this.sb.from('fin_merchants')
        .select('id, name')
        .order('name')
        .order('id')
        .range(from, from + 999);
      if (error) throw error;
      rows.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    this.mass.merchants = rows;
  }

  /** Gegenpositionen (nicht stornierter Belege) nach Händler(n), Quellkonto, Zeitraum und/oder Verwendungszweck inkl. Bankzeile je Beleg. */
  async fetchMassItems({ merchantIds, sourceAccountIds, purposeFilter, dateFrom, dateTo }) {
    const coCol = this.hasCoColumn ? ', cost_object_id, accrual_months' : '';
    const mIds = (merchantIds || []).filter(Boolean);
    const srcAccIds = (sourceAccountIds || []).map(String).filter(Boolean);
    const srcAccSet = srcAccIds.length ? new Set(srcAccIds) : null;
    const q = String(purposeFilter || '').trim().toLowerCase();
    const df = String(dateFrom || '').trim();
    const dt = String(dateTo || '').trim();
    const applyDateRange = (query) => {
      if (df) query = query.gte('posting_date', df);
      if (dt) query = query.lte('posting_date', dt);
      return query;
    };
    const docs = [];
    if (mIds.length) {
      for (let i = 0; i < mIds.length; i += 100) {
        const chunk = mIds.slice(i, i + 100);
        for (let from = 0; ; from += 500) {
          const { data, error } = await applyDateRange(
            this.sb.from('fin_documents')
              .select(`id, doc_date, posting_date, total_amount, status, source, ember_receipt_id, merchant_id, fin_document_items ( id, line_no, account_id, amount, description${coCol} )`)
              .in('merchant_id', chunk).neq('status', 'reversed')
          ).order('id').range(from, from + 499);
          if (error) throw error;
          docs.push(...(data || []));
          if (!data || data.length < 500) break;
        }
      }
    } else if (q.length >= 2) {
      const { data: matchRows, error: mErr } = await this.sb.from('fin_document_items')
        .select('document_id').ilike('description', `%${q}%`).limit(5000);
      if (mErr) throw mErr;
      const docIds = [...new Set((matchRows || []).map(r => r.document_id).filter(Boolean))];
      for (let i = 0; i < docIds.length; i += 200) {
        const { data, error } = await applyDateRange(
          this.sb.from('fin_documents')
            .select(`id, doc_date, posting_date, total_amount, status, source, ember_receipt_id, merchant_id, fin_document_items ( id, line_no, account_id, amount, description${coCol} )`)
            .in('id', docIds.slice(i, i + 200)).neq('status', 'reversed')
        );
        if (error) throw error;
        docs.push(...(data || []));
      }
    } else if (srcAccIds.length) {
      const docIdSet = new Set();
      for (let from = 0; ; from += 5000) {
        const { data: matchRows, error: mErr } = await this.sb.from('fin_document_items')
          .select('document_id').in('account_id', srcAccIds).order('document_id').range(from, from + 4999);
        if (mErr) throw mErr;
        for (const r of (matchRows || [])) {
          if (r.document_id) docIdSet.add(r.document_id);
        }
        if (!matchRows || matchRows.length < 5000) break;
      }
      const docIds = [...docIdSet];
      for (let i = 0; i < docIds.length; i += 200) {
        const { data, error } = await applyDateRange(
          this.sb.from('fin_documents')
            .select(`id, doc_date, posting_date, total_amount, status, source, ember_receipt_id, merchant_id, fin_document_items ( id, line_no, account_id, amount, description${coCol} )`)
            .in('id', docIds.slice(i, i + 200)).neq('status', 'reversed')
        );
        if (error) throw error;
        docs.push(...(data || []));
      }
    } else if (df || dt) {
      for (let from = 0; ; from += 500) {
        const { data, error } = await applyDateRange(
          this.sb.from('fin_documents')
            .select(`id, doc_date, posting_date, total_amount, status, source, ember_receipt_id, merchant_id, fin_document_items ( id, line_no, account_id, amount, description${coCol} )`)
            .neq('status', 'reversed')
        ).order('id').range(from, from + 499);
        if (error) throw error;
        docs.push(...(data || []));
        if (!data || data.length < 500) break;
      }
    }

    const items = [];
    const docsById = new Map();
    for (const d of docs) {
      const docDate = String(d.posting_date || '').slice(0, 10);
      if (df && (!docDate || docDate < df)) continue;
      if (dt && (!docDate || docDate > dt)) continue;
      const docItems = [...(d.fin_document_items || [])].sort((a, b) => (a.line_no || 0) - (b.line_no || 0));
      const bankItem = this.findBankItem({ fin_document_items: docItems });
      const counterItems = docItems.filter(i => i.id !== bankItem.id);
      if (!counterItems.length) continue;
      const bankDesc = (bankItem.description || '').toLowerCase();
      const bankAccMatch = Boolean(srcAccSet && srcAccSet.has(String(bankItem.account_id)));
      const matched = counterItems.filter(i => {
        if (srcAccSet && !srcAccSet.has(String(i.account_id)) && !bankAccMatch) return false;
        if (q && !(i.description || '').toLowerCase().includes(q) && !bankDesc.includes(q)) return false;
        return true;
      });
      if (!matched.length) continue;
      docsById.set(d.id, { id: d.id, doc: d, bankItem, counterItems });
      for (const it of matched) items.push({ ...it, docId: d.id });
    }
    return { items, docs: docsById.size, docsById };
  }

  mountMassPanel() {
    const host = this.container.querySelector('#mass-panel');
    if (!host) return;
    const m = this.mass;
    const withCo = this.coAvailable && this.hasCoColumn;
    const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
    host.className = 'mb-4 p-3 rounded-lg border border-sky-900/60 bg-sky-950/20 space-y-2';
    host.innerHTML = `
      <div class="flex justify-between items-center gap-2">
        <span class="text-sm font-medium text-sky-200">Massenzuordnung nach Händler / Konto / Verwendungszweck</span>
        <button type="button" id="mass-close" class="text-xs text-zinc-400 hover:text-white">Schließen</button>
      </div>
      <div class="grid grid-cols-12 gap-2 items-center">
        <div id="mass-m" class="col-span-12 sm:col-span-4 min-w-0"></div>
        <div id="mass-src-a" class="col-span-12 sm:col-span-4 min-w-0"></div>
        <input id="mass-purpose" type="text" value="${esc(m.purposeFilter)}" placeholder="Verwendungszweck enthält… (optional)" class="col-span-12 sm:col-span-4 bg-zinc-900 border border-zinc-700 rounded px-2.5 py-1.5 text-xs text-white placeholder-zinc-500">
        <div class="col-span-12 sm:col-span-6 flex items-center gap-2 min-w-0">
          <span class="text-xs text-zinc-400 shrink-0">Zeitraum:</span>
          <input id="mass-date-from" type="date" aria-label="Datum von" value="${esc(m.dateFrom)}" class="flex-1 min-w-0 bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs text-white">
          <span class="text-xs text-zinc-500">–</span>
          <input id="mass-date-to" type="date" aria-label="Datum bis" value="${esc(m.dateTo)}" class="flex-1 min-w-0 bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs text-white">
        </div>
        <div class="hidden sm:block sm:col-span-6"></div>
        <div id="mass-a" class="col-span-12 ${withCo ? 'sm:col-span-10' : ''} min-w-0"></div>
        ${withCo ? `<label class="col-span-12 sm:col-span-2 flex items-center sm:justify-end gap-1.5 text-xs text-zinc-400">auf
          <input id="mass-accrual" type="number" min="1" step="1" value="${Number(m.accrual) || 1}" class="w-14 bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs font-mono text-right text-white">Mon.
        </label>
        <div id="mass-c-slot" class="col-span-12 flex flex-col sm:flex-row sm:flex-wrap gap-1.5 min-w-0">
          <button type="button" id="mass-new-co-btn" class="order-last shrink-0 px-2.5 py-1.5 text-xs rounded border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-emerald-400" title="Kostenstelle, Innenauftrag oder Profit Center neu anlegen">+ Neu</button>
        </div>
        ${this.newCoFormHtml('mass-new-co col-span-12')}` : ''}
      </div>
      <label class="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer"><input id="mass-overwrite" type="checkbox" class="rounded bg-zinc-800 border-zinc-700 text-emerald-500" ${m.overwrite ? 'checked' : ''}>Bereits zugeordnete / kontierte Positionen überschreiben</label>
      <label class="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer"><input id="mass-default" type="checkbox" class="rounded bg-zinc-800 border-zinc-700 text-emerald-500" ${m.setDefault ? 'checked' : ''}>Als Standard / Regel für künftige Importe merken</label>
      <div id="mass-preview" class="text-xs text-zinc-400"></div>
      <div id="mass-progress" class="hidden space-y-1">
        <div class="flex justify-between text-[11px] text-zinc-400">
          <span id="mass-progress-label">Wird zugeordnet…</span>
          <span id="mass-progress-pct" class="font-mono">0 %</span>
        </div>
        <div class="w-full h-2 bg-zinc-900 border border-zinc-800 rounded-full overflow-hidden">
          <div id="mass-progress-bar" class="h-full bg-emerald-500 transition-all duration-150" style="width: 0%"></div>
        </div>
      </div>
      <div class="flex justify-end"><button type="button" id="mass-apply" class="px-3 py-1.5 text-xs rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium disabled:opacity-40 disabled:cursor-not-allowed" disabled>Zuordnen</button></div>`;
    const q = sel => host.querySelector(sel);

    const R = window.FinReport;
    const isExpenseAfter = (it, accIds) => {
      const effId = (m.accountId && accIds.has(it.id)) ? m.accountId : it.account_id;
      const acc = this.accounts.find(a => String(a.id) === String(effId)) || { id: effId };
      return R.classify(acc) === 'expense';
    };
    const targets = () => {
      const p = m.preview;
      if (!p) return { acc: [], co: [] };
      const srcAccSet = m.sourceAccountIds.length ? new Set(m.sourceAccountIds.map(String)) : null;
      const acc = m.accountId
        ? p.items.filter(i => (m.overwrite || (srcAccSet && srcAccSet.has(String(i.account_id))))
            ? String(i.account_id) !== String(m.accountId)
            : String(i.account_id) === '4990')
        : [];
      const accIds = new Set(acc.map(i => i.id));
      const co = (withCo && m.coId)
        ? p.items.filter(i => isExpenseAfter(i, accIds) && (m.overwrite ? i.cost_object_id !== m.coId : !i.cost_object_id))
        : [];
      return { acc, co };
    };
    const hasSource = () => Boolean(m.merchantIds.length || m.sourceAccountIds.length || m.purposeFilter.trim().length >= 2 || m.dateFrom || m.dateTo);
    const updatePreview = () => {
      const el = q('#mass-preview'), btn = q('#mass-apply');
      const p = m.preview;
      btn.disabled = true;
      const hasTarget = Boolean(m.accountId || (withCo && m.coId));
      if (!hasSource() || !hasTarget) {
        el.textContent = withCo
          ? 'Händler, Quellkonto, Zeitraum und/oder Verwendungszweck (min. 2 Zeichen) sowie Zielkonto und/oder Kontierungsobjekt wählen.'
          : 'Händler, Quellkonto, Zeitraum und/oder Verwendungszweck (min. 2 Zeichen) sowie Zielkonto wählen.';
        return;
      }
      if (!p) { el.textContent = 'Lade Positionen…'; return; }
      if (p.error) { el.innerHTML = `<span class="text-amber-400">${esc(p.error)}</span>`; return; }
      const t = targets();
      const parts = [`${p.items.length} Position${p.items.length === 1 ? '' : 'en'} in ${p.docs} Beleg${p.docs === 1 ? '' : 'en'}`];
      if (m.accountId) {
        const open4990 = p.items.filter(i => String(i.account_id) === '4990').length;
        const accDocs = new Set(t.acc.map(i => i.docId)).size;
        const accSum = t.acc.reduce((a, i) => a + Number(i.amount || 0), 0);
        parts.push(`davon ${open4990} auf 4990 → <b class="text-zinc-200">${t.acc.length} in ${accDocs} Beleg${accDocs === 1 ? '' : 'en'} auf Konto ${esc(m.accountId)} (${eur(accSum)})</b>`);
      }
      if (withCo && m.coId) {
        const coded = p.items.filter(i => i.cost_object_id).length;
        const co = this.costObjects.find(c => c.id === m.coId);
        const coSum = t.co.reduce((a, i) => a + Number(i.amount || 0), 0);
        parts.push(`davon ${coded} kontiert → <b class="text-zinc-200">${t.co.length} auf ${esc(co?.code || '')} (${eur(coSum)})</b>`);
      }
      el.innerHTML = parts.join(' · ') + '.';
      btn.disabled = !(t.acc.length || t.co.length || m.setDefault);
    };
    const loadPreview = async () => {
      const token = ++m.token;
      m.preview = null;
      updatePreview();
      if (!hasSource()) return;
      try {
        const r = await this.fetchMassItems({ merchantIds: m.merchantIds, sourceAccountIds: m.sourceAccountIds, purposeFilter: m.purposeFilter, dateFrom: m.dateFrom, dateTo: m.dateTo });
        if (token === m.token) { m.preview = r; updatePreview(); }
      } catch (e) {
        if (token === m.token) { m.preview = { error: 'Laden fehlgeschlagen: ' + (e.message || e), items: [], docs: 0, docsById: new Map() }; updatePreview(); }
      }
    };

    let purposeTimer = null;
    q('#mass-close').addEventListener('click', () => { m.open = false; this.renderList(); });
    q('#mass-purpose').addEventListener('input', e => {
      m.purposeFilter = e.target.value;
      clearTimeout(purposeTimer);
      purposeTimer = setTimeout(() => loadPreview(), 250);
    });
    q('#mass-date-from').addEventListener('change', e => { m.dateFrom = e.target.value; loadPreview(); });
    q('#mass-date-to').addEventListener('change', e => { m.dateTo = e.target.value; loadPreview(); });
    q('#mass-accrual')?.addEventListener('input', e => { m.accrual = Math.max(1, parseInt(e.target.value, 10) || 1); });
    q('#mass-overwrite').addEventListener('change', e => { m.overwrite = e.target.checked; updatePreview(); });
    q('#mass-default').addEventListener('change', e => { m.setDefault = e.target.checked; updatePreview(); });

    const selectableAccounts = this.groupedAccountOptions();
    const srcAccPicker = makePicker({ cls: 'mass-src-account', options: selectableAccounts, value: m.sourceAccountIds, placeholder: 'Alle Quellkonten (optional)…', wrapCls: 'col-span-12 sm:col-span-4 min-w-0', btnCls: 'text-xs text-white', multi: true });
    q('#mass-src-a').replaceWith(srcAccPicker);
    srcAccPicker.addEventListener('change', () => { m.sourceAccountIds = srcAccPicker.getValues(); loadPreview(); });

    const accOpts = [{ value: '', label: withCo ? 'Zielkonto wählen (optional)…' : 'Zielkonto wählen…' }].concat(selectableAccounts);
    const aPicker = makePicker({ cls: 'mass-account', options: accOpts, value: m.accountId, wrapCls: `col-span-12 ${withCo ? 'sm:col-span-10' : ''} min-w-0`, btnCls: 'text-xs text-white' });
    q('#mass-a').replaceWith(aPicker);
    aPicker.addEventListener('change', e => { m.accountId = e.target.value; updatePreview(); });

    if (withCo) {
      const coSlot = host.querySelector('#mass-c-slot');
      const coCtrl = coSlot ? this.mountCoTriplePickers(coSlot, {
        coId: m.coId,
        onChange: id => { m.coId = id; updatePreview(); }
      }) : null;
      this.bindNewCoForm(host.querySelector('.mass-new-co'), host.querySelector('#mass-new-co-btn'), {
        onCreated: co => {
          m.coId = co.id;
          coCtrl?.setCoId(co.id);
          updatePreview();
        }
      });
    }

    const mountMerchants = () => {
      const opts = (m.merchants || []).map(x => ({ value: x.id, label: x.name }));
      const p = makePicker({ cls: 'mass-merchant', options: opts, value: m.merchantIds, placeholder: 'Alle Händler (optional)…', wrapCls: 'col-span-12 sm:col-span-4 min-w-0', btnCls: 'text-xs text-white', multi: true });
      host.querySelector('#mass-m, .mass-m-wrap')?.replaceWith(p);
      p.classList.add('mass-m-wrap');
      p.addEventListener('change', () => { m.merchantIds = p.getValues(); loadPreview(); });
    };
    this.loadMassMerchants().then(mountMerchants).catch(e => { q('#mass-preview').textContent = 'Händler laden fehlgeschlagen: ' + (e.message || e); });
    if (hasSource()) loadPreview(); else updatePreview();

    q('#mass-apply').addEventListener('click', async () => {
      const btn = q('#mass-apply');
      if (btn.disabled) return;
      const t = targets();
      const hasTarget = Boolean(m.accountId || (withCo && m.coId));
      if (!hasSource() || !hasTarget || !(t.acc.length || t.co.length || m.setDefault)) return;
      btn.disabled = true;
      const co = (withCo && m.coId) ? this.costObjects.find(c => c.id === m.coId) : null;
      const mLabel = m.merchantIds.length === 1
        ? `„${m.merchants.find(x => x.id === m.merchantIds[0])?.name || ''}“`
        : (m.merchantIds.length > 1 ? `${m.merchantIds.length} Händler` : '');
      const srcAccLabel = m.sourceAccountIds.length === 1
        ? `Quellkonto ${m.sourceAccountIds[0]}`
        : (m.sourceAccountIds.length > 1 ? `${m.sourceAccountIds.length} Quellkonten` : '');
      const pq = m.purposeFilter.trim();
      const dateLabel = (m.dateFrom || m.dateTo) ? `Zeitraum ${m.dateFrom || '…'} – ${m.dateTo || '…'}` : '';
      const srcLabel = [mLabel, srcAccLabel, pq && `Verwendungszweck „${pq}“`, dateLabel].filter(Boolean).join(' + ');
      const msgParts = [];
      if (m.accountId) {
        const accDocs = new Set(t.acc.map(i => i.docId)).size;
        msgParts.push(`${t.acc.length} Position(en) (${accDocs} Beleg(e)) → Konto ${m.accountId}`);
      }
      if (co) {
        msgParts.push(`${t.co.length} Position(en) → ${co.code}${m.accrual > 1 ? ` (auf ${m.accrual} Monate)` : ''}`);
      }
      if (!await confirmDialog({
        title: 'Massenzuordnung',
        message: `${srcLabel}: ${msgParts.join(' und ')} zuordnen${m.setDefault ? (pq ? ' und als Verwendungszweck-Regel merken' : ' und als Händler-Standard merken') : ''}?`,
        confirmLabel: 'Zuordnen'
      })) {
        updatePreview();
        return;
      }
      btn.textContent = 'Wird zugeordnet…';
      const progWrap = q('#mass-progress'), progLabel = q('#mass-progress-label'), progPct = q('#mass-progress-pct'), progBar = q('#mass-progress-bar');
      try {
        const accTargetIds = new Set(t.acc.map(i => i.id));
        const coTargetIds = new Set(t.co.map(i => i.id));
        const reclassifiedDocIds = new Set(t.acc.map(i => i.docId));
        const remainingCoIds = t.co.filter(i => !reclassifiedDocIds.has(i.docId)).map(i => i.id);
        const coBatches = Math.ceil(remainingCoIds.length / 100);
        const totalSteps = Math.max(1, reclassifiedDocIds.size + coBatches + (m.setDefault ? 1 : 0));
        let doneSteps = 0;
        const setProgress = (label) => {
          const pct = Math.min(100, Math.round((doneSteps / totalSteps) * 100));
          progLabel.textContent = label;
          progPct.textContent = `${pct} %`;
          progBar.style.width = `${pct}%`;
        };
        progWrap.classList.remove('hidden');
        setProgress('Starte Zuordnung…');

        let docIdx = 0;
        let skippedReversed = 0;
        let appliedAccCount = 0;
        let appliedCoCount = 0;
        const massNewDocIds = [];
        const massRevertedSnaps = [];
        const massCoRestores = [];
        for (const docId of reclassifiedDocIds) {
          const docInfo = m.preview.docsById.get(docId);
          docIdx++;
          if (!docInfo) { doneSteps++; continue; }
          setProgress(`Beleg ${docIdx} von ${reclassifiedDocIds.size} umbuchen…`);
          const newSplits = docInfo.counterItems.map(i => ({
            account_id: accTargetIds.has(i.id) ? m.accountId : i.account_id,
            amount: Number(i.amount),
            description: i.description || '',
            cost_object_id: coTargetIds.has(i.id) ? m.coId : (i.cost_object_id || null),
            accrual_months: coTargetIds.has(i.id) ? m.accrual : (i.accrual_months || 1)
          }));
          const snap = this.snapshotDoc(docInfo.doc, docInfo.id);
          try {
            const newDocId = await this.ledger.reclassifyOrSplitDocument(
              docInfo.id,
              docInfo.bankItem.account_id,
              Number(docInfo.bankItem.amount),
              newSplits,
              { notes: docInfo.doc?.notes }
            );
            if (newDocId) massNewDocIds.push(newDocId);
            if (snap) massRevertedSnaps.push(snap);
            appliedAccCount += docInfo.counterItems.filter(i => accTargetIds.has(i.id)).length;
            appliedCoCount += docInfo.counterItems.filter(i => coTargetIds.has(i.id)).length;
          } catch (docErr) {
            if (/bereits storniert oder umgebucht|already reversed/i.test(docErr?.message || '')) {
              skippedReversed++;
              doneSteps++;
              setProgress(`Beleg ${docIdx} von ${reclassifiedDocIds.size} übersprungen (bereits umgebucht)`);
              continue;
            }
            throw docErr;
          }
          doneSteps++;
          setProgress(`Beleg ${docIdx} von ${reclassifiedDocIds.size} umgebucht`);
        }

        const coItemById = new Map(t.co.map(i => [i.id, i]));
        for (const id of remainingCoIds) {
          const prev = coItemById.get(id);
          if (prev) massCoRestores.push({ id, cost_object_id: prev.cost_object_id || null, accrual_months: prev.accrual_months || 1 });
        }
        for (let i = 0; i < remainingCoIds.length; i += 100) {
          setProgress(`Kontierung aktualisieren (${Math.min(i + 100, remainingCoIds.length)}/${remainingCoIds.length})…`);
          const { error } = await this.sb.from('fin_document_items')
            .update({ cost_object_id: m.coId, accrual_months: m.accrual })
            .in('id', remainingCoIds.slice(i, i + 100));
          if (error) throw error;
          doneSteps++;
          setProgress('Kontierung aktualisiert');
        }
        appliedCoCount += remainingCoIds.length;
        this.recordRecentInternalOrders([m.coId]);

        let ruleSavedNote = '';
        if (m.setDefault) {
          setProgress('Standard / Regel speichern…');
          if (pq && m.accountId) {
            if (this.hasRules) {
              await this.saveRuleRows([{ keyword: pq, account_id: m.accountId, hits: 1, source: 'manual' }]);
              ruleSavedNote = ', als Regel gemerkt';
            } else {
              this.onNotify('Hinweis: Regel nicht gespeichert (Tabelle fin_category_rules fehlt).');
            }
          } else if (!pq && m.merchantIds.length) {
            const patch = {};
            if (m.accountId) patch.default_account_id = m.accountId;
            if (co) patch.default_cost_object_id = m.coId;
            if (Object.keys(patch).length) {
              const { error: dErr } = await this.sb.from('fin_merchants').update(patch).in('id', m.merchantIds);
              if (dErr) throw new Error('Standard nicht gespeichert: ' + dErr.message);
              ruleSavedNote = ', als Standard gemerkt';
            }
          }
          doneSteps++;
        }
        doneSteps = totalSteps;
        setProgress('Abgeschlossen');

        const doneParts = [];
        if (m.accountId) doneParts.push(`${appliedAccCount} Position(en) → Konto ${m.accountId}`);
        if (co) doneParts.push(`${appliedCoCount} Position(en) → ${co.code}`);
        if (massRevertedSnaps.length || massCoRestores.length) {
          this.pushUndo({
            label: `Massenzuordnung (${doneParts.join(', ')})`,
            reverseDocIds: massNewDocIds,
            recreateDocs: massRevertedSnaps,
            restoreCoItems: massCoRestores
          });
        }
        const skippedNote = skippedReversed
          ? ` (${skippedReversed} bereits stornierte/umgebuchte Beleg${skippedReversed === 1 ? '' : 'e'} übersprungen)`
          : '';
        this.onNotify(`${doneParts.length ? doneParts.join(', ') + ' zugeordnet' : 'Keine offenen Positionen geändert'}${ruleSavedNote}${skippedNote}`);
        m.preview = null; m.merchantIds = []; m.sourceAccountIds = []; m.purposeFilter = ''; m.dateFrom = ''; m.dateTo = '';
        await this.refresh();
      } catch (e) {
        progWrap.classList.add('hidden');
        btn.textContent = 'Zuordnen';
        this.onNotify('Zuordnung fehlgeschlagen: ' + (e.message || e));
        // Vorschau verwerfen, damit bereits umgebuchte Belege bei einem erneuten Versuch nicht doppelt laufen
        m.preview = null;
        if (hasSource()) loadPreview(); else updatePreview();
      }
    });
  }

  async reconcileTransfers() {
    if (this._reconciling) return;
    this._reconciling = true;
    const btn = this.container.querySelector('#btn-reconcile-transfers');
    if (btn) btn.disabled = true;
    try {
      const { data, error } = await this.sb
        .from('fin_documents')
        .select('id, doc_date, posting_date, total_amount, status, source, ember_receipt_id, merchant_id, fin_document_items ( id, line_no, account_id, amount, description )')
        .neq('status', 'reversed')
        .order('posting_date', { ascending: true });
      if (error) throw error;

      // Nur noch offene Klärungsbelege (4990) mit genau 1 Bank- und 1 Klärungszeile betrachten
      const openDocs = (data || []).filter(d => {
        const items = d.fin_document_items || [];
        return items.length === 2 && items.some(i => i.account_id === '4990') && items.some(i => this.isPaymentAccount(i.account_id));
      }).map(d => ({ doc: d, bank: this.findBankItem(d) }));

      const outs = openDocs.filter(x => Number(x.bank.amount) < 0);
      const ins = openDocs.filter(x => Number(x.bank.amount) > 0);
      const usedIn = new Set();
      const pairs = [];
      const maxDiffMs = 4 * 86400000;

      for (const o of outs) {
        const oTime = Date.parse(o.doc.posting_date + 'T00:00:00Z');
        const match = ins.find(i =>
          !usedIn.has(i.doc.id) &&
          i.bank.account_id !== o.bank.account_id &&
          Math.abs(Number(i.bank.amount) + Number(o.bank.amount)) <= 0.01 &&
          Math.abs(Date.parse(i.doc.posting_date + 'T00:00:00Z') - oTime) <= maxDiffMs
        );
        if (match) {
          usedIn.add(match.doc.id);
          pairs.push([o, match]);
        }
      }

      if (!pairs.length) {
        this.onNotify('Keine offenen Umbuchungspaare auf 4990 gefunden.');
        return;
      }

      const transitAcc = this.accounts.find(a => a.id !== '1900' && /transit|geldtransit|umbuch/i.test(a.name || ''));
      const recNewDocIds = [];
      const recRevertedSnaps = [];

      for (const [outLeg, inLeg] of pairs) {
        const outAmt = Number(outLeg.bank.amount); // negativ
        const inAmt = Number(inLeg.bank.amount);   // positiv
        const outSnap = this.snapshotDoc(outLeg.doc, outLeg.doc.id);
        const inSnap = this.snapshotDoc(inLeg.doc, inLeg.doc.id);
        if (transitAcc) {
          const id1 = await this.ledger.reclassifyOrSplitDocument(outLeg.doc.id, outLeg.bank.account_id, outAmt, [
            { account_id: transitAcc.id, amount: Math.abs(outAmt), description: `Umbuchung → ${this.getAccountName(inLeg.bank.account_id)}` }
          ]);
          const id2 = await this.ledger.reclassifyOrSplitDocument(inLeg.doc.id, inLeg.bank.account_id, inAmt, [
            { account_id: transitAcc.id, amount: -Math.abs(inAmt), description: `Umbuchung ← ${this.getAccountName(outLeg.bank.account_id)}` }
          ]);
          if (id1) recNewDocIds.push(id1);
          if (id2) recNewDocIds.push(id2);
        } else {
          // Direktbuchung Bank A -> Bank B; Gegenbeleg stornieren (raw_hash bleibt als Duplikatsperre erhalten)
          const id1 = await this.ledger.reclassifyOrSplitDocument(outLeg.doc.id, outLeg.bank.account_id, outAmt, [
            { account_id: inLeg.bank.account_id, amount: Math.abs(outAmt), description: `Umbuchung auf ${this.getAccountName(inLeg.bank.account_id)}` }
          ]);
          if (id1) recNewDocIds.push(id1);
          const { error: revErr } = await this.sb.rpc('fin_reverse_document', { p_doc_id: inLeg.doc.id });
          if (revErr) throw revErr;
        }
        if (outSnap) recRevertedSnaps.push(outSnap);
        if (inSnap) recRevertedSnaps.push(inSnap);
      }

      if (recRevertedSnaps.length) {
        this.pushUndo({
          label: `${pairs.length} Umbuchungspaar(e) abgeglichen`,
          reverseDocIds: recNewDocIds,
          recreateDocs: recRevertedSnaps
        });
      }
      this.onNotify(`${pairs.length} Umbuchungspaar(e) abgeglichen.`);
      await this.refresh();
    } finally {
      this._reconciling = false;
      if (btn) btn.disabled = false;
    }
  }

  renderRow(doc) {
    const bankItem = this.findBankItem(doc);
    const counterItems = (doc.fin_document_items || []).filter(i => i.id !== bankItem.id);

    const isReversed = doc.status === 'reversed';
    const isSelected = !isReversed && this.selectedDocIds.has(String(doc.id));
    const displayAmount = Number(bankItem.amount) || 0;
    const amountColor = isReversed
      ? 'text-zinc-500 line-through'
      : displayAmount >= 0 ? 'text-emerald-400' : 'text-zinc-100';

    const counterDetails = [];
    const categoryBadges = counterItems.map(ci => {
      const badgeStyle = ci.account_id === '4990'
        ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
        : 'bg-zinc-800 text-zinc-300 border-zinc-700';
      const accName = this.getAccountName(ci.account_id);
      const amtStr = Math.abs(Number(ci.amount)).toFixed(2).replace('.', ',') + ' €';
      const amtLabel = counterItems.length > 1 ? ` (${amtStr})` : '';
      const co = ci.cost_object_id ? this.costObjectLabel(ci.cost_object_id) : '';
      const detailParts = [
        `${accName}${counterItems.length > 1 ? ` · ${amtStr}` : ''}`,
        co ? `Kontierung: ${co}` : '',
        ci.description ? ci.description : ''
      ].filter(Boolean);
      const badgeTitle = detailParts.join('\n');
      counterDetails.push(detailParts.join(' · '));
      return `<span title="${esc(badgeTitle)}" class="inline-flex items-center max-w-full min-w-0 px-2 py-0.5 rounded text-xs border ${badgeStyle}">
        <span class="truncate">${esc(accName)}${esc(amtLabel)}</span>
      </span>${co ? `<span title="${esc(co)}" class="inline-flex items-center max-w-[8rem] min-w-0 px-2 py-0.5 rounded text-xs border bg-sky-500/10 text-sky-300 border-sky-500/30"><span class="truncate">${esc(co)}</span></span>` : ''}`;
    }).join(' ');
    const counterTooltip = counterDetails.join('\n');

    // Kreditor/Zahlungspartner: Händlerstamm, sonst Teil vor „ – “ aus der Beschreibung
    const desc = String(bankItem.description || '');
    const sepIdx = desc.indexOf(' – ');
    const descParty = sepIdx > 0 ? desc.slice(0, sepIdx).trim() : '';
    const rawPurpose = sepIdx > 0 ? desc.slice(sepIdx + 3).trim() : desc;
    const counterPurpose = counterItems.map(i => i.description).filter(Boolean).join(' · ');
    const descPurpose = (desc === 'Split-Buchung Bankseite' && counterPurpose) ? counterPurpose : rawPurpose;
    const docNote = String(doc.notes || '').trim();
    const creditor = doc.fin_merchants?.name || descParty || '';
    const creditorHtml = creditor
      ? `<span class="block text-sm font-semibold text-white truncate">${esc(creditor)}</span>`
      : '<span class="block text-sm font-semibold text-amber-300 truncate">Geschäftspartner unbekannt</span>';

    const bankShort = this.getAccountName(bankItem.account_id).replace(/^\d+\s/, '');
    const dbOrder = window.FinBahn ? window.FinBahn.extractOrderNumber(`${creditor} ${desc}`) : null;
    const dbBtnMobile = dbOrder
      ? `<button type="button" data-order="${esc(dbOrder)}" class="db-lookup-btn inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] leading-tight border bg-rose-500/10 text-rose-300 border-rose-500/30 hover:bg-rose-500/20 transition" title="Auftragsnummer ${esc(dbOrder)} kopieren &amp; auf bahn.de prüfen">DB ${esc(dbOrder)} ↗</button>`
      : '';
    const dbBtnDesktop = dbOrder
      ? `<button type="button" data-order="${esc(dbOrder)}" class="db-lookup-btn inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs border bg-rose-500/10 text-rose-300 border-rose-500/30 hover:bg-rose-500/20 transition" title="Auftragsnummer ${esc(dbOrder)} kopieren &amp; auf bahn.de prüfen">DB ${esc(dbOrder)} ↗</button>`
      : '';
    const amznText = `${creditor} ${desc} ${counterItems.map(i => i.description || '').join(' ')}`;
    const amznOrder = window.FinAmazon ? window.FinAmazon.extractOrderNumber(amznText) : null;
    const amznUrl = amznOrder ? window.FinAmazon.orderUrl(amznOrder) : '';
    const amznBtnMobile = amznUrl
      ? `<a href="${esc(amznUrl)}" target="_blank" rel="noopener noreferrer" class="amzn-link inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] leading-tight border bg-amber-500/10 text-amber-300 border-amber-500/30 hover:bg-amber-500/20 transition whitespace-nowrap shrink-0" title="Amazon-Bestellung ${esc(amznOrder)} öffnen">Amazon ↗</a>`
      : '';
    const amznBtnDesktop = amznUrl
      ? `<a href="${esc(amznUrl)}" target="_blank" rel="noopener noreferrer" class="amzn-link inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs border bg-amber-500/10 text-amber-300 border-amber-500/30 hover:bg-amber-500/20 transition whitespace-nowrap shrink-0" title="Amazon-Bestellung ${esc(amznOrder)} öffnen">Amazon ↗</a>`
      : '';
    const roundedDisplayAmt = Math.round(displayAmount * 100) / 100 || 0;
    const amountText = `${roundedDisplayAmt >= 0 ? '+' : '-'}${Math.abs(roundedDisplayAmt).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
    const mobileBadges = counterItems.map(ci => {
      const badgeStyle = ci.account_id === '4990'
        ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
        : 'bg-zinc-800 text-zinc-300 border-zinc-700';
      const co = ci.cost_object_id ? this.costObjectLabel(ci.cost_object_id) : '';
      return `<span class="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] leading-tight border ${badgeStyle}">
        ${esc(this.getAccountName(ci.account_id))}${counterItems.length > 1 ? ` (${Math.abs(Number(ci.amount)).toFixed(2)} €)` : ''}
      </span>${co ? `<span class="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] leading-tight border bg-sky-500/10 text-sky-300 border-sky-500/30">${esc(co)}</span>` : ''}`;
    }).join('');

    return `
      <div data-doc-id="${esc(doc.id)}" class="doc-row py-2.5 sm:py-3 px-2 flex items-start sm:items-center gap-2.5 sm:gap-4 hover:bg-zinc-800/40 rounded-lg cursor-pointer transition ${isReversed ? 'opacity-50' : ''} ${isSelected ? 'bg-zinc-800/60' : ''}">
        <label class="doc-select-wrap select-none flex items-center shrink-0 pt-0.5 sm:pt-0 ${isReversed ? 'cursor-not-allowed' : 'cursor-pointer'}" title="${isReversed ? 'Bereits storniert' : 'Beleg auswählen (Shift+Klick für Bereich)'}">
          <input type="checkbox" data-doc-id="${esc(doc.id)}" ${isReversed ? 'disabled' : ''} ${isSelected ? 'checked' : ''} class="doc-select rounded border-zinc-600 bg-zinc-950 text-emerald-500 focus:ring-0 ${isReversed ? 'opacity-30 cursor-not-allowed' : 'cursor-pointer'}">
        </label>

        <div class="sm:hidden flex-1 min-w-0">
          <div class="flex items-baseline justify-between gap-2">
            <div class="min-w-0 flex-1" title="${esc(creditor)}">${creditorHtml}</div>
            <span class="font-mono text-sm font-semibold shrink-0 tabular-nums ${amountColor}">${amountText}</span>
          </div>
          ${descPurpose ? `<div class="text-xs text-zinc-400 truncate mt-0.5">${esc(descPurpose)}</div>` : ''}
          ${docNote ? `<div class="text-xs text-sky-300/90 truncate mt-0.5" title="${esc(docNote)}"><span class="text-[10px] uppercase tracking-wide text-sky-400/80 mr-1">Notiz:</span>${esc(docNote)}</div>` : ''}
          <div class="flex flex-wrap items-center gap-1.5 mt-1.5">
            ${(() => {
              const displayDate = this.getDisplayDate(doc, bankItem);
              const dateTitle = displayDate && doc.posting_date && displayDate !== doc.posting_date ? ` title="Buchungsdatum: ${esc(doc.posting_date)}"` : '';
              return `<span class="text-[11px] font-mono text-zinc-500"${dateTitle}>${esc(displayDate)}</span>`;
            })()}
            ${bankShort ? `<span class="text-[11px] text-zinc-500">· ${esc(bankShort)}</span>` : ''}
            ${isReversed ? '<span class="text-[10px] uppercase bg-red-950 text-red-400 px-1.5 py-0.5 rounded">Storniert</span>' : ''}
            ${dbBtnMobile}
            ${amznBtnMobile}
            ${mobileBadges}
          </div>
        </div>

        <div class="hidden sm:flex items-center justify-between gap-4 flex-1 min-w-0">
          <div class="flex items-center gap-4 min-w-0 flex-1 overflow-hidden">
            ${(() => {
              const displayDate = this.getDisplayDate(doc, bankItem);
              const dateTitle = displayDate && doc.posting_date && displayDate !== doc.posting_date ? ` title="Buchungsdatum: ${esc(doc.posting_date)}"` : '';
              return `<span class="text-xs font-mono text-zinc-400 shrink-0 w-[5.5rem]"${dateTitle}>${esc(displayDate)}</span>`;
            })()}
            <span class="text-xs text-zinc-400 w-24 truncate shrink-0">${esc(bankShort)}</span>
            <div class="w-48 shrink-0 min-w-0" title="${esc(creditor)}">${creditorHtml}</div>
            <div class="min-w-0 flex-1 flex flex-col justify-center">
              <div class="min-w-0 flex items-center gap-2">
                ${descPurpose ? `<div class="text-xs text-zinc-400 truncate">${esc(descPurpose)}</div>` : ''}
                ${amznBtnDesktop}
                ${dbBtnDesktop}
                ${isReversed ? '<span class="text-[10px] uppercase bg-red-950 text-red-400 px-1.5 py-0.5 rounded shrink-0">Storniert</span>' : ''}
              </div>
              ${docNote ? `<div class="text-xs text-sky-300/90 truncate mt-0.5" title="${esc(docNote)}"><span class="text-[10px] uppercase tracking-wide text-sky-400/80 mr-1">Notiz:</span>${esc(docNote)}</div>` : ''}
            </div>
          </div>
          <div class="flex items-center gap-3 shrink-0">
            <div class="w-56 flex flex-wrap gap-1 justify-end min-w-0" title="${esc(counterTooltip)}">${categoryBadges}</div>
            <span class="font-mono text-sm font-semibold w-24 text-right tabular-nums ${amountColor}">${amountText}</span>
          </div>
        </div>
      </div>
    `;
  }

  // --- Modal & Split-Editor Logik ---

  openModal(doc, paypalPayment = null) {
    this.activeDoc = doc;
    const retBtn = document.getElementById('btn-modal-return');
    if (retBtn) {
      if (this.returnTo) {
        retBtn.textContent = `← Zurück zu ${this.returnTo.label}`;
        retBtn.classList.remove('hidden');
      } else {
        retBtn.classList.add('hidden');
      }
    }
    this.ppPending = paypalPayment ? { code: paypalPayment.code, date: paypalPayment.date, docId: doc.id } : null;
    const bankItem = this.findBankItem(doc);
    const counterItems = (doc.fin_document_items || []).filter(i => i.id !== bankItem.id);

    this.activeBankItem = bankItem;
    const bankAmt = Number(bankItem.amount) || 0;

    const displayDate = this.getDisplayDate(doc, bankItem);
    const dateMeta = displayDate && doc.posting_date && displayDate !== doc.posting_date
      ? `${displayDate} (gebucht ${doc.posting_date})`
      : (displayDate || doc.posting_date);
    document.getElementById('modal-merchant').textContent = doc.fin_merchants?.name || 'Beleg aufteilen / kategorisieren';
    document.getElementById('modal-meta').textContent = `${dateMeta} · ${this.getAccountName(bankItem.account_id)} · Quelle: ${doc.source}`;
    document.getElementById('modal-total').textContent = `${bankAmt >= 0 ? '+' : ''}${bankAmt.toFixed(2).replace('.', ',')} €`;
    const dbLookupEl = document.getElementById('modal-db-lookup');
    if (dbLookupEl) {
      const dbOrder = window.FinBahn ? window.FinBahn.extractOrderNumber(`${doc.fin_merchants?.name || ''} ${bankItem.description || ''}`) : null;
      const amznOrder = (paypalPayment?.orderId && window.FinAmazon && (this.ppResult?.label === 'Amazon' || window.FinAmazon.extractOrderNumber(paypalPayment.orderId))
        ? paypalPayment.orderId : null)
        || (window.FinAmazon ? window.FinAmazon.extractOrderNumber(`${doc.fin_merchants?.name || ''} ${bankItem.description || ''} ${counterItems.map(i => i.description || '').join(' ')}`) : null);
      const amznUrl = amznOrder && window.FinAmazon ? window.FinAmazon.orderUrl(amznOrder) : '';
      const parts = [];
      if (dbOrder) {
        parts.push(`<button type="button" data-order="${esc(dbOrder)}" class="db-modal-lookup inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border bg-rose-500/10 text-rose-300 border-rose-500/30 hover:bg-rose-500/20 transition">Auftragsnummer <span class="font-mono font-semibold">${esc(dbOrder)}</span> kopieren &amp; auf bahn.de prüfen ↗</button>`);
      }
      if (amznUrl) {
        parts.push(`<a href="${esc(amznUrl)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border bg-amber-500/10 text-amber-300 border-amber-500/30 hover:bg-amber-500/20 transition">Amazon-Bestellung <span class="font-mono font-semibold">${esc(amznOrder)}</span> öffnen ↗</a>`);
      }
      if (parts.length) {
        dbLookupEl.innerHTML = `<div class="flex flex-wrap gap-2">${parts.join('')}</div>`;
        dbLookupEl.querySelector('.db-modal-lookup')?.addEventListener('click', () => this.openDbLookup(dbOrder));
        dbLookupEl.classList.remove('hidden');
      } else {
        dbLookupEl.classList.add('hidden');
        dbLookupEl.innerHTML = '';
      }
    }
    document.getElementById('chk-save-merchant-rule').checked = false;
    const ruleLbl = document.querySelector('#chk-save-merchant-rule + span');
    if (ruleLbl) ruleLbl.textContent = this.coAvailable && this.hasCoColumn ? 'Konto und Kontierung als Standard für diesen Händler merken' : 'Konto als Standard für diesen Händler merken';

    const notesWrap = document.getElementById('modal-notes-wrap');
    const notesEl = document.getElementById('modal-doc-notes');
    const saveNotesBtn = document.getElementById('btn-save-doc-notes');
    if (notesWrap && notesEl) {
      notesWrap.classList.toggle('hidden', !this.hasNotesColumn);
      notesEl.value = doc.notes || '';
    }
    if (saveNotesBtn) saveNotesBtn.disabled = false;

    const rowsEl = document.getElementById('split-rows');
    rowsEl.innerHTML = '';

    const summaryIds = this.getSummaryIds();
    const merchantName = doc.fin_merchants?.name || '';
    const manualRules = this.hasRules ? this.rules.filter(r => r.source === 'manual') : [];
    const pickValidAcc = (sg) => (sg && this.accounts.some(a => a.id === sg.account_id) && !summaryIds.has(sg.account_id) ? sg.account_id : '');

    if (paypalPayment) {
      // Vorschlag aus PayPal-/Amazon-Datei: je Position eine Zeile; Konto aus Stichwortregeln, sonst leer (Auswahl durch den Nutzer)
      let hits = 0;
      paypalPayment.positions.forEach(p => {
        const sg = window.FinRules && this.hasRules
          ? window.FinRules.suggest(`${merchantName} ${p.description || ''}`, this.rules)
          : null;
        const acc = pickValidAcc(sg);
        if (acc) hits++;
        const rowAmt = p.amount ? Math.abs(p.amount) : (paypalPayment.positions.length === 1 ? Math.abs(bankAmt) : 0);
        this.appendSplitRow(acc, rowAmt, p.description || '');
      });
      const isPartialBank = paypalPayment.bankAmount != null && Math.abs(paypalPayment.bankAmount - paypalPayment.amount) > 0.01;
      document.getElementById('modal-meta').textContent += ` · ${this.ppResult?.label || 'Händler'}-Vorschlag` +
        (isPartialBank ? ` · Bankanteil ${Math.abs(bankAmt).toFixed(2).replace('.', ',')} € von ${Math.abs(paypalPayment.amount).toFixed(2).replace('.', ',')} €` : '') +
        (this.hasRules ? ` · Konto per Regel: ${hits}/${paypalPayment.positions.length}` : '') +
        (paypalPayment.unsplit ? ' · Beträge je Artikel bitte selbst eintragen' : '');
    } else {
      counterItems.forEach(item => {
        let acc = item.account_id;
        if (acc === '4990' && window.FinRules && manualRules.length) {
          const sg = window.FinRules.suggest(`${merchantName} ${item.description || ''}`, manualRules);
          acc = pickValidAcc(sg) || acc;
        }
        this.appendSplitRow(acc, Math.abs(Number(item.amount)), item.description || '', item.cost_object_id || '', item.accrual_months || 1);
      });
    }

    this.recalcSplitBalance();
    this.setModalProgress(null);
    const revBtn = document.getElementById('btn-reverse-only');
    if (revBtn) revBtn.disabled = false;
    closePicker();
    const modal = document.getElementById('doc-modal');
    modal.classList.remove('hidden');
    const modalCard = modal.firstElementChild;
    if (modalCard) modalCard.scrollTop = 0;
    this.updateModalNav(doc);
    this.loadReceiptLines(doc);
    this.showModalSuggestion(doc, paypalPayment ? [] : counterItems);
  }

  getNavigableDocs() {
    const rowIds = [...(this.container?.querySelectorAll('#doc-list .doc-row[data-doc-id]') || [])]
      .map(el => String(el.dataset.docId));
    if (rowIds.length) {
      const byId = new Map(this.documents.map(d => [String(d.id), d]));
      return rowIds.map(id => byId.get(id)).filter(d => d && d.status !== 'reversed');
    }
    return this.documents.filter(d => d && d.status !== 'reversed');
  }

  updateModalNav(doc) {
    const bar = document.getElementById('modal-top-bar');
    const retBtn = document.getElementById('btn-modal-return');
    const nav = document.getElementById('modal-nav');
    const pos = document.getElementById('modal-nav-pos');
    const prevBtn = document.getElementById('btn-modal-prev');
    const nextBtn = document.getElementById('btn-modal-next');
    const hasReturn = !!(retBtn && !retBtn.classList.contains('hidden'));
    const docs = doc && !this.ppPending ? this.getNavigableDocs() : [];
    const idx = doc ? docs.findIndex(d => String(d.id) === String(doc.id)) : -1;
    const showNav = idx >= 0 && docs.length > 1;
    if (nav) nav.classList.toggle('hidden', !showNav);
    if (showNav) {
      if (pos) pos.textContent = `${idx + 1} / ${docs.length}`;
      if (prevBtn) prevBtn.disabled = idx <= 0;
      if (nextBtn) nextBtn.disabled = idx >= docs.length - 1;
    }
    if (bar) bar.classList.toggle('hidden', !hasReturn && !showNav);
  }

  navigateModal(delta) {
    if (!this.activeDoc || this.ppPending) return;
    const progressEl = document.getElementById('modal-progress');
    if (progressEl && !progressEl.classList.contains('hidden')) return;
    const docs = this.getNavigableDocs();
    const idx = docs.findIndex(d => String(d.id) === String(this.activeDoc.id));
    if (idx < 0) return;
    const target = docs[idx + delta];
    if (!target) return;
    this.openModal(target);
  }

  async ensureHistoryIndex() {
    if (this.historyIndex) return this.historyIndex;
    let docs = this.rawDocuments || [];
    if (this.hasMoreDocs) {
      const coCol = this.hasCoColumn ? ', cost_object_id, accrual_months' : '';
      const { data, error } = await this.sb.from('fin_documents')
        .select(`id, status, fin_merchants ( id, name ), fin_document_items ( account_id, amount, description${coCol} )`)
        .eq('status', 'cleared')
        .order('posting_date', { ascending: false })
        .limit(2000);
      if (!error && data) docs = data.map(d => ({ ...d, merchant_id: d.fin_merchants?.id || '' }));
    } else {
      docs = docs.map(d => ({ ...d, merchant_id: d.fin_merchants?.id || '' }));
    }
    this.historyIndex = window.FinSuggest.buildIndex(docs, {
      summaryIds: this.getSummaryIds(),
      isPaymentAccount: id => this.isPaymentAccount(id)
    });
    return this.historyIndex;
  }

  async showModalSuggestion(doc, counterItems) {
    const host = document.getElementById('split-suggestion');
    if (!host) return;
    host.classList.add('hidden');
    host.innerHTML = '';
    const openItem = counterItems.find(i => i.account_id === '4990');
    if (!openItem || !window.FinSuggest) return;
    host.className = 'mb-3 px-3 py-2 rounded-lg border border-zinc-800 bg-zinc-950/60 text-xs text-zinc-400';
    host.textContent = 'Prüfe Vorschlag aus Historie…';
    try {
      const index = await this.ensureHistoryIndex();
      if (this.activeDoc?.id !== doc.id) return;
      const summaryIds = this.getSummaryIds();
      const validAccountIds = new Set(this.accounts.filter(a => !summaryIds.has(a.id)).map(a => a.id));
      const closedCoIds = new Set(this.costObjects.filter(c => c.status === 'CLOSED').map(c => c.id));
      const purpose = openItem.description || this.findBankItem(doc).description || '';
      const hasAiKey = Boolean(getAiConfig().apiKey);

      const manualRules = this.hasRules ? this.rules.filter(r => r.source === 'manual') : [];
      const manualRule = window.FinRules && manualRules.length
        ? window.FinRules.suggest(`${doc.fin_merchants?.name || ''} ${purpose}`, manualRules)
        : null;

      const renderSuggestion = (sg) => {
        if (manualRule?.manual_cost_object) sg.cost_object_id = '';
        const sgCo = sg.cost_object_id ? this.costObjects.find(c => c.id === sg.cost_object_id) : null;
        const coTypeLabel = sgCo?.type === 'PROFIT_CENTER' ? 'Profit Center'
          : sgCo?.type === 'COST_CENTER' ? 'Kostenstelle'
          : sgCo?.type === 'INTERNAL_ORDER' ? 'Auftrag' : '';
        const coDetail = sgCo ? (sgCo.type === 'INTERNAL_ORDER' ? this.costObjectLabel(sg.cost_object_id) : `${sgCo.code} – ${sgCo.name}`) : '';
        const coText = sgCo ? `${coTypeLabel ? `${coTypeLabel} ` : ''}${coDetail}` : '';
        host.className = 'mb-3 flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg border border-emerald-800/70 bg-emerald-950/30 text-xs';
        host.innerHTML = `
          <div class="min-w-0">
            <span class="font-medium text-emerald-300">Vorschlag (${esc(sg.confidence)}):</span>
            <span class="text-white font-medium">${esc(this.getAccountName(sg.account_id))}</span>
            ${coText ? `<span class="text-sky-300">· ${esc(coText)}${sg.accrual_months > 1 ? ` (${sg.accrual_months} Mon.)` : ''}</span>` : ''}
            ${sg.reasons.length ? `<span class="text-zinc-400 ml-1">(${esc(sg.reasons.join(', '))})</span>` : ''}
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            ${hasAiKey && sg.source !== 'ai' ? '<button type="button" id="btn-ask-ai" class="px-2 py-1 rounded border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-sky-300">KI fragen</button>' : ''}
            <button type="button" id="btn-apply-suggestion" class="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium">Übernehmen</button>
          </div>`;
        host.querySelector('#btn-apply-suggestion').addEventListener('click', () => {
          const rowsEl = document.getElementById('split-rows');
          rowsEl.innerHTML = '';
          counterItems.forEach(item => {
            if (item.account_id === '4990') {
              this.appendSplitRow(
                sg.account_id,
                Math.abs(Number(item.amount)),
                item.description || '',
                sg.cost_object_id || item.cost_object_id || '',
                sg.accrual_months || item.accrual_months || 1
              );
            } else {
              this.appendSplitRow(item.account_id, Math.abs(Number(item.amount)), item.description || '', item.cost_object_id || '', item.accrual_months || 1);
            }
          });
          this.recalcSplitBalance();
          host.classList.add('hidden');
        });
        host.querySelector('#btn-ask-ai')?.addEventListener('click', runAi);
      };

      const runAi = async () => {
        host.className = 'mb-3 px-3 py-2 rounded-lg border border-sky-900/60 bg-sky-950/20 text-xs text-sky-200';
        host.textContent = 'Frage KI nach Vorschlag…';
        try {
          const aiSg = await suggestWithAi({
            merchantName: doc.fin_merchants?.name || '',
            purpose,
            amount: Number(openItem.amount) || 0,
            postingDate: this.getDisplayDate(doc, this.activeBankItem) || doc.posting_date || '',
            accounts: this.accounts,
            costObjects: this.costObjects,
            validAccountIds,
            closedCoIds
          });
          if (this.activeDoc?.id !== doc.id) return;
          if (!aiSg) {
            host.className = 'mb-3 px-3 py-2 rounded-lg border border-zinc-800 bg-zinc-950/60 text-xs text-zinc-400';
            host.textContent = 'KI konnte kein eindeutiges Konto zuordnen.';
            return;
          }
          renderSuggestion(aiSg);
        } catch (err) {
          if (this.activeDoc?.id !== doc.id) return;
          host.className = 'mb-3 px-3 py-2 rounded-lg border border-amber-900/60 bg-amber-950/20 text-xs text-amber-300';
          host.textContent = 'KI-Anfrage fehlgeschlagen: ' + (err.message || err);
        }
      };

      const sg = window.FinSuggest.suggest({
        merchantId: doc.fin_merchants?.id || '',
        merchantName: doc.fin_merchants?.name || '',
        purpose,
        amount: Number(openItem.amount) || 0,
        rules: this.rules,
        closedCoIds,
        validAccountIds
      }, index);

      if (sg) {
        renderSuggestion(sg);
      } else if (hasAiKey) {
        host.className = 'mb-3 flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg border border-zinc-800 bg-zinc-950/60 text-xs';
        host.innerHTML = `
          <span class="text-zinc-400">Kein Treffer aus Historie oder Regeln.</span>
          <button type="button" id="btn-ask-ai" class="shrink-0 px-2.5 py-1 rounded bg-sky-700 hover:bg-sky-600 text-white font-medium">KI-Vorschlag anfordern</button>`;
        host.querySelector('#btn-ask-ai').addEventListener('click', runAi);
      } else {
        host.className = 'mb-3 px-3 py-2 rounded-lg border border-zinc-800 bg-zinc-950/40 text-[11px] text-zinc-500';
        host.textContent = 'Kein Treffer aus Historie/Regeln · Optional: KI-API-Key unter „Konten“ hinterlegen.';
      }
    } catch (e) {
      console.warn('Vorschlag fehlgeschlagen:', e);
      host.classList.add('hidden');
    }
  }

  /** Kassenbon-Positionen (aus Amber) schreibgeschützt über dem Split-Editor anzeigen. Fehlt die Tabelle, bleibt der Bereich ausgeblendet. */
  async loadReceiptLines(doc) {
    const el = document.getElementById('receipt-lines');
    if (!el) return;
    el.classList.add('hidden');
    el.innerHTML = '';
    if (doc.source !== 'ember_receipt' || this.hasReceiptLines === false) return;
    el.innerHTML = '<p class="text-xs text-zinc-500">Lade Bon-Positionen …</p>';
    el.classList.remove('hidden');
    const { data, error } = await this.sb.from('fin_receipt_lines')
      .select('line_no, raw_name, name, quantity, unit, total_price, category')
      .eq('document_id', doc.id).order('line_no');
    if (this.activeDoc !== doc) return; // Dialog wurde inzwischen gewechselt/geschlossen
    if (error) {
      if (/fin_receipt_lines|relation|schema cache/i.test(error.message || '')) this.hasReceiptLines = false; // Migration fehlt
      el.classList.add('hidden');
      return;
    }
    if (!data.length) {
      el.innerHTML = '<p class="text-xs text-zinc-500">Keine Bon-Positionen vorhanden (in Amber unter „Ins Finance-Modul buchen“ nachtragen).</p>';
      return;
    }
    const num = v => Number(v).toFixed(2).replace('.', ',');
    const sum = data.reduce((s, l) => s + (Number(l.total_price) || 0), 0);
    el.innerHTML = `
      <div class="mb-2 flex justify-between items-center">
        <span class="text-xs font-medium uppercase tracking-wider text-zinc-400">Kassenbon (${data.length} Positionen)</span>
        <span class="text-xs font-mono text-zinc-400">${num(sum)} €</span>
      </div>
      <div class="rounded-lg border border-zinc-800 divide-y divide-zinc-800 max-h-56 overflow-y-auto">
        ${data.map(l => `
          <div class="flex items-baseline justify-between gap-3 px-2 py-1.5 text-xs">
            <span class="min-w-0 truncate text-zinc-200" title="${esc(l.raw_name || '')}">${esc(l.name || l.raw_name || '–')}${l.category ? ` <span class="text-zinc-500">· ${esc(l.category)}</span>` : ''}</span>
            <span class="shrink-0 font-mono ${Number(l.total_price) < 0 ? 'text-emerald-400' : 'text-zinc-300'}">${l.quantity && Number(l.quantity) !== 1 ? `${esc(String(Number(l.quantity)))}${l.unit ? ' ' + esc(l.unit) : ''} · ` : ''}${num(l.total_price)} €</span>
          </div>`).join('')}
      </div>`;
  }

  appendSplitRow(selectedAccountId = '4100', absAmount = 0, note = '', costObjectId = '', accrualMonths = 1) {
    const rowsEl = document.getElementById('split-rows');
    const row = document.createElement('div');
    row.className = 'split-row grid grid-cols-12 gap-2 items-center min-w-0 bg-zinc-950 p-2 rounded-lg border border-zinc-800';

    const accOptions = this.groupedAccountOptions();

    const withCo = this.coAvailable && this.hasCoColumn;
    const newCoCls = 'bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs text-white min-w-0';
    const refDate = this.activeDoc ? (this.getDisplayDate(this.activeDoc, this.activeBankItem) || this.activeDoc.posting_date || '') : '';
    const refYm = /^(\d{4})-(\d{2})/.exec(refDate);

    row.innerHTML = `
      <div class="acc-slot col-span-12 sm:col-span-5"></div>
      <input type="text" placeholder="Notiz (optional)" value="${esc(note)}" class="split-note col-span-7 sm:col-span-4 min-w-0 w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs text-zinc-200">
      <input type="number" step="0.01" min="0.01" value="${absAmount ? absAmount.toFixed(2) : ''}" placeholder="0.00" class="split-amount col-span-4 sm:col-span-2 min-w-0 w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs font-mono text-right text-white">
      <button type="button" class="btn-remove-row col-span-1 min-w-0 text-zinc-500 hover:text-red-400 text-center text-sm">✕</button>
      ${withCo ? `<div class="co-slot col-span-12 sm:col-span-9 flex flex-col sm:flex-row sm:flex-wrap gap-1.5 min-w-0"><button type="button" class="btn-new-co order-last shrink-0 px-2.5 py-1.5 text-xs rounded border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-emerald-400" title="Kostenstelle, Innenauftrag oder Profit Center neu anlegen">+ Neu</button></div>
      <label class="col-span-12 sm:col-span-3 flex items-center sm:justify-end gap-1.5 text-xs text-zinc-400">auf
        <input type="number" min="1" step="1" value="${Number(accrualMonths) || 1}" class="split-accrual w-14 bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs font-mono text-right text-white">Monate
      </label>
      <div class="io-suggest hidden col-span-12 flex flex-wrap items-center gap-1.5 text-[11px]"></div>
      <div class="new-co hidden col-span-12 grid grid-cols-6 gap-1.5 border border-zinc-800 rounded-lg p-2 bg-zinc-900/60">
        <select class="nc-type ${newCoCls} col-span-3 sm:col-span-2"><option value="INTERNAL_ORDER">Innenauftrag</option><option value="COST_CENTER">Kostenstelle</option><option value="PROFIT_CENTER">Profit Center</option></select>
        <input class="nc-code ${newCoCls} col-span-3 sm:col-span-2 font-mono uppercase" placeholder="Nummer wird automatisch vergeben" disabled>
        <input class="nc-budget ${newCoCls} col-span-6 sm:col-span-2" inputmode="decimal" placeholder="Budget € (optional)">
        <input class="nc-name ${newCoCls} col-span-6" placeholder="Bezeichnung">
        <select class="nc-parent ${newCoCls} col-span-6 sm:col-span-3"><option value="">Kostenstelle wählen (Pflicht)</option>${this.costObjects.filter(c => c.type === 'COST_CENTER' && c.status !== 'CLOSED').map(c => `<option value="${esc(c.id)}">${esc(c.code)} – ${esc(c.name)}</option>`).join('')}</select>
        ${this.orderMonthSelectHtml(`nc-month ${newCoCls} col-span-3 sm:col-span-2`, refYm ? Number(refYm[2]) : '')}
        <input type="number" min="2000" max="2100" class="nc-year ${newCoCls} col-span-3 sm:col-span-1 font-mono" placeholder="Jahr" value="${refYm ? esc(refYm[1]) : ''}">
        <div class="col-span-6 flex justify-end gap-1.5">
          <button type="button" class="nc-cancel px-2.5 py-1.5 text-xs rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300">Abbrechen</button>
          <button type="button" class="nc-save px-2.5 py-1.5 text-xs rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium">Anlegen &amp; wählen</button>
        </div>
      </div>` : ''}
    `;
    row.querySelector('.acc-slot').replaceWith(makePicker({ cls: 'split-account', options: accOptions, value: selectedAccountId, wrapCls: 'col-span-12 sm:col-span-5 min-w-0', btnCls: 'text-xs text-white' }));
    if (withCo) {
      const slot = row.querySelector('.co-slot');
      // Kostenstelle bleibt das primäre Kontierungsobjekt; der Innenauftrag ist ein statistischer Drilldown darunter.
      // Alternativ kann ein Profit Center gewählt werden (schließt Kostenstelle/Innenauftrag aus).
      // Gespeichert wird weiterhin ein Objekt je Position: Innenauftrag, Kostenstelle oder Profit Center (siehe btn-save-splits).
      const byId = id => this.costObjects.find(c => c.id === id);
      const state = { cc: '', io: '', pc: '' };
      const cur = byId(costObjectId);
      if (cur?.type === 'INTERNAL_ORDER') { state.io = cur.id; state.cc = cur.parent_cost_object_id || ''; }
      else if (cur?.type === 'PROFIT_CENTER') state.pc = cur.id;
      else state.cc = costObjectId || '';
      const mountPickers = () => {
        slot.querySelector('.cc-wrap')?.remove();
        slot.querySelector('.io-wrap')?.remove();
        slot.querySelector('.pc-wrap')?.remove();
        const closedTag = c => c.status === 'CLOSED' ? ' (abgeschlossen)' : '';
        const ccOpts = [{ value: '', label: 'Keine Kostenstelle' }].concat(this.costObjects
          .filter(c => c.type === 'COST_CENTER' && (c.status !== 'CLOSED' || c.id === state.cc))
          .map(c => ({ value: c.id, label: `${c.code} – ${c.name}${closedTag(c)}` })));
        // Auto-Filter: nur offene Innenaufträge der gewählten Kostenstelle, sortiert nach Nähe zum Buchungsdatum
        const ioOpts = window.FinReport?.buildInternalOrderOptions
          ? window.FinReport.buildInternalOrderOptions(this.costObjects, { selectedId: state.io, parentCcId: state.cc, refDate })
          : [{ value: '', label: 'Kein Innenauftrag' }].concat(this.costObjects
              .filter(c => c.type === 'INTERNAL_ORDER' && (c.status !== 'CLOSED' || c.id === state.io) && (!state.cc || c.parent_cost_object_id === state.cc || c.id === state.io))
              .map(c => ({ value: c.id, label: `${c.code} · ${c.name}${closedTag(c)}` })));
        const pcOpts = [{ value: '', label: 'Kein Profit Center' }].concat(this.costObjects
          .filter(c => c.type === 'PROFIT_CENTER' && (c.status !== 'CLOSED' || c.id === state.pc))
          .map(c => ({ value: c.id, label: `${c.code} – ${c.name}${closedTag(c)}` })));
        const ccP = makePicker({ cls: 'split-cc', options: ccOpts, value: state.cc, wrapCls: 'cc-wrap flex-1 min-w-[7.5rem]', btnCls: 'text-xs text-sky-200' });
        const ioP = makePicker({ cls: 'split-io', options: ioOpts, value: state.io, wrapCls: 'io-wrap flex-1 min-w-[7.5rem]', btnCls: 'text-xs text-sky-200' });
        const pcP = makePicker({ cls: 'split-pc', options: pcOpts, value: state.pc, wrapCls: 'pc-wrap flex-1 min-w-[7.5rem]', btnCls: 'text-xs text-sky-200' });
        ccP.querySelector('input').addEventListener('change', ev => {
          state.cc = ev.target.value;
          if (state.cc) state.pc = '';
          if (state.io && state.cc && byId(state.io)?.parent_cost_object_id !== state.cc) state.io = ''; // passt nicht mehr zur Kostenstelle
          mountPickers();
        });
        // Auto-Fill: Innenauftrag setzt (bzw. korrigiert) die Kostenstelle
        ioP.querySelector('input').addEventListener('change', ev => {
          state.io = ev.target.value;
          if (state.io) { state.cc = byId(state.io)?.parent_cost_object_id || ''; state.pc = ''; }
          mountPickers();
        });
        pcP.querySelector('input').addEventListener('change', ev => {
          state.pc = ev.target.value;
          if (state.pc) { state.cc = ''; state.io = ''; }
          mountPickers();
        });
        slot.prepend(pcP);
        slot.prepend(ioP);
        slot.prepend(ccP);
        const sugEl = row.querySelector('.io-suggest');
        if (sugEl) {
          const nearby = !state.io && refDate && window.FinReport?.suggestNearbyInternalOrders
            ? window.FinReport.suggestNearbyInternalOrders(this.costObjects, { refDate, parentCcId: state.cc, limit: 3 })
            : [];
          const recent = !state.io && window.FinReport?.suggestRecentInternalOrders
            ? window.FinReport.suggestRecentInternalOrders(this.costObjects, this.recentIoIds, {
                parentCcId: state.cc,
                excludeIds: nearby.map(c => c.id),
                limit: 3
              })
            : [];
          if (nearby.length || recent.length) {
            sugEl.classList.remove('hidden');
            const renderBtn = c => {
              const p = this.orderPeriodText(c);
              return `<button type="button" data-io-pick="${esc(c.id)}" class="px-2 py-0.5 rounded-full border border-sky-500/30 bg-sky-500/10 hover:bg-sky-500/20 text-sky-200 transition">${esc(c.code)} · ${esc(c.name)}${p ? ` (${esc(p)})` : ''}</button>`;
            };
            const parts = [];
            if (nearby.length) {
              parts.push(`<span class="text-zinc-500">Nahe ${esc(refYm ? `${refYm[2]}/${refYm[1]}` : refDate)}:</span>` + nearby.map(renderBtn).join(''));
            }
            if (recent.length) {
              parts.push(`<span class="text-zinc-500">Zuletzt genutzt:</span>` + recent.map(renderBtn).join(''));
            }
            sugEl.innerHTML = parts.join('');
            sugEl.querySelectorAll('[data-io-pick]').forEach(btn => btn.addEventListener('click', () => {
              state.io = btn.dataset.ioPick;
              state.cc = byId(state.io)?.parent_cost_object_id || '';
              state.pc = '';
              mountPickers();
            }));
          } else {
            sugEl.classList.add('hidden');
            sugEl.innerHTML = '';
          }
        }
        const np = row.querySelector('.nc-parent');
        if (np) {
          const keep = np.value;
          np.innerHTML = '<option value="">Kostenstelle wählen (Pflicht)</option>' + this.costObjects.filter(c => c.type === 'COST_CENTER' && c.status !== 'CLOSED')
            .map(c => `<option value="${esc(c.id)}">${esc(c.code)} – ${esc(c.name)}</option>`).join('');
          np.value = keep || state.cc || '';
        }
      };
      row._refreshCo = mountPickers;
      mountPickers();
      const form = row.querySelector('.new-co');
      const q = sel => form.querySelector(sel);
      row.querySelector('.btn-new-co').addEventListener('click', () => { form.classList.toggle('hidden'); if (!form.classList.contains('hidden')) q('.nc-name').focus(); });
      q('.nc-type').addEventListener('change', () => {
        const t = q('.nc-type').value;
        const io = t === 'INTERNAL_ORDER';
        const pc = t === 'PROFIT_CENTER';
        q('.nc-parent').classList.toggle('hidden', !io);   // nur Innenaufträge haben eine Oberkostenstelle
        q('.nc-month')?.classList.toggle('hidden', !io);
        q('.nc-year')?.classList.toggle('hidden', !io);
        q('.nc-budget').classList.toggle('hidden', pc);
        q('.nc-code').disabled = io;
        q('.nc-code').placeholder = io ? 'Nummer wird automatisch vergeben' : pc ? 'Code, z. B. PC_BERUF' : 'Code, z. B. 1000-WOHNEN';
        if (io) q('.nc-code').value = '';
        if (pc) q('.nc-budget').value = '';
      });
      q('.nc-month')?.addEventListener('change', () => {
        if (q('.nc-month').value && q('.nc-year') && !q('.nc-year').value) q('.nc-year').value = String(new Date().getFullYear());
      });
      q('.nc-cancel').addEventListener('click', () => form.classList.add('hidden'));
      q('.nc-save').addEventListener('click', async () => {
        const btn = q('.nc-save');
        btn.disabled = true;
        try {
          const co = await this.createCostObject({
            type: q('.nc-type').value,
            code: q('.nc-code').value,
            name: q('.nc-name').value,
            budget: q('.nc-budget').value,
            parentId: q('.nc-parent').value,
            periodYear: q('.nc-year')?.value,
            periodMonth: q('.nc-month')?.value
          });
          // In dieser Zeile direkt auswählen, in allen Zeilen die neue Option aufnehmen
          if (co.type === 'INTERNAL_ORDER') { state.io = co.id; state.cc = co.parent_cost_object_id || ''; state.pc = ''; }
          else if (co.type === 'PROFIT_CENTER') { state.pc = co.id; state.cc = ''; state.io = ''; }
          else { state.cc = co.id; state.io = ''; state.pc = ''; }
          document.querySelectorAll('.split-row').forEach(r => r._refreshCo?.());
          form.classList.add('hidden');
          ['.nc-code', '.nc-name', '.nc-budget'].forEach(sel => { q(sel).value = ''; });
          if (q('.nc-month')) q('.nc-month').value = refYm ? String(Number(refYm[2])) : '';
          if (q('.nc-year')) q('.nc-year').value = refYm ? refYm[1] : '';
          this.onNotify(co.type === 'INTERNAL_ORDER' ? `Innenauftrag ${co.code} · ${co.name} angelegt` : `${co.type === 'PROFIT_CENTER' ? 'Profit Center' : 'Kostenstelle'} ${co.code} angelegt`);
          this.renderList(); // Filter-Dropdown der Belegliste aktualisieren
        } catch (e) {
          this.onNotify(e.message || String(e));
        } finally { btn.disabled = false; }
      });
    }

    row.querySelector('.split-amount').addEventListener('input', () => this.recalcSplitBalance());
    row.querySelector('.btn-remove-row').addEventListener('click', () => {
      if (rowsEl.children.length > 1) {
        row.remove();
        this.recalcSplitBalance();
      }
    });

    rowsEl.appendChild(row);
  }

  recalcSplitBalance() {
    const targetAbs = Math.abs(Number(this.activeBankItem.amount) || 0);
    const inputs = [...document.querySelectorAll('.split-amount')];
    const sum = inputs.reduce((acc, inp) => acc + (parseFloat(inp.value) || 0), 0);
    const diff = Number((targetAbs - sum).toFixed(2));

    const indicator = document.getElementById('split-balance-indicator');
    const saveBtn = document.getElementById('btn-save-splits');
    const nextBtn = document.getElementById('btn-save-splits-next');

    if (diff === 0 && sum > 0) {
      indicator.textContent = 'Ausgeglichen (0,00 € Rest)';
      indicator.className = 'font-mono text-xs font-semibold text-emerald-400';
      if (saveBtn) saveBtn.disabled = false;
      if (nextBtn) nextBtn.disabled = false;
    } else {
      indicator.textContent = `Differenz: ${diff.toFixed(2).replace('.', ',')} €`;
      indicator.className = 'font-mono text-xs font-semibold text-amber-400';
      if (saveBtn) saveBtn.disabled = true;
      if (nextBtn) nextBtn.disabled = true;
    }
  }

  setJournalProgress(pct, label = '') {
    const wrap = this.container?.querySelector('#journal-progress');
    if (!wrap) return;
    if (pct == null) { wrap.classList.add('hidden'); return; }
    const p = Math.max(0, Math.min(100, Math.round(pct)));
    wrap.classList.remove('hidden');
    const lbl = wrap.querySelector('#journal-progress-label');
    const pctEl = wrap.querySelector('#journal-progress-pct');
    const bar = wrap.querySelector('#journal-progress-bar');
    if (lbl && label) lbl.textContent = label;
    if (pctEl) pctEl.textContent = `${p} %`;
    if (bar) bar.style.width = `${p}%`;
  }

  setModalProgress(pct, label = '') {
    const wrap = document.getElementById('modal-progress');
    if (!wrap) return;
    if (pct == null) { wrap.classList.add('hidden'); return; }
    const p = Math.max(0, Math.min(100, Math.round(pct)));
    wrap.classList.remove('hidden');
    const lbl = document.getElementById('modal-progress-label');
    const pctEl = document.getElementById('modal-progress-pct');
    const bar = document.getElementById('modal-progress-bar');
    if (lbl && label) lbl.textContent = label;
    if (pctEl) pctEl.textContent = `${p} %`;
    if (bar) bar.style.width = `${p}%`;
  }

  triggerReturn() {
    const info = this.returnTo;
    this.returnTo = null;
    document.getElementById('doc-modal')?.classList.add('hidden');
    if (info?.onReturn) info.onReturn();
  }

  bindModalEvents() {
    document.getElementById('btn-modal-return')?.addEventListener('click', () => {
      this.triggerReturn();
    });
    document.getElementById('btn-modal-prev')?.addEventListener('click', () => {
      this.navigateModal(-1);
    });
    document.getElementById('btn-modal-next')?.addEventListener('click', () => {
      this.navigateModal(1);
    });
    document.getElementById('btn-close-modal')?.addEventListener('click', () => {
      document.getElementById('doc-modal').classList.add('hidden');
    });

    document.getElementById('btn-add-split')?.addEventListener('click', () => {
      const targetAbs = Math.abs(Number(this.activeBankItem.amount) || 0);
      const currentSum = [...document.querySelectorAll('.split-amount')]
        .reduce((acc, inp) => acc + (parseFloat(inp.value) || 0), 0);
      const rest = Math.max(0, Number((targetAbs - currentSum).toFixed(2)));
      const summaryIds = this.getSummaryIds();
      const fallbackAcc = this.accounts.find(a => a.id === '4200' && !summaryIds.has(a.id))?.id || this.accounts.find(a => !summaryIds.has(a.id))?.id || '4990';
      this.appendSplitRow(fallbackAcc, rest, '');
      this.recalcSplitBalance();
    });

    document.getElementById('btn-save-doc-notes')?.addEventListener('click', async () => {
      const btn = document.getElementById('btn-save-doc-notes');
      const notesEl = document.getElementById('modal-doc-notes');
      if (!btn || btn.disabled || !this.activeDoc) return;
      btn.disabled = true;
      try {
        const val = notesEl?.value.trim() || '';
        const ok = await this.ledger.updateDocumentNotes(this.activeDoc.id, val);
        if (!ok) {
          this.hasNotesColumn = false;
          document.getElementById('modal-notes-wrap')?.classList.add('hidden');
          this.onNotify('Belegnotiz nicht gespeichert (Migration supabase/doc-notes.sql noch nicht eingespielt).');
          return;
        }
        this.activeDoc.notes = val || null;
        this.renderRowsOnly();
        this.onNotify(val ? 'Belegnotiz gespeichert.' : 'Belegnotiz entfernt.');
      } catch (e) {
        this.onNotify('Notiz speichern fehlgeschlagen: ' + (e.message || e));
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('btn-reverse-only')?.addEventListener('click', async () => {
      if (!await confirmDialog({ title: 'Beleg stornieren?', message: 'Der Beleg wird storniert und zählt danach in keiner Auswertung mehr. Der Vorgang bleibt als Storno nachvollziehbar.', confirmLabel: 'Stornieren', danger: true })) return;
      const revBtn = document.getElementById('btn-reverse-only');
      const saveBtn = document.getElementById('btn-save-splits');
      if (revBtn) revBtn.disabled = true;
      if (saveBtn) saveBtn.disabled = true;
      try {
        this.setModalProgress(35, 'Beleg wird storniert…');
        const snap = this.snapshotDoc(this.activeDoc);
        await this.ledger.reverseDocument(this.activeDoc.id);
        this.selectedDocIds.delete(String(this.activeDoc.id));
        if (snap) this.pushUndo({ label: 'Beleg storniert', recreateDocs: [snap] });
        this.setModalProgress(75, 'Belege werden aktualisiert…');
        await this.refresh();
        this.setModalProgress(100, 'Fertig.');
        document.getElementById('doc-modal').classList.add('hidden');
        this.setModalProgress(null);
        this.onNotify('Beleg storniert.');
      } catch (e) {
        this.setModalProgress(null);
        if (revBtn) revBtn.disabled = false;
        if (saveBtn) saveBtn.disabled = false;
        this.onNotify('Storno fehlgeschlagen: ' + (e.message || e));
      }
    });

    document.getElementById('btn-save-splits')?.addEventListener('click', () => {
      this.saveModalSplits(false);
    });
    document.getElementById('btn-save-splits-next')?.addEventListener('click', () => {
      this.saveModalSplits(true);
    });
  }

  async saveModalSplits(goNext = false) {
    if (this._savingModal) return;
    const saveBtn = document.getElementById('btn-save-splits');
    const nextBtn = document.getElementById('btn-save-splits-next');
    const triggerBtn = goNext ? nextBtn : saveBtn;
    if (!triggerBtn || triggerBtn.disabled || !this.activeDoc) return;
    this._savingModal = true;
    if (saveBtn) saveBtn.disabled = true;
    if (nextBtn) nextBtn.disabled = true;
    try {
      const bankAmt = Number(this.activeBankItem.amount) || 0;
      const sign = bankAmt < 0 ? 1 : -1;

      const splits = [...document.querySelectorAll('.split-row')].map(row => ({
        account_id: row.querySelector('.split-account').value,
        amount: sign * Math.abs(parseFloat(row.querySelector('.split-amount').value)),
        description: row.querySelector('.split-note').value.trim(),
        // Innenauftrag hat Vorrang (Kostenstelle ergibt sich über parent_cost_object_id), sonst Kostenstelle oder Profit Center
        cost_object_id: row.querySelector('.split-io')?.value || row.querySelector('.split-cc')?.value || row.querySelector('.split-pc')?.value || null,
        accrual_months: Math.max(1, parseInt(row.querySelector('.split-accrual')?.value, 10) || 1)
      }));

      if (splits.some(sp => !sp.account_id)) {
        this.onNotify('Bitte für jede Position ein Konto wählen.');
        this.recalcSplitBalance();
        return;
      }

      if (document.getElementById('chk-save-merchant-rule').checked && this.activeDoc.fin_merchants?.id && splits.length === 1) {
        this.setModalProgress(15, 'Händler-Standard speichern…');
        await this.sb
          .from('fin_merchants')
          .update({ default_account_id: splits[0].account_id })
          .eq('id', this.activeDoc.fin_merchants.id);
        if (this.coAvailable && this.hasCoColumn) {
          const manualRules = this.hasRules ? this.rules.filter(r => r.source === 'manual') : [];
          const manualRule = window.FinRules && manualRules.length
            ? window.FinRules.suggest(`${this.activeDoc.fin_merchants?.name || ''} ${splits[0].description || ''}`, manualRules)
            : null;
          const defaultCo = manualRule?.manual_cost_object ? null : (splits[0].cost_object_id || null);
          // Kontierung gehört zur gemerkten Zuordnung (leer = Standard entfernen)
          const { error: coErr } = await this.sb.from('fin_merchants')
            .update({ default_cost_object_id: defaultCo })
            .eq('id', this.activeDoc.fin_merchants.id);
          if (coErr) this.onNotify('Standard-Kontierung nicht gespeichert (CO-Migration eingespielt?): ' + coErr.message);
        }
      }

      const bookedDocId = this.activeDoc.id;
      const prevDocs = goNext && !this.ppPending ? this.getNavigableDocs() : [];
      const prevIdx = prevDocs.findIndex(d => String(d.id) === String(bookedDocId));
      const nextDocId = (prevIdx >= 0 && prevIdx + 1 < prevDocs.length) ? String(prevDocs[prevIdx + 1].id) : null;
      const docNotes = document.getElementById('modal-doc-notes')?.value.trim() || '';
      const snap = this.snapshotDoc(this.activeDoc, bookedDocId);
      this.setModalProgress(35, 'Beleg wird umgebucht…');
      const newDocId = await this.ledger.reclassifyOrSplitDocument(
        bookedDocId,
        this.activeBankItem.account_id,
        bankAmt,
        splits,
        { notes: docNotes }
      );
      this.recordRecentInternalOrders(splits.map(sp => sp.cost_object_id));
      if (snap) {
        this.pushUndo({
          label: 'Beleg umgebucht',
          reverseDocIds: newDocId ? [newDocId] : [],
          recreateDocs: [snap]
        });
      }

      this.activeDoc = null;
      if (this.ppPending && this.ppResult) {
        this.setModalProgress(65, 'Stichwortregeln aktualisieren…');
        // Aus der bestätigten Aufteilung lernen (best effort, die Buchung steht bereits)
        try {
          const learnRows = new Map();
          for (const sp of splits) {
            if (!sp.account_id || sp.account_id === '4990' || !window.FinRules) continue;
            for (const r of window.FinRules.learn(sp.description, sp.account_id, this.rules)) learnRows.set(r.keyword + '|' + r.account_id, r);
          }
          await this.saveRuleRows([...learnRows.values()]);
        } catch (e) { console.warn('Regeln lernen fehlgeschlagen:', e); }
      }
      if (this.ppResult) {
        this.ppResult.matches = this.ppResult.matches.filter(x => x.doc.id !== bookedDocId);
      }
      const wasPpPending = !!this.ppPending;
      this.ppPending = null;
      this.setModalProgress(80, 'Belege werden aktualisiert…');
      await this.refresh();
      this.setModalProgress(100, 'Fertig.');
      if (goNext && (nextDocId || prevIdx >= 0)) {
        const navDocs = this.getNavigableDocs();
        const nextDoc = (nextDocId && navDocs.find(d => String(d.id) === nextDocId))
          || (prevIdx >= 0 && prevIdx < navDocs.length ? navDocs[prevIdx] : null);
        if (nextDoc && String(nextDoc.id) !== String(newDocId)) {
          this.openModal(nextDoc);
          this.onNotify('Beleg umgebucht.');
          return;
        }
      }
      document.getElementById('doc-modal').classList.add('hidden');
      this.setModalProgress(null);
      this.onNotify('Beleg umgebucht.');
    } catch (e) {
      this.setModalProgress(null);
      if (/^Beleg gebucht|^Beleg wurde bereits storniert|^Beleg wird bereits umgebucht/i.test(e.message || '')) {
        const staleDocId = this.activeDoc?.id;
        document.getElementById('doc-modal').classList.add('hidden');
        this.activeDoc = null;
        this.ppPending = null;
        if (this.ppResult && staleDocId) {
          this.ppResult.matches = this.ppResult.matches.filter(x => x.doc.id !== staleDocId);
        }
        this.onNotify(e.message);
        await this.refresh();
        return;
      }
      this.onNotify('Buchen fehlgeschlagen: ' + (e.message || e));
      this.recalcSplitBalance();
    } finally {
      this._savingModal = false;
    }
  }
}