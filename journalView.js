// journalView.js – Buchungsjournal & Split-Editor für Stash
import { confirmDialog } from './confirmDialog.js?v=20261231-008';
import { makePicker } from './picker.js?v=20261231-008';
import { loadDetailFile, renderDetailPanel, mountDetailBatchBar, applyDetailBatch, rematchDetailResult } from './journalDetailMatcher.js?v=20261231-008';
import { loadRules as loadRulesImpl, saveRuleRows as saveRuleRowsImpl, renderRulesPanel as renderRulesPanelImpl, bindRulesPanel as bindRulesPanelImpl } from './journalRulesPanel.js?v=20261231-008';
import { checkDuplicates as checkDuplicatesImpl, reverseDuplicateIds as reverseDuplicateIdsImpl, closeDedupeModal as closeDedupeModalImpl, getDedupeGroupFlags as getDedupeGroupFlagsImpl, getFilteredDedupeGroups as getFilteredDedupeGroupsImpl, updateDedupeProgress as updateDedupeProgressImpl, renderDedupeModal as renderDedupeModalImpl } from './journalDedupeModal.js?v=20261231-008';
import { loadMassMerchants as loadMassMerchantsImpl, fetchMassItems as fetchMassItemsImpl, mountMassPanel as mountMassPanelImpl } from './journalMassPanel.js?v=20261231-008';
import { openModal as openModalImpl, getNavigableDocs as getNavigableDocsImpl, updateModalNav as updateModalNavImpl, navigateModal as navigateModalImpl, ensureHistoryIndex as ensureHistoryIndexImpl, showModalSuggestion as showModalSuggestionImpl, loadReceiptLines as loadReceiptLinesImpl, appendSplitRow as appendSplitRowImpl, recalcSplitBalance as recalcSplitBalanceImpl, setModalProgress as setModalProgressImpl, triggerReturn as triggerReturnImpl, bindModalEvents as bindModalEventsImpl, saveModalSplits as saveModalSplitsImpl, bindRowSplitDelegation } from './journalSplitModal.js?v=20261231-008';
import { openDepositModal } from './depositModal.js?v=20261231-008';
import { openOpenItemsModal } from './journalOpenItemsModal.js?v=20261231-008';
import { openDmsPreviewModal, flushDmsQueue } from './dms.js?v=20261231-008';
import { openManualBookingModal, buildManualPrefillFromDoc } from './manualBookingModal.js?v=20261231-008';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function isExpenseAccount(accountNumber) {
  return String(accountNumber || '').trim().startsWith('4');
}

const FILTER_STORAGE_KEY = 'stash_journal_visible_filters_v2';
const FILTERS_OPEN_STORAGE_KEY = 'stash_journal_filters_open';
const COLUMN_STORAGE_KEY = 'stash_journal_columns_v1';
const DOC_TYPES_STORAGE_KEY = 'stash_journal_doc_types';
const LOAD_LIMIT_STORAGE_KEY = 'stash_journal_load_limit_v1';
const GROUP_STORAGE_KEY = 'stash_journal_group_by_v1';
const COLLAPSED_GROUPS_STORAGE_KEY = 'stash_journal_collapsed_groups_v1';
const MONTH_NAMES_DE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const RECENT_IO_STORAGE_KEY = 'stash_recent_internal_orders_v1';
const RECENT_IO_LIMIT = 15;
const VALID_LOAD_LIMITS = new Set(['300', '1000', '3000', 'all']);
const RENDER_CHUNK_SIZE = 150;
const MULTI_FILTER_KEYS = new Set(['creditor', 'account', 'category', 'accountClass', 'costCenter', 'internalOrder', 'profitCenter', 'year']);
const DEFAULT_VISIBLE_FILTERS = ['creditor', 'purpose', 'amount', 'category', 'accountClass', 'costCenter', 'internalOrder', 'profitCenter', 'year', 'dateFrom', 'dateTo'];
const FILTER_DEFS = [
  { key: 'creditor', label: 'Geschäftspartner' },
  { key: 'purpose', label: 'Verwendungszweck' },
  { key: 'amount', label: 'Betrag' },
  { key: 'account', label: 'Konto' },
  { key: 'category', label: 'Sachkonto' },
  { key: 'accountClass', label: 'Kontoart' },
  { key: 'costCenter', label: 'Kostenstelle' },
  { key: 'internalOrder', label: 'Innenauftrag' },
  { key: 'profitCenter', label: 'Profit Center' },
  { key: 'year', label: 'Jahr' },
  { key: 'dateFrom', label: 'Datum von' },
  { key: 'dateTo', label: 'Datum bis' }
];

const JOURNAL_COLUMNS = [
  {
    id: 'select',
    label: 'Auswahl',
    defaultVisible: true,
    locked: true,
    align: 'center',
    width: '2.25rem',
    renderCell: (e) => `<label data-select-col class="doc-select-wrap select-none inline-flex items-center justify-center ${e.isReversed ? 'cursor-not-allowed' : 'cursor-pointer'}" title="${e.isReversed ? 'Bereits storniert' : 'Beleg auswählen (Shift+Klick für Bereich)'}">
      <input type="checkbox" data-doc-id="${esc(e.doc.id)}" ${e.isReversed ? 'disabled' : ''} ${e.isSelected ? 'checked' : ''} class="doc-select rounded border-zinc-600 bg-zinc-950 text-emerald-500 focus:ring-0 ${e.isReversed ? 'opacity-30 cursor-not-allowed' : 'cursor-pointer'}">
    </label>`
  },
  {
    id: 'doc_no',
    label: 'Belegnr.',
    defaultVisible: true,
    locked: false,
    align: 'left',
    width: '6.75rem',
    renderCell: (e) => `<div class="flex items-center gap-1 min-w-0 overflow-hidden">${e.docNumBadgeDesktop}</div>`
  },
  {
    id: 'date',
    label: 'Datum',
    defaultVisible: true,
    locked: false,
    align: 'left',
    width: '6.25rem',
    renderCell: (e) => `<span class="block text-xs font-mono text-zinc-400 whitespace-nowrap truncate"${e.dateTitle}>${esc(e.displayDate)}</span>`
  },
  {
    id: 'account',
    label: 'Konto',
    defaultVisible: true,
    locked: false,
    align: 'left',
    width: '11%',
    renderCell: (e) => `<span class="block text-xs text-zinc-400 whitespace-nowrap truncate" title="${esc(e.bankFullName)}">${esc(e.bankShort)}</span>`
  },
  {
    id: 'partner',
    label: 'Geschäftspartner',
    defaultVisible: true,
    locked: false,
    align: 'left',
    width: '16%',
    renderCell: (e) => `<div class="min-w-0 overflow-hidden" title="${esc(e.creditor || 'Geschäftspartner unbekannt')}"><span class="block text-sm font-semibold whitespace-nowrap truncate ${e.creditor ? 'text-white' : 'text-amber-300'}">${esc(e.creditor || 'Geschäftspartner unbekannt')}</span></div>`
  },
  {
    id: 'purpose',
    label: 'Verwendungszweck',
    defaultVisible: true,
    locked: false,
    align: 'left',
    width: 'auto',
    renderCell: (e) => `<div class="journal-desktop-purpose-cell">${e.descPurpose ? `<span class="flex-1 min-w-0 truncate text-xs text-zinc-400" title="${esc(e.descTitle)}">${esc(e.descPurpose)}</span>` : '<span class="flex-1 min-w-0"></span>'}${e.desktopBadgesHtml}</div>`
  },
  {
    id: 'offset_account',
    label: 'Gegenkonto',
    defaultVisible: true,
    locked: false,
    align: 'right',
    width: '18%',
    renderCell: (e) => `<div class="journal-desktop-counter-cell">${e.categoryBadges}</div>`
  },
  {
    id: 'cost_center',
    label: 'Kostenstelle',
    defaultVisible: false,
    locked: false,
    align: 'left',
    width: '9.5rem',
    renderCell: (e) => e.costCenterText
      ? `<span class="inline-flex items-center max-w-full px-1.5 py-0.5 rounded text-[11px] border bg-sky-500/10 text-sky-300 border-sky-500/30 whitespace-nowrap overflow-hidden" title="${esc(e.costCenterText)}"><span class="truncate">${esc(e.costCenterText)}</span></span>`
      : '<span class="text-xs text-zinc-600">—</span>'
  },
  {
    id: 'internal_order',
    label: 'Innenauftrag',
    defaultVisible: false,
    locked: false,
    align: 'left',
    width: '13.5rem',
    renderCell: (e) => e.internalOrderText
      ? `<span class="inline-flex items-center max-w-full px-1.5 py-0.5 rounded text-[11px] border bg-sky-500/10 text-sky-300 border-sky-500/30 whitespace-nowrap overflow-hidden" title="${esc(e.internalOrderText)}"><span class="truncate">${esc(e.internalOrderText)}</span></span>`
      : '<span class="text-xs text-zinc-600">—</span>'
  },
  {
    id: 'profit_center',
    label: 'Profit Center',
    defaultVisible: false,
    locked: false,
    align: 'left',
    width: '9.5rem',
    renderCell: (e) => e.profitCenterText
      ? `<span class="inline-flex items-center max-w-full px-1.5 py-0.5 rounded text-[11px] border bg-violet-500/10 text-violet-300 border-violet-500/30 whitespace-nowrap overflow-hidden" title="${esc(e.profitCenterText)}"><span class="truncate">${esc(e.profitCenterText)}</span></span>`
      : '<span class="text-xs text-zinc-600">—</span>'
  },
  {
    id: 'note_text',
    label: 'Notiz-Text',
    defaultVisible: false,
    locked: false,
    align: 'left',
    width: '14%',
    renderCell: (e) => e.docNote
      ? `<span class="block text-xs text-sky-300/90 truncate" title="${esc(e.docNote)}">${esc(e.docNote)}</span>`
      : '<span class="text-xs text-zinc-600">—</span>'
  },
  {
    id: 'amount',
    label: 'Betrag',
    defaultVisible: true,
    locked: true,
    align: 'right',
    width: '7rem',
    renderCell: (e) => `<span class="block font-mono text-sm font-semibold text-right tabular-nums whitespace-nowrap pr-1 ${e.amountColor}">${e.amountText}</span>`
  }
];

export class JournalController {
  constructor(supabase, ledgerService, onNotify = null) {
    this.sb = supabase;
    this.ledger = ledgerService;
    this.onNotify = onNotify || ((msg) => console.log(msg));
    this.accounts = [];
    this.rawDocuments = [];
    this.documents = [];
    this.lineItems = [];
    this.positionViewMode = 'auto'; // 'auto' | 'docs' | 'positions'
    this._lastHasPositionFilter = false;
    this._lastLineFilters = null;
    this.activeDoc = null;
    this.filterMode = 'active'; // 'active' | 'unassigned' | 'all'
    this.loadedWithReversed = false;
    this.loadLimit = this.loadLoadLimit(); // '300' | '1000' | '3000' | 'all'
    this.renderLimit = RENDER_CHUNK_SIZE;
    this.filters = this.emptyFilters();
    this.filterSource = 'manual'; // 'manual' | 'ai' | 'mixed'
    this.aiFilterMeta = null;     // { expandedAccounts: [{ root, children }], includeChildren: boolean } | null
    this.pendingAiFilter = null;  // { patch, source } falls Tab noch nicht initialisiert
    this.visibleFilters = this.loadVisibleFilters();
    this.columnConfig = this.loadColumnConfig();
    this.filterConfigOpen = false;
    this.filtersOpen = this.loadFiltersOpen();
    this.actionsMenuOpen = false;
    this.expandedMobileDocs = new Set();
    this.groupBy = this.loadGroupBy();
    this.recentIoIds = this.loadRecentIoIds();
    this.collapsedGroups = this.loadCollapsedGroups();
    this._renderedGroupDocIds = new Map();
    this.hasMoreDocs = false;
    this.loadingAll = false;
    this.globalUnassignedCount = null;
    this.fetchToken = 0;
    this._activeRefreshPromise = null;
    this.costObjects = [];          // fin_cost_objects (leer, solange die Tabelle fehlt)
    this.equipment = [];            // fin_assets (aktive Equipments / Kfz, leer bei Offline/fehlender Migration)
    this.equipmentAvailable = false;
    this.hasEquipmentColumn = true; // false, falls fin_document_items.equipment_id noch nicht existiert
    this.mass = { open: false, merchants: null, merchantIds: [], sourceAccountIds: [], purposeFilter: '', dateFrom: '', dateTo: '', accountId: '', coId: '', accrual: 1, overwrite: false, setDefault: false, preview: null, token: 0 };
    this.coAvailable = false;       // true, sobald fin_cost_objects lesbar ist (auch ohne Einträge)
    this.hasCoColumn = true;        // false, falls fin_document_items.cost_object_id noch nicht existiert
    this.hasClearingIdColumn = true; // false, falls fin_document_items.clearing_id noch nicht existiert
    this.hasNotesColumn = true;     // false, falls fin_documents.notes noch nicht existiert
    this.hasDmsColumn = true;       // false, falls fin_documents.dms_ref noch nicht existiert
    this.hasUpdatedAtColumn = true; // false, falls fin_documents.updated_at noch nicht existiert
    this.hasDocLinksTable = true;   // false, falls document_links noch nicht existiert
    this.hasVersionColumns = true;  // false, falls Versions-/Idempotenz-Spalten noch nicht existieren
    this.hasDocNumberColumn = true; // false, falls fin_documents.doc_number noch nicht existiert
    this.hasReversalMetaColumns = true; // false, falls reversal_of_id/is_reversed/reversal_reason noch nicht existieren
    this.reversalIndex = { byId: new Map(), stByOrigId: new Map(), origByStId: new Map() };
    this.hasDocTypeColumn = true;   // false, falls fin_documents.doc_type noch nicht existiert
    this.activeDocTypes = this.loadActiveDocTypes(); // Multi-Select Set (leer = Alle)
    this.deepLinkDocTypesBypass = false; // Temporärer Vorrang bei ?doc=... Deep-Link
    this.pendingDocQuery = null;    // Deep-Link-Query (?doc=1042)
    this.docTypeCounts = {};        // Live-Counter je Belegart im geladenen Zeitraum
    this.ppResult = null;           // PayPal-/Amazon-Abgleich: { label, matches: [{ payment, doc, ambiguous }], unmatched, skipped, foreignCurrency }
    this.ppBatch = { selected: new Set(), accountId: '', coId: '', accrual: 1, busy: false };
    this.dedupe = null;             // Dublettenprüfung: { groups, keepByGroup, reversing } | null
    this.openItems = null;          // Offene Postenliste Modal state | null
    this.clearingLinks = [];        // fin_clearing_links (1:1 / n:1 Verrechnung)
    this.clearingIndex = null;
    this.expandedClearingGroups = new Set();
    this.clearingGroupFilter = null;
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
    this.onOpenImportCoverage = null;
    this.bulkCoId = '';
    this.undoStack = [];
    this._undoing = false;
    this.pendingDocId = null;
    this.pendingFilters = null;
    this.returnTo = null;
    this.returnToOpenItems = null;
    this._onKeydown = null;
    this._isManualRefreshing = false;
    this._mobileSheetDocId = null;
    this.bindModalEvents();
    if (typeof document !== 'undefined') {
      document.addEventListener('click', (e) => {
        if (this.filterConfigOpen && !this._suppressPopoverClose && !e.target.closest('#filter-config-wrap')) {
          this.closeFilterConfigPopover();
        }
        if (this.actionsMenuOpen && !e.target.closest('#actions-menu-wrap')) {
          this.actionsMenuOpen = false;
          this.container?.querySelector('#actions-menu-popover')?.classList.add('hidden');
        }
      });
    }
  }

  attachKeydownListener() {
    if (typeof document === 'undefined') return;
    if (this._onKeydown) return;
    this._onKeydown = (e) => {
      const rawKey = typeof e?.key === 'string' ? e.key : '';
      if (!rawKey) return;
      const modal = document.getElementById('doc-modal');
      const modalOpen = modal && !modal.classList.contains('hidden');
      const mobileSheet = document.getElementById('journal-mobile-sheet');
      const mobileSheetOpen = mobileSheet && !mobileSheet.classList.contains('hidden');
      if (mobileSheetOpen && e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        this.closeMobileDetailSheet();
        return;
      }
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
      const anyOverlayOpen = modalOpen || mobileSheetOpen
        || Boolean(document.querySelector('dialog[open], [role="alertdialog"]'))
        || ['manual-booking-modal', 'deposit-modal', 'open-items-modal', 'capture-hub-modal', 'more-sheet-modal']
          .some(id => { const el = document.getElementById(id); return el && !el.classList.contains('hidden'); });
      const journalVisible = this.container && this.container.offsetParent !== null;
      if (!journalVisible) return;
      if (!anyOverlayOpen && e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const el = document.activeElement;
        const tag = el?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && !el?.isContentEditable) {
          const searchEl = this.container?.querySelector('#f-doc-search');
          if (searchEl) {
            e.preventDefault();
            searchEl.focus();
            if (typeof searchEl.select === 'function') searchEl.select();
            return;
          }
        }
      }
      if (!anyOverlayOpen && rawKey.toLowerCase() === 'r' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const el = document.activeElement;
        const tag = el?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && !el?.isContentEditable) {
          const isDesktop = typeof window !== 'undefined' && window.matchMedia
            ? window.matchMedia('(min-width: 768px)').matches
            : false;
          if (isDesktop && !this._isManualRefreshing) {
            e.preventDefault();
            this.triggerManualRefresh();
            return;
          }
        }
      }
      if (this.filterConfigOpen && e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        this.closeFilterConfigPopover();
        return;
      }
      if (!anyOverlayOpen && e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const searchEl = this.container?.querySelector('#f-doc-search');
        if (searchEl) {
          if (searchEl.value || this.filters.textQuery) {
            e.preventDefault();
            searchEl.value = '';
            this.filters.textQuery = '';
            this.deepLinkDocTypesBypass = false;
            this.applyFilters(true);
            this.updateDocSearchClearUi();
            return;
          }
          if (document.activeElement === searchEl) {
            e.preventDefault();
            searchEl.blur();
            return;
          }
        }
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && rawKey.toLowerCase() === 'z') {
        const tag = document.activeElement?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return;
        if (anyOverlayOpen || !this.undoStack.length || this._undoing) return;
        e.preventDefault();
        this.undoLastAction().catch(err => this.onNotify('Rückgängig fehlgeschlagen: ' + (err.message || err)));
      }
    };
    document.addEventListener('keydown', this._onKeydown);
  }

  detachKeydownListener() {
    if (typeof document !== 'undefined' && this._onKeydown) {
      document.removeEventListener('keydown', this._onKeydown);
      this._onKeydown = null;
    }
    this.closeMobileDetailSheet();
  }

  updateRefreshButtonUi() {
    const btn = this.container?.querySelector('#btn-journal-refresh');
    if (!btn) return;
    btn.disabled = Boolean(this._isManualRefreshing);
    btn.setAttribute('aria-busy', this._isManualRefreshing ? 'true' : 'false');
    const icon = btn.querySelector('.journal-refresh-icon');
    if (icon) icon.classList.toggle('journal-spin', Boolean(this._isManualRefreshing));
  }

  async triggerManualRefresh() {
    if (this._isManualRefreshing) return;
    this._isManualRefreshing = true;
    this.updateRefreshButtonUi();
    try {
      await this.refresh();
    } catch (err) {
      this.onNotify('Auffrischen fehlgeschlagen: ' + (err?.message || err));
    } finally {
      this._isManualRefreshing = false;
      this.updateRefreshButtonUi();
    }
  }

  getDocTypeKeys() {
    return window.FinParse?.DOC_TYPE_KEYS || ['BK', 'RE', 'ST', 'MA', 'AB', 'UM'];
  }

  loadActiveDocTypes() {
    const valid = new Set(this.getDocTypeKeys());
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(DOC_TYPES_STORAGE_KEY) : null;
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          return new Set(arr.map(v => String(v || '').trim().toUpperCase()).filter(v => valid.has(v)));
        }
      }
    } catch (_) {}
    return new Set();
  }

  saveActiveDocTypes() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(DOC_TYPES_STORAGE_KEY, JSON.stringify([...this.activeDocTypes]));
      }
    } catch (_) {}
  }

  getEffectiveDocTypes() {
    if (this.deepLinkDocTypesBypass) return new Set();
    return this.activeDocTypes;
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

  loadFiltersOpen() {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(FILTERS_OPEN_STORAGE_KEY) : null;
      return raw === '1' || raw === 'true';
    } catch (_) {}
    return false;
  }

  saveFiltersOpen() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(FILTERS_OPEN_STORAGE_KEY, this.filtersOpen ? '1' : '0');
      }
    } catch (_) {}
  }

  toggleFiltersPanel() {
    this.filtersOpen = !this.filtersOpen;
    if (!this.filtersOpen && this.filterConfigOpen) {
      this.closeFilterConfigPopover();
    }
    this.saveFiltersOpen();
    const bar = this.container?.querySelector('#journal-filter-bar');
    if (bar) {
      const card = bar.firstElementChild;
      if (card) card.classList.toggle('hidden', !this.filtersOpen);
    }
    this.updateFilterToggleAndChipsUi();
  }

  getDefaultColumnConfig() {
    return JOURNAL_COLUMNS.map(col => ({ id: col.id, visible: col.locked ? true : Boolean(col.defaultVisible) }));
  }

  loadColumnConfig() {
    const byId = new Map(JOURNAL_COLUMNS.map(c => [c.id, c]));
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(COLUMN_STORAGE_KEY) : null;
      if (!raw) return this.getDefaultColumnConfig();
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return this.getDefaultColumnConfig();
      const seen = new Set();
      const merged = [];
      for (const item of parsed) {
        if (!item || typeof item.id !== 'string') continue;
        const def = byId.get(item.id);
        if (!def || seen.has(item.id)) continue;
        seen.add(item.id);
        merged.push({
          id: def.id,
          visible: def.locked ? true : Boolean(item.visible)
        });
      }
      const missing = JOURNAL_COLUMNS
        .filter(c => !seen.has(c.id))
        .map(c => ({ id: c.id, visible: c.locked ? true : Boolean(c.defaultVisible) }));
      if (missing.length) {
        const amountIdx = merged.findIndex(c => c.id === 'amount');
        if (amountIdx >= 0) merged.splice(amountIdx, 0, ...missing);
        else merged.push(...missing);
      }
      // `select` bleibt immer fixiert ganz links
      const selIdx = merged.findIndex(c => c.id === 'select');
      if (selIdx > 0) {
        const [sel] = merged.splice(selIdx, 1);
        merged.unshift(sel);
      }
      return merged.length ? merged : this.getDefaultColumnConfig();
    } catch (_) {
      return this.getDefaultColumnConfig();
    }
  }

  saveColumnConfig() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(COLUMN_STORAGE_KEY, JSON.stringify(this.columnConfig));
      }
    } catch (_) {}
  }

  getVisibleColumns() {
    const byId = new Map(JOURNAL_COLUMNS.map(c => [c.id, c]));
    return (this.columnConfig || [])
      .map(entry => {
        const def = byId.get(entry.id);
        if (!def) return null;
        return (def.locked || entry.visible) ? def : null;
      })
      .filter(Boolean);
  }

  closeFilterConfigPopover() {
    this.filterConfigOpen = false;
    this.container?.querySelector('#filter-config-popover')?.classList.add('hidden');
    const hasGrp = this.groupBy.length > 0;
    const gearBtn = this.container?.querySelector('#btn-filter-config');
    if (gearBtn) {
      gearBtn.classList.toggle('border-emerald-500/60', hasGrp);
      gearBtn.classList.toggle('border-emerald-500', false);
      gearBtn.classList.toggle('text-emerald-300', hasGrp);
      gearBtn.classList.toggle('border-zinc-700', !hasGrp);
      gearBtn.classList.toggle('text-zinc-300', !hasGrp);
    }
  }

  renderColumnConfigPopover() {
    const byId = new Map(JOURNAL_COLUMNS.map(c => [c.id, c]));
    const rows = (this.columnConfig || []).map((entry, idx, arr) => {
      const def = byId.get(entry.id);
      if (!def) return '';
      const checked = def.locked || entry.visible;
      return `
        <div class="flex items-center justify-between gap-2 px-1.5 py-1 rounded hover:bg-zinc-800/70 text-xs text-zinc-200">
          <label class="flex items-center gap-2 min-w-0 flex-1 ${def.locked ? 'cursor-not-allowed opacity-80' : 'cursor-pointer'}">
            <input type="checkbox" data-col-toggle="${esc(def.id)}" ${checked ? 'checked' : ''} ${def.locked ? 'disabled' : ''} class="rounded border-zinc-600 bg-zinc-950 text-emerald-500 focus:ring-0 disabled:opacity-50 disabled:cursor-not-allowed">
            <span class="truncate">${esc(def.label)}</span>
            ${def.locked ? '<span class="text-[10px] text-zinc-500 shrink-0" title="Gesperrte Spalte">🔒</span>' : ''}
          </label>
          <div class="flex items-center gap-0.5 shrink-0">
            <button type="button" data-col-move="-1" data-col-idx="${idx}" ${def.id === 'select' || idx <= 1 ? 'disabled' : ''} title="Nach oben" aria-label="${esc(def.label)} nach oben" class="px-1 py-0.5 rounded text-[10px] text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700 disabled:opacity-25 disabled:cursor-not-allowed leading-none">▲</button>
            <button type="button" data-col-move="1" data-col-idx="${idx}" ${def.id === 'select' || idx === arr.length - 1 ? 'disabled' : ''} title="Nach unten" aria-label="${esc(def.label)} nach unten" class="px-1 py-0.5 rounded text-[10px] text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700 disabled:opacity-25 disabled:cursor-not-allowed leading-none">▼</button>
          </div>
        </div>
      `;
    }).join('');
    return `
      <div class="p-2.5 border-t border-zinc-800">
        <div class="flex items-center justify-between mb-2">
          <span class="text-[11px] uppercase tracking-wide text-zinc-400 font-medium">Spalten (Desktop)</span>
        </div>
        <div class="space-y-0.5 max-h-56 overflow-y-auto">${rows}</div>
        <div class="mt-2 pt-2 border-t border-zinc-800/80 flex justify-end">
          <button id="btn-columns-reset" type="button" class="text-[11px] text-emerald-400 hover:text-emerald-300 font-medium">Standard wiederherstellen</button>
        </div>
      </div>
    `;
  }

  bindColumnConfigPopover() {
    const sec = this.container?.querySelector('#column-config-section');
    if (!sec) return;
    const refresh = () => {
      this.saveColumnConfig();
      sec.innerHTML = this.renderColumnConfigPopover();
      this.bindColumnConfigPopover();
      this.refreshDesktopTable();
    };
    sec.querySelectorAll('[data-col-toggle]').forEach(cb => {
      cb.addEventListener('change', (e) => {
        e.stopPropagation();
        const id = cb.dataset.colToggle;
        const def = JOURNAL_COLUMNS.find(c => c.id === id);
        if (!def || def.locked) return;
        this.columnConfig = this.columnConfig.map(item =>
          item.id === id ? { ...item, visible: cb.checked } : item
        );
        refresh();
      });
    });
    sec.querySelectorAll('[data-col-move]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = Number(btn.dataset.colIdx);
        const dir = Number(btn.dataset.colMove);
        const target = idx + dir;
        if (idx === 0 || target < 1 || target >= this.columnConfig.length) return;
        const next = [...this.columnConfig];
        [next[idx], next[target]] = [next[target], next[idx]];
        this.columnConfig = next;
        refresh();
      });
    });
    sec.querySelector('#btn-columns-reset')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.columnConfig = this.getDefaultColumnConfig();
      refresh();
    });
  }

  reorderColumn(fromId, toId, placeAfter = false) {
    if (!fromId || !toId || fromId === toId) return false;
    if (fromId === 'select' || toId === 'select') return false;
    const next = [...this.columnConfig];
    const fromIdx = next.findIndex(c => c.id === fromId);
    const toIdx = next.findIndex(c => c.id === toId);
    if (fromIdx === -1 || toIdx === -1) return false;
    const [moved] = next.splice(fromIdx, 1);
    const targetAfterRemoval = next.findIndex(c => c.id === toId);
    let insertIdx = placeAfter ? targetAfterRemoval + 1 : targetAfterRemoval;
    if (next[0]?.id === 'select' && insertIdx < 1) insertIdx = 1;
    next.splice(insertIdx, 0, moved);
    if (next.every((c, i) => c.id === this.columnConfig[i]?.id)) return false;
    this.columnConfig = next;
    this.saveColumnConfig();
    const sec = this.container?.querySelector('#column-config-section');
    if (sec) {
      sec.innerHTML = this.renderColumnConfigPopover();
      this.bindColumnConfigPopover();
    }
    this.refreshDesktopTable();
    return true;
  }

  bindTableHeaderDragAndDrop(thead) {
    if (!thead) return;
    const headers = [...thead.querySelectorAll('th[data-col-id]')];
    let draggingColId = null;
    let dropTargetId = null;
    let dropPlaceAfter = false;

    const clearIndicators = () => {
      headers.forEach(h => h.classList.remove('journal-th-drop-before', 'journal-th-drop-after'));
    };
    const clearAll = () => {
      clearIndicators();
      headers.forEach(h => h.classList.remove('journal-th-dragging'));
      draggingColId = null;
      dropTargetId = null;
      dropPlaceAfter = false;
    };

    headers.forEach(th => {
      const colId = th.dataset.colId;
      const isDraggable = colId && colId !== 'select' && th.getAttribute('draggable') === 'true';
      if (isDraggable) {
        th.addEventListener('dragstart', (e) => {
          draggingColId = colId;
          th.classList.add('journal-th-dragging');
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = 'move';
            try { e.dataTransfer.setData('text/plain', colId); } catch (_) {}
          }
        });
        th.addEventListener('dragend', () => {
          clearAll();
        });
      }

      if (colId === 'select') return;

      th.addEventListener('dragover', (e) => {
        if (!draggingColId || draggingColId === colId) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        const rect = th.getBoundingClientRect();
        const placeAfter = e.clientX >= rect.left + rect.width / 2;
        if (dropTargetId !== colId || dropPlaceAfter !== placeAfter) {
          clearIndicators();
          th.classList.add(placeAfter ? 'journal-th-drop-after' : 'journal-th-drop-before');
          dropTargetId = colId;
          dropPlaceAfter = placeAfter;
        }
      });

      th.addEventListener('dragleave', (e) => {
        if (e.relatedTarget && th.contains(e.relatedTarget)) return;
        th.classList.remove('journal-th-drop-before', 'journal-th-drop-after');
        if (dropTargetId === colId) {
          dropTargetId = null;
        }
      });

      th.addEventListener('drop', (e) => {
        e.preventDefault();
        const fromId = draggingColId || e.dataTransfer?.getData('text/plain') || '';
        const rect = th.getBoundingClientRect();
        const placeAfter = e.clientX >= rect.left + rect.width / 2;
        clearAll();
        if (fromId && fromId !== colId) {
          this.reorderColumn(fromId, colId, placeAfter);
        }
      });
    });
  }

  refreshDesktopTable() {
    const thead = this.container?.querySelector('#doc-table-head');
    const tbody = this.container?.querySelector('#doc-list');
    const tfoot = this.container?.querySelector('#doc-table-foot');
    if (!thead || !tbody || !tfoot) {
      this.renderRowsOnly();
      return;
    }
    thead.innerHTML = this.renderTableHeadHtml();
    tbody.innerHTML = this.renderDesktopRowsHtml();
    tfoot.innerHTML = this.renderTableFootHtml();
    this.bindSelectAllCheckbox(thead.querySelector('#select-all-docs'));
    this.bindTableHeaderDragAndDrop(thead);
    this.bindRowClicks();
    this.updateSelectionUi();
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

  loadCollapsedGroups() {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(COLLAPSED_GROUPS_STORAGE_KEY) : null;
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) return new Set(arr.filter(v => typeof v === 'string' && !v.includes('\uFFFD')));
      }
    } catch (_) {}
    return new Set();
  }

  encodeGroupPath(path) {
    return encodeURIComponent(String(path ?? ''));
  }

  decodeGroupPath(raw) {
    const s = String(raw ?? '');
    try { return decodeURIComponent(s); } catch (_) { return s; }
  }

  saveCollapsedGroups() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(COLLAPSED_GROUPS_STORAGE_KEY, JSON.stringify([...this.collapsedGroups]));
      }
    } catch (_) {}
  }

  formatMonthGroupLabel(ym) {
    const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(ym || ''));
    if (!m) return String(ym || 'Ohne Datum');
    const name = MONTH_NAMES_DE[Number(m[2]) - 1];
    return name ? `${m[1]}-${m[2]} · ${name}` : `${m[1]}-${m[2]}`;
  }

  setGroupMode(mode) {
    const next = mode === 'month' ? ['month'] : (mode === 'side' ? ['side'] : []);
    const changed = JSON.stringify(this.groupBy) !== JSON.stringify(next);
    if (!changed) return;
    this.groupBy = next;
    this.collapsedGroups.clear();
    this.saveGroupBy();
    this.saveCollapsedGroups();
    this.refreshGroupBars();
    this.renderRowsOnly();
  }

  syncGroupModeButtons() {
    const isFlat = this.groupBy.length === 0;
    const isMonth = this.groupBy.length === 1 && this.groupBy[0] === 'month';
    const isSide = this.groupBy.length === 1 && this.groupBy[0] === 'side';
    const flatBtn = this.container?.querySelector('#btn-view-mode-flat');
    const monthBtn = this.container?.querySelector('#btn-view-mode-month');
    const sideBtn = this.container?.querySelector('#btn-view-mode-side');
    const monthMobileBtn = this.container?.querySelector('#btn-view-mode-month-mobile');
    const sideMobileBtn = this.container?.querySelector('#btn-view-mode-side-mobile');
    const voFlatBtn = this.container?.querySelector('#vo-mode-flat');
    const voMonthBtn = this.container?.querySelector('#vo-mode-month');
    const voSideBtn = this.container?.querySelector('#vo-mode-side');
    if (flatBtn) {
      flatBtn.className = `px-2 py-1 rounded whitespace-nowrap transition-colors ${isFlat ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}`;
      flatBtn.setAttribute('aria-pressed', String(isFlat));
    }
    if (monthBtn) {
      monthBtn.className = `px-2 py-1 rounded whitespace-nowrap transition-colors ${isMonth ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}`;
      monthBtn.setAttribute('aria-pressed', String(isMonth));
    }
    if (voFlatBtn) {
      voFlatBtn.className = `flex-1 px-2 py-1 rounded whitespace-nowrap transition-colors ${isFlat ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}`;
      voFlatBtn.setAttribute('aria-pressed', String(isFlat));
    }
    if (voMonthBtn) {
      voMonthBtn.className = `flex-1 px-2 py-1 rounded whitespace-nowrap transition-colors ${isMonth ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}`;
      voMonthBtn.setAttribute('aria-pressed', String(isMonth));
    }
    if (sideBtn) {
      sideBtn.className = `px-2 py-1 rounded whitespace-nowrap transition-colors ${isSide ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}`;
      sideBtn.setAttribute('aria-pressed', String(isSide));
    }
    if (voSideBtn) {
      voSideBtn.className = `flex-1 px-2 py-1 rounded whitespace-nowrap transition-colors ${isSide ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}`;
      voSideBtn.setAttribute('aria-pressed', String(isSide));
    }
    if (monthMobileBtn) {
      monthMobileBtn.className = `sm:hidden px-2 py-1 rounded-lg border text-xs font-medium shrink-0 transition ${isMonth ? 'bg-zinc-800 border-emerald-500/60 text-emerald-300' : 'bg-zinc-800/90 hover:bg-zinc-700 border-zinc-700 text-zinc-300'}`;
      monthMobileBtn.setAttribute('aria-pressed', String(isMonth));
    }
    if (sideMobileBtn) {
      sideMobileBtn.className = `sm:hidden px-2 py-1 rounded-lg border text-xs font-medium shrink-0 transition ${isSide ? 'bg-zinc-800 border-emerald-500/60 text-emerald-300' : 'bg-zinc-800/90 hover:bg-zinc-700 border-zinc-700 text-zinc-300'}`;
      sideMobileBtn.setAttribute('aria-pressed', String(isSide));
    }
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

  hasPositionLevelFilter() {
    return Boolean(window.FinParse?.hasPositionLevelFilter?.(this.filters));
  }

  isPositionView() {
    if (this.positionViewMode === 'positions') return true;
    if (this.positionViewMode === 'docs') return false;
    return this.hasPositionLevelFilter();
  }

  setPositionViewMode(mode) {
    const next = mode === 'positions' ? 'positions' : (mode === 'docs' ? 'docs' : 'auto');
    if (this.positionViewMode === next) return;
    this.positionViewMode = next;
    this.renderLimit = RENDER_CHUNK_SIZE;
    this.applyFilters(true);
  }

  getLineGroupTree() {
    if (!window.FinParse?.buildLineGroups) return null;
    const avail = new Set(this.availableGroupDefs().map(d => d.key));
    const keys = this.groupBy.filter(k => avail.has(k));
    if (!keys.length) return null;
    return window.FinParse.buildLineGroups(this.lineItems, keys, {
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
    return items.find(i => this.isPaymentAccount(i.account_id))
      || (doc.source === 'ember_receipt' ? items.find(i => String(i.account_id) === '1900') : null)
      || items[0]
      || { id: '', account_id: '', amount: 0, description: '' };
  }

  emptyFilters() {
    return {
      creditor: [], purpose: '', amount: '', minAmount: '', maxAmount: '', textQuery: '',
      dateFrom: '', dateTo: '',
      year: [], account: [], accountExclude: false, category: [], categoryExclude: false, categoryAnySide: true,
      includeChildren: true,
      dcSide: '',
      accountClass: [], costCenter: [], internalOrder: [], profitCenter: []
    };
  }

  isDocReversed(doc) {
    if (!doc) return false;
    return String(doc.status || '').toLowerCase() === 'reversed' || Boolean(doc.reversed_by_doc_id) || Boolean(doc.is_reversed);
  }

  rebuildReversalIndex() {
    const byId = new Map();
    const stByOrigId = new Map();
    const origByStId = new Map();
    const docs = Array.isArray(this.rawDocuments) ? this.rawDocuments : [];
    for (const d of docs) {
      if (d && d.id != null) byId.set(String(d.id), d);
    }
    for (const d of docs) {
      if (!d || d.id == null) continue;
      const idStr = String(d.id);
      const revBy = d.reversed_by_doc_id && d.reversed_by_doc_id !== '__local__' ? String(d.reversed_by_doc_id) : '';
      if (revBy) {
        if (!stByOrigId.has(idStr)) stByOrigId.set(idStr, revBy);
        if (!origByStId.has(revBy)) origByStId.set(revBy, idStr);
      }
      const revOf = d.reversal_of_id ? String(d.reversal_of_id) : '';
      if (revOf) {
        if (!origByStId.has(idStr)) origByStId.set(idStr, revOf);
        if (!stByOrigId.has(revOf)) stByOrigId.set(revOf, idStr);
      }
    }
    this.reversalIndex = { byId, stByOrigId, origByStId };
  }

  isStReversalDoc(doc) {
    if (!doc) return false;
    const idStr = doc.id != null ? String(doc.id) : '';
    const hasRevBy = Boolean(doc.reversed_by_doc_id && doc.reversed_by_doc_id !== '__local__') || Boolean(doc.is_reversed) || Boolean(doc.superseded_by_version);
    if (hasRevBy) return false;
    if (doc.reversal_of_id || doc.reversal_of_key) return true;
    if (idStr && this.reversalIndex?.origByStId?.has(idStr)) return true;
    if (String(doc.source || '').toLowerCase() === 'reversal') return true;
    const docNum = window.FinParse?.getDocNumber ? window.FinParse.getDocNumber(doc) : String(doc.doc_number || '');
    if (docNum && /^ST([-_/\s]|\d)/i.test(docNum.trim())) return true;
    return false;
  }

  getReversalLinkInfo(doc) {
    const empty = { role: 'none', partnerId: '', partnerDocNumber: '', reversalReason: '' };
    if (!doc || doc.id == null) return empty;
    const idStr = String(doc.id);
    const idx = this.reversalIndex || { byId: new Map(), stByOrigId: new Map(), origByStId: new Map() };
    const getNum = (d) => (d && window.FinParse?.getDocNumber ? window.FinParse.getDocNumber(d) : String(d?.doc_number || '').trim());
    const reason = String(doc.reversal_reason || '').trim();

    if (this.isStReversalDoc(doc)) {
      const origId = (doc.reversal_of_id ? String(doc.reversal_of_id) : '') || idx.origByStId.get(idStr) || '';
      const origDoc = origId ? idx.byId.get(origId) : null;
      return {
        role: 'st',
        partnerId: origId,
        partnerDocNumber: getNum(origDoc) || String(doc.reversal_of_doc_number || '').trim(),
        reversalReason: reason || String(origDoc?.reversal_reason || '').trim()
      };
    }

    const isOrigReversed = this.isDocReversed(doc) || Boolean(doc.superseded_by_version) || idx.stByOrigId.has(idStr);
    if (isOrigReversed) {
      const rawRevBy = doc.reversed_by_doc_id && doc.reversed_by_doc_id !== '__local__' ? String(doc.reversed_by_doc_id) : '';
      const stId = rawRevBy || idx.stByOrigId.get(idStr) || '';
      const stDoc = stId ? idx.byId.get(stId) : null;
      return {
        role: 'original',
        partnerId: stId,
        partnerDocNumber: getNum(stDoc) || String(doc.reversed_by_doc_number || '').trim(),
        reversalReason: reason || String(stDoc?.reversal_reason || '').trim()
      };
    }

    return empty;
  }

  async jumpToReversalPartner(partnerId, partnerDocNumber = '') {
    const idStr = String(partnerId || '').trim();
    const numStr = String(partnerDocNumber || '').trim();
    if (!idStr && !numStr) return;

    // Filter-Chips temporär auf "Alle" umstellen, ohne localStorage zu verändern
    this.deepLinkDocTypesBypass = true;
    this.updateDocTypeChipBarUi();

    // Falls der Partnerbeleg (ST oder storniertes Original) im aktuellen Filtermodus ausgeblendet ist,
    // kurz auf "all" (Inkl. Stornos) umschalten, damit er sichtbar wird.
    if (this.filterMode !== 'all') {
      this.filterMode = 'all';
      this.updateFilterButtonsUi();
      if (!this.loadedWithReversed) {
        try {
          await this.refresh();
        } catch (err) {
          this.onNotify('Partnerbeleg konnte nicht geladen werden: ' + (err.message || err));
          return;
        }
      }
    }

    const findTarget = () => {
      if (idStr) {
        const byId = this.documents.find(d => String(d.id) === idStr);
        if (byId) return byId;
      }
      if (numStr && window.FinParse?.getDocNumber) {
        const up = numStr.toUpperCase();
        return this.documents.find(d => window.FinParse.getDocNumber(d).toUpperCase() === up) || null;
      }
      return null;
    };

    this.applyFilters(true);
    let targetDoc = findTarget();

    // Falls Partnerbeleg in rawDocuments existiert, aber durch andere aktive Filter (z. B. Suche/Datum) verborgen ist
    if (!targetDoc && idStr) {
      const inRaw = this.rawDocuments.find(d => String(d.id) === idStr);
      if (inRaw) {
        this.filters.textQuery = '';
        const searchEl = this.container?.querySelector('#f-doc-search');
        if (searchEl) searchEl.value = '';
        this.applyFilters(true);
        targetDoc = findTarget();
      }
    }

    // Falls Partnerbeleg außerhalb des geladenen Zeitfensters liegt: nachladen (per ID oder Belegnr.)
    if (!targetDoc && idStr && this.hasMoreDocs) {
      try {
        await this.ensureAllDocumentsLoaded();
        this.rebuildReversalIndex();
        this.applyFilters(true);
        targetDoc = findTarget();
      } catch (err) {
        console.warn('[Stash] Nachladen für Storno-Sprung fehlgeschlagen:', err);
      }
    }

    if (!targetDoc) {
      if (numStr) {
        this.filters.textQuery = numStr;
        const searchEl = this.container?.querySelector('#f-doc-search');
        if (searchEl) searchEl.value = numStr;
        this.applyFilters(true);
        this.highlightFirstDocRow();
        this.onNotify(`Suche nach Beleg ${numStr}…`);
      } else {
        this.onNotify('Partnerbeleg wurde im aktuellen Datenbestand nicht gefunden.');
      }
      return;
    }

    const targetId = String(targetDoc.id);
    const targetIdx = this.documents.findIndex(d => String(d.id) === targetId);
    if (targetIdx >= this.renderLimit) {
      this.renderLimit = targetIdx + RENDER_CHUNK_SIZE;
      this.renderRowsOnly();
    }

    const escId = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(targetId) : targetId.replace(/"/g, '\\"');
    const isMobile = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(max-width: 767px)').matches;
    const listSelector = isMobile ? '#doc-list-mobile' : '#doc-list';
    const row = this.container?.querySelector(`${listSelector} .doc-row[data-doc-id="${escId}"]`);
    if (row) {
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
      row.classList.remove('doc-deeplink-highlight');
      void row.offsetWidth;
      row.classList.add('doc-deeplink-highlight');
      setTimeout(() => row.classList.remove('doc-deeplink-highlight'), 2400);
      if (isMobile) {
        this.openMobileDetailSheet(targetDoc);
      }
    }
  }

  isClearingDoc(doc, includeReversed = false) {
    if (window.FinParse?.isClearing4990Doc) {
      return window.FinParse.isClearing4990Doc(doc, { includeReversed });
    }
    if (!doc) return false;
    if (!includeReversed && this.isDocReversed(doc)) return false;
    const items = Array.isArray(doc.fin_document_items) ? doc.fin_document_items : [];
    return items.some(i => i && (String(i.account_id ?? '').trim() === '4990' || String(i.contra_account ?? '').trim() === '4990'))
      || String(doc.contra_account ?? '').trim() === '4990'
      || String(doc.clearing_account ?? '').trim() === '4990';
  }

  getVisibleRawDocuments() {
    return window.FinPrivacy?.filterDocs ? window.FinPrivacy.filterDocs(this.rawDocuments) : this.rawDocuments;
  }

  getUnassignedCount() {
    return this.getVisibleRawDocuments().filter(d => this.isClearingDoc(d, false)).length;
  }

  loadLimitLabel() {
    if (this.loadLimit === '300') return 'Letzte 300';
    if (this.loadLimit === '1000') return 'Letzte 1.000';
    if (this.loadLimit === '3000') return 'Letzte 3.000';
    return 'Alle laden';
  }

  activateClearingMode() {
    this.filterMode = 'unassigned';
    this.pendingFilters = null;
    this.pendingAiFilter = null;
    this.openItems = null;
    this.filters = this.emptyFilters();
    this.filterSource = 'manual';
    this.aiFilterMeta = null;
  }

  applyExternalFilters(f = {}) {
    this.filters = this.emptyFilters();
    this.positionViewMode = 'auto';
    this.filterSource = 'manual';
    this.aiFilterMeta = null;
    const toArr = v => Array.isArray(v) ? v.map(String).filter(Boolean) : (v ? [String(v)] : []);
    if (f.dateFrom) { this.filters.dateFrom = f.dateFrom; this.visibleFilters.add('dateFrom'); }
    if (f.dateTo) { this.filters.dateTo = f.dateTo; this.visibleFilters.add('dateTo'); }
    if (typeof f.categoryAnySide === 'boolean') this.filters.categoryAnySide = f.categoryAnySide;
    if (f.includeChildren === false) this.filters.includeChildren = false;
    if (f.dcSide === 'debit' || f.dcSide === 'credit') this.filters.dcSide = f.dcSide;
    for (const key of MULTI_FILTER_KEYS) {
      const arr = toArr(f[key]);
      if (arr.length) {
        this.filters[key] = arr;
        this.visibleFilters.add(key);
      }
    }
    this.filterMode = 'active';
  }

  resolveCostObjectIds(input, type) {
    const arr = Array.isArray(input) ? input : (input != null && String(input).trim() ? [input] : []);
    const pool = (this.costObjects || []).filter(c => !type || c.type === type);
    const out = new Set();
    const unmatched = [];
    for (const raw of arr) {
      const s = String(raw || '').trim();
      if (!s) continue;
      if (s === 'none') { out.add('none'); continue; }
      const low = s.toLowerCase();
      const exact = pool.find(c => String(c.id) === s || String(c.code || '').toLowerCase() === low || String(c.name || '').toLowerCase() === low);
      if (exact) { out.add(String(exact.id)); continue; }
      const partial = pool.filter(c => [c.code, c.name].filter(Boolean).join(' ').toLowerCase().includes(low));
      if (partial.length === 1) { out.add(String(partial[0].id)); continue; }
      if (partial.length > 1) {
        for (const p of partial) out.add(String(p.id));
        continue;
      }
      unmatched.push(s);
    }
    return { ids: [...out], unmatched };
  }

  markManualFilterMutation() {
    if (this.filterSource === 'ai') {
      this.filterSource = 'mixed';
    }
    if (!this.hasActiveSearch() && this.filterSource !== 'manual') {
      this.filterSource = 'manual';
      this.aiFilterMeta = null;
    }
    this.updateAiFilterBanner();
  }

  /**
   * Zentraler Handler zum Setzen/Zurücksetzen von Journal-Filtern (u. a. für KI-Tool-Calls).
   * Quelle: 'manual' | 'ai' | 'mixed'.
   */
  applyJournalFilter(patch = {}, source = 'manual') {
    const p = patch && typeof patch === 'object' ? patch : {};
    if (p.reset) {
      this.filters = this.emptyFilters();
      this.activeDocTypes.clear();
      this.saveActiveDocTypes();
      this.deepLinkDocTypesBypass = false;
      this.filterSource = 'manual';
      this.aiFilterMeta = null;
      this.clearingGroupFilter = null;
      const searchEl = this.container?.querySelector('#f-doc-search');
      if (searchEl) searchEl.value = '';
      this.refreshFilterUi();
      this.applyFilters(true);
      return {
        reset: true,
        source: this.filterSource,
        matchedCount: this.documents.length,
        totalCount: this.getVisibleRawDocuments().filter(d => this.filterMode === 'all' || !this.isDocReversed(d)).length,
        expandedAccounts: []
      };
    }

    const next = this.emptyFilters();
    const includeChildren = p.includeChildren !== false;
    next.includeChildren = includeChildren;

    const requestedAccounts = Array.isArray(p.accounts)
      ? p.accounts.map(String).map(s => s.trim()).filter(Boolean)
      : (p.accounts ? [String(p.accounts).trim()].filter(Boolean) : []);
    let expandedAccounts = [];

    if (requestedAccounts.length) {
      const expandRes = window.FinParse?.expandAccountIdList
        ? window.FinParse.expandAccountIdList(requestedAccounts, this.accounts, { includeChildren })
        : { ids: [...new Set(requestedAccounts)], expanded: [] };
      expandedAccounts = expandRes.expanded || [];
      const sumIds = this.getSummaryIds();
      const payAccs = [];
      const catAccs = [];
      for (const id of expandRes.ids) {
        if (this.isPaymentAccount(id)) payAccs.push(id);
        else if (!sumIds.has(id) || !includeChildren) catAccs.push(id);
      }
      // Falls ein reines Zahlungs-Sammelkonto (z. B. 1000) ohne direkte Gegenkonten gewählt wurde,
      // werden nur seine Zahlungs-Unterkonten in `account` gesetzt.
      if (payAccs.length) {
        next.account = [...new Set(payAccs)];
        this.visibleFilters.add('account');
      }
      if (catAccs.length) {
        next.category = [...new Set(catAccs)];
        this.visibleFilters.add('category');
      }
      // Sonderfall: Sammelkonto ohne aufgelöste Kinder behalten (wenn includeChildren: false)
      if (!payAccs.length && !catAccs.length) {
        next.category = [...new Set(expandRes.ids)];
        this.visibleFilters.add('category');
      }
    }

    if (p.costCenter != null && String(Array.isArray(p.costCenter) ? p.costCenter.join('') : p.costCenter).trim()) {
      const ccRes = this.resolveCostObjectIds(p.costCenter, 'COST_CENTER');
      if (ccRes.ids.length) {
        next.costCenter = ccRes.ids;
        this.visibleFilters.add('costCenter');
      }
    }

    if (p.internalOrder != null && String(Array.isArray(p.internalOrder) ? p.internalOrder.join('') : p.internalOrder).trim()) {
      const ioRes = this.resolveCostObjectIds(p.internalOrder, 'INTERNAL_ORDER');
      if (ioRes.ids.length) {
        next.internalOrder = ioRes.ids;
        this.visibleFilters.add('internalOrder');
      }
    }

    const isIso = (v) => window.FinParse?.isValidIsoDate
      ? window.FinParse.isValidIsoDate(v)
      : /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

    if (p.dateFrom && isIso(p.dateFrom)) {
      next.dateFrom = String(p.dateFrom).trim();
      this.visibleFilters.add('dateFrom');
    }
    if (p.dateTo && isIso(p.dateTo)) {
      next.dateTo = String(p.dateTo).trim();
      this.visibleFilters.add('dateTo');
    }

    if (p.minAmount !== undefined && p.minAmount !== null && p.minAmount !== '' && Number.isFinite(Number(p.minAmount))) {
      next.minAmount = String(Number(p.minAmount));
      this.visibleFilters.add('amount');
    }
    if (p.maxAmount !== undefined && p.maxAmount !== null && p.maxAmount !== '' && Number.isFinite(Number(p.maxAmount))) {
      next.maxAmount = String(Number(p.maxAmount));
      this.visibleFilters.add('amount');
    }
    // Spiegelung im lesbaren Betragsfeld für den Nutzer
    if (next.minAmount !== '' && next.maxAmount !== '') next.amount = `${next.minAmount}-${next.maxAmount}`;
    else if (next.minAmount !== '') next.amount = `>=${next.minAmount}`;
    else if (next.maxAmount !== '') next.amount = `<=${next.maxAmount}`;

    if (p.textQuery != null && String(p.textQuery).trim()) {
      next.textQuery = String(p.textQuery).trim();
    }

    this.filters = next;
    this.filterMode = 'active';
    this.clearingGroupFilter = null;
    this.filterSource = source === 'ai' ? 'ai' : 'manual';
    this.aiFilterMeta = source === 'ai'
      ? { requestedAccounts, expandedAccounts, includeChildren }
      : null;

    this.refreshFilterUi();
    this.applyFilters(true);

    if (this.hasActiveSearch() && this.hasMoreDocs) {
      this.ensureAllDocumentsLoaded().catch(err => this.onNotify('Fehler beim Laden: ' + (err.message || err)));
    }

    return {
      reset: false,
      source: this.filterSource,
      matchedCount: this.documents.length,
      totalCount: this.getVisibleRawDocuments().filter(d => this.filterMode === 'all' || !this.isDocReversed(d)).length,
      hasMoreDocs: Boolean(this.hasMoreDocs),
      expandedAccounts,
      appliedFilters: {
        account: next.account,
        category: next.category,
        costCenter: next.costCenter,
        internalOrder: next.internalOrder,
        dateFrom: next.dateFrom,
        dateTo: next.dateTo,
        minAmount: next.minAmount,
        maxAmount: next.maxAmount,
        textQuery: next.textQuery,
        includeChildren
      }
    };
  }

  refreshFilterUi() {
    const bar = this.container?.querySelector('#journal-filter-bar');
    if (bar) {
      bar.innerHTML = this.renderFilterBar();
      this.bindFilterBar();
    }
    this.updateAiFilterBanner();
  }

  removeFilterDimension(dim) {
    if (!dim) return;
    if (dim === 'account') { this.filters.account = []; this.filters.accountExclude = false; }
    else if (dim === 'category') { this.filters.category = []; this.filters.categoryExclude = false; this.filters.categoryAnySide = true; }
    else if (dim === 'costCenter') { this.filters.costCenter = []; }
    else if (dim === 'internalOrder') { this.filters.internalOrder = []; }
    else if (dim === 'profitCenter') { this.filters.profitCenter = []; }
    else if (dim === 'dateRange') { this.filters.dateFrom = ''; this.filters.dateTo = ''; }
    else if (dim === 'amount') { this.filters.amount = ''; this.filters.minAmount = ''; this.filters.maxAmount = ''; }
    else if (dim === 'textQuery') { this.filters.textQuery = ''; }
    else if (dim === 'creditor') { this.filters.creditor = []; }
    else if (dim === 'purpose') { this.filters.purpose = ''; }
    else if (dim === 'year') { this.filters.year = []; }
    else if (dim === 'accountClass') { this.filters.accountClass = []; }
    else if (dim === 'dcSide') { this.filters.dcSide = ''; }
    this.markManualFilterMutation();
    this.refreshFilterUi();
    this.applyFilters(true);
  }

  buildActiveFilterChips() {
    const f = this.filters;
    const chips = [];
    const expMap = new Map((this.aiFilterMeta?.expandedAccounts || []).map(e => [e.root, e.children]));

    if (f.account.length) {
      const lbl = f.account.length <= 3
        ? f.account.map(id => `${id} ${this.getAccountName(id)}`.trim()).join(', ')
        : `${f.account.length} Zahlungskonten`;
      chips.push({ dim: 'account', label: `${f.accountExclude ? 'Ohne Konto' : 'Konto'}: ${lbl}` });
    }
    if (f.category.length) {
      const expSummary = [];
      for (const [root, children] of expMap.entries()) {
        if (children.length && children.some(c => f.category.includes(c))) {
          expSummary.push(`${root} ${this.getAccountName(root)} (↳ ${children.length})`);
        }
      }
      const formatCatWithChildren = (id) => {
        const base = `${id} ${this.getAccountName(id)}`.trim();
        if (f.includeChildren !== false && window.FinParse?.expandAccountIds) {
          const exp = window.FinParse.expandAccountIds(id, this.accounts);
          const childCount = Math.max(0, (exp?.size || 0) - 1);
          if (childCount > 0) return `${base} (inkl. ${childCount} Unterk.)`;
        }
        return base;
      };
      const lbl = expSummary.length
        ? expSummary.join(', ')
        : (f.category.length <= 3
          ? f.category.map(formatCatWithChildren).join(', ')
          : `${f.category.length} ${f.categoryAnySide ? 'Sachkonten' : 'Gegenkonten'}`);
      const catPrefix = f.categoryExclude
        ? (f.categoryAnySide ? 'Ohne Sachkonto' : 'Ohne Gegenkonto')
        : (f.categoryAnySide ? 'Sachkonto' : 'Gegenkonto');
      chips.push({ dim: 'category', label: `${catPrefix}: ${lbl}` });
    }
    if (f.costCenter.length) {
      const lbl = f.costCenter.map(id => id === 'none' ? 'Ohne Kostenstelle' : this.costObjectLabel(id)).join(', ');
      chips.push({ dim: 'costCenter', label: `Kostenstelle: ${lbl}` });
    }
    if (f.internalOrder.length) {
      const lbl = f.internalOrder.map(id => id === 'none' ? 'Ohne Innenauftrag' : this.costObjectLabel(id)).join(', ');
      chips.push({ dim: 'internalOrder', label: `Innenauftrag: ${lbl}` });
    }
    if (f.profitCenter.length) {
      const lbl = f.profitCenter.map(id => id === 'none' ? 'Ohne Profit Center' : this.costObjectLabel(id)).join(', ');
      chips.push({ dim: 'profitCenter', label: `Profit Center: ${lbl}` });
    }
    if (f.dateFrom || f.dateTo) {
      const lbl = f.dateFrom && f.dateTo ? `${f.dateFrom} bis ${f.dateTo}`
        : f.dateFrom ? `ab ${f.dateFrom}`
        : `bis ${f.dateTo}`;
      chips.push({ dim: 'dateRange', label: `Zeitraum: ${lbl}` });
    }
    if (f.minAmount !== '' || f.maxAmount !== '' || f.amount.trim()) {
      const lbl = f.minAmount !== '' && f.maxAmount !== '' ? `${f.minAmount}–${f.maxAmount} €`
        : f.minAmount !== '' ? `≥ ${f.minAmount} €`
        : f.maxAmount !== '' ? `≤ ${f.maxAmount} €`
        : f.amount.trim();
      chips.push({ dim: 'amount', label: `Betrag: ${lbl}` });
    }
    if (f.textQuery.trim()) {
      chips.push({ dim: 'textQuery', label: `Suche: „${f.textQuery.trim()}“` });
    }
    const credVals = Array.isArray(f.creditor) ? f.creditor.filter(Boolean) : (String(f.creditor || '').trim() ? [String(f.creditor).trim()] : []);
    if (credVals.length) {
      const lbl = credVals.length <= 2 ? credVals.join(', ') : `${credVals.slice(0, 2).join(', ')} +${credVals.length - 2}`;
      chips.push({ dim: 'creditor', label: `Partner: ${lbl}` });
    }
    if (f.purpose.trim()) {
      chips.push({ dim: 'purpose', label: `Zweck: „${f.purpose.trim()}“` });
    }
    if (f.year.length) {
      chips.push({ dim: 'year', label: `Jahr: ${f.year.join(', ')}` });
    }
    if (f.dcSide === 'debit' || f.dcSide === 'credit') {
      chips.push({ dim: 'dcSide', label: `Seite: ${f.dcSide === 'debit' ? 'Soll' : 'Haben'}` });
    }
    return chips;
  }

  renderAiFilterBanner() {
    if (!this.hasActiveSearch()) return '';
    const chips = this.buildActiveFilterChips();
    if (this.filterSource !== 'ai' && this.filterSource !== 'mixed') {
      if (!chips.length) return '';
      return `
        <div class="mb-2.5 px-2.5 py-2 rounded-xl bg-zinc-950/70 border border-zinc-800 flex flex-wrap items-center gap-1.5 text-xs" role="status" aria-label="Aktive Filter">
          <span class="text-[11px] text-zinc-500 font-medium shrink-0 mr-0.5">Filter:</span>
          <div class="flex flex-wrap items-center gap-1.5 flex-1 min-w-0">
            ${chips.map(c => `
              <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 max-w-full">
                <span class="truncate">${esc(c.label)}</span>
                <button type="button" data-ai-remove-dim="${esc(c.dim)}" aria-label="${esc(c.label)} entfernen" class="hover:text-white opacity-75 hover:opacity-100 leading-none shrink-0">×</button>
              </span>
            `).join('')}
          </div>
          <button type="button" id="btn-ai-filter-reset" class="px-2 py-0.5 rounded-full bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-300 hover:text-zinc-100 text-[11px] shrink-0 transition">
            Zurücksetzen ×
          </button>
        </div>
      `;
    }
    const isMixed = this.filterSource === 'mixed';
    const wrapCls = isMixed
      ? 'mb-3 px-3 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-100'
      : 'mb-3 px-3 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-100';
    const badgeCls = isMixed
      ? 'bg-amber-500/20 text-amber-200 border border-amber-400/40'
      : 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/40';
    const chipCls = isMixed
      ? 'bg-zinc-900/80 border border-amber-500/30 text-amber-100'
      : 'bg-zinc-900/80 border border-emerald-500/30 text-emerald-100';
    const title = isMixed ? 'KI-Filter · manuell angepasst' : 'KI-Filter aktiv';
    const countText = this.loadingAll
      ? 'Lade alle Belege…'
      : `${this.documents.length} Treffer${this.hasMoreDocs ? ' (Teilbestand)' : ''}`;

    return `
      <div class="${wrapCls} flex flex-wrap items-center gap-2 text-xs" role="status" aria-live="polite">
        <span class="px-2 py-0.5 rounded-full text-[11px] font-semibold shrink-0 ${badgeCls}">${esc(title)}</span>
        <span class="text-zinc-300 font-medium shrink-0">${esc(countText)}</span>
        <div class="flex flex-wrap items-center gap-1.5 flex-1 min-w-0">
          ${chips.map(c => `
            <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] ${chipCls}">
              <span>${esc(c.label)}</span>
              <button type="button" data-ai-remove-dim="${esc(c.dim)}" aria-label="${esc(c.label)} entfernen" class="hover:text-white opacity-75 hover:opacity-100 leading-none">×</button>
            </span>
          `).join('')}
        </div>
        <button type="button" id="btn-ai-filter-reset" class="px-2.5 py-1 rounded-full bg-zinc-900 hover:bg-zinc-800 border border-zinc-600 text-zinc-100 text-[11px] font-semibold shrink-0 transition">
          Filter zurücksetzen ✕
        </button>
      </div>
    `;
  }

  updateAiFilterBanner() {
    const el = this.container?.querySelector('#ai-filter-banner');
    if (!el) return;
    el.innerHTML = this.renderAiFilterBanner();
    el.querySelector('#btn-ai-filter-reset')?.addEventListener('click', () => {
      this.applyJournalFilter({ reset: true }, 'manual');
    });
    el.querySelectorAll('[data-ai-remove-dim]').forEach(btn => {
      btn.addEventListener('click', () => this.removeFilterDimension(btn.dataset.aiRemoveDim));
    });
  }

  async init(containerEl) {
    this.container = containerEl;
    this.attachKeydownListener();
    await this.loadAccounts();
    await this.loadCostObjects();
    await this.loadEquipment();
    await this.loadRules();
    if (this.pendingAiFilter) {
      const req = this.pendingAiFilter;
      this.pendingAiFilter = null;
      this.applyJournalFilter(req.patch, req.source);
    } else if (this.pendingFilters) {
      this.applyExternalFilters(this.pendingFilters);
      this.pendingFilters = null;
    }
    if (this.pendingDocQuery) {
      const dq = String(this.pendingDocQuery).trim();
      this.pendingDocQuery = null;
      this.deepLinkDocTypesBypass = true;
      this.filters.textQuery = dq;
    }
    await this.refresh();
    if (this.filters.textQuery && this.deepLinkDocTypesBypass && this.documents.length > 0) {
      this.highlightFirstDocRow();
    }
    if (this.pendingDocId) {
      const targetId = this.pendingDocId;
      this.pendingDocId = null;
      await this.focusDocument(targetId);
    }
  }

  highlightFirstDocRow() {
    const first = this.container?.querySelector('#doc-list .doc-row[data-doc-id]');
    if (!first) return;
    first.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    first.classList.add('doc-deeplink-highlight');
    setTimeout(() => first.classList.remove('doc-deeplink-highlight'), 2400);
  }

  async focusDocument(docId) {
    if (!docId) return;
    const idStr = String(docId);
    let doc = this.rawDocuments.find(d => String(d.id) === idStr);
    if (!doc) {
      const coCol = this.hasCoColumn && this.coAvailable ? ', cost_object_id, accrual_months' : '';
      const eqCol = this.hasEquipmentColumn && this.equipmentAvailable ? ', equipment_id' : '';
      const { data, error } = await this.sb
        .from('fin_documents')
        .select(`
          id, doc_date, posting_date, total_amount, status, source, ember_receipt_id,
          fin_merchants ( id, name, default_account_id ),
          fin_document_items ( id, line_no, account_id, amount, description${coCol}${eqCol} )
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
    if (this.isDocReversed(doc)) {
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

  async loadEquipment() {
    try {
      let res = await this.sb
        .from('fin_assets')
        .select('id, name, ownership_type, is_active, default_cost_center, default_expense_account')
        .eq('is_active', true)
        .order('name');
      if (res.error && /ownership_type|is_active|default_cost_center|default_expense_account/.test(res.error.message || '')) {
        res = await this.sb.from('fin_assets').select('id, name').order('name');
      }
      if (res.error) {
        console.warn('Equipment-Liste nicht verfügbar:', res.error.message);
        this.equipment = [];
        this.equipmentAvailable = false;
        return;
      }
      this.equipment = (res.data || []).filter(e => e && e.id && e.is_active !== false);
      this.equipmentAvailable = this.equipment.length > 0 || !res.error;
    } catch (e) {
      console.warn('Equipment-Liste offline/nicht erreichbar:', e?.message || e);
      this.equipment = [];
      this.equipmentAvailable = false;
    }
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

  isExpenseAccount(accountId) {
    const id = String(accountId || '').trim();
    if (!id || id === '4990') return false;
    const acc = this.accounts.find(a => String(a.id) === id);
    return this.classifyAccount(acc || { id }) === 'expense';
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
        ? window.FinReport.buildInternalOrderOptions(this.costObjects, { selectedId: allowClosed ? state.io : '', parentCcId: state.cc, refDate, includeAllCc: true, includeClosed: true })
        : [{ value: '', label: 'Kein Innenauftrag' }].concat(this.costObjects
            .filter(c => c.type === 'INTERNAL_ORDER')
            .map(c => ({ value: c.id, label: `${c.code} · ${c.name}${closedTag(c)}`, ...(c.status === 'CLOSED' && !(allowClosed && c.id === state.io) ? { disabled: true } : {}) })));
      const pcOpts = [{ value: '', label: 'Kein Profit Center' }].concat(this.costObjects
        .filter(c => c.type === 'PROFIT_CENTER' && isAllowed(c, state.pc))
        .map(c => ({ value: c.id, label: `${c.code} – ${c.name}${closedTag(c)}` })));
      const ccP = makePicker({ cls: 'co-cc', options: ccOpts, value: state.cc, wrapCls: `cc-wrap ${wrapCls}`, btnCls: 'text-xs text-sky-200' });
      const ioP = makePicker({ cls: 'co-io', options: ioOpts, value: state.io, wrapCls: `io-wrap ${wrapCls}`, btnCls: 'text-xs text-sky-200', initialFacets: state.cc ? { cc: state.cc } : null });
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
        <button type="button" class="nc-save px-2.5 py-1.5 text-xs rounded-lg stash-brand-grad font-semibold transition hover:opacity-90">Anlegen &amp; wählen</button>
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
    const activeAccs = (data || []).filter(a => a.is_active !== false);
    window.FinPrivacy?.setAccounts?.(data || []);
    this.accounts = window.FinPrivacy?.filterAccounts ? window.FinPrivacy.filterAccounts(activeAccs) : activeAccs;
  }

  hasActiveSearch() {
    const f = this.filters;
    const has = v => Array.isArray(v) ? v.length > 0 : Boolean(v);
    return !!(
      has(f.creditor) || f.purpose.trim() || f.amount.trim() ||
      (f.minAmount !== '' && f.minAmount != null) ||
      (f.maxAmount !== '' && f.maxAmount != null) ||
      String(f.textQuery || '').trim() ||
      this.getEffectiveDocTypes().size > 0 ||
      f.dateFrom || f.dateTo ||
      has(f.year) || has(f.account) || has(f.category) || has(f.accountClass) ||
      has(f.costCenter) || has(f.internalOrder) || has(f.profitCenter) ||
      f.dcSide === 'debit' || f.dcSide === 'credit'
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
    const eqCol = this.hasEquipmentColumn && this.equipmentAvailable ? ', equipment_id' : '';
    const clrCol = this.hasClearingIdColumn ? ', clearing_id, cleared_at' : '';
    const notesCol = this.hasNotesColumn ? ', notes' : '';
    const dmsCol = this.hasDmsColumn ? ', dms_ref' : '';
    const updCol = this.hasUpdatedAtColumn ? ', updated_at' : '';
    const verCols = this.hasVersionColumns ? ', document_key, document_version, document_idempotency_key, superseded_by_version, reversal_of_key' : '';
    const docNumCol = this.hasDocNumberColumn ? ', doc_number' : '';
    const docTypeCol = this.hasDocTypeColumn ? ', doc_type' : '';
    const revMetaCols = this.hasReversalMetaColumns ? ', reversal_of_id, is_reversed, reversal_reason' : '';
    const buildQuery = () => {
      let q = this.sb
        .from('fin_documents')
        .select(`
          id, created_at${updCol}, doc_date, posting_date, total_amount, status, reversed_by_doc_id, source, raw_hash, ember_receipt_id${notesCol}${dmsCol}${verCols}${docNumCol}${docTypeCol}${revMetaCols},
          fin_merchants ( id, name, default_account_id ),
          fin_document_items ( id, line_no, account_id, amount, description${coCol}${eqCol}${clrCol} )
        `)
        .order('posting_date', { ascending: false })
        .order('created_at', { ascending: false })
        .order('id', { ascending: false });
      if (this.filterMode !== 'all') q = q.neq('status', 'reversed').is('reversed_by_doc_id', null);
      return q;
    };

    const handleCoError = (error) => {
      if (error && coCol && /cost_object_id|accrual_months/.test(error.message || '')) {
        // Migration supabase/co-cost-objects.sql noch nicht eingespielt: ohne CO-Spalten weiterarbeiten
        this.hasCoColumn = false;
        return true;
      }
      if (error && eqCol && /equipment_id/.test(error.message || '')) {
        // Migration supabase/migrations/20261224_equipment_id_tco.sql noch nicht eingespielt: ohne equipment_id weiterarbeiten
        this.hasEquipmentColumn = false;
        return true;
      }
      if (error && clrCol && /clearing_id|cleared_at/.test(error.message || '')) {
        // Migration supabase/migrations/20261226_document_items_clearing_id.sql noch nicht eingespielt: ohne clearing_id weiterarbeiten
        this.hasClearingIdColumn = false;
        return true;
      }
      if (error && notesCol && /\bnotes\b/.test(error.message || '')) {
        // Migration supabase/doc-notes.sql noch nicht eingespielt: ohne notes weiterarbeiten
        this.hasNotesColumn = false;
        return true;
      }
      if (error && dmsCol && /\bdms_ref\b/.test(error.message || '')) {
        // Migration supabase/dms-receipts.sql noch nicht eingespielt: ohne dms_ref weiterarbeiten
        this.hasDmsColumn = false;
        return true;
      }
      if (error && updCol && /\bupdated_at\b/.test(error.message || '')) {
        // Migration supabase/migrations/20261228_document_links.sql noch nicht eingespielt: ohne updated_at weiterarbeiten
        this.hasUpdatedAtColumn = false;
        return true;
      }
      if (error && verCols && /(document_key|document_version|document_idempotency_key|superseded_by_version|reversal_of_key)/.test(error.message || '')) {
        this.hasVersionColumns = false;
        return true;
      }
      if (error && docNumCol && /\bdoc_number\b/.test(error.message || '')) {
        this.hasDocNumberColumn = false;
        return true;
      }
      if (error && docTypeCol && /\bdoc_type\b/.test(error.message || '')) {
        this.hasDocTypeColumn = false;
        return true;
      }
      if (error && revMetaCols && /(reversal_of_id|is_reversed|reversal_reason)/.test(error.message || '')) {
        this.hasReversalMetaColumns = false;
        return true;
      }
      return false;
    };

    const includeReversed = this.filterMode === 'all';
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
    this.loadedWithReversed = includeReversed;
    return out;
  }

  markDocumentReversedLocally(docId) {
    if (!docId) return;
    const idStr = String(docId);
    const idx = this.rawDocuments.findIndex(d => String(d.id) === idStr);
    if (idx >= 0) {
      const prev = this.rawDocuments[idx];
      const had4990 = (prev.fin_document_items || []).some(i => String(i.account_id || '') === '4990');
      if (this.filterMode === 'all') {
        this.rawDocuments[idx] = { ...prev, status: 'reversed', reversed_by_doc_id: prev.reversed_by_doc_id || '__local__' };
      } else {
        this.rawDocuments.splice(idx, 1);
      }
      if (had4990 && this.hasMoreDocs && this.globalUnassignedCount != null && this.globalUnassignedCount > 0) {
        this.globalUnassignedCount = Math.max(0, this.globalUnassignedCount - 1);
      }
    }
    this.selectedDocIds.delete(idStr);
    this.applyFilters(true);
  }

  async refresh(opts = {}) {
    const token = ++this.fetchToken;
    const p = (async () => {
      const wasAllLoaded = !this.hasMoreDocs && this.rawDocuments.length > (Number(this.loadLimit) || 300);
      this.loadingAll = false;
      this.historyIndex = null;
      const needAll = !opts?.respectLoadLimit && (this.hasActiveSearch() || this.filterMode === 'unassigned' || wasAllLoaded || Boolean(this.clearingGroupFilter));
      const [data, links] = await Promise.all([
        this.fetchDocuments(needAll),
        typeof this.ledger.fetchClearingLinks === 'function' ? this.ledger.fetchClearingLinks() : Promise.resolve([])
      ]);
      if (token !== this.fetchToken) {
        if (this._activeRefreshPromise && this._activeRefreshPromise !== p) {
          await this._activeRefreshPromise.catch(() => {});
        }
        return;
      }
      this.rawDocuments = data;
      this.rebuildReversalIndex();
      this.clearingLinks = links || [];
      this.clearingIndex = window.FinClearing?.buildClearingIndex
        ? window.FinClearing.buildClearingIndex(this.rawDocuments, this.clearingLinks)
        : null;
      if (!this.hasMoreDocs) this.globalUnassignedCount = null;
      const activeDocIds = new Set(data.filter(d => !this.isDocReversed(d)).map(d => String(d.id)));
      for (const id of this.selectedDocIds) {
        if (!activeDocIds.has(id)) this.selectedDocIds.delete(id);
      }
      this.applyFilters(false);
      this.renderList();
      if (this.hasMoreDocs) {
        this.refreshGlobalUnassignedCount(token).catch(() => {});
      }
      if (this.hasDmsColumn) {
        flushDmsQueue(this.sb, this.ledger).then(r => {
          if (r && r.ok > 0) this.onNotify(`✓ ${r.ok} vorgemerkte(r) DMS-Beleg(e) hochgeladen.`);
        }).catch(() => {});
      }
    })();
    this._activeRefreshPromise = p;
    try {
      await p;
    } finally {
      if (this._activeRefreshPromise === p) this._activeRefreshPromise = null;
    }
  }

  async refreshGlobalUnassignedCount(token = this.fetchToken) {
    if (!this.hasMoreDocs) {
      this.globalUnassignedCount = null;
      this.updateUnassignedBadgeUi();
      return;
    }
    let nextCount = null;
    try {
      const { count, error } = await this.sb
        .from('fin_documents')
        .select('id, fin_document_items!inner(account_id)', { count: 'exact', head: true })
        .neq('status', 'reversed')
        .is('reversed_by_doc_id', null)
        .eq('fin_document_items.account_id', '4990');
      if (token !== this.fetchToken) return;
      if (!error && Number.isFinite(count)) {
        nextCount = count;
      } else {
        const { count: openCount, error: openErr } = await this.sb
          .from('fin_documents')
          .select('id', { count: 'exact', head: true })
          .eq('status', 'open');
        if (token !== this.fetchToken) return;
        if (!openErr && Number.isFinite(openCount)) nextCount = openCount;
      }
    } catch {
      return;
    }
    if (token !== this.fetchToken) return;
    this.globalUnassignedCount = nextCount;
    this.updateUnassignedBadgeUi();
    if (this.filterMode === 'unassigned' && this.documents.length === 0) {
      this.renderRowsOnly();
    }
  }

  async ensureAllDocumentsLoaded() {
    if (!this.hasMoreDocs || this.loadingAll) return;
    const token = ++this.fetchToken;
    this.loadingAll = true;
    const countEl = this.container?.querySelector('#doc-count');
    if (countEl) countEl.textContent = 'Lade alle Belege…';
    if (this.filterMode === 'unassigned' && this.documents.length === 0) {
      const listEl = this.container?.querySelector('#doc-list');
      if (listEl) listEl.innerHTML = this.renderDocListHtml();
    }
    try {
      const data = await this.fetchDocuments(true);
      if (token !== this.fetchToken) return;
      this.rawDocuments = data;
      this.rebuildReversalIndex();
      this.globalUnassignedCount = null;
      const yearInput = this.container?.querySelector('#f-year');
      if (yearInput?.parentElement) {
        this.mountMultiFilter(yearInput.parentElement, 'f-year', 'year', this.getYearOptions(), 'Alle Jahre', () => {
          this.applyFilters(true);
        });
      }
      this.applyFilters(true);
    } finally {
      if (token === this.fetchToken) this.loadingAll = false;
    }
  }

  applyFilters(updateDom = true) {
    this.renderLimit = RENDER_CHUNK_SIZE;
    let docs = window.FinPrivacy?.filterDocs ? window.FinPrivacy.filterDocs(this.rawDocuments) : this.rawDocuments;
    if (this.filterMode !== 'all') {
      docs = docs.filter(d => d.status !== 'reversed' && !d.reversed_by_doc_id);
    }
    if (window.FinParse?.filterDocumentsByCostObjects) {
      docs = window.FinParse.filterDocumentsByCostObjects(docs, this.filters, this.costObjects, (id) => this.isPaymentAccount(id));
    }
    if (this.filterMode === 'unassigned') {
      docs = docs.filter(d => this.isClearingDoc(d, false));
    }
    if (this.clearingGroupFilter && this.clearingIndex) {
      const grp = this.clearingIndex.groupsById.get(this.clearingGroupFilter);
      if (grp) {
        const grpIds = new Set([grp.clearingDocId, ...grp.openDocIds]);
        docs = docs.filter(d => grpIds.has(String(d.id)));
      }
    }
    const effectiveDocTypes = this.getEffectiveDocTypes();
    let docsBeforeTypeFilter = docs;
    let expandedAccIds = null;
    let expandedCatIds = null;
    let expandedClsIds = null;
    const accListNow = Array.isArray(this.filters.account)
      ? this.filters.account
      : (this.filters.account ? [this.filters.account] : []);
    const posModeBeforeFilter = this.positionViewMode === 'positions'
      || (this.positionViewMode === 'auto' && this.hasPositionLevelFilter());
    const useAccountAnySide = posModeBeforeFilter && accListNow.length > 0;
    if (window.FinParse?.filterDocuments) {
      const filters = { ...this.filters, docTypes: [], accountAnySide: useAccountAnySide };
      if (accListNow.length && useAccountAnySide && window.FinParse.expandAccountIds && this.filters.includeChildren !== false) {
        const mergedAcc = new Set();
        for (const id of accListNow) {
          for (const exp of window.FinParse.expandAccountIds(id, this.accounts)) mergedAcc.add(exp);
        }
        filters.accountIds = mergedAcc;
        expandedAccIds = mergedAcc;
      }
      const catIds = Array.isArray(this.filters.category)
        ? this.filters.category
        : (this.filters.category ? [this.filters.category] : []);
      if (catIds.length && window.FinParse.expandAccountIds && this.filters.includeChildren !== false) {
        const merged = new Set();
        for (const id of catIds) {
          for (const exp of window.FinParse.expandAccountIds(id, this.accounts)) merged.add(exp);
        }
        filters.categoryIds = merged;
        expandedCatIds = merged;
      }
      const clsList = Array.isArray(this.filters.accountClass)
        ? this.filters.accountClass
        : (this.filters.accountClass ? [this.filters.accountClass] : []);
      if (clsList.length) {
        const clsWanted = new Set(clsList);
        if (clsWanted.has('liability')) clsWanted.add('equity');
        expandedClsIds = new Set(
          this.accounts
            .filter(a => clsWanted.has(this.classifyAccount(a)))
            .map(a => String(a.id))
        );
        filters.accountClassIds = expandedClsIds;
      }
      docsBeforeTypeFilter = window.FinParse.filterDocuments(docs, filters, (d) => this.findBankItem(d));
      const counts = { ALL: docsBeforeTypeFilter.length };
      for (const k of this.getDocTypeKeys()) counts[k] = 0;
      for (const d of docsBeforeTypeFilter) {
        if (!window.FinParse.getDocNumber?.(d)) continue;
        const tk = window.FinParse.resolveDocType(d);
        if (tk && counts[tk] != null) counts[tk]++;
      }
      this.docTypeCounts = counts;
      if (effectiveDocTypes.size > 0) {
        docs = window.FinParse.filterDocuments(docsBeforeTypeFilter, { docTypes: effectiveDocTypes }, (d) => this.findBankItem(d));
      } else {
        docs = docsBeforeTypeFilter;
      }
    }
    const textQuery = String(this.filters.textQuery || '').trim();
    const scoreFn = textQuery && window.FinParse?.scoreDocNumberMatch ? window.FinParse.scoreDocNumberMatch : null;
    docs = [...docs].sort((a, b) => {
      if (scoreFn) {
        const sa = scoreFn(a, textQuery);
        const sb = scoreFn(b, textQuery);
        if (sa !== sb) return sb - sa;
      }
      const da = this.getDisplayDate(a);
      const db = this.getDisplayDate(b);
      return db.localeCompare(da) || String(b.posting_date || '').localeCompare(String(a.posting_date || '')) || String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });
    this.documents = docs;
    const hasPosFilter = this.hasPositionLevelFilter();
    if (hasPosFilter !== this._lastHasPositionFilter) {
      this._lastHasPositionFilter = hasPosFilter;
      this.positionViewMode = 'auto';
    }
    const lineFilters = {
      ...this.filters,
      accountAnySide: useAccountAnySide,
      ...(expandedAccIds ? { accountIds: expandedAccIds } : {}),
      ...(expandedCatIds ? { categoryIds: expandedCatIds } : {}),
      ...(expandedClsIds ? { accountClassIds: expandedClsIds } : {})
    };
    this._lastLineFilters = lineFilters;
    this.lineItems = window.FinParse?.expandDocumentLines
      ? window.FinParse.expandDocumentLines(this.documents, lineFilters, {
          findBankItem: (d) => this.findBankItem(d),
          costObjects: this.costObjects,
          isPaymentAccount: (id) => this.isPaymentAccount(id)
        })
      : [];
    if (updateDom) this.renderRowsOnly();
  }

  getDisplayDate(doc, bankItem = null) {
    if (window.FinParse?.effectiveDocDate) {
      return window.FinParse.effectiveDocDate(doc, bankItem || this.findBankItem(doc)) || doc.posting_date || '';
    }
    return doc.posting_date || '';
  }

  formatCreatedTime(doc) {
    if (!doc?.created_at) return '';
    const d = new Date(doc.created_at);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  }

  formatCreatedTooltip(doc) {
    if (!doc?.created_at) return '';
    const d = new Date(doc.created_at);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  getYearOptions() {
    const visibleRaw = window.FinPrivacy?.filterDocs ? window.FinPrivacy.filterDocs(this.rawDocuments) : this.rawDocuments;
    const years = new Set(
      visibleRaw.map(d => String(this.getDisplayDate(d) || '').slice(0, 4)).filter(y => /^\d{4}$/.test(y))
    );
    const cur = Array.isArray(this.filters.year) ? this.filters.year : (this.filters.year ? [this.filters.year] : []);
    for (const y of cur) if (y) years.add(String(y));
    return [...years].sort((a, b) => b.localeCompare(a)).map(y => ({ value: y, label: y }));
  }

  getAccountClassOptions() {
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
    return defs.map(([value, label]) => ({ value, label }));
  }

  getCostCenterOptions() {
    const ccs = this.costObjects.filter(c => c.type === 'COST_CENTER');
    return [
      { value: 'none', label: 'Ohne Kostenstelle' },
      ...ccs.map(c => ({
        value: String(c.id),
        label: `${c.code} – ${c.name}`,
        sub: c.status === 'CLOSED' ? 'abgeschlossen' : ''
      }))
    ];
  }

  getInternalOrderOptions() {
    const ccById = new Map(this.costObjects.filter(c => c.type === 'COST_CENTER').map(c => [c.id, c]));
    const iosRaw = this.costObjects.filter(c => c.type === 'INTERNAL_ORDER');
    const ios = window.FinReport?.sortInternalOrdersByProximity ? window.FinReport.sortInternalOrdersByProximity(iosRaw, '') : iosRaw;
    const months = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
    return [
      { value: 'none', label: 'Ohne Innenauftrag' },
      ...ios.map(c => {
        const parent = c.parent_cost_object_id ? ccById.get(c.parent_cost_object_id) : null;
        const p = window.FinReport?.orderPeriodYM ? window.FinReport.orderPeriodYM(c) : { year: Number(c.period_year) || null, month: Number(c.period_month) || null };
        const sub = [this.orderPeriodText(c), parent?.code, c.status === 'CLOSED' ? 'abgeschlossen' : ''].filter(Boolean).join(' · ');
        const statusKey = c.status || 'ACTIVE';
        const statusLabel = statusKey === 'CLOSED' ? 'Abgeschlossen' : statusKey === 'PLANNED' ? 'Geplant' : 'Aktiv';
        return {
          value: String(c.id),
          label: `${c.code} – ${c.name}`,
          sub,
          search: parent?.name || '',
          facets: {
            month: (p.year && p.month)
              ? { value: `${p.year}-${String(p.month).padStart(2, '0')}`, label: `${months[p.month - 1]} ${p.year}` }
              : { value: '__none__', label: 'Ohne Monatsbezug' },
            cc: parent
              ? { value: String(parent.id), label: `${parent.code} · ${parent.name}` }
              : { value: '__none__', label: 'Ohne Kostenstelle' },
            year: p.year
              ? { value: String(p.year), label: String(p.year) }
              : { value: '__none__', label: 'Ohne Jahr' },
            status: { value: statusKey, label: statusLabel }
          }
        };
      })
    ];
  }

  getProfitCenterOptions() {
    const pcs = this.costObjects.filter(c => c.type === 'PROFIT_CENTER');
    return [
      { value: 'none', label: 'Ohne Profit Center' },
      ...pcs.map(c => ({
        value: String(c.id),
        label: `${c.code} – ${c.name}`,
        sub: c.status === 'CLOSED' ? 'abgeschlossen' : ''
      }))
    ];
  }

  getCreditorOptions() {
    const counts = new Map();
    const labels = new Map();
    const addName = (raw, bump = true) => {
      const name = String(raw || '').trim();
      if (!name) return;
      const key = name.toLowerCase();
      if (!labels.has(key)) labels.set(key, name);
      if (bump) counts.set(key, (counts.get(key) || 0) + 1);
      else if (!counts.has(key)) counts.set(key, 0);
    };
    const docs = this.getVisibleRawDocuments ? this.getVisibleRawDocuments() : (this.rawDocuments || []);
    for (const doc of docs) {
      const bankItem = this.findBankItem(doc);
      const info = window.FinParse?.extractCreditorAndPurpose
        ? window.FinParse.extractCreditorAndPurpose(doc, bankItem)
        : { creditor: doc?.fin_merchants?.name || '', descParty: '' };
      const primary = String(info?.creditor || '').trim() || String(info?.descParty || '').trim();
      if (primary) addName(primary, true);
    }
    const selected = Array.isArray(this.filters.creditor)
      ? this.filters.creditor
      : (this.filters.creditor ? [this.filters.creditor] : []);
    for (const s of selected) addName(s, false);

    return [...labels.entries()]
      .map(([key, label]) => ({ value: label, label, count: counts.get(key) || 0 }))
      .sort((a, b) => a.label.localeCompare(b.label, 'de', { sensitivity: 'base' }));
  }

  mountCreditorMultiSelect(targetEl, onChange) {
    if (!targetEl) return null;
    if (this._closeCreditorDropdown) {
      this._closeCreditorDropdown();
      this._closeCreditorDropdown = null;
    }

    const wrap = document.createElement('div');
    wrap.id = 'f-creditor-wrap';
    wrap.className = 'relative min-w-0';

    const control = document.createElement('div');
    control.id = 'f-creditor';
    control.setAttribute('role', 'combobox');
    control.setAttribute('aria-haspopup', 'listbox');
    control.setAttribute('aria-expanded', 'false');
    control.setAttribute('aria-label', 'Geschäftspartner filtern');
    control.tabIndex = 0;
    control.className = 'w-full min-h-[44px] sm:min-h-[38px] flex items-center gap-1 bg-zinc-900 border border-zinc-800 hover:border-zinc-700 focus-within:border-emerald-500/70 focus-within:ring-1 focus-within:ring-emerald-500/30 focus:outline-none focus:border-emerald-500/70 rounded-lg px-2 py-1 text-xs text-zinc-100 cursor-pointer transition';

    const chipsBox = document.createElement('div');
    chipsBox.className = 'flex-1 min-w-0 flex flex-wrap items-center gap-1';

    const chevron = document.createElement('span');
    chevron.className = 'shrink-0 text-zinc-400 transition-transform duration-150 ml-0.5';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.innerHTML = '<svg class="w-3.5 h-3.5" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 8l5 5 5-5"/></svg>';

    control.append(chipsBox, chevron);

    const dropdown = document.createElement('div');
    dropdown.className = 'hidden absolute left-0 top-full mt-1 z-50 w-72 max-w-[calc(100vw-2rem)] bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl overflow-hidden';
    dropdown.innerHTML = `
      <div class="p-2 border-b border-zinc-800 space-y-1.5">
        <input type="search" data-cred-search placeholder="Geschäftspartner suchen…" aria-label="Geschäftspartner suchen"
          class="w-full bg-zinc-950 border border-zinc-800 focus:border-emerald-500/70 focus:outline-none rounded-lg px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-500">
        <div class="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
          <span data-cred-count class="tabular-nums"></span>
          <div class="flex items-center gap-2 shrink-0">
            <button type="button" data-cred-select-all class="text-emerald-400 hover:text-emerald-300 transition">Alle Treffer</button>
            <button type="button" data-cred-clear class="text-zinc-400 hover:text-zinc-200 transition">Leeren</button>
          </div>
        </div>
      </div>
      <div data-cred-list role="listbox" aria-multiselectable="true" class="max-h-60 overflow-y-auto overscroll-contain p-1.5 space-y-0.5"></div>
    `;

    wrap.append(control, dropdown);
    targetEl.replaceWith(wrap);

    const searchInput = dropdown.querySelector('[data-cred-search]');
    const listEl = dropdown.querySelector('[data-cred-list]');
    const countEl = dropdown.querySelector('[data-cred-count]');

    let isOpen = false;
    let options = [];
    let visibleOptions = [];
    let activeIdx = -1;

    const getSelectedList = () => {
      if (Array.isArray(this.filters.creditor)) return this.filters.creditor.filter(Boolean);
      const s = String(this.filters.creditor || '').trim();
      return s ? [s] : [];
    };

    const isSelectedVal = (val) => {
      const low = String(val || '').toLowerCase();
      return getSelectedList().some(s => String(s || '').toLowerCase() === low);
    };

    const setSelectedList = (arr) => {
      this.filters.creditor = arr;
      renderChips();
      onChange?.();
    };

    const toggleValue = (val) => {
      const cur = getSelectedList();
      const low = String(val || '').toLowerCase();
      const next = cur.some(s => String(s || '').toLowerCase() === low)
        ? cur.filter(s => String(s || '').toLowerCase() !== low)
        : [...cur, val];
      setSelectedList(next);
      renderList();
    };

    const renderChips = () => {
      const sel = getSelectedList();
      if (!sel.length) {
        chipsBox.innerHTML = '<span class="text-zinc-500 truncate px-0.5 py-0.5">Alle Geschäftspartner</span>';
        return;
      }
      chipsBox.innerHTML = sel.map((val, idx) => `
        <span class="inline-flex items-center gap-1 max-w-full px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-[11px] leading-tight text-emerald-200">
          <span class="truncate max-w-[9rem]">${esc(val)}</span>
          <button type="button" data-cred-remove="${idx}" aria-label="${esc(val)} entfernen" title="${esc(val)} entfernen"
            class="shrink-0 w-3.5 h-3.5 inline-flex items-center justify-center rounded-full text-emerald-300/80 hover:text-white hover:bg-emerald-500/30 leading-none transition">×</button>
        </span>
      `).join('');
    };

    const applyHighlight = () => {
      const rows = [...listEl.querySelectorAll('[data-cred-opt]')];
      rows.forEach((row, i) => {
        const hi = i === activeIdx;
        row.classList.toggle('bg-zinc-800', hi);
        row.classList.toggle('ring-1', hi);
        row.classList.toggle('ring-emerald-500/60', hi);
        if (hi) row.scrollIntoView?.({ block: 'nearest' });
      });
    };

    const renderList = () => {
      const q = String(searchInput.value || '').trim().toLowerCase();
      visibleOptions = q
        ? options.filter(o => o.label.toLowerCase().includes(q))
        : options;
      const selCount = getSelectedList().length;
      countEl.textContent = q
        ? `${visibleOptions.length} / ${options.length} Partner${selCount ? ` · ${selCount} gewählt` : ''}`
        : `${options.length} Partner${selCount ? ` · ${selCount} gewählt` : ''}`;

      if (!visibleOptions.length) {
        listEl.innerHTML = `<div class="px-2.5 py-3 text-xs text-zinc-500 text-center">${options.length ? 'Keine Treffer' : 'Keine Geschäftspartner gefunden'}</div>`;
        activeIdx = -1;
        return;
      }

      listEl.innerHTML = visibleOptions.map((o, idx) => {
        const checked = isSelectedVal(o.value);
        return `
          <label data-cred-opt="${idx}" role="option" aria-selected="${checked ? 'true' : 'false'}"
            class="flex items-center gap-2 px-2 py-2 sm:py-1.5 rounded-lg cursor-pointer text-xs transition ${checked ? 'bg-emerald-950/50 text-emerald-100 hover:bg-emerald-900/50' : 'text-zinc-200 hover:bg-zinc-800/80'}">
            <input type="checkbox" data-cred-idx="${idx}" ${checked ? 'checked' : ''}
              class="rounded border-zinc-600 bg-zinc-950 text-emerald-500 focus:ring-emerald-500/40 shrink-0">
            <span class="flex-1 min-w-0 truncate">${esc(o.label)}</span>
            ${o.count ? `<span class="shrink-0 text-[10px] text-zinc-500 tabular-nums">${o.count}</span>` : ''}
          </label>
        `;
      }).join('');
      if (activeIdx >= visibleOptions.length) activeIdx = visibleOptions.length - 1;
      applyHighlight();
    };

    const onOutsidePointer = (ev) => {
      if (!wrap.contains(ev.target)) close();
    };

    const onGlobalKey = (ev) => {
      if (ev.key === 'Escape' && isOpen) {
        ev.preventDefault();
        ev.stopPropagation();
        close();
        control.focus();
      }
    };

    const positionDropdown = () => {
      const rect = wrap.getBoundingClientRect();
      const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
      const dropWidth = Math.min(288, vw - 32);
      if (rect.left + dropWidth > vw - 12) {
        dropdown.classList.remove('left-0');
        dropdown.classList.add('right-0');
      } else {
        dropdown.classList.add('left-0');
        dropdown.classList.remove('right-0');
      }
    };

    const open = () => {
      if (isOpen) return;
      isOpen = true;
      options = this.getCreditorOptions();
      searchInput.value = '';
      activeIdx = -1;
      renderList();
      dropdown.classList.remove('hidden');
      positionDropdown();
      control.setAttribute('aria-expanded', 'true');
      chevron.classList.add('rotate-180');
      document.addEventListener('pointerdown', onOutsidePointer, true);
      document.addEventListener('keydown', onGlobalKey, true);
      if (window.matchMedia?.('(hover: hover)').matches) {
        requestAnimationFrame(() => searchInput.focus());
      }
    };

    const close = () => {
      if (!isOpen) return;
      isOpen = false;
      dropdown.classList.add('hidden');
      control.setAttribute('aria-expanded', 'false');
      chevron.classList.remove('rotate-180');
      document.removeEventListener('pointerdown', onOutsidePointer, true);
      document.removeEventListener('keydown', onGlobalKey, true);
    };

    this._closeCreditorDropdown = close;

    renderChips();

    control.addEventListener('click', (ev) => {
      const rmBtn = ev.target.closest('[data-cred-remove]');
      if (rmBtn) {
        ev.stopPropagation();
        const idx = Number(rmBtn.dataset.credRemove);
        const cur = getSelectedList();
        if (idx >= 0 && idx < cur.length) {
          setSelectedList(cur.filter((_, i) => i !== idx));
          if (isOpen) renderList();
        }
        return;
      }
      if (isOpen) close();
      else open();
    });

    control.addEventListener('keydown', (ev) => {
      if (ev.target.closest('[data-cred-remove]')) return;
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        if (isOpen) close();
        else open();
      } else if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        if (!isOpen) open();
        searchInput.focus();
      } else if (ev.key === 'Backspace') {
        const cur = getSelectedList();
        if (cur.length) {
          ev.preventDefault();
          setSelectedList(cur.slice(0, -1));
          if (isOpen) renderList();
        }
      }
    });

    searchInput.addEventListener('input', () => {
      activeIdx = -1;
      renderList();
    });

    searchInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        if (visibleOptions.length) {
          activeIdx = activeIdx < 0 ? 0 : (activeIdx + 1) % visibleOptions.length;
          applyHighlight();
        }
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        if (visibleOptions.length) {
          activeIdx = activeIdx <= 0 ? visibleOptions.length - 1 : activeIdx - 1;
          applyHighlight();
        }
      } else if (ev.key === 'Enter' && activeIdx >= 0 && visibleOptions[activeIdx]) {
        ev.preventDefault();
        toggleValue(visibleOptions[activeIdx].value);
      }
    });

    listEl.addEventListener('change', (ev) => {
      const cb = ev.target.closest('input[data-cred-idx]');
      if (!cb) return;
      const opt = visibleOptions[Number(cb.dataset.credIdx)];
      if (opt) toggleValue(opt.value);
    });

    dropdown.querySelector('[data-cred-select-all]')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const cur = getSelectedList();
      const existing = new Set(cur.map(s => String(s || '').toLowerCase()));
      const next = [...cur];
      for (const o of visibleOptions) {
        const low = o.value.toLowerCase();
        if (!existing.has(low)) {
          existing.add(low);
          next.push(o.value);
        }
      }
      setSelectedList(next);
      renderList();
    });

    dropdown.querySelector('[data-cred-clear]')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      setSelectedList([]);
      renderList();
    });

    return wrap;
  }

  mountMultiFilter(targetEl, pickerId, key, options, placeholder, onChange) {
    if (!targetEl) return null;
    const val = Array.isArray(this.filters[key])
      ? this.filters[key]
      : (this.filters[key] ? [this.filters[key]] : []);
    const picker = makePicker({
      id: pickerId,
      options,
      value: val,
      placeholder,
      surfaceCls: 'bg-zinc-900 border-zinc-800 hover:border-zinc-700 px-2.5 py-1.5 rounded-lg',
      btnCls: 'text-xs text-zinc-100',
      multi: true,
    });
    targetEl.replaceWith(picker);
    picker.addEventListener('change', () => {
      this.filters[key] = picker.getValues();
      onChange?.();
    });
    return picker;
  }

  renderFilterField(key) {
    switch (key) {
      case 'creditor':
        return `<div class="min-w-0">
          <label for="f-creditor" class="block text-[11px] text-zinc-400 mb-1">Geschäftspartner</label>
          <div id="f-creditor-slot"></div>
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
            <span class="block text-[11px] text-zinc-400 truncate">${this.filters.categoryAnySide ? 'Sachkonto' : 'Gegenkonto'}</span>
            <div class="flex items-center gap-1 shrink-0">
              <button id="btn-category-any-side" type="button" aria-pressed="${this.filters.categoryAnySide ? 'true' : 'false'}" title="Einheitlicher Sachkonten-Filter: Konto ODER Gegenkonto filtern (inkl. Vorzeichen-Drehung aus Sicht des gefilterten Kontos)"
                class="px-1.5 py-0.5 rounded border text-[10px] leading-none transition ${this.filters.categoryAnySide ? 'bg-emerald-950/70 border-emerald-500/60 text-emerald-300' : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:text-zinc-200'}">Konto+Gegen.</button>
              <button id="btn-category-exclude" type="button" title="Zwischen Einschließen und Ausschließen wechseln"
                class="px-1.5 py-0.5 rounded border text-[10px] leading-none transition ${this.filters.categoryExclude ? 'bg-rose-950/70 border-rose-500/60 text-rose-300' : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:text-zinc-200'}">${this.filters.categoryExclude ? 'exkl.' : 'inkl.'}</button>
            </div>
          </div>
          <div id="f-category-slot"></div>
        </div>`;
      case 'accountClass':
        return `<div>
          <span class="block text-[11px] text-zinc-400 mb-1">Kontoart</span>
          <div id="f-account-class-slot"></div>
        </div>`;
      case 'costCenter':
        return `<div>
          <span class="block text-[11px] text-zinc-400 mb-1">Kostenstelle</span>
          <div id="f-cost-center-slot"></div>
        </div>`;
      case 'internalOrder':
        return `<div>
          <span class="block text-[11px] text-zinc-400 mb-1">Innenauftrag</span>
          <div id="f-internal-order-slot"></div>
        </div>`;
      case 'profitCenter':
        return `<div>
          <span class="block text-[11px] text-zinc-400 mb-1">Profit Center</span>
          <div id="f-profit-center-slot"></div>
        </div>`;
      case 'year':
        return `<div>
          <span class="block text-[11px] text-zinc-400 mb-1">Jahr</span>
          <div id="f-year-slot"></div>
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
    return this.getActiveFilterChips().length;
  }

  formatFilterDateDe(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').trim());
    return m ? `${m[3]}.${m[2]}.${m[1]}` : String(iso || '').trim();
  }

  getActiveFilterChips() {
    const chips = [];
    const f = this.filters;
    const fmtAccountLabel = (id) => {
      const acc = this.accounts.find(a => String(a.id) === String(id));
      return acc ? `${acc.id} ${acc.name}` : String(id);
    };
    const fmtClassLabel = (val) => {
      const opt = this.getAccountClassOptions().find(o => o.value === val);
      return opt ? opt.label : String(val);
    };
    const fmtCoLabel = (val, emptyLabel) => {
      if (String(val) === 'none') return emptyLabel;
      const co = this.costObjects.find(c => String(c.id) === String(val));
      return co ? (co.code ? `${co.code} – ${co.name}` : co.name) : String(val);
    };
    const joinValues = (arr, mapper) => {
      const labels = arr.map(mapper).filter(Boolean);
      if (labels.length <= 2) return labels.join(', ');
      return `${labels.slice(0, 2).join(', ')} +${labels.length - 2}`;
    };

    for (const def of this.availableFilterDefs()) {
      const key = def.key;
      const raw = f[key];
      if (key === 'creditor') {
        const arr = Array.isArray(raw) ? raw.filter(Boolean) : (raw ? [raw] : []);
        if (arr.length) chips.push({ key, label: 'Geschäftspartner', value: joinValues(arr, v => v) });
      } else if (key === 'purpose') {
        const v = String(raw || '').trim();
        if (v) chips.push({ key, label: 'Verwendungszweck', value: v });
      } else if (key === 'amount') {
        const v = String(raw || '').trim();
        const hasMin = f.minAmount !== '' && f.minAmount != null;
        const hasMax = f.maxAmount !== '' && f.maxAmount != null;
        if (v) {
          chips.push({ key, label: 'Betrag', value: v });
        } else if (hasMin || hasMax) {
          const rangeText = hasMin && hasMax ? `${f.minAmount} – ${f.maxAmount}` : (hasMin ? `≥ ${f.minAmount}` : `≤ ${f.maxAmount}`);
          chips.push({ key, label: 'Betrag', value: rangeText });
        }
      } else if (key === 'account') {
        const arr = Array.isArray(raw) ? raw.filter(Boolean) : (raw ? [raw] : []);
        if (arr.length) {
          const suffix = f.accountExclude ? ' (exkl.)' : '';
          chips.push({ key, label: 'Konto', value: joinValues(arr, fmtAccountLabel) + suffix });
        }
      } else if (key === 'category') {
        const arr = Array.isArray(raw) ? raw.filter(Boolean) : (raw ? [raw] : []);
        if (arr.length) {
          const mods = [];
          if (f.categoryAnySide) mods.push('inkl. Gegenk.');
          if (f.categoryExclude) mods.push('exkl.');
          const suffix = mods.length ? ` (${mods.join(', ')})` : '';
          const label = f.categoryAnySide ? 'Sachkonto' : 'Gegenkonto';
          chips.push({ key, label, value: joinValues(arr, fmtAccountLabel) + suffix });
        }
      } else if (key === 'accountClass') {
        const arr = Array.isArray(raw) ? raw.filter(Boolean) : (raw ? [raw] : []);
        if (arr.length) chips.push({ key, label: 'Kontoart', value: joinValues(arr, fmtClassLabel) });
      } else if (key === 'costCenter') {
        const arr = Array.isArray(raw) ? raw.filter(Boolean) : (raw ? [raw] : []);
        if (arr.length) chips.push({ key, label: 'Kostenstelle', value: joinValues(arr, v => fmtCoLabel(v, 'Ohne Kostenstelle')) });
      } else if (key === 'internalOrder') {
        const arr = Array.isArray(raw) ? raw.filter(Boolean) : (raw ? [raw] : []);
        if (arr.length) chips.push({ key, label: 'Innenauftrag', value: joinValues(arr, v => fmtCoLabel(v, 'Ohne Innenauftrag')) });
      } else if (key === 'profitCenter') {
        const arr = Array.isArray(raw) ? raw.filter(Boolean) : (raw ? [raw] : []);
        if (arr.length) chips.push({ key, label: 'Profit Center', value: joinValues(arr, v => fmtCoLabel(v, 'Ohne Profit Center')) });
      } else if (key === 'year') {
        const arr = Array.isArray(raw) ? raw.filter(Boolean) : (raw ? [raw] : []);
        if (arr.length) chips.push({ key, label: 'Jahr', value: arr.join(', ') });
      } else if (key === 'dateFrom') {
        if (raw) chips.push({ key, label: 'Von', value: this.formatFilterDateDe(raw) });
      } else if (key === 'dateTo') {
        if (raw) chips.push({ key, label: 'Bis', value: this.formatFilterDateDe(raw) });
      }
    }
    return chips;
  }

  renderActiveFilterChips() {
    if (this.filtersOpen) return '';
    const chips = this.getActiveFilterChips();
    if (!chips.length) return '';
    return `
      <div class="journal-filter-chips mb-2 sm:mb-2.5" role="list" aria-label="Aktive Detailfilter">
        ${chips.map(c => `
          <span role="listitem" class="journal-filter-chip text-zinc-200">
            <span class="text-zinc-400 shrink-0">${esc(c.label)}:</span>
            <span class="journal-filter-chip-val"><strong class="font-medium text-emerald-300">${esc(c.value)}</strong></span>
            <button type="button" data-clear-filter="${esc(c.key)}" aria-label="Filter ${esc(c.label)} entfernen" title="${esc(c.label)} entfernen" class="journal-filter-chip-remove">×</button>
          </span>
        `).join('')}
        <button type="button" id="btn-chips-reset-all" class="text-[11px] text-zinc-400 hover:text-emerald-300 px-1.5 py-0.5 transition whitespace-nowrap">Alle zurücksetzen</button>
      </div>
    `;
  }

  clearSingleFilter(key) {
    if (!key) return;
    if (MULTI_FILTER_KEYS.has(key)) {
      this.filters[key] = [];
    } else {
      this.filters[key] = '';
    }
    if (key === 'amount') {
      this.filters.minAmount = '';
      this.filters.maxAmount = '';
    }
    if (key === 'account') this.filters.accountExclude = false;
    if (key === 'category') {
      this.filters.categoryExclude = false;
      this.filters.categoryAnySide = true;
    }
    this.markManualFilterMutation();
    const bar = this.container?.querySelector('#journal-filter-bar');
    if (bar) {
      bar.innerHTML = this.renderFilterBar();
      this.bindFilterBar();
    }
    this.applyFilters(true);
  }

  bindActiveFilterChips() {
    const el = this.container?.querySelector('#journal-active-filter-chips');
    if (!el) return;
    el.querySelectorAll('[data-clear-filter]').forEach(btn => {
      btn.addEventListener('click', () => this.clearSingleFilter(btn.dataset.clearFilter));
    });
    el.querySelector('#btn-chips-reset-all')?.addEventListener('click', () => {
      this.applyJournalFilter({ reset: true }, 'manual');
    });
  }

  updateFilterToggleAndChipsUi() {
    const activeCount = this.activeFilterCount();
    const toggleBtn = this.container?.querySelector('#btn-filters-toggle');
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-expanded', String(this.filtersOpen));
      const labelEl = toggleBtn.querySelector('.filters-toggle-label');
      if (labelEl) labelEl.textContent = activeCount > 0 ? `Filter (${activeCount})` : 'Filter';
      const arrowEl = toggleBtn.querySelector('.filters-toggle-arrow');
      if (arrowEl) arrowEl.textContent = this.filtersOpen ? '▴' : '▾';
      const isHighlighted = activeCount > 0 || this.filtersOpen;
      toggleBtn.classList.toggle('border-emerald-500/60', isHighlighted);
      toggleBtn.classList.toggle('text-emerald-300', isHighlighted);
      toggleBtn.classList.toggle('bg-zinc-800', this.filtersOpen);
      toggleBtn.classList.toggle('border-zinc-700', !isHighlighted);
      toggleBtn.classList.toggle('text-zinc-300', !isHighlighted);
      toggleBtn.classList.toggle('bg-zinc-950', !this.filtersOpen);
    }
    const chipsWrap = this.container?.querySelector('#journal-active-filter-chips');
    if (chipsWrap) {
      chipsWrap.innerHTML = this.renderActiveFilterChips();
      this.bindActiveFilterChips();
    }
  }

  renderFilterBar() {
    const defs = this.availableFilterDefs();
    const activeDefs = defs.filter(f => this.visibleFilters.has(f.key));
    return `
      <div class="${this.filtersOpen ? 'block' : 'hidden'} mb-3 sm:mb-4 p-2.5 sm:p-3 bg-zinc-950/70 border border-zinc-800 rounded-lg">
        ${this.hasActiveSearch() ? `
        <div class="flex sm:hidden items-center justify-end mb-2 pb-1.5 border-b border-zinc-800/80">
          <button id="btn-filter-reset-mobile" type="button" title="Filter zurücksetzen" class="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-300">Filter zurücksetzen</button>
        </div>` : ''}
        <div id="filter-fields-wrap" class="flex flex-wrap items-end gap-2">
          ${activeDefs.length
            ? `<div class="flex-1 min-w-0 journal-filter-grid">${activeDefs.map(f => this.renderFilterField(f.key)).join('')}</div>`
            : '<div class="flex-1 text-xs text-zinc-500 py-1">Keine Filter eingeblendet – über das Zahnrad aktivieren.</div>'}
          <div id="filter-config-wrap" class="relative flex items-center gap-1.5 shrink-0 ml-auto">
            <button id="btn-filter-reset" type="button" title="Filter zurücksetzen" class="${this.hasActiveSearch() ? '' : 'hidden '}hidden sm:inline-flex px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-300 shrink-0">✕</button>
            <button id="btn-filter-config" type="button" title="Spalten, Filter &amp; Gruppierung anpassen" aria-label="Spalten, Filter &amp; Gruppierung anpassen" class="journal-gear-btn relative p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border ${this.filterConfigOpen || this.groupBy.length ? 'border-emerald-500/60 text-emerald-300' : 'border-zinc-700 text-zinc-300'} transition shrink-0">
              <svg class="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="10" cy="10" r="2.75"/>
                <path d="M16.2 12.1a1.3 1.3 0 0 0 .26 1.43l.05.05a1.58 1.58 0 1 1-2.23 2.23l-.05-.05a1.3 1.3 0 0 0-1.43-.26 1.3 1.3 0 0 0-.79 1.19v.14a1.58 1.58 0 1 1-3.16 0v-.07a1.3 1.3 0 0 0-.85-1.19 1.3 1.3 0 0 0-1.43.26l-.05.05a1.58 1.58 0 1 1-2.23-2.23l.05-.05a1.3 1.3 0 0 0 .26-1.43 1.3 1.3 0 0 0-1.19-.79h-.14a1.58 1.58 0 1 1 0-3.16h.07a1.3 1.3 0 0 0 1.19-.85 1.3 1.3 0 0 0-.26-1.43l-.05-.05a1.58 1.58 0 1 1 2.23-2.23l.05.05a1.3 1.3 0 0 0 1.43.26h.06a1.3 1.3 0 0 0 .79-1.19v-.14a1.58 1.58 0 1 1 3.16 0v.07a1.3 1.3 0 0 0 .79 1.19 1.3 1.3 0 0 0 1.43-.26l.05-.05a1.58 1.58 0 1 1 2.23 2.23l-.05.05a1.3 1.3 0 0 0-.26 1.43v.06a1.3 1.3 0 0 0 1.19.79h.14a1.58 1.58 0 1 1 0 3.16h-.07a1.3 1.3 0 0 0-1.19.79z"/>
              </svg>
              ${this.groupBy.length ? '<span class="journal-gear-dot" aria-hidden="true"></span>' : ''}
            </button>
            <div id="filter-config-popover" class="${this.filterConfigOpen ? '' : 'hidden '}absolute right-0 top-full mt-2 w-72 max-w-[calc(100vw-2rem)] max-h-[80vh] overflow-y-auto z-40 bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl">
              <div id="view-options-section">${this.renderViewOptionsPopover()}</div>
              <div id="column-config-section">${this.renderColumnConfigPopover()}</div>
              <div class="p-2.5 border-t border-zinc-800">
                <div class="flex items-center justify-between mb-2">
                  <span class="text-[11px] uppercase tracking-wide text-zinc-400 font-medium">Sichtbare Filter</span>
                  <button id="btn-filter-defaults" type="button" class="text-[11px] text-emerald-400 hover:text-emerald-300">Standard</button>
                </div>
                <div class="space-y-1 max-h-48 overflow-y-auto">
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
      </div>
    `;
  }

  countLabel() {
    if (this.loadingAll) return 'Lade alle Belege…';
    if (this.isPositionView()) {
      const s = this.computeLineSummary(this.lineItems);
      const posWord = s.count === 1 ? 'Position' : 'Positionen';
      const docWord = s.docCount === 1 ? 'Beleg' : 'Belegen';
      return `${s.count} ${posWord} (aus ${s.docCount} ${docWord})`;
    }
    const visibleRaw = this.getVisibleRawDocuments();
    const baseTotal = this.filterMode === 'all'
      ? visibleRaw.length
      : visibleRaw.filter(d => !this.isDocReversed(d)).length;
    if (this.hasActiveSearch() || this.filterMode === 'unassigned') {
      if (this.hasMoreDocs) {
        return `${this.documents.length} von ${baseTotal} geladenen Belegen`;
      }
      return `${this.documents.length} von ${baseTotal} Belegen`;
    }
    return this.hasMoreDocs ? `Letzte ${this.documents.length} Belege` : `${this.documents.length} Belege`;
  }

  renderViewOptionsPopover() {
    const defs = this.availableGroupDefs();
    const defMap = new Map(defs.map(d => [d.key, d]));
    const activeLevels = this.groupBy.filter(k => defMap.has(k));
    const activeSet = new Set(activeLevels);
    const remainingDefs = defs.filter(d => !activeSet.has(d.key));
    const visibleIds = this.documents.slice(0, this.renderLimit).map(d => String(d.id));
    const allExpanded = visibleIds.length > 0 && visibleIds.every(id => this.expandedMobileDocs.has(id));

    const canReorder = activeLevels.length > 1;
    const pillsHtml = activeLevels.map((key, idx) => {
      const def = defMap.get(key);
      return `
        <span data-group-key="${esc(key)}" data-idx="${idx}" class="vo-group-chip ${canReorder ? 'is-reorderable ' : ''}inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-[11px] text-emerald-200">
          ${canReorder ? `<span class="vo-group-drag-handle" role="button" tabindex="0" title="Ziehen oder Pfeiltasten ↑/↓ zum Sortieren" aria-label="${esc(def.label)} verschieben (Ebene ${idx + 1} von ${activeLevels.length})"><svg class="w-2.5 h-3" viewBox="0 0 8 12" fill="currentColor" aria-hidden="true"><circle cx="2" cy="2" r="1"/><circle cx="6" cy="2" r="1"/><circle cx="2" cy="6" r="1"/><circle cx="6" cy="6" r="1"/><circle cx="2" cy="10" r="1"/><circle cx="6" cy="10" r="1"/></svg></span>` : ''}
          <span class="text-[10px] text-emerald-400 font-mono">${idx + 1}.</span>
          <span class="font-medium">${esc(def.label)}</span>
          <button type="button" data-idx="${idx}" data-group-key="${esc(key)}" title="Ebene entfernen" aria-label="${esc(def.label)} entfernen" class="vo-group-remove-btn ml-0.5 text-zinc-400 hover:text-red-300 leading-none">×</button>
        </span>
      `;
    }).join('');

    const isFlat = this.groupBy.length === 0;
    const isMonth = this.groupBy.length === 1 && this.groupBy[0] === 'month';
    const isSide = this.groupBy.length === 1 && this.groupBy[0] === 'side';
    return `
      <div class="px-2.5 py-2 border-b border-zinc-800 flex items-center justify-between">
        <span class="text-xs font-semibold text-zinc-200">Ansicht &amp; Filter</span>
        ${activeLevels.length ? `<button id="vo-groups-clear" type="button" class="text-[11px] text-emerald-400 hover:text-emerald-300">Reset</button>` : ''}
      </div>
      <div class="p-2.5 space-y-2.5">
        <div class="space-y-1.5">
          <span class="block text-[11px] uppercase tracking-wide text-zinc-400 font-medium">Ansichtsmodus</span>
          <div class="flex bg-zinc-950 p-0.5 rounded-lg border border-zinc-800 text-xs" role="group" aria-label="Ansichtsmodus">
            <button id="vo-mode-flat" type="button" aria-pressed="${isFlat}" class="flex-1 px-2 py-1 rounded whitespace-nowrap transition-colors ${isFlat ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}">Liste</button>
            <button id="vo-mode-month" type="button" aria-pressed="${isMonth}" class="flex-1 px-2 py-1 rounded whitespace-nowrap transition-colors ${isMonth ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}">Nach Monat</button>
            <button id="vo-mode-side" type="button" aria-pressed="${isSide}" class="flex-1 px-2 py-1 rounded whitespace-nowrap transition-colors ${isSide ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}">Soll/Haben</button>
          </div>
        </div>
        ${defs.length ? `
        <div class="space-y-1.5">
          <label for="vo-group-select" class="block text-[11px] uppercase tracking-wide text-zinc-400 font-medium">Gruppierung</label>
          ${activeLevels.length ? `<div class="vo-group-list" role="list" aria-label="Gruppierungsebenen">${pillsHtml}</div>` : ''}
          ${remainingDefs.length ? `
            <select id="vo-group-select" aria-label="Gruppierung wählen" class="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-emerald-500">
              <option value="">${activeLevels.length ? '+ Ebene hinzufügen…' : 'Keine (flache Liste)'}</option>
              ${remainingDefs.map(d => `<option value="${esc(d.key)}">${esc(d.label)}</option>`).join('')}
            </select>
          ` : ''}
          ${activeLevels.length ? `
            <div class="flex items-center gap-1.5 pt-0.5">
              <button id="vo-groups-expand-all" type="button" class="flex-1 px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-[11px] text-zinc-300 transition">Gruppen auf</button>
              <button id="vo-groups-collapse-all" type="button" class="flex-1 px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-[11px] text-zinc-300 transition">Gruppen zu</button>
            </div>
          ` : ''}
        </div>` : ''}
        <div class="sm:hidden ${defs.length ? 'pt-2 border-t border-zinc-800' : ''}">
          <button id="vo-toggle-all-docs" type="button" class="w-full px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-200 transition text-left flex items-center justify-between">
            <span>${allExpanded ? 'Alle Belege einklappen' : 'Alle Belege ausklappen'}</span>
            <span class="text-[10px] text-zinc-400">${allExpanded ? '▴' : '▾'}</span>
          </button>
        </div>
      </div>
    `;
  }

  refreshGroupBars() {
    const bar = this.container?.querySelector('#journal-group-bar');
    if (bar) {
      bar.innerHTML = this.renderGroupBar();
      this.bindGroupBar();
    }
    const voSec = this.container?.querySelector('#view-options-section');
    if (voSec) {
      voSec.innerHTML = this.renderViewOptionsPopover();
      this.bindViewOptionsPopover();
    this.bindColumnConfigPopover();
    }
    const dot = this.container?.querySelector('#btn-filter-config .journal-gear-dot');
    const gearBtn = this.container?.querySelector('#btn-filter-config');
    const hasGrp = this.groupBy.length > 0;
    if (gearBtn) {
      gearBtn.classList.toggle('border-emerald-500/60', hasGrp || this.filterConfigOpen);
      gearBtn.classList.toggle('text-emerald-300', hasGrp || this.filterConfigOpen);
      gearBtn.classList.toggle('border-zinc-700', !hasGrp && !this.filterConfigOpen);
      gearBtn.classList.toggle('text-zinc-300', !hasGrp && !this.filterConfigOpen);
    }
    if (hasGrp && !dot && gearBtn) {
      gearBtn.insertAdjacentHTML('beforeend', '<span class="journal-gear-dot" aria-hidden="true"></span>');
    } else if (!hasGrp && dot) {
      dot.remove();
    }
    this.syncGroupModeButtons();
  }

  bindViewOptionsPopover() {
    const pop = this.container?.querySelector('#view-options-section');
    if (!pop) return;
    pop.querySelector('#vo-mode-flat')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setGroupMode('flat');
    });
    pop.querySelector('#vo-mode-month')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setGroupMode('month');
    });
    pop.querySelector('#vo-mode-side')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setGroupMode('side');
    });
    pop.querySelector('#vo-group-select')?.addEventListener('change', (e) => {
      const key = e.target.value;
      if (!key) return;
      if (!this.groupBy.includes(key)) {
        this.groupBy = [...this.groupBy, key];
        this.collapsedGroups.clear();
        this.saveGroupBy();
        this.saveCollapsedGroups();
      }
      this.refreshGroupBars();
      this.renderRowsOnly();
    });
    pop.querySelectorAll('.vo-group-remove-btn').forEach(btn => {
      btn.addEventListener('pointerdown', (e) => e.stopPropagation());
      btn.addEventListener('mousedown', (e) => e.stopPropagation());
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const key = btn.dataset.groupKey;
        const idx = Number(btn.dataset.idx);
        this.groupBy = key ? this.groupBy.filter(k => k !== key) : this.groupBy.filter((_, i) => i !== idx);
        this.collapsedGroups.clear();
        this.saveGroupBy();
        this.saveCollapsedGroups();
        this.refreshGroupBars();
        this.renderRowsOnly();
      });
    });
    this.bindGroupChipDrag(pop);
    pop.querySelector('#vo-groups-expand-all')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.collapsedGroups.clear();
      this.saveCollapsedGroups();
      this.renderRowsOnly();
    });
    pop.querySelector('#vo-groups-collapse-all')?.addEventListener('click', (e) => {
      e.stopPropagation();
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
      this.saveCollapsedGroups();
      this.renderRowsOnly();
    });
    pop.querySelector('#vo-groups-clear')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.groupBy = [];
      this.collapsedGroups.clear();
      this.saveGroupBy();
      this.saveCollapsedGroups();
      this.refreshGroupBars();
      this.renderRowsOnly();
    });
    pop.querySelector('#vo-toggle-all-docs')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleAllMobileDocs();
      this.filterConfigOpen = false;
      this.container?.querySelector('#filter-config-popover')?.classList.add('hidden');
      this.refreshGroupBars();
    });
  }

  reorderGroupBy(fromKey, toKey, placeAfter = false) {
    if (!fromKey || !toKey || fromKey === toKey) return false;
    const next = [...this.groupBy];
    const fromIdx = next.indexOf(fromKey);
    const toIdx = next.indexOf(toKey);
    if (fromIdx === -1 || toIdx === -1) return false;
    const [moved] = next.splice(fromIdx, 1);
    const targetAfterRemoval = next.indexOf(toKey);
    const insertIdx = placeAfter ? targetAfterRemoval + 1 : targetAfterRemoval;
    next.splice(insertIdx, 0, moved);
    if (JSON.stringify(next) === JSON.stringify(this.groupBy)) return false;
    this.groupBy = next;
    this.collapsedGroups.clear();
    this.saveGroupBy();
    this.saveCollapsedGroups();
    this.refreshGroupBars();
    this.renderRowsOnly();
    return true;
  }

  bindGroupChipDrag(pop) {
    const list = pop.querySelector('.vo-group-list');
    if (!list) return;
    const chips = [...list.querySelectorAll('.vo-group-chip[data-group-key]')];
    if (chips.length < 2) return;

    // Tastatur-Sortierung (ArrowUp / ArrowDown) auf dem Handle
    chips.forEach((chip) => {
      const handle = chip.querySelector('.vo-group-drag-handle');
      if (!handle) return;
      handle.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        e.preventDefault();
        e.stopPropagation();
        const currentChips = [...list.querySelectorAll('.vo-group-chip[data-group-key]')];
        const idx = currentChips.indexOf(chip);
        const dir = e.key === 'ArrowUp' ? -1 : 1;
        const targetIdx = idx + dir;
        if (targetIdx < 0 || targetIdx >= currentChips.length) return;
        const fromKey = chip.dataset.groupKey;
        const toKey = currentChips[targetIdx].dataset.groupKey;
        const changed = this.reorderGroupBy(fromKey, toKey, dir > 0);
        if (changed) {
          const nextHandle = this.container?.querySelector(`#view-options-section .vo-group-chip[data-group-key="${CSS.escape(fromKey)}"] .vo-group-drag-handle`);
          nextHandle?.focus();
        }
      });
    });

    let dragState = null;

    const clearIndicators = () => {
      list.querySelectorAll('.is-drop-before, .is-drop-after').forEach(el => {
        el.classList.remove('is-drop-before', 'is-drop-after');
      });
    };

    const cleanupDrag = () => {
      if (!dragState) return;
      const { chip, ghost, pointerId, captureEl, onMove, onUp } = dragState;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      try {
        if (captureEl && captureEl.hasPointerCapture?.(pointerId)) {
          captureEl.releasePointerCapture(pointerId);
        }
      } catch (_) {}
      chip.classList.remove('is-dragging');
      clearIndicators();
      ghost?.remove();
      dragState = null;
    };

    const updateDropTarget = (clientY) => {
      clearIndicators();
      const others = chips.filter(c => c !== dragState.chip);
      if (!others.length) {
        dragState.targetChip = null;
        dragState.placeAfter = false;
        return;
      }
      let target = null;
      let placeAfter = false;
      for (const c of others) {
        const rect = c.getBoundingClientRect();
        const mid = rect.top + rect.height / 2;
        if (clientY < mid) {
          target = c;
          placeAfter = false;
          break;
        }
        target = c;
        placeAfter = true;
      }
      if (target) {
        const fromKey = dragState.chip.dataset.groupKey;
        const toKey = target.dataset.groupKey;
        const next = [...this.groupBy];
        const fi = next.indexOf(fromKey);
        if (fi !== -1) {
          const [m] = next.splice(fi, 1);
          const ti = next.indexOf(toKey);
          if (ti !== -1) {
            next.splice(placeAfter ? ti + 1 : ti, 0, m);
          }
        }
        const wouldChange = JSON.stringify(next) !== JSON.stringify(this.groupBy);
        if (wouldChange) {
          target.classList.add(placeAfter ? 'is-drop-after' : 'is-drop-before');
          dragState.targetChip = target;
          dragState.placeAfter = placeAfter;
        } else {
          dragState.targetChip = null;
          dragState.placeAfter = false;
        }
      }
    };

    const startGhost = (state, clientX, clientY) => {
      const rect = state.chip.getBoundingClientRect();
      state.offsetX = clientX - rect.left;
      state.offsetY = clientY - rect.top;
      const ghost = state.chip.cloneNode(true);
      ghost.classList.remove('is-reorderable', 'is-dragging', 'is-drop-before', 'is-drop-after');
      ghost.classList.add('vo-group-drag-ghost');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.style.width = `${rect.width}px`;
      ghost.style.left = `${rect.left}px`;
      ghost.style.top = `${rect.top}px`;
      document.body.appendChild(ghost);
      state.ghost = ghost;
      state.chip.classList.add('is-dragging');
    };

    chips.forEach((chip) => {
      chip.addEventListener('pointerdown', (e) => {
        if (e.target.closest('.vo-group-remove-btn')) return;
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        const onHandle = Boolean(e.target.closest('.vo-group-drag-handle'));
        // Auf Touch nur über das Drag-Handle ziehen, damit Popover-Scrollen frei bleibt
        if (e.pointerType !== 'mouse' && !onHandle) return;

        e.stopPropagation();
        if (onHandle) e.preventDefault();

        const captureEl = onHandle ? e.target.closest('.vo-group-drag-handle') : chip;
        const state = {
          chip,
          captureEl,
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          offsetX: 0,
          offsetY: 0,
          active: onHandle,
          ghost: null,
          targetChip: null,
          placeAfter: false,
          onMove: null,
          onUp: null,
        };

        const onMove = (ev) => {
          if (!dragState || ev.pointerId !== state.pointerId) return;
          const dx = ev.clientX - state.startX;
          const dy = ev.clientY - state.startY;
          if (!state.active) {
            if (Math.hypot(dx, dy) < 4) return;
            state.active = true;
            startGhost(state, ev.clientX, ev.clientY);
          }
          ev.preventDefault();
          if (state.ghost) {
            state.ghost.style.left = `${ev.clientX - state.offsetX}px`;
            state.ghost.style.top = `${ev.clientY - state.offsetY}px`;
          }
          updateDropTarget(ev.clientY);
        };

        const onUp = (ev) => {
          if (!dragState || ev.pointerId !== state.pointerId) return;
          const wasActive = state.active;
          const fromKey = state.chip.dataset.groupKey;
          const toKey = state.targetChip?.dataset.groupKey;
          const placeAfter = state.placeAfter;
          const isCancel = ev.type === 'pointercancel';
          cleanupDrag();
          if (wasActive) {
            this._suppressPopoverClose = true;
            setTimeout(() => { this._suppressPopoverClose = false; }, 0);
            if (!isCancel && toKey && toKey !== fromKey) {
              this.reorderGroupBy(fromKey, toKey, placeAfter);
            }
          }
        };

        state.onMove = onMove;
        state.onUp = onUp;
        dragState = state;

        if (state.active) {
          startGhost(state, e.clientX, e.clientY);
          updateDropTarget(e.clientY);
        }
        try { captureEl?.setPointerCapture?.(e.pointerId); } catch (_) {}
        window.addEventListener('pointermove', onMove, { passive: false });
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      });
    });
  }

  toggleAllMobileDocs() {
    const visibleIds = this.documents.slice(0, this.renderLimit).map(d => String(d.id));
    if (!visibleIds.length) return;
    const allExpanded = visibleIds.every(id => this.expandedMobileDocs.has(id));
    if (allExpanded) {
      visibleIds.forEach(id => this.expandedMobileDocs.delete(id));
    } else {
      visibleIds.forEach(id => this.expandedMobileDocs.add(id));
    }
    this.renderRowsOnly();
    this.updateMobileToggleAllLabel();
  }

  updateMobileToggleAllLabel() {
    const btn = this.container?.querySelector('#btn-mobile-toggle-all');
    if (!btn) return;
    const visibleIds = this.documents.slice(0, this.renderLimit).map(d => String(d.id));
    const allExpanded = visibleIds.length > 0 && visibleIds.every(id => this.expandedMobileDocs.has(id));
    btn.textContent = allExpanded ? 'Alle zu' : 'Alle auf';
    btn.title = allExpanded ? 'Alle Belege einklappen' : 'Alle Belege ausklappen';
  }

  renderGroupBar() {
    const defs = this.availableGroupDefs();
    if (!defs.length) return '';
    const defMap = new Map(defs.map(d => [d.key, d]));
    const activeLevels = this.groupBy.filter(k => defMap.has(k));
    if (!activeLevels.length) return '';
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
      this.refreshGroupBars();
      this.renderRowsOnly();
    };

    this.container?.querySelector('#group-add-select')?.addEventListener('change', (e) => {
      const key = e.target.value;
      if (!key) return;
      if (!this.groupBy.includes(key)) {
        this.groupBy = [...this.groupBy, key];
        this.collapsedGroups.clear();
        this.saveGroupBy();
        this.saveCollapsedGroups();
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
        this.saveCollapsedGroups();
        refreshGroupView();
      });
    });

    this.container?.querySelectorAll('.group-remove-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.idx);
        this.groupBy = this.groupBy.filter((_, i) => i !== idx);
        this.collapsedGroups.clear();
        this.saveGroupBy();
        this.saveCollapsedGroups();
        refreshGroupView();
      });
    });

    this.container?.querySelector('#btn-groups-expand-all')?.addEventListener('click', () => {
      this.collapsedGroups.clear();
      this.saveCollapsedGroups();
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
      this.saveCollapsedGroups();
      this.renderRowsOnly();
    });

    this.container?.querySelector('#btn-groups-clear')?.addEventListener('click', () => {
      this.groupBy = [];
      this.collapsedGroups.clear();
      this.saveGroupBy();
      this.saveCollapsedGroups();
      refreshGroupView();
    });
  }

  formatSignedEur(val) {
    const n = Math.round((Number(val) || 0) * 100) / 100 || 0;
    return `${n >= 0 ? '+' : '-'}${Math.abs(n).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
  }

  formatCompactEur(val) {
    const n = Math.round((Number(val) || 0) * 100) / 100 || 0;
    const sign = n >= 0 ? '+' : '-';
    const abs = Math.abs(n);
    if (abs >= 1000) {
      const k = (abs / 1000).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
      return `${sign}${k}k`;
    }
    const decimals = abs >= 100 ? 0 : 2;
    return `${sign}${abs.toLocaleString('de-DE', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
  }

  computeSummary(docs) {
    if (window.FinParse?.summarizeDocuments) {
      return window.FinParse.summarizeDocuments(docs, (d) => this.findBankItem(d));
    }
    return { count: 0, activeCount: 0, inflow: 0, outflow: 0, sum: 0 };
  }

  computeLineSummary(lines) {
    if (window.FinParse?.summarizeLines) {
      return window.FinParse.summarizeLines(lines);
    }
    return { count: 0, activeCount: 0, docCount: 0, activeDocCount: 0, inflow: 0, outflow: 0, sum: 0 };
  }

  isLedgerViewActive() {
    return this.isPositionView() && (
      (Boolean(this.filters.categoryAnySide) && !this.filters.categoryExclude && Boolean(this.filters.category?.length))
      || (!this.filters.accountExclude && Boolean(this.filters.account?.length))
    );
  }

  isExpenseLedgerView() {
    if (!this.isLedgerViewActive()) return false;
    const ids = [];
    if (Boolean(this.filters.categoryAnySide) && !this.filters.categoryExclude && this.filters.category?.length) {
      ids.push(...this.filters.category);
    }
    if (!this.filters.accountExclude && this.filters.account?.length) {
      ids.push(...this.filters.account);
    }
    return ids.length > 0 && ids.every((id) => isExpenseAccount(id));
  }

  toDisplaySummary(s, invert = this.isExpenseLedgerView()) {
    if (!invert || !s) return s;
    const normZero = (v) => (Math.round((Number(v) || 0) * 100) / 100) || 0;
    return {
      ...s,
      inflow: normZero(-s.outflow),
      outflow: normZero(-s.inflow),
      sum: normZero(-s.sum)
    };
  }

  renderPositionViewToggleHtml() {
    const posActive = this.isPositionView();
    const isAuto = this.positionViewMode === 'auto' && this.hasPositionLevelFilter();
    const activeCls = 'stash-brand-grad font-semibold';
    const idleCls = 'text-zinc-400 hover:text-zinc-200';
    return `
      <div class="inline-flex items-center bg-zinc-950 p-0.5 rounded-lg border border-zinc-800 text-[11px] shrink-0" role="group" aria-label="Darstellungsebene">
        <button type="button" data-pos-view-mode="docs" aria-pressed="${!posActive}" title="Belegköpfe mit Bruttobetrag anzeigen" class="pos-view-toggle-btn px-2 py-0.5 rounded whitespace-nowrap transition-colors ${!posActive ? activeCls : idleCls}">Belege</button>
        <button type="button" data-pos-view-mode="positions" aria-pressed="${posActive}" title="${isAuto ? 'Automatisch aktiv durch Positionsfilter – Einzelposten mit Teilbeträgen' : 'Einzelposten (Split-Zeilen) mit Teilbeträgen anzeigen'}" class="pos-view-toggle-btn px-2 py-0.5 rounded whitespace-nowrap transition-colors ${posActive ? activeCls : idleCls}">Positionen${isAuto ? ' •' : ''}</button>
      </div>
    `;
  }

  renderDcSideFilterHtml() {
    const cur = this.filters.dcSide === 'debit' || this.filters.dcSide === 'credit' ? this.filters.dcSide : '';
    const activeCls = 'stash-brand-grad font-semibold';
    const idleCls = 'text-zinc-400 hover:text-zinc-200';
    return `
      <div class="inline-flex items-center bg-zinc-950 p-0.5 rounded-lg border border-zinc-800 text-[11px] shrink-0" role="group" aria-label="Soll/Haben-Filter">
        <button type="button" data-dc-side="" aria-pressed="${cur === ''}" class="dc-side-btn px-2 py-0.5 rounded whitespace-nowrap transition-colors ${cur === '' ? activeCls : idleCls}">Alle</button>
        <button type="button" data-dc-side="debit" aria-pressed="${cur === 'debit'}" class="dc-side-btn px-2 py-0.5 rounded whitespace-nowrap transition-colors ${cur === 'debit' ? activeCls : idleCls}">Soll</button>
        <button type="button" data-dc-side="credit" aria-pressed="${cur === 'credit'}" class="dc-side-btn px-2 py-0.5 rounded whitespace-nowrap transition-colors ${cur === 'credit' ? activeCls : idleCls}">Haben</button>
      </div>
    `;
  }

  renderSummaryBar() {
    const grp = this.clearingGroupFilter && this.clearingIndex
      ? this.clearingIndex.groupsById.get(this.clearingGroupFilter)
      : null;
    const grpSeq = grp ? (this.clearingIndex.groupSeqById.get(grp.groupId) || '') : '';
    const grpBanner = grp ? `
      <div class="mb-2 px-3 py-2 rounded-lg bg-sky-500/10 border border-sky-500/30 flex flex-wrap items-center justify-between gap-2 text-xs text-sky-200">
        <span>🔗 <b>Verknüpfte Gruppe #${esc(grpSeq)}</b> (${grp.isBatch ? `n:1 Sammelausgleich · ${grp.openDocIds.length} Bons` : '1:1 Ausgleich'} · ${esc(grp.clearingDate)})</span>
        <button type="button" id="btn-clear-group-filter" class="px-2 py-0.5 rounded bg-sky-500/20 hover:bg-sky-500/30 text-sky-100 border border-sky-500/40 transition">Filter aufheben ×</button>
      </div>
    ` : '';
    const toggleHtml = this.renderPositionViewToggleHtml();
    const dcSideHtml = this.renderDcSideFilterHtml();
    const posView = this.isPositionView();
    const exportCount = posView ? this.lineItems.length : this.documents.length;
    const csvBtnHtml = this.renderCsvExportButtonHtml(exportCount);
    if (!exportCount) {
      return `${grpBanner}<div class="journal-desktop-flex mb-2 flex-wrap items-center justify-end gap-1.5">${dcSideHtml}${toggleHtml}${csvBtnHtml}</div>`;
    }
    const ledgerViewActive = this.isLedgerViewActive();
    const invertExpense = this.isExpenseLedgerView();
    const inflowLabel = invertExpense ? 'Erstattungen' : 'Einnahmen';
    const s = this.toDisplaySummary(posView ? this.computeLineSummary(this.lineItems) : this.computeSummary(this.documents), invertExpense);
    const saldoCls = s.sum >= 0 ? 'text-emerald-400' : 'text-rose-400';
    const labelCount = posView
      ? `${s.activeCount} ${s.activeCount === 1 ? 'Position' : 'Positionen'} (aus ${s.activeDocCount} ${s.activeDocCount === 1 ? 'Beleg' : 'Belegen'})`
      : `${s.activeCount} ${s.activeCount === 1 ? 'Beleg' : 'Belege'}`;
    const ledgerTitle = invertExpense
      ? 'Aufwandskonto (4xxx): Cashflow-Darstellung invertiert (Soll = negativ/Ausgaben, Haben = positiv/Erstattungen)'
      : 'Vorzeichen sind aus Sicht des gefilterten Sachkontos (Konto ODER Gegenkonto) normiert';
    const ledgerBadge = ledgerViewActive
      ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-950/70 border border-emerald-500/40 text-emerald-300 shrink-0" title="${ledgerTitle}">Sachkontosicht</span>`
      : '';
    const exactHint = `Gesamtsumme (${labelCount}${ledgerViewActive ? ', Sachkontosicht' : ''}): ${inflowLabel} ${this.formatSignedEur(s.inflow)} · Ausgaben ${this.formatSignedEur(s.outflow)} · Saldo ${this.formatSignedEur(s.sum)}`;
    return `${grpBanner}
      <div class="journal-mobile-block mb-2">
        <div id="journal-summary-mobile" role="button" tabindex="0" title="${esc(exactHint)}"
          data-summary-hint="${esc(exactHint)}"
          class="w-full min-w-0 px-3 py-2 rounded-lg bg-zinc-950/70 border border-zinc-800 flex items-center justify-between gap-2 text-xs font-mono tabular-nums whitespace-nowrap cursor-pointer">
          <span class="text-zinc-400 font-sans shrink-0">${s.activeCount} ${posView ? (s.activeCount === 1 ? 'Position' : 'Positionen') : (s.activeCount === 1 ? 'Beleg' : 'Belege')}</span>
          <span class="font-semibold shrink-0 ${saldoCls}">Saldo ${this.formatSignedEur(s.sum)}</span>
        </div>
      </div>
      <div class="journal-desktop-flex flex-wrap mb-2 px-3 py-1.5 rounded-lg bg-zinc-950/70 border border-zinc-800 items-center justify-between gap-x-4 gap-y-1.5 text-xs">
        <div class="flex items-center gap-2 min-w-0">
          <span class="text-zinc-400 font-medium whitespace-nowrap shrink-0">Gesamtsumme <span class="text-zinc-500">(${esc(labelCount)})</span></span>
          ${ledgerBadge}
          ${dcSideHtml}
          ${toggleHtml}
        </div>
        <div class="flex items-center gap-3 shrink-0">
          <div class="flex items-center gap-x-2.5 font-mono tabular-nums whitespace-nowrap shrink-0">
            <span class="text-zinc-400 whitespace-nowrap shrink-0">${inflowLabel} <span class="text-emerald-400 font-medium">${this.formatSignedEur(s.inflow)}</span></span>
            <span class="text-zinc-600 shrink-0">·</span>
            <span class="text-zinc-400 whitespace-nowrap shrink-0">Ausgaben <span class="text-zinc-200 font-medium">${this.formatSignedEur(s.outflow)}</span></span>
            <span class="text-zinc-600 shrink-0">·</span>
            <span class="text-zinc-300 font-semibold whitespace-nowrap shrink-0">Saldo <span class="${saldoCls}">${this.formatSignedEur(s.sum)}</span></span>
          </div>
          ${csvBtnHtml}
        </div>
      </div>
    `;
  }

  renderCsvExportButtonHtml(exportCount) {
    const disabled = exportCount <= 0;
    const title = disabled
      ? 'Keine Buchungen zum Exportieren'
      : `Aktuelle Ansicht (${exportCount} ${this.isPositionView() ? (exportCount === 1 ? 'Position' : 'Positionen') : (exportCount === 1 ? 'Beleg' : 'Belege')}) als CSV herunterladen`;
    return `<button type="button" data-action="export-journal-csv" ${disabled ? 'disabled aria-disabled="true"' : ''} title="${esc(title)}"
      class="btn-export-journal-csv journal-desktop-inline-flex items-center gap-1 px-2 py-0.5 sm:ml-2 rounded-md font-sans text-xs font-medium bg-zinc-950/80 hover:bg-zinc-800/80 border border-zinc-800 hover:border-zinc-700 text-zinc-400 hover:text-zinc-100 transition shrink-0 whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-zinc-950/80 disabled:hover:border-zinc-800 disabled:hover:text-zinc-400">
      <svg class="w-3 h-3 shrink-0 opacity-80" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
        <polyline points="7 10 12 15 17 10"/>
        <line x1="12" y1="15" x2="12" y2="3"/>
      </svg>
      <span>CSV</span>
    </button>`;
  }

  // RFC-4180 CSV-Zelle für DACH-Excel (Trennzeichen ';', Dezimalkomma).
  // Neutralisiert Formula-Injection (=, +, -, @, Tab, CR) nur bei Nicht-Zahlen,
  // damit negative Beträge wie "-27,94" als Zahlen lesbar bleiben.
  formatCsvCell(val, { normalizeNewlines = false } = {}) {
    let s = String(val ?? '');
    if (normalizeNewlines) s = s.replace(/[\r\n]+/g, ' ').trim();
    const trimmed = s.trim();
    const isNumeric = /^-?\d+(?:[.,]\d+)?$/.test(trimmed);
    if (/^[=+\-@\t\r]/.test(s) && !isNumeric) s = "'" + s;
    return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  formatCsvAmount(val) {
    const n = Math.round((Number(val) || 0) * 100) / 100 || 0;
    return n.toFixed(2).replace('.', ',');
  }

  getExportItems() {
    const posView = this.isPositionView();
    const tree = posView ? this.getLineGroupTree() : this.getGroupTree();
    if (!tree) return posView ? [...this.lineItems] : [...this.documents];
    const ordered = [];
    const walk = (nodes) => {
      for (const node of nodes || []) {
        if (node.children) walk(node.children);
        else if (posView && Array.isArray(node.lines)) ordered.push(...node.lines);
        else if (!posView && Array.isArray(node.docs)) ordered.push(...node.docs);
      }
    };
    walk(tree);
    return ordered;
  }

  buildExportFilename() {
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const slug = (s) => String(s || '')
      .toLowerCase()
      .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');

    const parts = ['stash-buchungen', dateStr];
    if (this.isPositionView()) parts.push('positionen');
    if (this.filters.dcSide === 'debit') parts.push('soll');
    else if (this.filters.dcSide === 'credit') parts.push('haben');
    if (this.filterMode === 'unassigned') parts.push('4990');
    else if (this.filterMode === 'all') parts.push('inkl-stornos');

    const catSel = Array.isArray(this.filters.category) ? this.filters.category : [];
    if (catSel.length === 1) parts.push(`konto-${slug(catSel[0])}`);
    const yearSel = Array.isArray(this.filters.year) ? this.filters.year : [];
    if (yearSel.length === 1 && !this.filters.dateFrom && !this.filters.dateTo) parts.push(slug(yearSel[0]));
    if (this.filters.dateFrom || this.filters.dateTo) {
      parts.push([slug(this.filters.dateFrom), slug(this.filters.dateTo)].filter(Boolean).join('_'));
    }

    const base = parts.filter(Boolean).join('-').replace(/-+/g, '-').slice(0, 96).replace(/-+$/g, '');
    return `${base || `stash-buchungen-${dateStr}`}.csv`;
  }

  buildJournalCsv() {
    const posView = this.isPositionView();
    const items = this.getExportItems();
    const header = [
      'Belegnr.', 'Datum', 'Konto', 'Geschäftspartner', 'Verwendungszweck',
      'Gegenkonto', 'Kostenstelle', 'Innenauftrag', 'Profit Center',
      'Betrag', 'Währung', 'Status', 'Typ'
    ];
    const rows = [header.map(h => this.formatCsvCell(h))];
    const invertExpense = this.isExpenseLedgerView();

    for (const raw of items) {
      if (posView) {
        const line = raw;
        const e = this.buildLineRowEntry(line);
        const docNum = window.FinParse?.getDocNumber ? window.FinParse.getDocNumber(line.doc) : '';
        const accId = String(line.item?.account_id || '');
        const accName = this.getAccountName(accId);
        const counterText = accName && accName !== accId && !accName.startsWith(`${accId} `)
          ? `${accId} ${accName}`
          : (accName || accId);
        const rawAmt = Math.round((Number(line.lineAmount) || 0) * 100) / 100 || 0;
        const numAmt = invertExpense ? (-rawAmt || 0) : rawAmt;
        const amountOut = e.isSalary ? e.mask : this.formatCsvAmount(numAmt);
        const statusLabel = e.isOrigReversed
          ? 'Storniert'
          : (e.isStDoc ? 'Storno' : (e.isReversed ? 'Storniert' : (line.doc.status === 'open' ? 'Offen' : (line.doc.status === 'partially_cleared' ? 'Teilweise' : 'Gebucht'))));
        const typLabel = line.isSplit ? 'Position (Split)' : 'Position';
        rows.push([
          this.formatCsvCell(docNum),
          this.formatCsvCell(e.displayDate),
          this.formatCsvCell(e.bankFullName),
          this.formatCsvCell(e.creditor, { normalizeNewlines: true }),
          this.formatCsvCell(e.descPurpose, { normalizeNewlines: true }),
          this.formatCsvCell(counterText, { normalizeNewlines: true }),
          this.formatCsvCell(e.costCenterText, { normalizeNewlines: true }),
          this.formatCsvCell(e.internalOrderText, { normalizeNewlines: true }),
          this.formatCsvCell(e.profitCenterText, { normalizeNewlines: true }),
          this.formatCsvCell(amountOut),
          this.formatCsvCell(line.doc.currency || 'EUR'),
          this.formatCsvCell(statusLabel),
          this.formatCsvCell(typLabel)
        ]);
      } else {
        const doc = raw;
        const e = this.buildRowEntry(doc);
        const docNum = window.FinParse?.getDocNumber ? window.FinParse.getDocNumber(doc) : '';
        const counterText = (e.counterItems || []).map(ci => {
          const cid = String(ci.account_id || '');
          const cname = this.getAccountName(cid);
          return cname && cname !== cid && !cname.startsWith(`${cid} `) ? `${cid} ${cname}` : (cname || cid);
        }).filter(Boolean).join(' | ');
        const numAmt = Math.round((Number(e.bankItem?.amount) || 0) * 100) / 100 || 0;
        const amountOut = e.isSalary ? e.mask : this.formatCsvAmount(numAmt);
        const statusLabel = e.isOrigReversed
          ? 'Storniert'
          : (e.isStDoc ? 'Storno' : (e.isReversed ? 'Storniert' : (doc.status === 'open' ? 'Offen' : (doc.status === 'partially_cleared' ? 'Teilweise' : 'Gebucht'))));
        rows.push([
          this.formatCsvCell(docNum),
          this.formatCsvCell(e.displayDate),
          this.formatCsvCell(e.bankFullName),
          this.formatCsvCell(e.creditor, { normalizeNewlines: true }),
          this.formatCsvCell(e.descPurpose, { normalizeNewlines: true }),
          this.formatCsvCell(counterText, { normalizeNewlines: true }),
          this.formatCsvCell(e.costCenterText, { normalizeNewlines: true }),
          this.formatCsvCell(e.internalOrderText, { normalizeNewlines: true }),
          this.formatCsvCell(e.profitCenterText, { normalizeNewlines: true }),
          this.formatCsvCell(amountOut),
          this.formatCsvCell(doc.currency || 'EUR'),
          this.formatCsvCell(statusLabel),
          this.formatCsvCell('Beleg')
        ]);
      }
    }

    // UTF-8 BOM (\uFEFF) + Semikolon + CRLF für direktes Öffnen in Excel (DACH)
    return {
      csv: '\uFEFF' + rows.map(r => r.join(';')).join('\r\n'),
      count: items.length,
      filename: this.buildExportFilename(),
      posView
    };
  }

  exportJournalCsv() {
    const { csv, count, filename, posView } = this.buildJournalCsv();
    if (!count) {
      this.onNotify('Keine Buchungen zum Exportieren vorhanden.');
      return;
    }
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    this.onNotify(`✓ ${count} ${posView ? (count === 1 ? 'Position' : 'Positionen') : (count === 1 ? 'Beleg' : 'Belege')} als CSV exportiert (${filename}).`);
  }

  renderGrandTotalRow() {
    const posView = this.isPositionView();
    const s = this.toDisplaySummary(posView ? this.computeLineSummary(this.lineItems) : this.computeSummary(this.documents));
    const saldoCls = s.sum >= 0 ? 'text-emerald-400' : 'text-rose-400';
    const splitInfo = s.inflow > 0 && s.outflow < 0
      ? `<span class="hidden sm:inline text-[11px] font-normal text-zinc-400 font-mono tabular-nums">${this.formatSignedEur(s.inflow)} / ${this.formatSignedEur(s.outflow)}</span>`
      : '';
    const badgeText = posView ? `${s.activeCount} Pos.` : String(s.activeCount);
    return `
      <div class="px-2.5 py-2.5 bg-zinc-950/90 border-t-2 border-zinc-700 flex items-center justify-between gap-2 text-xs sm:text-sm">
        <div class="flex items-center gap-2 min-w-0">
          <span class="font-semibold text-zinc-200">Gesamtsumme</span>
          <span class="text-[11px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 tabular-nums">${esc(badgeText)}</span>
        </div>
        <div class="flex items-center gap-3 shrink-0">
          ${splitInfo}
          <span class="font-mono font-semibold tabular-nums ${saldoCls}">${this.formatSignedEur(s.sum)}</span>
        </div>
      </div>
    `;
  }

  renderTableHeadHtml() {
    const cols = this.getVisibleColumns();
    return `<tr>${cols.map(col => {
      const alignCls = col.align === 'right' ? 'text-right' : (col.align === 'center' ? 'text-center' : 'text-left');
      const widthStyle = col.width && col.width !== 'auto' ? ` style="width:${col.width}"` : '';
      if (col.id === 'select') {
        return `<th data-col-id="select"${widthStyle} class="${alignCls}">
          <label class="inline-flex items-center justify-center cursor-pointer" title="Alle sichtbaren Belege auswählen">
            <input id="select-all-docs" type="checkbox" class="rounded border-zinc-600 bg-zinc-950 text-emerald-500 focus:ring-0 cursor-pointer">
          </label>
        </th>`;
      }
      return `<th data-col-id="${esc(col.id)}" draggable="true" title="Ziehen, um Spalte zu verschieben"${widthStyle} class="journal-th-draggable ${alignCls}${col.id === 'amount' ? ' pr-1' : ''}">${esc(col.label)}</th>`;
    }).join('')}</tr>`;
  }

  renderTableFootHtml() {
    const posView = this.isPositionView();
    if (posView ? !this.lineItems.length : !this.documents.length) return '';
    const cols = this.getVisibleColumns();
    const s = this.toDisplaySummary(posView ? this.computeLineSummary(this.lineItems) : this.computeSummary(this.documents));
    const saldoCls = s.sum >= 0 ? 'text-emerald-400' : 'text-rose-400';
    const splitInfo = s.inflow > 0 && s.outflow < 0
      ? `<span class="text-[11px] font-normal text-zinc-400 font-mono tabular-nums">${this.formatSignedEur(s.inflow)} / ${this.formatSignedEur(s.outflow)}</span>`
      : '';
    const badgeText = posView
      ? `${s.activeCount} ${s.activeCount === 1 ? 'Position' : 'Positionen'} · ${s.activeDocCount} ${s.activeDocCount === 1 ? 'Beleg' : 'Belege'}`
      : String(s.activeCount);
    const amountIdx = cols.findIndex(c => c.id === 'amount');
    if (amountIdx < 0) {
      return `<tr class="text-xs sm:text-sm"><td colspan="${Math.max(1, cols.length)}">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2"><span class="font-semibold text-zinc-200">Gesamtsumme</span><span class="text-[11px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 tabular-nums">${esc(badgeText)}</span></div>
          <div class="flex items-center gap-3">${splitInfo}<span class="font-mono font-semibold tabular-nums ${saldoCls}">${this.formatSignedEur(s.sum)}</span></div>
        </div>
      </td></tr>`;
    }
    const labelBlock = `<div class="flex items-center justify-between gap-3">
      <div class="flex items-center gap-2 min-w-0">
        <span class="font-semibold text-zinc-200">Gesamtsumme</span>
        <span class="text-[11px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 tabular-nums">${esc(badgeText)}</span>
      </div>
      ${splitInfo}
    </div>`;
    const amountCell = `<td class="text-right font-mono text-sm font-semibold tabular-nums whitespace-nowrap pr-1 ${saldoCls}">${this.formatSignedEur(s.sum)}</td>`;
    const trailingCols = cols.length - amountIdx - 1;
    if (amountIdx === 0) {
      return `<tr class="text-xs sm:text-sm">${amountCell}${trailingCols > 0 ? `<td colspan="${trailingCols}">${labelBlock}</td>` : ''}</tr>`;
    }
    return `<tr class="text-xs sm:text-sm"><td colspan="${amountIdx}">${labelBlock}</td>${amountCell}${trailingCols > 0 ? `<td colspan="${trailingCols}"></td>` : ''}</tr>`;
  }

  renderEmptyStateHtml() {
    if (this.filterMode === 'unassigned' && this.hasMoreDocs) {
      if (this.loadingAll) {
        return '<p class="text-sm text-zinc-400 py-4">Lade alle Belege für Klärung 4990…</p>';
      }
      const globalHint = this.globalUnassignedCount > 0
        ? ` Im Gesamtbestand sind <b>${this.globalUnassignedCount}</b> Klärungsbelege vorhanden.`
        : ' Möglicherweise liegen ältere Klärungsbelege außerhalb dieses Fensters.';
      return `
        <div class="my-3 p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs sm:text-sm flex flex-wrap items-center justify-between gap-3">
          <div>
            Keine Klärungsbelege (4990) im aktuellen Fenster („${esc(this.loadLimitLabel())}“).${globalHint}
          </div>
          <button type="button" id="btn-expand-4990-scope" class="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium shrink-0 transition">
            Alle Belege laden
          </button>
        </div>
      `;
    }
    if (this.hasActiveSearch()) {
      return `
        <div class="my-3 p-4 rounded-xl bg-zinc-950/70 border border-zinc-800 text-center space-y-2.5">
          <p class="text-sm text-zinc-400">Keine Belege für die aktuellen Filter gefunden.</p>
          <button type="button" id="btn-empty-filter-reset" class="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-600 text-zinc-100 text-xs font-medium transition">
            Filter zurücksetzen
          </button>
        </div>
      `;
    }
    return '<p class="text-sm text-zinc-500 py-4">Keine Belege für diesen Filter vorhanden.</p>';
  }

  renderDesktopRowsHtml() {
    const colCount = Math.max(1, this.getVisibleColumns().length);
    const posView = this.isPositionView();
    const hasRows = posView ? this.lineItems.length > 0 : this.documents.length > 0;
    if (!hasRows) {
      return `<tr><td colspan="${colCount}" class="px-2">${this.renderEmptyStateHtml()}</td></tr>`;
    }
    const tree = posView ? this.getLineGroupTree() : this.getGroupTree();
    this._renderedGroupDocIds = new Map();
    if (!tree) {
      const source = posView ? this.lineItems : this.documents;
      const visible = source.slice(0, this.renderLimit);
      const remaining = source.length - visible.length;
      const rowsHtml = posView
        ? visible.map(line => this.renderDesktopLineRow(line)).join('')
        : visible.map(doc => this.renderDesktopRow(doc)).join('');
      const loadMoreHtml = remaining <= 0 ? '' : `
        <tr><td colspan="${colCount}" class="py-3">
          <div class="flex items-center justify-center gap-2">
            <button type="button" id="btn-load-more-rows" class="text-xs px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 transition">
              Weitere ${Math.min(RENDER_CHUNK_SIZE, remaining)} anzeigen (${visible.length} von ${source.length})
            </button>
            <button type="button" id="btn-load-all-rows" class="text-xs px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-400 hover:text-zinc-200 transition">
              Alle ${source.length}
            </button>
          </div>
        </td></tr>
      `;
      return rowsHtml + loadMoreHtml;
    }
    const hideSal = !!window.FinPrivacy?.isSalaryHidden();
    const mask = window.FinPrivacy?.MASK || '•••• €';
    const busy = this._bulkReversing || this._bulkAssigning;
    const nodeHasSalary = (n) => {
      if (n.docs?.some(d => window.FinPrivacy?.isSalaryDoc(d))) return true;
      return Array.isArray(n.children) && n.children.some(nodeHasSalary);
    };
    const renderNodes = (nodes) => nodes.map(node => {
      const isCollapsed = this.collapsedGroups.has(node.path);
      const indentPx = node.level * 16;
      const selectableIds = (node.docs || []).filter(d => d.status !== 'reversed').map(d => String(d.id));
      this._renderedGroupDocIds.set(node.path, selectableIds);
      const allSel = selectableIds.length > 0 && selectableIds.every(id => this.selectedDocIds.has(id));
      const invertExpense = this.isExpenseLedgerView();
      const inflowLabel = invertExpense ? 'Erstattungen' : 'Einnahmen';
      const dispNode = this.toDisplaySummary(node, invertExpense);
      const maskNode = hideSal && nodeHasSalary(node);
      const sumText = maskNode ? mask : this.formatSignedEur(dispNode.sum);
      const inflowText = maskNode ? mask : this.formatSignedEur(dispNode.inflow);
      const outflowText = this.formatSignedEur(dispNode.outflow);
      const sumColor = dispNode.sum >= 0 ? 'text-emerald-400' : 'text-rose-400';
      const displayLabel = node.colKey === 'month' && !node.empty
        ? this.formatMonthGroupLabel(node.label)
        : node.label;
      const countText = posView
        ? `${node.count} ${node.count === 1 ? 'Position' : 'Positionen'}`
        : `${node.count} ${node.count === 1 ? 'Beleg' : 'Belege'}`;
      const bgCls = node.level === 0
        ? 'bg-zinc-950/90 border-y border-zinc-800/90'
        : 'bg-zinc-900/60 border-b border-zinc-800/60';
      const encodedPath = esc(this.encodeGroupPath(node.path));
      const headerHtml = `<tr class="group-header-row"><td colspan="${colCount}">
        <div data-group-path="${encodedPath}" style="padding-left: ${8 + indentPx}px"
          class="group-header w-full pr-2 py-2 ${bgCls} hover:bg-zinc-800/70 flex items-center gap-3 transition">
          <label class="group-check-wrap journal-check-col flex items-center shrink-0 cursor-pointer" title="Alle Belege dieser Gruppe auswählen">
            <input type="checkbox" data-group-path="${encodedPath}" ${allSel ? 'checked' : ''} ${selectableIds.length === 0 || busy ? 'disabled' : ''}
              class="group-select rounded border-zinc-600 bg-zinc-950 text-emerald-500 focus:ring-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">
          </label>
          <button type="button" data-group-path="${encodedPath}" aria-expanded="${!isCollapsed}"
            class="group-header-toggle flex-1 min-w-0 text-left flex items-center justify-between gap-2">
            <div class="flex items-center gap-2 min-w-0">
              <span class="text-[10px] text-zinc-400 w-3 shrink-0">${isCollapsed ? '▶' : '▼'}</span>
              ${node.colKey !== 'month' && node.colKey !== 'side' ? `<span class="text-[11px] text-zinc-500 shrink-0">${esc(node.colLabel)}:</span>` : ''}
              <span class="text-xs sm:text-sm font-semibold ${node.colKey === 'side' ? (node.key === 'debit' ? 'text-emerald-300' : 'text-rose-300') : 'text-zinc-100'} truncate">${esc(displayLabel)}</span>
              <span class="text-[11px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 shrink-0 tabular-nums">${countText}</span>
            </div>
            ${node.colKey === 'side'
              ? `<div class="flex items-center gap-x-2 shrink-0 font-mono tabular-nums text-xs whitespace-nowrap"><span class="text-zinc-400">Zwischensumme</span><span class="font-semibold ${sumColor}">${sumText}</span></div>`
              : `<div class="flex items-center gap-x-3 shrink-0 font-mono tabular-nums text-xs whitespace-nowrap">
              <span class="text-zinc-400">${inflowLabel} <span class="text-emerald-400 font-medium">${inflowText}</span></span>
              <span class="text-zinc-600">·</span>
              <span class="text-zinc-400">Ausgaben <span class="text-zinc-200 font-medium">${outflowText}</span></span>
              <span class="text-zinc-600">·</span>
              <span class="text-zinc-300 font-semibold">Saldo <span class="${sumColor}">${sumText}</span></span>
            </div>`}
          </button>
        </div>
      </td></tr>`;
      if (isCollapsed) return headerHtml;
      const bodyHtml = node.children
        ? renderNodes(node.children)
        : (posView
          ? (node.lines && node.lines.length
            ? node.lines.map(line => this.renderDesktopLineRow(line)).join('')
            : `<tr><td colspan="${colCount}" style="padding-left: ${indentPx + 24}px" class="py-2.5 text-xs text-zinc-500 border-b border-zinc-800/60">Keine Positionen in dieser Gruppe.</td></tr>`)
          : (node.docs && node.docs.length
            ? node.docs.map(doc => this.renderDesktopRow(doc)).join('')
            : `<tr><td colspan="${colCount}" style="padding-left: ${indentPx + 24}px" class="py-2.5 text-xs text-zinc-500 border-b border-zinc-800/60">Keine Belege in dieser Gruppe.</td></tr>`));
      return headerHtml + bodyHtml;
    }).join('');
    return renderNodes(tree);
  }

  renderDocListHtml() {
    const posView = this.isPositionView();
    const hasRows = posView ? this.lineItems.length > 0 : this.documents.length > 0;
    if (!hasRows) {
      return this.renderEmptyStateHtml();
    }
    const tree = posView ? this.getLineGroupTree() : this.getGroupTree();
    if (!tree) {
      const source = posView ? this.lineItems : this.documents;
      const visible = source.slice(0, this.renderLimit);
      const remaining = source.length - visible.length;
      const rowsHtml = posView
        ? visible.map(line => this.renderLineRow(line)).join('')
        : visible.map(doc => this.renderRow(doc)).join('');
      const loadMoreHtml = remaining <= 0 ? '' : `
        <div class="py-3 flex items-center justify-center gap-2">
          <button type="button" id="btn-load-more-rows" class="text-xs px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 transition">
            Weitere ${Math.min(RENDER_CHUNK_SIZE, remaining)} anzeigen (${visible.length} von ${source.length})
          </button>
          <button type="button" id="btn-load-all-rows" class="text-xs px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-400 hover:text-zinc-200 transition">
            Alle ${source.length}
          </button>
        </div>
      `;
      return rowsHtml + loadMoreHtml + this.renderGrandTotalRow();
    }
    const hideSal = !!window.FinPrivacy?.isSalaryHidden();
    const mask = window.FinPrivacy?.MASK || '•••• €';
    const busy = this._bulkReversing || this._bulkAssigning;
    const nodeHasSalary = (n) => {
      if (n.docs?.some(d => window.FinPrivacy?.isSalaryDoc(d))) return true;
      return Array.isArray(n.children) && n.children.some(nodeHasSalary);
    };
    const renderNodes = (nodes) => nodes.map(node => {
      const isCollapsed = this.collapsedGroups.has(node.path);
      const indentPx = node.level * 16;
      const selectableIds = (node.docs || []).filter(d => d.status !== 'reversed').map(d => String(d.id));
      const allSel = selectableIds.length > 0 && selectableIds.every(id => this.selectedDocIds.has(id));
      const dispNode = this.toDisplaySummary(node);
      const maskNode = hideSal && nodeHasSalary(node);
      const sumText = maskNode ? mask : this.formatSignedEur(dispNode.sum);
      const sumColor = dispNode.sum >= 0 ? 'text-emerald-400' : 'text-rose-400';
      const displayLabel = node.colKey === 'month' && !node.empty
        ? this.formatMonthGroupLabel(node.label)
        : node.label;
      const countText = posView
        ? `${node.count} ${node.count === 1 ? 'Position' : 'Positionen'}`
        : `${node.count} ${node.count === 1 ? 'Beleg' : 'Belege'}`;
      const bgCls = node.level === 0
        ? 'bg-zinc-950/90 border-y border-zinc-800/90'
        : 'bg-zinc-900/60 border-b border-zinc-800/60';
      const encodedPath = esc(this.encodeGroupPath(node.path));
      const headerHtml = `
        <div data-group-path="${encodedPath}" style="padding-left: ${8 + indentPx}px"
          class="group-header w-full pr-2 py-2 ${bgCls} hover:bg-zinc-800/70 flex items-center gap-2 transition">
          <label class="group-check-wrap journal-check-col flex items-center shrink-0 cursor-pointer" title="Alle Belege dieser Gruppe auswählen">
            <input type="checkbox" data-group-path="${encodedPath}" ${allSel ? 'checked' : ''} ${selectableIds.length === 0 || busy ? 'disabled' : ''}
              class="group-select rounded border-zinc-600 bg-zinc-950 text-emerald-500 focus:ring-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">
          </label>
          <button type="button" data-group-path="${encodedPath}" aria-expanded="${!isCollapsed}"
            class="group-header-toggle flex-1 min-w-0 text-left flex items-center justify-between gap-2">
            <div class="flex items-center gap-2 min-w-0">
              <span class="text-[10px] text-zinc-400 w-3 shrink-0">${isCollapsed ? '▶' : '▼'}</span>
              ${node.colKey !== 'month' && node.colKey !== 'side' ? `<span class="text-[11px] text-zinc-500 shrink-0">${esc(node.colLabel)}:</span>` : ''}
              <span class="text-xs font-semibold ${node.colKey === 'side' ? (node.key === 'debit' ? 'text-emerald-300' : 'text-rose-300') : 'text-zinc-100'} truncate">${esc(displayLabel)}</span>
              <span class="text-[11px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 shrink-0 tabular-nums">${countText}</span>
            </div>
            <div class="flex items-center gap-x-2 shrink-0 font-mono tabular-nums text-xs whitespace-nowrap">
              <span class="text-zinc-300 font-semibold"><span class="${sumColor}">${sumText}</span></span>
            </div>
          </button>
        </div>
      `;
      if (isCollapsed) return headerHtml;
      const bodyHtml = node.children
        ? renderNodes(node.children)
        : (posView
          ? (node.lines && node.lines.length
            ? `<div style="margin-left: ${Math.max(8, indentPx + 12)}px" class="border-l border-zinc-800/80 divide-y divide-zinc-800/70">${node.lines.map(line => this.renderLineRow(line)).join('')}</div>`
            : `<div style="padding-left: ${indentPx + 24}px" class="py-2.5 text-xs text-zinc-500 border-b border-zinc-800/60">Keine Positionen in dieser Gruppe.</div>`)
          : (node.docs && node.docs.length
            ? `<div style="margin-left: ${Math.max(8, indentPx + 12)}px" class="border-l border-zinc-800/80 divide-y divide-zinc-800/70">${node.docs.map(doc => this.renderRow(doc)).join('')}</div>`
            : `<div style="padding-left: ${indentPx + 24}px" class="py-2.5 text-xs text-zinc-500 border-b border-zinc-800/60">Keine Belege in dieser Gruppe.</div>`));
      return headerHtml + bodyHtml;
    }).join('');
    return renderNodes(tree) + this.renderGrandTotalRow();
  }

  renderRowsOnly() {
    const countEl = this.container?.querySelector('#doc-count');
    if (countEl) countEl.textContent = this.countLabel();
    this.updateUnassignedBadgeUi();
    const summaryEl = this.container?.querySelector('#journal-summary-bar');
    if (summaryEl) summaryEl.innerHTML = this.renderSummaryBar();
    this.updateDocTypeChipBarUi();
    this.updateDocSearchClearUi();
    this.updateAiFilterBanner();
    const hasSearch = this.hasActiveSearch();
    const resetBtn = this.container?.querySelector('#btn-filter-reset');
    if (resetBtn) resetBtn.classList.toggle('hidden', !hasSearch);
    const resetMobileBtn = this.container?.querySelector('#btn-filter-reset-mobile');
    if (resetMobileBtn) resetMobileBtn.classList.toggle('hidden', !hasSearch);
    this.updateFilterToggleAndChipsUi();
    const thead = this.container?.querySelector('#doc-table-head');
    const tbody = this.container?.querySelector('#doc-list');
    const tfoot = this.container?.querySelector('#doc-table-foot');
    const mobileListEl = this.container?.querySelector('#doc-list-mobile');
    if (thead) thead.innerHTML = this.renderTableHeadHtml();
    if (tbody) tbody.innerHTML = this.renderDesktopRowsHtml();
    if (tfoot) tfoot.innerHTML = this.renderTableFootHtml();
    if (mobileListEl) mobileListEl.innerHTML = this.renderDocListHtml();
    if (thead) {
      this.bindSelectAllCheckbox(thead.querySelector('#select-all-docs'));
      this.bindTableHeaderDragAndDrop(thead);
    }
    this.updateMobileToggleAllLabel();
    this.bindRowClicks();
    this.updateSelectionUi();
  }

  bindRowClicks() {
    this.container?.querySelector('#btn-expand-4990-scope')?.addEventListener('click', () => {
      this.ensureAllDocumentsLoaded().catch(err => this.onNotify('Fehler beim Laden: ' + (err.message || err)));
    });
    this.container?.querySelector('#btn-empty-filter-reset')?.addEventListener('click', () => {
      this.applyJournalFilter({ reset: true }, 'manual');
    });
    this.container?.querySelectorAll('.btn-export-journal-csv[data-action="export-journal-csv"]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.exportJournalCsv();
      });
    });
    this.container?.querySelectorAll('.dc-side-btn[data-dc-side]').forEach(btn => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.dcSide === 'debit' || btn.dataset.dcSide === 'credit' ? btn.dataset.dcSide : '';
        if (this.filters.dcSide === next) return;
        this.filters.dcSide = next;
        this.markManualFilterMutation();
        this.applyFilters(true);
      });
    });
    this.container?.querySelectorAll('.pos-view-toggle-btn[data-pos-view-mode]').forEach(btn => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.posViewMode;
        if (mode === 'docs' || mode === 'positions') {
          this.setPositionViewMode(mode);
        }
      });
    });
    this.container?.querySelector('#btn-load-more-rows')?.addEventListener('click', () => {
      this.renderLimit += RENDER_CHUNK_SIZE;
      this.renderRowsOnly();
    });
    this.container?.querySelector('#btn-load-all-rows')?.addEventListener('click', () => {
      this.renderLimit = this.isPositionView() ? this.lineItems.length : this.documents.length;
      this.renderRowsOnly();
    });
    this.container?.querySelectorAll('.group-header-toggle').forEach(btn => {
      btn.addEventListener('click', () => {
        const path = this.decodeGroupPath(btn.dataset.groupPath);
        if (!path) return;
        if (this.collapsedGroups.has(path)) this.collapsedGroups.delete(path);
        else this.collapsedGroups.add(path);
        this.saveCollapsedGroups();
        this.renderRowsOnly();
      });
    });
    this.container?.querySelectorAll('.group-check-wrap').forEach(wrap => {
      wrap.addEventListener('click', (e) => e.stopPropagation());
    });
    this.container?.querySelectorAll('.group-select').forEach(cb => {
      cb.addEventListener('change', (e) => {
        e.stopPropagation();
        const path = this.decodeGroupPath(cb.dataset.groupPath);
        const ids = this._renderedGroupDocIds?.get(path) || [];
        if (!ids.length) return;
        const checked = cb.checked;
        const idSet = new Set(ids);
        for (const id of ids) {
          if (checked) this.selectedDocIds.add(id);
          else this.selectedDocIds.delete(id);
        }
        this.container?.querySelectorAll('.doc-select').forEach(docCb => {
          const id = String(docCb.dataset.docId || '');
          if (idSet.has(id)) {
            docCb.checked = checked;
            docCb.closest('.doc-row')?.classList.toggle('bg-zinc-800/60', checked);
          }
        });
        this.updateSelectionUi();
      });
    });
    this.container?.querySelector('#btn-clear-group-filter')?.addEventListener('click', () => {
      this.clearingGroupFilter = null;
      this.applyFilters(true);
    });
    this.container?.querySelectorAll('.clearing-unmatch-btn').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const gid = btn.dataset.groupId;
        if (!gid) return;
        const ok = await confirmDialog({
          title: 'Clearing-Verknüpfung lösen?',
          message: 'Der Ausgleichsbeleg wird storniert, der Bankumsatz zurück auf Klärung 4990 gestellt und die verknüpften 1900-Bons wieder auf „Offen“ gesetzt.',
          confirmLabel: 'Verknüpfung lösen',
          danger: true
        });
        if (!ok) return;
        try {
          btn.disabled = true;
          btn.textContent = 'Löse…';
          await this.ledger.unmatchClearingGroup(gid);
          this.expandedClearingGroups.delete(gid);
          if (this.clearingGroupFilter === gid) this.clearingGroupFilter = null;
          this.onNotify('✓ Clearing-Verknüpfung gelöst.');
          await this.refresh();
        } catch (err) {
          this.onNotify(`⚠ Fehler beim Lösen: ${err?.message || err}`, true);
          btn.disabled = false;
          btn.textContent = 'Verknüpfung lösen';
        }
      });
    });
    this.container?.querySelector('#journal-summary-mobile')?.addEventListener('click', (e) => {
      const hint = e.currentTarget?.dataset?.summaryHint;
      if (hint) this.onNotify(hint);
    });
    const viewsWrap = this.container?.querySelector('#doc-views-wrap') || this.container?.querySelector('#doc-list');
    if (viewsWrap) {
      bindRowSplitDelegation(viewsWrap, {
        rowSelector: '.doc-row[data-split-row-id]',
        triggerSelector: '[data-split-trigger]',
        onSplit: (row, docId, e) => {
          const doc = this.documents.find(d => String(d.id) === String(docId));
          if (!doc) return;
          const isMobile = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(max-width: 767px)').matches;
          if (isMobile && e?.type === 'click') {
            const lineKey = row.dataset.lineKey || '';
            const line = lineKey ? this.lineItems.find(l => l.lineKey === lineKey) : null;
            this.openMobileDetailSheet(doc, line);
            return;
          }
          if (this.isDocReversed(doc)) return;
          this.openModal(doc);
        }
      });
      // Reversed rows are marked data-split-disabled, so bind mobile click directly to let users inspect & rebook in bottom sheet
      viewsWrap.querySelectorAll('#doc-list-mobile .doc-row[data-split-disabled="true"]').forEach(row => {
        row.addEventListener('click', (e) => {
          if (e.target.closest('input, label, button, a')) return;
          const docId = row.dataset.docId;
          const doc = this.documents.find(d => String(d.id) === String(docId));
          if (!doc) return;
          const lineKey = row.dataset.lineKey || '';
          const line = lineKey ? this.lineItems.find(l => l.lineKey === lineKey) : null;
          this.openMobileDetailSheet(doc, line);
        });
      });
    }
    this.container?.querySelectorAll('.doc-row').forEach(row => {
      row.querySelectorAll('.doc-copy-btn').forEach(copyBtn => {
        copyBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          e.preventDefault();
          const num = String(copyBtn.dataset.copyDoc || '').trim();
          if (!num) return;
          this.copyDocNumber(num, copyBtn);
        });
      });
      row.querySelectorAll('.reversal-jump-btn').forEach(revBtn => {
        revBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          e.preventDefault();
          const targetId = String(revBtn.dataset.partnerId || '').trim();
          const targetDoc = String(revBtn.dataset.partnerDoc || '').trim();
          this.jumpToReversalPartner(targetId, targetDoc).catch(err => {
            this.onNotify('Sprung zum Partnerbeleg fehlgeschlagen: ' + (err.message || err));
          });
        });
      });
      row.querySelectorAll('.rebook-doc-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const docId = btn.dataset.docId;
          const doc = this.documents.find(d => String(d.id) === String(docId))
            || this.rawDocuments.find(d => String(d.id) === String(docId));
          if (!doc) return;
          const merchantName = doc.fin_merchants?.name || '';
          openManualBookingModal({
            sb: this.sb,
            ledger: this.ledger,
            prefill: buildManualPrefillFromDoc(doc, { merchantName }),
            onNotify: this.onNotify,
            onSaved: async () => {
              await this.refresh();
              try {
                window.dispatchEvent(new CustomEvent('stash:documents-changed', { detail: { source: 'manual_booking' } }));
              } catch {}
            }
          });
        });
      });
      row.querySelectorAll('.clearing-jump-btn').forEach(jumpBtn => {
        jumpBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const targetId = jumpBtn.dataset.targetDocId;
          if (targetId) this.focusDocument(targetId);
        });
      });
      row.querySelectorAll('.clearing-thread-btn').forEach(threadBtn => {
        threadBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const gid = threadBtn.dataset.groupId;
          if (gid) {
            if (this.expandedClearingGroups.has(gid)) this.expandedClearingGroups.delete(gid);
            else this.expandedClearingGroups.add(gid);
            this.renderRowsOnly();
          }
        });
      });
      row.querySelectorAll('.clearing-group-filter-btn').forEach(grpFilterBtn => {
        grpFilterBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const gid = grpFilterBtn.dataset.groupId;
          this.clearingGroupFilter = this.clearingGroupFilter === gid ? null : gid;
          this.applyFilters(true);
        });
      });
      row.querySelectorAll('.db-lookup-btn').forEach(dbBtn => {
        dbBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.openDbLookup(dbBtn.dataset.order);
        });
      });
      row.querySelectorAll('.dms-open-btn').forEach(dmsBtn => {
        dmsBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const dmsDoc = this.documents.find(d => String(d.id) === dmsBtn.dataset.docId);
          if (dmsDoc?.dms_ref) openDmsPreviewModal(dmsDoc.dms_ref, { sb: this.sb, title: dmsDoc.fin_merchants?.name || dmsDoc.dms_ref.fileName });
        });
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
        const scopeEl = cb.closest('#doc-list, #doc-list-mobile') || this.container;
        const checkboxes = [...(scopeEl?.querySelectorAll('.doc-select:not(:disabled)') || [])];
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

    this.container?.querySelectorAll('#select-all-docs, #select-all-docs-mobile').forEach(selectAll => {
      selectAll.checked = allVisibleSelected;
      selectAll.indeterminate = !allVisibleSelected && someVisibleSelected;
      selectAll.disabled = selectableDocs.length === 0 || busy;
    });

    if (this._renderedGroupDocIds && this._renderedGroupDocIds.size > 0) {
      this.container?.querySelectorAll('.group-select').forEach(gcb => {
        const path = this.decodeGroupPath(gcb.dataset.groupPath);
        const ids = this._renderedGroupDocIds.get(path) || [];
        const allGrp = ids.length > 0 && ids.every(id => this.selectedDocIds.has(id));
        const someGrp = ids.some(id => this.selectedDocIds.has(id));
        gcb.checked = allGrp;
        gcb.indeterminate = !allGrp && someGrp;
        gcb.disabled = ids.length === 0 || busy;
      });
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
    const selectedDocs = this.rawDocuments.filter(d => this.selectedDocIds.has(String(d.id)));
    const selSum = this.computeSummary(selectedDocs);
    const selSplit = selSum.inflow > 0 && selSum.outflow < 0
      ? ` <span class="text-[11px] text-zinc-400 font-normal">(${this.formatSignedEur(selSum.inflow)} / ${this.formatSignedEur(selSum.outflow)})</span>`
      : '';

    bar.innerHTML = `
      <div class="mb-3 px-3 py-2.5 rounded-lg bg-zinc-950 border border-zinc-700 space-y-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2 text-xs sm:text-sm text-zinc-200">
            <span class="font-medium">${count} ${count === 1 ? 'Beleg' : 'Belege'} ausgewählt</span>
            ${count > 0 ? `<span class="font-mono text-xs px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 ${selSum.sum >= 0 ? 'text-emerald-400' : 'text-zinc-200'}">Σ ${this.formatSignedEur(selSum.sum)}${selSplit}</span>` : ''}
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
          <button id="btn-bulk-assign-acc" type="button" ${busy || !this.bulkAccountId || count === 0 ? 'disabled' : ''} class="px-3 py-1.5 rounded-xl text-xs sm:text-sm font-semibold stash-brand-grad hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition shrink-0">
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
    this.onOpenImportCoverage = null;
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
              { notes: doc.notes, dmsRef: doc.dms_ref || null }
            );
            this.markDocumentReversedLocally(doc.id);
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
      dms_ref: doc.dms_ref || null,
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

  formatClearingButtonLabels() {
    const unassignedCount = this.getUnassignedCount();
    const hasGlobalMore = this.hasMoreDocs && this.globalUnassignedCount != null && this.globalUnassignedCount > unassignedCount;
    const mobile = hasGlobalMore ? `4990 (${unassignedCount}/${this.globalUnassignedCount})` : `4990 (${unassignedCount})`;
    const desktop = hasGlobalMore ? `Klärung 4990 (${unassignedCount} / ${this.globalUnassignedCount})` : `Klärung 4990 (${unassignedCount})`;
    const title = hasGlobalMore
      ? `${unassignedCount} im aktuellen Fenster, ${this.globalUnassignedCount} im Gesamtbestand`
      : 'Offene Klärungsbelege auf Konto 4990';
    return { unassignedCount, mobile, desktop, title };
  }

  updateUnassignedBadgeUi() {
    const { unassignedCount, mobile, desktop, title } = this.formatClearingButtonLabels();
    const btn = this.container?.querySelector('.filter-btn[data-filter="unassigned"]');
    if (btn) {
      btn.title = title;
      btn.innerHTML = `<span class="sm:hidden">${mobile}</span><span class="hidden sm:inline">${desktop}</span>`;
    }
    const dot = this.container?.querySelector('#btn-open-items > span:first-child');
    if (dot) {
      const hasAny = unassignedCount > 0 || (this.globalUnassignedCount || 0) > 0;
      dot.style.background = hasAny ? '#fbbf24' : '#34d399';
    }
  }

  setFilterMode(nextMode) {
    if (!nextMode || nextMode === this.filterMode) return;
    if (nextMode === 'unassigned') {
      this.activateClearingMode();
      const bar = this.container?.querySelector('#journal-filter-bar');
      if (bar) {
        bar.innerHTML = this.renderFilterBar();
        this.bindFilterBar();
      }
    } else {
      this.filterMode = nextMode;
    }
    this.updateFilterButtonsUi();
    const canFilterLocally = nextMode === 'all'
      ? this.loadedWithReversed
      : (!this.loadedWithReversed || !this.hasMoreDocs);
    if (canFilterLocally) {
      this.applyFilters(true);
      if (nextMode === 'unassigned' && this.hasMoreDocs) {
        this.ensureAllDocumentsLoaded().catch(e => this.onNotify('Fehler beim Laden: ' + (e.message || e)));
      }
      return;
    }
    const countEl = this.container?.querySelector('#doc-count');
    if (countEl) countEl.textContent = 'Lade Belege…';
    this.refresh().catch(e => this.onNotify('Fehler beim Laden: ' + (e.message || e)));
  }

  updateFilterButtonsUi() {
    this.container?.querySelectorAll('.filter-btn').forEach(btn => {
      const active = btn.dataset.filter === this.filterMode;
      btn.classList.toggle('stash-brand-grad', active);
      btn.classList.toggle('font-semibold', active);
      btn.classList.toggle('text-zinc-400', !active);
      btn.classList.toggle('hover:text-zinc-200', !active);
    });
  }

  renderList() {
    const clearingUi = this.formatClearingButtonLabels();
    const unassignedCount = clearingUi.unassignedCount;

    const toolBtn = 'journal-action-btn px-2.5 py-1.5 rounded-lg text-xs font-medium border transition inline-flex items-center gap-1.5 whitespace-nowrap';
    const toolIdle = `${toolBtn} bg-zinc-950/70 hover:bg-zinc-800 border-zinc-800 text-zinc-300 hover:text-zinc-100`;
    const toolActive = `${toolBtn} bg-zinc-800 border-emerald-500/60 text-emerald-300`;

    this.container.innerHTML = `
      ${this.returnTo ? `<div class="mb-2 sm:mb-3"><button type="button" id="btn-journal-return" class="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-zinc-800 transition-colors">← Zurück zu ${esc(this.returnTo.label)}</button></div>` : ''}
      <div class="bg-zinc-900/90 border border-zinc-800 rounded-xl p-2 sm:p-5">
        <div class="mb-1.5 sm:mb-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <div class="flex items-center justify-between gap-2 w-full sm:w-auto">
                <div class="flex items-center gap-2 min-w-0">
                  <span id="doc-count" class="text-xs sm:text-sm text-zinc-300 font-medium truncate">${this.countLabel()}</span>
                  <select id="doc-load-limit" aria-label="Anzahl zu ladender Belege" class="py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg px-2 text-xs text-zinc-300 focus:outline-none focus:border-emerald-500 shrink-0">
                    <option value="300" ${this.loadLimit === '300' ? 'selected' : ''}>Letzte 300</option>
                    <option value="1000" ${this.loadLimit === '1000' ? 'selected' : ''}>Letzte 1.000</option>
                    <option value="3000" ${this.loadLimit === '3000' ? 'selected' : ''}>Letzte 3.000</option>
                    <option value="all" ${this.loadLimit === 'all' ? 'selected' : ''}>Alle laden</option>
                  </select>
                </div>
                <div class="flex items-center gap-1 shrink-0">
                  <div id="actions-menu-wrap" class="relative journal-mobile-only shrink-0">
                    <button id="btn-actions-menu" type="button" aria-label="Weitere Aktionen" class="inline-flex items-center justify-center rounded-lg bg-zinc-800 hover:bg-zinc-700 border ${this.actionsMenuOpen || this.mass.open || this.showRules || this.openItems ? 'border-emerald-500 text-emerald-300' : 'border-zinc-700 text-zinc-200'} text-sm font-bold leading-none transition" style="min-width:36px;min-height:36px">⋯</button>
                    <div id="actions-menu-popover" class="${this.actionsMenuOpen ? '' : 'hidden '}absolute right-0 top-full mt-1.5 w-60 z-40 bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl p-1 space-y-0.5">
                      <button type="button" data-action="undo" id="btn-undo-mobile" ${this._undoing || !this.undoStack.length ? 'disabled' : ''} class="journal-action-btn w-full text-left px-3 py-2 rounded-lg text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-between"><span>↩ Rückgängig</span><span class="undo-count text-zinc-400">${this.undoStack.length || ''}</span></button>
                      <button type="button" data-action="group-month" class="journal-action-btn w-full text-left px-3 py-2 rounded-lg text-xs ${this.groupBy.length === 1 && this.groupBy[0] === 'month' ? 'bg-zinc-800 text-emerald-300' : 'text-zinc-200 hover:bg-zinc-800'} flex items-center justify-between"><span>Nach Monat gruppieren</span><span>${this.groupBy.length === 1 && this.groupBy[0] === 'month' ? '✓' : ''}</span></button>
                      <button type="button" data-action="group-side" class="journal-action-btn w-full text-left px-3 py-2 rounded-lg text-xs ${this.groupBy.length === 1 && this.groupBy[0] === 'side' ? 'bg-zinc-800 text-emerald-300' : 'text-zinc-200 hover:bg-zinc-800'} flex items-center justify-between"><span>Soll/Haben gruppieren</span><span>${this.groupBy.length === 1 && this.groupBy[0] === 'side' ? '✓' : ''}</span></button>
                      <div class="my-1 border-t border-zinc-800"></div>
                      <button type="button" data-action="open-items" class="journal-action-btn w-full text-left px-3 py-2 rounded-lg text-xs text-zinc-200 hover:bg-zinc-800">Offene Posten</button>
                      <button type="button" data-action="paypal" class="journal-action-btn w-full text-left px-3 py-2 rounded-lg text-xs text-zinc-200 hover:bg-zinc-800">PayPal / Amazon / DB / Myprotein</button>
                      <button type="button" data-action="deposit" class="journal-action-btn w-full text-left px-3 py-2 rounded-lg text-xs text-zinc-200 hover:bg-zinc-800">Pfand-Foto</button>
                      <button type="button" data-action="mass" class="journal-action-btn w-full text-left px-3 py-2 rounded-lg text-xs ${this.mass.open ? 'bg-zinc-800 text-emerald-300' : 'text-zinc-200 hover:bg-zinc-800'}">Massenzuordnung</button>
                      ${this.hasRules ? `<button type="button" data-action="rules" class="journal-action-btn w-full text-left px-3 py-2 rounded-lg text-xs ${this.showRules ? 'bg-zinc-800 text-emerald-300' : 'text-zinc-200 hover:bg-zinc-800'} flex items-center justify-between"><span>Regeln</span><span class="text-zinc-400">${this.rules.length}</span></button>` : ''}
                      <button type="button" data-action="dedupe" class="journal-action-btn w-full text-left px-3 py-2 rounded-lg text-xs ${this.dedupe ? 'bg-zinc-800 text-amber-300' : 'text-zinc-200 hover:bg-zinc-800'}">Dubletten prüfen</button>
                      <button type="button" data-action="import-coverage" class="journal-action-btn w-full text-left px-3 py-2 rounded-lg text-xs text-zinc-300 hover:bg-zinc-800 flex items-center justify-between"><span>Import-Vollständigkeit</span><span aria-hidden="true" class="text-zinc-500">↗</span></button>
                      <button type="button" data-action="reconcile" class="journal-action-btn w-full text-left px-3 py-2 rounded-lg text-xs text-emerald-400 hover:bg-zinc-800 font-medium">Umbuchungen abgleichen</button>
                    </div>
                  </div>
                </div>
              </div>
              <div class="flex items-center justify-between gap-1.5 w-full sm:w-auto">
                <div class="flex bg-zinc-950 p-1 rounded-lg border border-zinc-800 text-xs items-center w-full sm:w-auto justify-between sm:justify-start">
                  <button data-filter="active" class="filter-btn flex-1 sm:flex-initial px-2.5 py-1.5 sm:py-1 rounded whitespace-nowrap transition-colors ${this.filterMode === 'active' ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}">Aktiv</button>
                  <button data-filter="unassigned" title="${esc(clearingUi.title)}" class="filter-btn flex-1 sm:flex-initial px-2.5 py-1.5 sm:py-1 rounded whitespace-nowrap transition-colors ${this.filterMode === 'unassigned' ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}">
                    <span class="sm:hidden">${clearingUi.mobile}</span><span class="hidden sm:inline">${clearingUi.desktop}</span>
                  </button>
                  <button data-filter="all" class="filter-btn flex-1 sm:flex-initial px-2.5 py-1.5 sm:py-1 rounded whitespace-nowrap transition-colors ${this.filterMode === 'all' ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}">
                    <span class="sm:hidden">Alle</span><span class="hidden sm:inline">Inkl. Stornos</span>
                  </button>
                </div>
              </div>
            </div>
            <div class="journal-desktop-flex items-center gap-2 shrink-0">
              <button id="btn-journal-refresh" type="button" ${this._isManualRefreshing ? 'disabled aria-busy="true"' : ''} title="Buchungsdaten neu laden (R)" aria-label="Buchungsdaten auffrischen (R)" class="journal-desktop-inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition whitespace-nowrap bg-zinc-950/70 hover:bg-zinc-800 border-zinc-800 text-zinc-300 hover:text-zinc-100 disabled:opacity-50 disabled:cursor-not-allowed">
                <svg class="journal-refresh-icon w-3.5 h-3.5 shrink-0 ${this._isManualRefreshing ? 'journal-spin' : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M21 12a9 9 0 1 1-2.64-6.36"/>
                  <polyline points="21 3 21 9 15 9"/>
                </svg>
                <span>Auffrischen</span>
                <kbd class="hidden lg:inline-flex items-center px-1 py-0 text-[10px] font-mono rounded border border-zinc-700 text-zinc-500">R</kbd>
              </button>
              <button data-action="undo" id="btn-undo" type="button" ${this._undoing || !this.undoStack.length ? 'disabled' : ''} title="${esc(this.undoStack.length ? `Rückgängig: ${this.undoStack[this.undoStack.length - 1].label} (Strg+Z)` : 'Nichts zum Rückgängigmachen')}" class="${toolIdle} disabled:opacity-40 disabled:cursor-not-allowed">${this._undoing ? 'Rückgängig…' : (this.undoStack.length ? `↩ Rückgängig (${this.undoStack.length})` : '↩ Rückgängig')}</button>
              <button data-action="reconcile" id="btn-reconcile-transfers" type="button" class="journal-action-btn px-3 py-1.5 rounded-xl stash-brand-grad text-xs font-semibold transition hover:opacity-90 whitespace-nowrap inline-flex items-center">
                Umbuchungen abgleichen
              </button>
            </div>
          </div>

          <div class="journal-desktop-flex flex-wrap items-center gap-1.5 pt-2.5 mt-2.5 border-t border-zinc-800/80">
            <button data-action="open-items" id="btn-open-items" type="button" class="${this.openItems ? toolActive : toolIdle}">
              <span class="rounded-full" style="width:6px;height:6px;background:${unassignedCount > 0 ? '#fbbf24' : '#34d399'};display:inline-block"></span>
              <span>Offene Posten</span>
            </button>
            <button data-action="paypal" id="btn-paypal" type="button" class="${toolIdle}">
              PayPal / Amazon / DB / Myprotein
            </button>
            <button data-action="deposit" id="btn-deposit" type="button" class="${toolIdle}">
              Pfand-Foto
            </button>
            <button data-action="mass" id="btn-mass" type="button" class="${this.mass.open ? toolActive : toolIdle}">Massenzuordnung</button>
            ${this.hasRules ? `<button data-action="rules" id="btn-rules" type="button" class="${this.showRules ? toolActive : toolIdle}">Regeln (${this.rules.length})</button>` : ''}
            <button data-action="dedupe" id="btn-dedupe" type="button" class="${this.dedupe ? `${toolBtn} bg-zinc-800 border-amber-500/60 text-amber-300` : toolIdle}">Dubletten prüfen</button>
            <div class="inline-flex items-center bg-zinc-950 p-0.5 rounded-lg border border-zinc-800 text-xs ml-1" role="group" aria-label="Ansichtsmodus">
              <span class="px-1.5 text-[11px] text-zinc-500 hidden lg:inline">Ansicht:</span>
              <button id="btn-view-mode-flat" type="button" aria-pressed="${this.groupBy.length === 0}" class="px-2 py-1 rounded whitespace-nowrap transition-colors ${this.groupBy.length === 0 ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}">Liste</button>
              <button id="btn-view-mode-month" type="button" aria-pressed="${this.groupBy.length === 1 && this.groupBy[0] === 'month'}" class="px-2 py-1 rounded whitespace-nowrap transition-colors ${this.groupBy.length === 1 && this.groupBy[0] === 'month' ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}">Nach Monat</button>
              <button id="btn-view-mode-side" type="button" aria-pressed="${this.groupBy.length === 1 && this.groupBy[0] === 'side'}" class="px-2 py-1 rounded whitespace-nowrap transition-colors ${this.groupBy.length === 1 && this.groupBy[0] === 'side' ? 'stash-brand-grad font-semibold' : 'text-zinc-400 hover:text-zinc-200'}">Soll/Haben</button>
            </div>
            <button data-action="import-coverage" id="btn-import-coverage" type="button" title="Import-Vollständigkeit im Import-Tab öffnen" class="journal-action-btn ml-auto px-2.5 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/70 border border-transparent hover:border-zinc-800 transition inline-flex items-center gap-1 whitespace-nowrap"><span>Import-Vollständigkeit</span><span aria-hidden="true" class="text-[11px] opacity-75">↗</span></button>
          </div>
          <input id="pp-file" type="file" accept=".csv,.json,text/csv,application/json" class="hidden">
        </div>
        <div id="journal-doc-quickbar" class="mb-2 sm:mb-2.5 flex flex-col sm:flex-row sm:items-center gap-2">
          ${this.renderDocQuickBar()}
        </div>
        <div id="journal-active-filter-chips">${this.renderActiveFilterChips()}</div>
        <div id="journal-filter-bar">${this.renderFilterBar()}</div>
        <div id="ai-filter-banner">${this.renderAiFilterBanner()}</div>
        <div id="journal-group-bar" class="hidden sm:block">${this.renderGroupBar()}</div>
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
        <div id="journal-summary-bar">${this.renderSummaryBar()}</div>

        <div id="doc-views-wrap">
          <div class="journal-desktop-table-wrap">
            <table id="doc-table" class="journal-table">
              <thead id="doc-table-head">${this.renderTableHeadHtml()}</thead>
              <tbody id="doc-list">${this.renderDesktopRowsHtml()}</tbody>
              <tfoot id="doc-table-foot">${this.renderTableFootHtml()}</tfoot>
            </table>
          </div>
          <div class="journal-mobile-list-wrap">
            <div class="flex items-center justify-between gap-2 px-2 pb-1.5 text-[11px] uppercase tracking-wide text-zinc-500 border-b border-zinc-800">
              <label class="flex items-center gap-2 shrink-0 cursor-pointer" title="Alle sichtbaren Belege auswählen">
                <input type="checkbox" id="select-all-docs-mobile" class="rounded border-zinc-600 bg-zinc-950 text-emerald-500 focus:ring-0 cursor-pointer">
                <span>Alle</span>
              </label>
              <span class="pr-1">Betrag</span>
            </div>
            <div id="doc-list-mobile" class="divide-y divide-zinc-800/80">
              ${this.renderDocListHtml()}
            </div>
          </div>
        </div>
      </div>
      <div id="journal-mobile-sheet" class="journal-mobile-sheet-backdrop hidden" role="dialog" aria-modal="true" aria-label="Buchungsdetails">
        <div class="journal-mobile-sheet">
          <div class="journal-mobile-sheet-handle" aria-hidden="true"></div>
          <div id="journal-mobile-sheet-body"></div>
        </div>
      </div>
    `;

    this.container.querySelector('#doc-load-limit')?.addEventListener('change', (e) => {
      this.setLoadLimit(e.target.value);
      const countEl = this.container?.querySelector('#doc-count');
      if (countEl) countEl.textContent = 'Lade Belege…';
      this.refresh({ respectLoadLimit: true }).catch(err => this.onNotify('Fehler beim Laden: ' + (err.message || err)));
    });

    this.container.querySelectorAll('.filter-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.setFilterMode(btn.dataset.filter);
      });
    });

    this.container.querySelector('#btn-journal-return')?.addEventListener('click', () => this.triggerReturn());
    const ppFile = this.container.querySelector('#pp-file');
    ppFile?.addEventListener('change', () => {
      const f = ppFile.files[0];
      if (f) this.loadPaypalFile(f).catch(e => this.onNotify('Detail-Abgleich fehlgeschlagen: ' + (e.message || e)));
    });
    this.container.querySelector('#btn-view-mode-flat')?.addEventListener('click', () => {
      this.setGroupMode('flat');
    });
    this.container.querySelector('#btn-view-mode-month')?.addEventListener('click', () => {
      this.setGroupMode('month');
    });
    this.container.querySelector('#btn-view-mode-month-mobile')?.addEventListener('click', () => {
      const isMonth = this.groupBy.length === 1 && this.groupBy[0] === 'month';
      this.setGroupMode(isMonth ? 'flat' : 'month');
    });
    this.container.querySelector('#btn-view-mode-side')?.addEventListener('click', () => {
      this.setGroupMode('side');
    });
    this.container.querySelector('#btn-view-mode-side-mobile')?.addEventListener('click', () => {
      const isSide = this.groupBy.length === 1 && this.groupBy[0] === 'side';
      this.setGroupMode(isSide ? 'flat' : 'side');
    });
    this.container.querySelector('#btn-actions-menu')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.filterConfigOpen = false;
      this.container.querySelector('#filter-config-popover')?.classList.add('hidden');
      this.actionsMenuOpen = !this.actionsMenuOpen;
      this.container.querySelector('#actions-menu-popover')?.classList.toggle('hidden', !this.actionsMenuOpen);
    });
    this.container.querySelector('#btn-mobile-toggle-all')?.addEventListener('click', () => {
      this.toggleAllMobileDocs();
    });
    this.container.querySelector('#btn-journal-refresh')?.addEventListener('click', () => {
      this.triggerManualRefresh();
    });
    this.container.querySelector('#journal-mobile-sheet')?.addEventListener('click', (e) => {
      if (e.target.id === 'journal-mobile-sheet') this.closeMobileDetailSheet();
    });
    this.container.querySelectorAll('.journal-action-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.actionsMenuOpen = false;
        this.container.querySelector('#actions-menu-popover')?.classList.add('hidden');
        switch (btn.dataset.action) {
          case 'group-month': {
            const isMonth = this.groupBy.length === 1 && this.groupBy[0] === 'month';
            this.setGroupMode(isMonth ? 'flat' : 'month');
            break;
          }
          case 'group-side': {
            const isSide = this.groupBy.length === 1 && this.groupBy[0] === 'side';
            this.setGroupMode(isSide ? 'flat' : 'side');
            break;
          }
          case 'undo': this.undoLastAction().catch(e => this.onNotify('Rückgängig fehlgeschlagen: ' + (e.message || e))); break;
          case 'open-items': openOpenItemsModal(this).catch(e => this.onNotify('Offene Posten konnten nicht geladen werden: ' + (e.message || e))); break;
          case 'rules': this.showRules = !this.showRules; this.renderList(); break;
          case 'paypal': ppFile?.click(); break;
          case 'deposit':
            openDepositModal({
              sb: this.sb,
              accounts: this.accounts,
              onNotify: this.onNotify,
              onBooked: async () => { await this.loadAccounts(); await this.load(); }
            });
            break;
          case 'mass': this.mass.open = !this.mass.open; this.renderList(); break;
          case 'dedupe': this.checkDuplicates().catch(e => this.onNotify('Dublettenprüfung fehlgeschlagen: ' + (e.message || e))); break;
          case 'import-coverage': this.onOpenImportCoverage?.(); break;
          case 'reconcile': this.reconcileTransfers().catch(e => this.onNotify('Abgleich fehlgeschlagen: ' + (e.message || e))); break;
        }
      });
    });
    this.bindRulesPanel();
    this.container.querySelector('#pp-close')?.addEventListener('click', () => { this.ppResult = null; this.ppBatch.selected.clear(); this.renderList(); });
    this.container.querySelector('#pp-diag-toggle')?.addEventListener('click', () => {
      if (!this.ppResult) return;
      this.ppResult.diagOpen = !this.ppResult.diagOpen;
      this.renderList();
    });
    this.container.querySelector('#pp-kpi-matches')?.addEventListener('click', () => {
      this.container.querySelector('#pp-matches-list')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    this.container.querySelector('#pp-kpi-unmatched')?.addEventListener('click', () => {
      if (!this.ppResult) return;
      this.ppResult.diagOpen = true;
      this.ppResult.diagView = 'unmatched';
      this.ppResult.diagFilter = 'all';
      this.renderList();
    });
    this.container.querySelector('#pp-kpi-excluded')?.addEventListener('click', () => {
      if (!this.ppResult) return;
      this.ppResult.diagOpen = true;
      this.ppResult.diagView = 'excluded';
      this.renderList();
    });
    this.container.querySelector('#pp-max-days')?.addEventListener('change', (e) => {
      rematchDetailResult(this, Number(e.target.value) || 5);
    });
    this.container.querySelectorAll('.pp-diag-tab').forEach(btn => btn.addEventListener('click', () => {
      if (!this.ppResult) return;
      this.ppResult.diagView = btn.dataset.view || 'unmatched';
      this.ppResult.diagFilter = 'all';
      this.renderList();
    }));
    this.container.querySelectorAll('.pp-reason-chip').forEach(btn => btn.addEventListener('click', () => {
      if (!this.ppResult) return;
      this.ppResult.diagFilter = btn.dataset.reason || 'all';
      this.renderList();
    }));
    this.container.querySelectorAll('.pp-highlight').forEach(btn => btn.addEventListener('click', () => {
      this.filters.amount = btn.dataset.amount || '';
      this.filters.dateFrom = btn.dataset.from || '';
      this.filters.dateTo = btn.dataset.to || '';
      this.visibleFilters.add('amount');
      if (this.filters.dateFrom) this.visibleFilters.add('dateFrom');
      if (this.filters.dateTo) this.visibleFilters.add('dateTo');
      this.renderLimit = RENDER_CHUNK_SIZE;
      this.applyFilters(true);
    }));
    this.mountPaypalBatchBar();
    const ppMatchesList = this.container.querySelector('#pp-matches-list');
    if (ppMatchesList) {
      bindRowSplitDelegation(ppMatchesList, {
        rowSelector: '.pp-row[data-split-row-id]',
        triggerSelector: '[data-split-trigger]',
        onSplit: (row, docId, e) => {
          const matches = this.ppResult?.matches || [];
          const trigger = e?.target?.closest?.('[data-split-trigger]');
          const code = trigger?.dataset?.code || row.dataset?.code || '';
          const date = trigger?.dataset?.date || row.dataset?.date || '';
          let idx = matches.findIndex(x => String(x.doc.id) === String(docId));
          if (idx < 0 && code) idx = matches.findIndex(x => x.payment.code === code && x.payment.date === date);
          if (idx < 0) return;
          const m = matches[idx];
          const freshDoc = this.rawDocuments.find(d => d.id === m.doc.id) || m.doc;
          if (this.isDocReversed(freshDoc)) {
            this.onNotify('Beleg wurde bereits umgebucht.');
            this.ppResult.matches = matches.filter(x => String(x.doc.id) !== String(m.doc.id));
            this.ppBatch?.selected?.delete?.(String(m.doc.id));
            this.renderList();
            return;
          }
          const queueContext = {
            sourceView: 'paypal-details',
            label: this.ppResult?.label || 'PayPal',
            filter: this.ppResult?.diagFilter || 'all',
            tolerance: null,
            sort: null,
            ids: matches.map(x => String(x.doc.id)),
            currentIndex: idx,
            processedIds: new Set()
          };
          this.openModal(freshDoc, m.payment, { queueContext });
        }
      });
    }
    this.container.querySelectorAll('.pp-row .db-lookup-btn, #pp-diag-panel .db-lookup-btn').forEach(btn => btn.addEventListener('click', e => {
      e.stopPropagation();
      this.openDbLookup(btn.dataset.order);
    }));
    this.container.querySelectorAll('.pp-row .dms-open-btn').forEach(btn => btn.addEventListener('click', e => {
      e.stopPropagation();
      const targetId = btn.dataset.docId;
      const m = (this.ppResult?.matches || []).find(x => String(x.doc.id) === targetId);
      const dmsDoc = m?.doc || this.rawDocuments.find(d => String(d.id) === targetId);
      if (dmsDoc?.dms_ref) openDmsPreviewModal(dmsDoc.dms_ref, { sb: this.sb, title: dmsDoc.fin_merchants?.name || dmsDoc.dms_ref.fileName });
    }));
    if (this.mass.open) this.mountMassPanel();

    this.bindDocQuickBar();
    this.bindActiveFilterChips();
    this.bindFilterBar();
    this.updateAiFilterBanner();
    this.bindGroupBar();
    this.bindViewOptionsPopover();
    this.bindColumnConfigPopover();
    this.bindRowClicks();
    this.updateMobileToggleAllLabel();
    this.container.querySelectorAll('#select-all-docs, #select-all-docs-mobile').forEach(el => this.bindSelectAllCheckbox(el));
    this.bindTableHeaderDragAndDrop(this.container.querySelector('#doc-table-head'));
    this.updateSelectionUi();
  }

  bindSelectAllCheckbox(el) {
    if (!el) return;
    el.addEventListener('change', (e) => {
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
  }

  bindFilterBar() {
    const onSearchChange = () => {
      this.markManualFilterMutation();
      this.applyFilters(true);
      if (this.hasActiveSearch() && this.hasMoreDocs) {
        this.ensureAllDocumentsLoaded().catch(err => this.onNotify('Fehler beim Laden: ' + (err.message || err)));
      }
    };
    const bindSearch = (id, key, evt = 'input') => {
      this.container.querySelector(id)?.addEventListener(evt, (e) => {
        this.filters[key] = e.target.value;
        if (key === 'amount') {
          this.filters.minAmount = '';
          this.filters.maxAmount = '';
        }
        onSearchChange();
      });
    };
    this.mountCreditorMultiSelect(this.container.querySelector('#f-creditor-slot'), onSearchChange);
    bindSearch('#f-purpose', 'purpose', 'input');
    bindSearch('#f-amount', 'amount', 'input');
    bindSearch('#f-date-from', 'dateFrom', 'change');
    bindSearch('#f-date-to', 'dateTo', 'change');

    const sumIds = this.getSummaryIds();
    const accountPickerOpts = this.accounts.map(a => ({
      value: String(a.id),
      label: `${a.id} ${a.name}${sumIds.has(a.id) ? ' (Sammelkonto)' : ''}`,
      group: this.accountGroup(a),
    }));
    this.mountMultiFilter(
      this.container.querySelector('#f-account-slot'),
      'f-account', 'account', accountPickerOpts,
      this.filters.accountExclude ? 'Ausschließen…' : 'Alle Konten',
      onSearchChange
    );
    this.mountMultiFilter(
      this.container.querySelector('#f-category-slot'),
      'f-category', 'category', accountPickerOpts,
      this.filters.categoryExclude ? 'Ausschließen…' : (this.filters.categoryAnySide ? 'Alle Sachkonten' : 'Alle Gegenkonten'),
      onSearchChange
    );

    this.mountMultiFilter(this.container.querySelector('#f-account-class-slot'), 'f-account-class', 'accountClass', this.getAccountClassOptions(), 'Alle Kontoarten', onSearchChange);
    this.mountMultiFilter(this.container.querySelector('#f-cost-center-slot'), 'f-cost-center', 'costCenter', this.getCostCenterOptions(), 'Alle Kostenstellen', onSearchChange);
    this.mountMultiFilter(this.container.querySelector('#f-internal-order-slot'), 'f-internal-order', 'internalOrder', this.getInternalOrderOptions(), 'Alle Innenaufträge', onSearchChange);
    this.mountMultiFilter(this.container.querySelector('#f-profit-center-slot'), 'f-profit-center', 'profitCenter', this.getProfitCenterOptions(), 'Alle Profit Center', onSearchChange);
    this.mountMultiFilter(this.container.querySelector('#f-year-slot'), 'f-year', 'year', this.getYearOptions(), 'Alle Jahre', onSearchChange);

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
    this.container.querySelector('#btn-category-any-side')?.addEventListener('click', () => {
      this.filters.categoryAnySide = !this.filters.categoryAnySide;
      refreshFilterBar();
      if (this.filters.category.length) onSearchChange();
    });
    this.container.querySelector('#btn-category-exclude')?.addEventListener('click', () => {
      this.filters.categoryExclude = !this.filters.categoryExclude;
      refreshFilterBar();
      if (this.filters.category.length) onSearchChange();
    });

    const resetFilters = () => {
      this.applyJournalFilter({ reset: true }, 'manual');
    };
    this.container.querySelector('#btn-filter-reset')?.addEventListener('click', resetFilters);
    this.container.querySelector('#btn-filter-reset-mobile')?.addEventListener('click', resetFilters);

    this.container.querySelector('#btn-filter-config')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.actionsMenuOpen = false;
      this.container.querySelector('#actions-menu-popover')?.classList.add('hidden');
      this.filterConfigOpen = !this.filterConfigOpen;
      this.container.querySelector('#filter-config-popover')?.classList.toggle('hidden', !this.filterConfigOpen);
      this.refreshGroupBars();
    });
    this.bindViewOptionsPopover();
    this.bindColumnConfigPopover();

    this.container.querySelector('#btn-filter-defaults')?.addEventListener('click', () => {
      this.visibleFilters = new Set(DEFAULT_VISIBLE_FILTERS);
      this.saveVisibleFilters();
      // Versteckte Filter zurücksetzen
      for (const def of this.availableFilterDefs()) {
        if (!this.visibleFilters.has(def.key)) {
          this.filters[def.key] = MULTI_FILTER_KEYS.has(def.key) ? [] : '';
          if (def.key === 'account') this.filters.accountExclude = false;
          if (def.key === 'category') { this.filters.categoryExclude = false; this.filters.categoryAnySide = true; }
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
          this.filters[key] = MULTI_FILTER_KEYS.has(key) ? [] : '';
          if (key === 'account') this.filters.accountExclude = false;
          if (key === 'category') { this.filters.categoryExclude = false; this.filters.categoryAnySide = true; }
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

  async loadPaypalFile(file) { return loadDetailFile(this, file); }
  async loadRules() { return loadRulesImpl(this); }
  async saveRuleRows(rows) { return saveRuleRowsImpl(this, rows); }
  renderRulesPanel() { return renderRulesPanelImpl(this); }
  bindRulesPanel() { return bindRulesPanelImpl(this); }
  async checkDuplicates() { return checkDuplicatesImpl(this); }
  async reverseDuplicateIds(docIds) { return reverseDuplicateIdsImpl(this, docIds); }
  closeDedupeModal() { return closeDedupeModalImpl(this); }
  getDedupeGroupFlags(g) { return getDedupeGroupFlagsImpl(g); }
  getFilteredDedupeGroups() { return getFilteredDedupeGroupsImpl(this); }
  updateDedupeProgress() { return updateDedupeProgressImpl(this); }
  renderDedupeModal() { return renderDedupeModalImpl(this); }
  renderPaypalPanel() { return renderDetailPanel(this); }
  mountPaypalBatchBar() { return mountDetailBatchBar(this); }
  async applyPaypalBatch(suggestFor) { return applyDetailBatch(this, suggestFor); }
  async loadMassMerchants() { return loadMassMerchantsImpl(this); }
  async fetchMassItems(opts) { return fetchMassItemsImpl(this, opts); }
  mountMassPanel() { return mountMassPanelImpl(this); }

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
        return items.length === 2 && items.some(i => String(i.account_id ?? '').trim() === '4990') && items.some(i => this.isPaymentAccount(i.account_id));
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

  renderClearingThreadHtml(group) {
    if (!group) return '';
    const seq = this.clearingIndex?.groupSeqById?.get(group.groupId) || '';
    const fmt = (n) => {
      const v = Math.round((Number(n) || 0) * 100) / 100;
      return `${v.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
    };
    const clearDoc = group.clearingDoc;
    const clearBank = clearDoc ? this.findBankItem(clearDoc) : null;
    const clearBankName = clearBank ? this.getAccountName(clearBank.account_id) : 'Zahlungsbeleg';
    const clearBankAmt = clearBank ? Math.abs(Number(clearBank.amount) || 0) : group.totalCleared;
    const hasDiff = Math.abs(group.totalDiff) > 0.005;

    const receiptRows = group.links.map(l => {
      const od = group.openDocs.find(d => String(d.id) === String(l.open_document_id));
      const odName = od?.fin_merchants?.name || 'Ember-Kassenbon';
      const odDate = od?.doc_date || od?.posting_date || '';
      const odStatus = od?.status === 'cleared' ? 'Ausgeglichen' : (od?.status === 'partially_cleared' ? 'Teilweise' : 'Offen');
      const statusCls = od?.status === 'cleared'
        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
        : 'bg-amber-500/15 text-amber-300 border-amber-500/30';
      return `
        <div class="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-zinc-950/70 border border-zinc-800/80 text-xs">
          <div class="flex items-center gap-2 min-w-0">
            <span class="px-1.5 py-0.5 rounded text-[10px] border bg-orange-500/15 text-orange-300 border-orange-500/30">1900 Bon</span>
            <span class="font-mono text-zinc-400">${esc(odDate)}</span>
            <span class="font-medium text-zinc-200 truncate">${esc(odName)}</span>
            <span class="px-1.5 py-0.5 rounded text-[10px] border ${statusCls}">${esc(odStatus)}</span>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <span class="font-mono text-zinc-200">${fmt(l.cleared_amount)}</span>
            <button type="button" data-target-doc-id="${esc(l.open_document_id)}" class="clearing-jump-btn px-1.5 py-0.5 rounded text-[11px] bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 transition" title="Zum Kassenbon springen">↗</button>
          </div>
        </div>
      `;
    }).join('');

    return `
      <div class="mx-2 mb-2 px-3 py-2.5 rounded-lg bg-zinc-900/90 border border-sky-500/30 space-y-2 text-xs">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2 text-sky-300 font-medium">
            <span>🔗 Clearing-Thread #${esc(seq)}</span>
            <span class="px-1.5 py-0.5 rounded text-[10px] bg-sky-500/15 border border-sky-500/30">${group.isBatch ? `n:1 Sammelausgleich (${group.openDocIds.length} Bons)` : '1:1 Ausgleich'}</span>
          </div>
          <div class="flex items-center gap-1.5">
            <button type="button" data-group-id="${esc(group.groupId)}" class="clearing-group-filter-btn px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 transition">${this.clearingGroupFilter === group.groupId ? 'Alle zeigen' : 'Gruppe filtern'}</button>
            <button type="button" data-group-id="${esc(group.groupId)}" class="clearing-unmatch-btn px-2 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 transition">Verknüpfung lösen</button>
          </div>
        </div>
        <div class="grid grid-cols-1 lg:grid-cols-[1fr_auto_1fr] gap-2 items-center">
          <div class="space-y-1">${receiptRows}</div>
          <div class="hidden lg:flex items-center justify-center text-zinc-500 font-mono px-1">↔</div>
          <div class="space-y-1">
            <div class="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-zinc-950/70 border border-zinc-800/80">
              <div class="flex items-center gap-2 min-w-0">
                <span class="px-1.5 py-0.5 rounded text-[10px] border bg-sky-500/15 text-sky-300 border-sky-500/30">Zahlung</span>
                <span class="font-mono text-zinc-400">${esc(group.clearingDate)}</span>
                <span class="font-medium text-zinc-200 truncate">${esc(clearBankName)}</span>
              </div>
              <div class="flex items-center gap-2 shrink-0">
                <span class="font-mono text-zinc-100 font-semibold">${fmt(clearBankAmt)}</span>
                <button type="button" data-target-doc-id="${esc(group.clearingDocId)}" class="clearing-jump-btn px-1.5 py-0.5 rounded text-[11px] bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 transition" title="Zum Zahlungsbeleg springen">↗</button>
              </div>
            </div>
            ${hasDiff ? `
              <div class="flex items-center justify-between gap-2 px-2.5 py-1 rounded bg-amber-500/10 border border-amber-500/30 text-amber-200">
                <span>Differenz${group.differenceAccountId ? ` (Konto ${esc(group.differenceAccountId)})` : ''}</span>
                <span class="font-mono font-semibold">${group.totalDiff >= 0 ? '+' : '-'}${fmt(Math.abs(group.totalDiff))}</span>
              </div>
            ` : `
              <div class="flex items-center justify-between gap-2 px-2.5 py-1 rounded bg-emerald-500/10 border border-emerald-500/20 text-emerald-300/90">
                <span>Ausgeglichen ohne Differenz</span>
                <span class="font-mono">0,00 €</span>
              </div>
            `}
          </div>
        </div>
      </div>
    `;
  }

  renderDocNumberBadge(doc, opts = {}) {
    const docNum = window.FinParse?.getDocNumber ? window.FinParse.getDocNumber(doc) : '';
    if (!docNum) {
      return '<span class="doc-type-badge-empty font-mono text-xs text-zinc-500 whitespace-nowrap shrink-0 px-1.5 py-0.5 select-none" title="Keine Belegnummer vorhanden">—</span>';
    }
    const docType = window.FinParse?.resolveDocType ? window.FinParse.resolveDocType(doc) : 'DEFAULT';
    const parts = window.FinParse?.getDocBadgeParts ? window.FinParse.getDocBadgeParts(docNum) : { prefix: '', sep: '', number: docNum, raw: docNum };
    const twClasses = window.FinParse?.getDocBadgeClasses ? window.FinParse.getDocBadgeClasses(docNum, docType) : '';
    const innerHtml = parts.prefix
      ? `<span class="doc-type-badge-prefix opacity-70 mr-0.5">${esc(parts.prefix)}${esc(parts.sep)}</span><span>${esc(parts.number)}</span>`
      : `<span>${esc(docNum)}</span>`;
    return `<button type="button" data-copy-doc="${esc(docNum)}" data-doc-type="${esc(docType)}" class="doc-copy-btn doc-type-badge doc-type-tone font-mono text-xs font-semibold tabular-nums whitespace-nowrap shrink-0 ${esc(twClasses)}" title="Belegnummer ${esc(docNum)} kopieren">${innerHtml}</button>`;
  }

  async copyDocNumber(docNum, btnEl = null) {
    let copied = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(docNum);
        copied = true;
      }
    } catch (_) {
      copied = false;
    }
    if (!copied && typeof document !== 'undefined') {
      try {
        const ta = document.createElement('textarea');
        ta.value = docNum;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch (_) {
        copied = false;
      }
    }
    if (btnEl) {
      if (!btnEl.dataset.origHtml) btnEl.dataset.origHtml = btnEl.innerHTML;
      clearTimeout(btnEl._copyTimer);
      btnEl.classList.add('is-copied');
      btnEl.textContent = copied ? 'Kopiert!' : 'Fehler';
      btnEl._copyTimer = setTimeout(() => {
        btnEl.classList.remove('is-copied');
        if (btnEl.dataset.origHtml) btnEl.innerHTML = btnEl.dataset.origHtml;
      }, 1300);
    }
    if (copied) {
      this.onNotify(`Belegnummer kopiert: ${docNum}`);
    } else {
      this.onNotify('Zwischenablage nicht verfügbar – Belegnummer: ' + docNum);
    }
  }

  renderDocTypeChipsHtml() {
    const effective = this.getEffectiveDocTypes();
    const isAllActive = effective.size === 0;
    const cfg = window.FinParse?.DOC_TYPE_CONFIG || {};
    const counts = this.docTypeCounts || {};
    const allCount = Number.isFinite(counts.ALL) ? counts.ALL : null;
    const allChip = `<button type="button" data-doc-type="ALL" aria-pressed="${isAllActive ? 'true' : 'false'}" class="doc-type-chip doc-type-tone" title="Alle Belegarten anzeigen"><span>Alle</span>${allCount != null ? `<span class="doc-type-chip-count">${allCount}</span>` : ''}</button>`;
    const typeChips = this.getDocTypeKeys().map(key => {
      const meta = cfg[key] || { label: key, title: key };
      const active = effective.has(key);
      const cnt = Number.isFinite(counts[key]) ? counts[key] : null;
      return `<button type="button" data-doc-type="${esc(key)}" aria-pressed="${active ? 'true' : 'false'}" class="doc-type-chip doc-type-tone" title="${esc(meta.title || key)}"><span>${esc(meta.label || key)}</span>${cnt != null ? `<span class="doc-type-chip-count">${cnt}</span>` : ''}</button>`;
    }).join('');
    return `${allChip}${typeChips}`;
  }

  renderDocQuickBar() {
    const q = String(this.filters.textQuery || '');
    const activeCount = this.activeFilterCount();
    const isHighlighted = activeCount > 0 || this.filtersOpen;
    return `
      <div class="journal-search-group">
        <div class="doc-search-wrap">
          <input id="f-doc-search" type="search" value="${esc(q)}" placeholder="Suche (z. B. #1042, ST) — /"
            autocomplete="off" spellcheck="false" aria-label="Belegnummer, Belegart oder Text suchen"
            class="w-full bg-zinc-950 border border-zinc-800 rounded-lg pl-2.5 pr-12 py-1.5 text-xs text-zinc-100 placeholder-zinc-500">
          <button id="f-doc-search-clear" type="button" aria-label="Suche leeren" title="Suche leeren (Esc)"
            class="${q ? '' : 'hidden '}absolute right-7 sm:right-8 top-1/2 -translate-y-1/2 text-xs text-zinc-400 hover:text-zinc-100 px-1 leading-none">✕</button>
          <kbd class="doc-search-kbd hidden sm:inline-flex" aria-hidden="true">/</kbd>
        </div>
        <button id="btn-filters-toggle" type="button" aria-expanded="${this.filtersOpen ? 'true' : 'false'}" aria-controls="journal-filter-bar"
          title="Detailfilter ein- oder ausklappen"
          class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 transition ${this.filtersOpen ? 'bg-zinc-800 ' : 'bg-zinc-950 hover:bg-zinc-800 '}${isHighlighted ? 'border-emerald-500/60 text-emerald-300' : 'border-zinc-700 text-zinc-300'}">
          <span class="filters-toggle-label">Filter${activeCount > 0 ? ` (${activeCount})` : ''}</span>
          <span class="filters-toggle-arrow text-[10px] leading-none text-zinc-400" aria-hidden="true">${this.filtersOpen ? '▴' : '▾'}</span>
        </button>
      </div>
      <div id="doc-type-chip-bar" class="doc-type-chip-bar journal-desktop-flex flex-1 min-w-0" role="group" aria-label="Belegarten filtern">
        ${this.renderDocTypeChipsHtml()}
      </div>
    `;
  }

  updateDocTypeChipBarUi() {
    const bar = this.container?.querySelector('#doc-type-chip-bar');
    if (!bar) return;
    bar.innerHTML = this.renderDocTypeChipsHtml();
    this.bindDocTypeChipButtons(bar);
  }

  updateDocSearchClearUi() {
    const clearBtn = this.container?.querySelector('#f-doc-search-clear');
    const searchEl = this.container?.querySelector('#f-doc-search');
    const hasVal = Boolean(searchEl?.value || this.filters.textQuery);
    if (clearBtn) clearBtn.classList.toggle('hidden', !hasVal);
  }

  bindDocTypeChipButtons(bar) {
    bar.querySelectorAll('.doc-type-chip[data-doc-type]').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = String(btn.dataset.docType || '').toUpperCase();
        this.deepLinkDocTypesBypass = false;
        if (key === 'ALL') {
          this.activeDocTypes.clear();
        } else if (this.activeDocTypes.has(key)) {
          this.activeDocTypes.delete(key);
        } else {
          this.activeDocTypes.add(key);
        }
        this.saveActiveDocTypes();
        this.markManualFilterMutation();
        this.applyFilters(true);
        if (this.hasActiveSearch() && this.hasMoreDocs) {
          this.ensureAllDocumentsLoaded().catch(err => this.onNotify('Fehler beim Laden: ' + (err.message || err)));
        }
      });
    });
  }

  bindDocQuickBar() {
    const searchEl = this.container?.querySelector('#f-doc-search');
    const clearBtn = this.container?.querySelector('#f-doc-search-clear');
    const chipBar = this.container?.querySelector('#doc-type-chip-bar');
    this.container?.querySelector('#btn-filters-toggle')?.addEventListener('click', () => this.toggleFiltersPanel());

    if (searchEl) {
      searchEl.addEventListener('input', (e) => {
        this.filters.textQuery = e.target.value;
        if (!e.target.value) this.deepLinkDocTypesBypass = false;
        this.updateDocSearchClearUi();
        this.markManualFilterMutation();
        this.applyFilters(true);
        if (this.hasActiveSearch() && this.hasMoreDocs) {
          this.ensureAllDocumentsLoaded().catch(err => this.onNotify('Fehler beim Laden: ' + (err.message || err)));
        }
      });
      searchEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          const isMobile = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(max-width: 767px)').matches;
          const listSel = isMobile ? '#doc-list-mobile' : '#doc-list';
          const firstRow = this.container?.querySelector(`${listSel} .doc-row[data-doc-id]`);
          if (!firstRow) return;
          e.preventDefault();
          const docId = String(firstRow.dataset.docId || '');
          const doc = this.documents.find(d => String(d.id) === docId);
          firstRow.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          firstRow.classList.add('doc-deeplink-highlight');
          setTimeout(() => firstRow.classList.remove('doc-deeplink-highlight'), 2000);
          if (isMobile) {
            if (doc) this.openMobileDetailSheet(doc);
          } else if (doc && !this.isDocReversed(doc)) {
            this.openModal(doc);
          }
        }
      });
    }

    clearBtn?.addEventListener('click', () => {
      if (searchEl) {
        searchEl.value = '';
        searchEl.focus();
      }
      this.filters.textQuery = '';
      this.deepLinkDocTypesBypass = false;
      this.updateDocSearchClearUi();
      this.markManualFilterMutation();
      this.applyFilters(true);
    });

    if (chipBar) this.bindDocTypeChipButtons(chipBar);
  }

  buildRowEntry(doc) {
    const bankItem = this.findBankItem(doc);
    const counterItems = (doc.fin_document_items || []).filter(i => i.id !== bankItem.id);

    const isReversed = this.isDocReversed(doc);
    const revInfo = this.getReversalLinkInfo(doc);
    const isStDoc = revInfo.role === 'st';
    const isOrigReversed = revInfo.role === 'original';
    const isSelected = !isReversed && this.selectedDocIds.has(String(doc.id));
    const displayAmount = Number(bankItem.amount) || 0;
    const amountColor = isOrigReversed
      ? 'text-zinc-500 line-through opacity-60'
      : isStDoc
        ? 'text-rose-300/90'
        : isReversed
          ? 'text-zinc-500 line-through opacity-60'
          : displayAmount >= 0 ? 'text-emerald-400' : 'text-zinc-100';

    const isSalary = !!window.FinPrivacy?.isSalaryHidden() && !!window.FinPrivacy?.isSalaryDoc(doc);
    const mask = window.FinPrivacy?.MASK || '•••• €';
    const coById = new Map((this.costObjects || []).map(c => [String(c.id), c]));
    const ccLabels = [];
    const ioLabels = [];
    const pcLabels = [];
    const pushUnique = (arr, val) => { if (val && !arr.includes(val)) arr.push(val); };
    const counterEntries = [];
    for (const ci of counterItems) {
      const badgeStyle = ci.account_id === '4990'
        ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
        : 'bg-zinc-800 text-zinc-300 border-zinc-700';
      const accName = this.getAccountName(ci.account_id);
      const amtStr = isSalary ? mask : Math.abs(Number(ci.amount)).toFixed(2).replace('.', ',') + ' €';
      const amtLabel = counterItems.length > 1 ? ` (${amtStr})` : '';
      const coObj = ci.cost_object_id ? coById.get(String(ci.cost_object_id)) : null;
      if (coObj) {
        if (coObj.type === 'COST_CENTER') {
          pushUnique(ccLabels, coObj.code || coObj.name);
        } else if (coObj.type === 'INTERNAL_ORDER') {
          pushUnique(ioLabels, this.costObjectLabel(coObj.id) || coObj.code || coObj.name);
          if (coObj.parent_cost_object_id) {
            const parent = coById.get(String(coObj.parent_cost_object_id));
            if (parent) pushUnique(ccLabels, parent.code || parent.name);
          }
        } else if (coObj.type === 'PROFIT_CENTER') {
          pushUnique(pcLabels, coObj.code || coObj.name);
        }
      }
      const co = ci.cost_object_id ? this.costObjectLabel(ci.cost_object_id) : '';
      const coOpen = !isReversed && this.coAvailable && this.hasCoColumn
        && doc.source === 'ember_receipt'
        && this.isExpenseAccount(ci.account_id)
        && !ci.cost_object_id;
      const accTitleParts = [
        `${accName}${counterItems.length > 1 ? ` · ${amtStr}` : ''}`,
        ci.description ? ci.description : ''
      ].filter(Boolean);
      const accTooltip = accTitleParts.join(' · ');
      counterEntries.push({
        html: `<span title="${esc(accTitleParts.join('\n'))}" class="inline-flex items-center min-w-0 max-w-full px-2 py-0.5 rounded text-xs border whitespace-nowrap overflow-hidden ${badgeStyle}"><span class="truncate">${esc(accName)}${esc(amtLabel)}</span></span>`,
        tooltip: accTooltip
      });
      if (co) {
        counterEntries.push({
          html: `<span title="${esc(co)}" class="inline-flex items-center min-w-0 max-w-full px-2 py-0.5 rounded text-xs border whitespace-nowrap overflow-hidden bg-sky-500/10 text-sky-300 border-sky-500/30"><span class="truncate">${esc(co)}</span></span>`,
          tooltip: `Kontierung: ${co}`
        });
      } else if (coOpen) {
        counterEntries.push({
          html: `<span title="Kostenstelle / Innenauftrag noch offen – zum Nachkontieren klicken" class="inline-flex items-center min-w-0 max-w-full px-2 py-0.5 rounded text-xs border whitespace-nowrap overflow-hidden bg-amber-500/15 text-amber-300 border-amber-500/30"><span class="truncate">Kontierung offen</span></span>`,
          tooltip: 'Kontierung offen'
        });
      }
    }
    const primaryCounterChip = counterEntries[0]?.html || '';
    const extraCounterEntries = counterEntries.slice(1);
    const extraCounterBadge = extraCounterEntries.length > 0
      ? `<span class="inline-flex items-center shrink-0 px-1.5 py-0.5 rounded text-[11px] font-medium border bg-zinc-800/90 text-zinc-300 border-zinc-700 whitespace-nowrap" title="${esc(extraCounterEntries.map(e => e.tooltip).join('\n'))}">+${extraCounterEntries.length}</span>`
      : '';
    const categoryBadges = `${primaryCounterChip}${extraCounterBadge}`;

    const desc = String(bankItem.description || '');
    const sepIdx = desc.indexOf(' – ');
    const descParty = sepIdx > 0 ? desc.slice(0, sepIdx).trim() : '';
    const rawPurpose = sepIdx > 0 ? desc.slice(sepIdx + 3).trim() : desc;
    const counterPurpose = counterItems.map(i => i.description).filter(Boolean).join(' · ');
    const descPurpose = counterPurpose || rawPurpose;
    const bankRefHint = (rawPurpose && rawPurpose !== 'Split-Buchung Bankseite' && rawPurpose !== descPurpose) ? `Bankreferenz: ${rawPurpose}` : '';
    const docNote = String(doc.notes || '').trim();
    const descTitle = [descPurpose, docNote ? `Notiz: ${docNote}` : '', bankRefHint].filter(Boolean).join('\n');
    const noteBadgeDesktop = docNote
      ? `<span class="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] border bg-sky-500/10 text-sky-300 border-sky-500/30 whitespace-nowrap shrink-0" title="Notiz: ${esc(docNote)}">Notiz</span>`
      : '';
    const creditor = doc.fin_merchants?.name || descParty || '';

    const bankFullName = this.getAccountName(bankItem.account_id);
    const bankShort = bankFullName.replace(/^\d+\s/, '');
    const dbOrder = window.FinBahn ? window.FinBahn.extractOrderNumber(`${creditor} ${desc}`) : null;
    const dbBtnMobile = dbOrder
      ? `<button type="button" data-order="${esc(dbOrder)}" class="db-lookup-btn inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] leading-tight border bg-rose-500/10 text-rose-300 border-rose-500/30 hover:bg-rose-500/20 transition" title="Auftragsnummer ${esc(dbOrder)} kopieren &amp; auf bahn.de prüfen">DB ${esc(dbOrder)} ↗</button>`
      : '';
    const dbBtnDesktop = dbOrder
      ? `<button type="button" data-order="${esc(dbOrder)}" class="db-lookup-btn inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] leading-tight border bg-rose-500/10 text-rose-300 border-rose-500/30 hover:bg-rose-500/20 transition whitespace-nowrap shrink-0" title="Auftragsnummer ${esc(dbOrder)} kopieren &amp; auf bahn.de prüfen">DB ${esc(dbOrder)} ↗</button>`
      : '';
    const amznText = `${creditor} ${desc} ${counterItems.map(i => i.description || '').join(' ')}`;
    const amznOrder = window.FinAmazon ? window.FinAmazon.extractOrderNumber(amznText) : null;
    const amznUrl = amznOrder ? window.FinAmazon.orderUrl(amznOrder) : '';
    const amznBtnMobile = amznUrl
      ? `<a href="${esc(amznUrl)}" target="_blank" rel="noopener noreferrer" class="amzn-link inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] leading-tight border bg-amber-500/10 text-amber-300 border-amber-500/30 hover:bg-amber-500/20 transition whitespace-nowrap shrink-0" title="Amazon-Bestellung ${esc(amznOrder)} öffnen">Amazon ↗</a>`
      : '';
    const amznBtnDesktop = amznUrl
      ? `<a href="${esc(amznUrl)}" target="_blank" rel="noopener noreferrer" class="amzn-link inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] leading-tight border bg-amber-500/10 text-amber-300 border-amber-500/30 hover:bg-amber-500/20 transition whitespace-nowrap shrink-0" title="Amazon-Bestellung ${esc(amznOrder)} öffnen">Amazon ↗</a>`
      : '';
    const dmsRef = doc.dms_ref && typeof doc.dms_ref === 'object' ? doc.dms_ref : null;
    const dmsBtnMobile = dmsRef
      ? `<button type="button" data-doc-id="${esc(doc.id)}" class="dms-open-btn inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] leading-tight border bg-sky-500/10 text-sky-300 border-sky-500/30 hover:bg-sky-500/20 transition whitespace-nowrap shrink-0" title="Originalbeleg öffnen: ${esc(dmsRef.fileName || '')}">📄 Beleg</button>`
      : '';
    const dmsBtnDesktop = dmsRef
      ? `<button type="button" data-doc-id="${esc(doc.id)}" class="dms-open-btn inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] leading-tight border bg-sky-500/10 text-sky-300 border-sky-500/30 hover:bg-sky-500/20 transition whitespace-nowrap shrink-0" title="Originalbeleg öffnen: ${esc(dmsRef.fileName || '')}">📄 Beleg</button>`
      : '';
    const docVer = Number(doc.document_version) > 0 ? Number(doc.document_version) : null;
    const verBadge = docVer
      ? `<span class="text-[10px] font-mono px-1.5 py-0.5 rounded border bg-zinc-800/80 text-zinc-300 border-zinc-700 whitespace-nowrap shrink-0" title="Belegversion v${docVer}">v${docVer}</span>`
      : '';
    const revBadgeText = doc.superseded_by_version
      ? `Storniert durch v${doc.superseded_by_version}`
      : (isStDoc
        ? `Storno${docVer ? ` v${docVer}` : ''}`
        : (doc.reversal_of_key ? `Gegenbuchung${docVer ? ` zu v${docVer}` : ''}` : 'Storniert'));
    const revJumpLinkHtml = (() => {
      if (isStDoc && (revInfo.partnerDocNumber || revInfo.partnerId)) {
        const label = revInfo.partnerDocNumber ? `↳ zu ${revInfo.partnerDocNumber}` : '↳ zum Originalbeleg';
        const tip = revInfo.partnerDocNumber ? `Zum Originalbeleg ${revInfo.partnerDocNumber} springen` : 'Zum Originalbeleg springen';
        return `<button type="button" data-partner-id="${esc(revInfo.partnerId)}" data-partner-doc="${esc(revInfo.partnerDocNumber)}" class="reversal-jump-btn reversal-jump-link font-mono whitespace-nowrap shrink-0" title="${esc(tip)}">${esc(label)}</button>`;
      }
      if (isOrigReversed && (revInfo.partnerDocNumber || revInfo.partnerId)) {
        const label = revInfo.partnerDocNumber ? `↳ Storno: ${revInfo.partnerDocNumber}` : '↳ zum Stornobeleg';
        const tip = revInfo.partnerDocNumber ? `Zum Stornobeleg ${revInfo.partnerDocNumber} springen` : 'Zum Stornobeleg springen';
        return `<button type="button" data-partner-id="${esc(revInfo.partnerId)}" data-partner-doc="${esc(revInfo.partnerDocNumber)}" class="reversal-jump-btn reversal-jump-link font-mono whitespace-nowrap shrink-0" title="${esc(tip)}">${esc(label)}</button>`;
      }
      return '';
    })();
    const revReasonHtml = revInfo.reversalReason
      ? `<div class="text-rose-300/90 break-words"><span class="text-[10px] uppercase tracking-wide text-rose-400/80 mr-1">Storno-Grund:</span>${esc(revInfo.reversalReason)}</div>`
      : '';

    const docIdStr = String(doc.id);
    const clearingLinksForDoc = !isReversed ? (this.clearingIndex?.linksByDocId?.get(docIdStr) || []) : [];
    const clearingGroup = clearingLinksForDoc.length
      ? this.clearingIndex?.groupsById?.get(String(clearingLinksForDoc[0].clearing_group_id || clearingLinksForDoc[0].clearing_document_id || clearingLinksForDoc[0].id))
      : null;
    const clearingSeq = clearingGroup ? (this.clearingIndex?.groupSeqById?.get(clearingGroup.groupId) || '') : '';
    const isEmber1900 = !isReversed && (doc.source === 'ember_receipt' || (doc.fin_document_items || []).some(i => String(i.account_id) === '1900'));
    let clearingStatusBadge = '';
    if (isEmber1900 && doc.source === 'ember_receipt') {
      if (doc.status === 'cleared') {
        clearingStatusBadge = `<span class="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] border bg-emerald-500/15 text-emerald-300 border-emerald-500/30 whitespace-nowrap shrink-0">✓ Ausgeglichen</span>`;
      } else if (doc.status === 'partially_cleared') {
        clearingStatusBadge = `<span class="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] border bg-amber-500/15 text-amber-300 border-amber-500/30 whitespace-nowrap shrink-0">◐ Teilweise</span>`;
      } else if (doc.status === 'open') {
        clearingStatusBadge = `<span class="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] border bg-orange-500/15 text-orange-300 border-orange-500/30 whitespace-nowrap shrink-0">● Offen 1900</span>`;
      }
    }
    let clearingChipHtml = '';
    let groupBorderClass = '';
    if (clearingGroup) {
      const palette = ['border-l-sky-400', 'border-l-emerald-400', 'border-l-violet-400', 'border-l-amber-400', 'border-l-teal-400'];
      const colorCls = palette[(Number(clearingSeq) || 1) % palette.length];
      groupBorderClass = clearingGroup.isBatch ? `border-l-2 ${colorCls}` : 'border-l-2 border-l-sky-500/60';
      const isClearingDoc = String(clearingGroup.clearingDocId) === docIdStr;
      const partnerId = isClearingDoc ? clearingGroup.openDocIds[0] : clearingGroup.clearingDocId;
      const partnerLabel = isClearingDoc
        ? `${clearingGroup.openDocIds.length}× 1900${clearingGroup.isBatch ? ' (n:1)' : ''}`
        : `${clearingGroup.clearingDate} · ${(() => { const cb = clearingGroup.clearingDoc ? this.findBankItem(clearingGroup.clearingDoc) : null; return cb ? this.getAccountName(cb.account_id).replace(/^\d+\s/, '') : 'Zahlung'; })()}`;
      const isExpanded = this.expandedClearingGroups.has(clearingGroup.groupId);
      clearingChipHtml = `
        <span class="inline-flex items-center rounded border bg-sky-500/10 border-sky-500/30 text-sky-300 text-[11px] leading-tight whitespace-nowrap shrink-0 overflow-hidden">
          <button type="button" data-group-id="${esc(clearingGroup.groupId)}" class="clearing-thread-btn px-1.5 py-0.5 hover:bg-sky-500/20 transition inline-flex items-center gap-1 whitespace-nowrap" title="Clearing-Thread aufklappen (${clearingGroup.isBatch ? 'n:1 Sammelausgleich' : '1:1'})">
            <span>🔗 ${clearingGroup.isBatch ? `#${esc(clearingSeq)} ` : ''}${esc(partnerLabel)}</span>
            <span class="text-[9px]">${isExpanded ? '▴' : '▾'}</span>
          </button>
          <button type="button" data-target-doc-id="${esc(partnerId)}" class="clearing-jump-btn px-1.5 py-0.5 border-l border-sky-500/30 hover:bg-sky-500/20 transition shrink-0" title="Zum verknüpften Beleg springen">↗</button>
        </span>
      `;
    }
    const roundedDisplayAmt = Math.round(displayAmount * 100) / 100 || 0;
    const amountText = isSalary ? mask : `${roundedDisplayAmt >= 0 ? '+' : '-'}${Math.abs(roundedDisplayAmt).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
    const displayDate = this.getDisplayDate(doc, bankItem);
    const shortDate = /^\d{4}-\d{2}-\d{2}$/.test(displayDate) ? displayDate.slice(5) : displayDate;
    const createdTime = this.formatCreatedTime(doc);
    const createdFull = this.formatCreatedTooltip(doc);
    const dateTipParts = [];
    if (displayDate && doc.posting_date && displayDate !== doc.posting_date) dateTipParts.push(`Buchungsdatum: ${doc.posting_date}`);
    if (createdFull) dateTipParts.push(`Erfasst: ${createdFull}`);
    const dateTitle = dateTipParts.length ? ` title="${esc(dateTipParts.join(' · '))}"` : '';
    const desktopBadgesInner = `${amznBtnDesktop}${dbBtnDesktop}${dmsBtnDesktop}${noteBadgeDesktop}${verBadge}${clearingStatusBadge}${clearingChipHtml}${isOrigReversed ? `<span class="text-[10px] uppercase bg-red-950 text-red-400 px-1.5 py-0.5 rounded border border-red-900/50 whitespace-nowrap shrink-0">${esc(revBadgeText)}</span>${revJumpLinkHtml}<button type="button" data-doc-id="${esc(doc.id)}" class="rebook-doc-btn text-[10px] font-medium px-1.5 py-0.5 rounded border border-violet-500/40 bg-violet-500/15 hover:bg-violet-500/25 text-violet-200 whitespace-nowrap shrink-0 transition" title="Als neue aktive Buchung übernehmen">Als neue Buchung übernehmen</button>` : (isStDoc ? `${revJumpLinkHtml}` : (isReversed ? `<span class="text-[10px] uppercase bg-red-950 text-red-400 px-1.5 py-0.5 rounded border border-red-900/50 whitespace-nowrap shrink-0">${esc(revBadgeText)}</span><button type="button" data-doc-id="${esc(doc.id)}" class="rebook-doc-btn text-[10px] font-medium px-1.5 py-0.5 rounded border border-violet-500/40 bg-violet-500/15 hover:bg-violet-500/25 text-violet-200 whitespace-nowrap shrink-0 transition" title="Als neue aktive Buchung übernehmen">Als neue Buchung übernehmen</button>` : ''))}`;
    const desktopBadgesHtml = desktopBadgesInner ? `<div class="journal-desktop-badge-wrap">${desktopBadgesInner}</div>` : '';

    return {
      doc, bankItem, counterItems, isReversed, revInfo, isStDoc, isOrigReversed, isSelected,
      amountColor, amountText, isSalary, mask, categoryBadges,
      creditor, descPurpose, descTitle, docNote,
      bankFullName, bankShort, displayDate, shortDate, createdTime, dateTitle,
      dbBtnMobile, amznBtnMobile, dmsBtnMobile, verBadge, revBadgeText, revJumpLinkHtml, revReasonHtml,
      clearingGroup, clearingStatusBadge, clearingChipHtml, groupBorderClass, isEmber1900, dmsRef,
      desktopBadgesHtml,
      docNumBadgeDesktop: this.renderDocNumberBadge(doc, { compact: false }),
      docNumBadgeMobile: this.renderDocNumberBadge(doc, { compact: true }),
      costCenterText: ccLabels.join(', '),
      internalOrderText: ioLabels.join(', '),
      profitCenterText: pcLabels.join(', ')
    };
  }

  buildLineRowEntry(line) {
    const base = this.buildRowEntry(line.doc);
    const { doc, item, lineAmount, totalDocAmount, isSplit } = line;
    const { isReversed, isStDoc, isOrigReversed, isSalary, mask } = base;
    const invertExpense = this.isExpenseLedgerView();
    const rawRoundedLineAmt = Math.round((Number(lineAmount) || 0) * 100) / 100 || 0;
    const roundedLineAmt = invertExpense ? (-rawRoundedLineAmt || 0) : rawRoundedLineAmt;
    const amountColor = isOrigReversed
      ? 'text-zinc-500 line-through opacity-60'
      : isStDoc
        ? 'text-rose-300/90'
        : isReversed
          ? 'text-zinc-500 line-through opacity-60'
          : roundedLineAmt >= 0 ? 'text-emerald-400' : 'text-zinc-100';
    const amountText = isSalary ? mask : this.formatSignedEur(roundedLineAmt);

    const accId = String(item?.account_id || '');
    const accName = this.getAccountName(accId);
    const badgeStyle = accId === '4990'
      ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
      : 'bg-zinc-800 text-zinc-300 border-zinc-700';
    const accTooltipParts = [accName, item?.description || ''].filter(Boolean);
    const splitTip = isSplit
      ? `Teilbetrag von ${isSalary ? mask : this.formatSignedEur(totalDocAmount)}`
      : '';
    const splitBadge = isSplit
      ? `<span class="inline-flex items-center shrink-0 px-1.5 py-0.5 rounded text-[10px] font-medium border bg-sky-500/10 text-sky-300 border-sky-500/30 whitespace-nowrap" title="${esc(splitTip)}">Split</span>`
      : '';
    const categoryBadges = `<span title="${esc(accTooltipParts.join('\n'))}" class="inline-flex items-center min-w-0 max-w-full px-2 py-0.5 rounded text-xs border whitespace-nowrap overflow-hidden ${badgeStyle}"><span class="truncate">${esc(accName)}</span></span>${splitBadge}`;

    const coById = new Map((this.costObjects || []).map(c => [String(c.id), c]));
    let costCenterText = '';
    let internalOrderText = '';
    let profitCenterText = '';
    const coObj = item?.cost_object_id ? coById.get(String(item.cost_object_id)) : null;
    if (coObj) {
      if (coObj.type === 'COST_CENTER') {
        costCenterText = coObj.code || coObj.name || '';
      } else if (coObj.type === 'INTERNAL_ORDER') {
        internalOrderText = this.costObjectLabel(coObj.id) || coObj.code || coObj.name || '';
        if (coObj.parent_cost_object_id) {
          const parent = coById.get(String(coObj.parent_cost_object_id));
          if (parent) costCenterText = parent.code || parent.name || '';
        }
      } else if (coObj.type === 'PROFIT_CENTER') {
        profitCenterText = coObj.code || coObj.name || '';
      }
    }

    const lineDesc = String(item?.description || '').trim();
    const descPurpose = lineDesc || base.descPurpose;
    const descTitle = [
      descPurpose,
      isSplit ? splitTip : '',
      invertExpense ? 'Aufwandskonto (4xxx): Cashflow-Darstellung invertiert (Soll = negativ, Haben = positiv)' : (line.signNormalized ? 'Betrag aus Sicht des gefilterten Sachkontos gedreht' : ''),
      base.docNote ? `Notiz: ${base.docNote}` : ''
    ].filter(Boolean).join('\n');

    return {
      ...base,
      isLineItem: true,
      line,
      amountColor,
      amountText,
      categoryBadges,
      descPurpose,
      descTitle,
      costCenterText,
      internalOrderText,
      profitCenterText
    };
  }

  renderDesktopLineRow(line) {
    const entry = this.buildLineRowEntry(line);
    const cols = this.getVisibleColumns();
    const rowCls = `doc-row transition ${entry.groupBorderClass} ${entry.isOrigReversed ? 'opacity-60' : (entry.isStDoc ? 'opacity-85' : (entry.isReversed ? 'opacity-60' : 'cursor-pointer'))} ${entry.isSelected ? 'bg-zinc-800/60' : ''}`;
    const cells = cols.map(col => {
      const alignCls = col.align === 'right' ? 'text-right' : (col.align === 'center' ? 'text-center' : 'text-left');
      return `<td class="${alignCls}">${col.renderCell(entry)}</td>`;
    }).join('');
    return `<tr data-doc-id="${esc(line.doc.id)}" data-split-row-id="${esc(line.doc.id)}" data-line-key="${esc(line.lineKey)}" ${entry.isReversed ? 'data-split-disabled="true" aria-disabled="true"' : 'role="button" tabindex="0"'} class="${rowCls}">${cells}</tr>`;
  }

  renderLineRow(line) {
    const entry = this.buildLineRowEntry(line);
    const doc = line.doc;
    const item = line.item || {};
    const {
      isReversed, isStDoc, isOrigReversed, isSelected,
      amountColor, amountText, creditor, shortDate, groupBorderClass
    } = entry;
    const accId = String(item.account_id || '');
    const accName = this.getAccountName(accId);
    const coLabel = item.cost_object_id ? this.costObjectLabel(item.cost_object_id) : '';
    const subLabel = coLabel || accName || accId || '';

    return `
      <div data-doc-id="${esc(doc.id)}" data-split-row-id="${esc(doc.id)}" data-line-key="${esc(line.lineKey)}" ${isReversed ? 'data-split-disabled="true" aria-disabled="true"' : 'role="button" tabindex="0"'} class="doc-row journal-mobile-card flex items-center gap-2.5 w-full min-w-0 rounded-lg transition cursor-pointer ${groupBorderClass} ${isOrigReversed ? 'opacity-60' : (isStDoc ? 'opacity-85' : (isReversed ? 'opacity-60' : 'hover:bg-zinc-800/40'))} ${isSelected ? 'bg-zinc-800/60' : ''}">
        <label data-select-col class="doc-select-wrap journal-check-col select-none flex items-center shrink-0 p-1 ${isReversed ? 'cursor-not-allowed' : 'cursor-pointer'}" title="${isReversed ? 'Bereits storniert' : 'Beleg auswählen'}">
          <input type="checkbox" data-doc-id="${esc(doc.id)}" ${isReversed ? 'disabled' : ''} ${isSelected ? 'checked' : ''} class="doc-select rounded border-zinc-600 bg-zinc-950 text-emerald-500 focus:ring-0 ${isReversed ? 'opacity-30 cursor-not-allowed' : 'cursor-pointer'}">
        </label>
        <div class="flex-1 min-w-0 space-y-0.5">
          <div class="flex items-center justify-between gap-2 min-w-0">
            <span class="text-sm font-semibold truncate ${creditor ? 'text-white' : 'text-amber-300'}">${esc(creditor || 'Geschäftspartner unbekannt')}</span>
            <span class="font-mono text-sm font-semibold tabular-nums whitespace-nowrap shrink-0 ${amountColor}">${amountText}</span>
          </div>
          <div class="flex items-center justify-between gap-2 min-w-0 text-xs">
            <span class="truncate ${accId === '4990' ? 'text-amber-400' : 'text-zinc-400'}">${esc(subLabel)}</span>
            <span class="font-mono text-[11px] text-zinc-500 whitespace-nowrap shrink-0">${esc(shortDate)}</span>
          </div>
        </div>
      </div>
    `;
  }

  renderDesktopRow(doc) {
    const entry = this.buildRowEntry(doc);
    const cols = this.getVisibleColumns();
    const rowCls = `doc-row transition ${entry.groupBorderClass} ${entry.isOrigReversed ? 'opacity-60' : (entry.isStDoc ? 'opacity-85' : (entry.isReversed ? 'opacity-60' : 'cursor-pointer'))} ${entry.isSelected ? 'bg-zinc-800/60' : ''}`;
    const cells = cols.map(col => {
      const alignCls = col.align === 'right' ? 'text-right' : (col.align === 'center' ? 'text-center' : 'text-left');
      return `<td class="${alignCls}">${col.renderCell(entry)}</td>`;
    }).join('');
    const threadRow = entry.clearingGroup && this.expandedClearingGroups.has(entry.clearingGroup.groupId)
      ? `<tr class="clearing-thread-row"><td colspan="${Math.max(1, cols.length)}">${this.renderClearingThreadHtml(entry.clearingGroup)}</td></tr>`
      : '';
    return `<tr data-doc-id="${esc(doc.id)}" data-split-row-id="${esc(doc.id)}" ${entry.isReversed ? 'data-split-disabled="true" aria-disabled="true"' : 'role="button" tabindex="0"'} class="${rowCls}">${cells}</tr>${threadRow}`;
  }

  renderRow(doc) {
    const entry = this.buildRowEntry(doc);
    const {
      counterItems, isReversed, isStDoc, isOrigReversed, isSelected,
      amountColor, amountText, creditor, shortDate,
      clearingGroup, groupBorderClass
    } = entry;
    const primaryCounter = counterItems[0] || null;
    const primaryCode = primaryCounter ? String(primaryCounter.account_id || '') : '';
    const primaryCo = primaryCounter?.cost_object_id ? this.costObjectLabel(primaryCounter.cost_object_id) : '';
    const primaryAccountName = primaryCode ? this.getAccountName(primaryCode) : '';
    const extraSplitCount = Math.max(0, counterItems.length - 1);
    const subLabel = primaryCo
      ? primaryCo
      : (primaryAccountName ? `${primaryAccountName}${extraSplitCount > 0 ? ` +${extraSplitCount}` : ''}` : '');

    return `
      <div data-doc-id="${esc(doc.id)}" data-split-row-id="${esc(doc.id)}" ${isReversed ? 'data-split-disabled="true" aria-disabled="true"' : 'role="button" tabindex="0"'} class="doc-row journal-mobile-card flex items-center gap-2.5 w-full min-w-0 rounded-lg transition cursor-pointer ${groupBorderClass} ${isOrigReversed ? 'opacity-60' : (isStDoc ? 'opacity-85' : (isReversed ? 'opacity-60' : 'hover:bg-zinc-800/40'))} ${isSelected ? 'bg-zinc-800/60' : ''}">
        <label data-select-col class="doc-select-wrap journal-check-col select-none flex items-center shrink-0 p-1 ${isReversed ? 'cursor-not-allowed' : 'cursor-pointer'}" title="${isReversed ? 'Bereits storniert' : 'Beleg auswählen'}">
          <input type="checkbox" data-doc-id="${esc(doc.id)}" ${isReversed ? 'disabled' : ''} ${isSelected ? 'checked' : ''} class="doc-select rounded border-zinc-600 bg-zinc-950 text-emerald-500 focus:ring-0 ${isReversed ? 'opacity-30 cursor-not-allowed' : 'cursor-pointer'}">
        </label>
        <div class="flex-1 min-w-0 space-y-0.5">
          <div class="flex items-center justify-between gap-2 min-w-0">
            <span class="text-sm font-semibold truncate ${creditor ? 'text-white' : 'text-amber-300'}">${esc(creditor || 'Geschäftspartner unbekannt')}</span>
            <span class="font-mono text-sm font-semibold tabular-nums whitespace-nowrap shrink-0 ${amountColor}">${amountText}</span>
          </div>
          <div class="flex items-center justify-between gap-2 min-w-0 text-xs">
            <span class="truncate ${primaryCode === '4990' ? 'text-amber-400' : 'text-zinc-400'}">${esc(subLabel || (isOrigReversed ? 'Storniert' : (isStDoc ? 'Storno' : '')))}</span>
            <span class="font-mono text-[11px] text-zinc-500 whitespace-nowrap shrink-0">${esc(shortDate)}</span>
          </div>
        </div>
      </div>
      ${clearingGroup && this.expandedClearingGroups.has(clearingGroup.groupId) ? this.renderClearingThreadHtml(clearingGroup) : ''}
    `;
  }

  closeMobileDetailSheet() {
    this._mobileSheetDocId = null;
    const sheet = this.container?.querySelector('#journal-mobile-sheet') || document.getElementById('journal-mobile-sheet');
    if (sheet) sheet.classList.add('hidden');
  }

  openMobileDetailSheet(doc, line = null) {
    if (!doc) return;
    const sheet = this.container?.querySelector('#journal-mobile-sheet') || document.getElementById('journal-mobile-sheet');
    const body = sheet?.querySelector('#journal-mobile-sheet-body');
    if (!sheet || !body) return;
    this._mobileSheetDocId = String(doc.id);
    const entry = line ? this.buildLineRowEntry(line) : this.buildRowEntry(doc);
    const {
      isReversed, isStDoc, isOrigReversed,
      amountColor, amountText, isSalary, mask, creditor, descPurpose, docNote,
      bankItem, bankShort, displayDate, createdTime, dateTitle,
      dbBtnMobile, amznBtnMobile, dmsBtnMobile, verBadge, revBadgeText, revJumpLinkHtml, revReasonHtml,
      clearingStatusBadge, clearingChipHtml, docNumBadgeMobile,
      costCenterText, internalOrderText, profitCenterText
    } = entry;

    const counterItems = line ? (line.item ? [line.item] : []) : (entry.counterItems || []);
    const badgesHtml = counterItems.map(ci => {
      const badgeStyle = ci.account_id === '4990'
        ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
        : 'bg-zinc-800 text-zinc-300 border-zinc-700';
      const co = ci.cost_object_id ? this.costObjectLabel(ci.cost_object_id) : '';
      return `<span class="inline-flex items-center px-2 py-0.5 rounded text-xs border ${badgeStyle}">
        ${esc(this.getAccountName(ci.account_id))}${counterItems.length > 1 ? ` (${isSalary ? mask : `${Math.abs(Number(ci.amount)).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`})` : ''}
      </span>${co ? `<span class="inline-flex items-center px-2 py-0.5 rounded text-xs border bg-sky-500/10 text-sky-300 border-sky-500/30">${esc(co)}</span>` : ''}`;
    }).join('');

    const coDetailsRows = [
      costCenterText ? `<div class="flex justify-between gap-3"><span class="text-zinc-500">Kostenstelle</span><span class="text-sky-300 text-right">${esc(costCenterText)}</span></div>` : '',
      internalOrderText ? `<div class="flex justify-between gap-3"><span class="text-zinc-500">Innenauftrag</span><span class="text-sky-300 text-right">${esc(internalOrderText)}</span></div>` : '',
      profitCenterText ? `<div class="flex justify-between gap-3"><span class="text-zinc-500">Profit Center</span><span class="text-violet-300 text-right">${esc(profitCenterText)}</span></div>` : ''
    ].filter(Boolean).join('');

    body.innerHTML = `
      <div class="space-y-3">
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0 space-y-1">
            <div class="text-base font-semibold text-white break-words">${esc(creditor || 'Geschäftspartner unbekannt')}</div>
            <div class="flex flex-wrap items-center gap-1.5">
              ${docNumBadgeMobile}
              ${verBadge}
              ${isOrigReversed ? `<span class="text-[10px] uppercase bg-red-950 text-red-400 px-1.5 py-0.5 rounded border border-red-900/50">${esc(revBadgeText)}</span>` : (isStDoc ? `<span class="text-[10px] uppercase bg-rose-950 text-rose-300 px-1.5 py-0.5 rounded border border-rose-900/50">${esc(revBadgeText)}</span>` : (isReversed ? `<span class="text-[10px] uppercase bg-red-950 text-red-400 px-1.5 py-0.5 rounded border border-red-900/50">${esc(revBadgeText)}</span>` : ''))}
            </div>
          </div>
          <div class="text-right shrink-0">
            <div class="font-mono text-lg font-bold tabular-nums ${amountColor}">${amountText}</div>
            <button type="button" id="btn-mobile-sheet-close" aria-label="Schließen" class="mt-1 px-2 py-0.5 rounded-lg text-xs text-zinc-400 hover:text-zinc-100 bg-zinc-800/80 border border-zinc-700">Schließen</button>
          </div>
        </div>

        <div class="rounded-xl bg-zinc-950/70 border border-zinc-800 p-3 space-y-1.5 text-xs">
          <div class="flex justify-between gap-3"><span class="text-zinc-500">Datum</span><span class="font-mono text-zinc-200"${dateTitle}>${esc(displayDate)}${createdTime ? ` · ${esc(createdTime)} Uhr` : ''}</span></div>
          ${bankShort ? `<div class="flex justify-between gap-3"><span class="text-zinc-500">Konto</span><span class="text-zinc-200 text-right">${esc(this.getAccountName(bankItem.account_id))}</span></div>` : ''}
          ${line?.isSplit ? `<div class="flex justify-between gap-3"><span class="text-zinc-500">Gesamtbeleg</span><span class="font-mono text-sky-300">${esc(isSalary ? mask : this.formatSignedEur(line.totalDocAmount))}</span></div>` : ''}
          ${coDetailsRows}
        </div>

        ${descPurpose ? `<div class="text-xs text-zinc-300 break-words leading-relaxed"><div class="text-[10px] uppercase tracking-wide text-zinc-500 mb-0.5">Verwendungszweck</div>${esc(descPurpose)}</div>` : ''}
        ${docNote ? `<div class="text-xs text-sky-300/90 break-words"><div class="text-[10px] uppercase tracking-wide text-sky-400/80 mb-0.5">Notiz</div>${esc(docNote)}</div>` : ''}
        ${revReasonHtml ? `<div class="text-xs">${revReasonHtml}</div>` : ''}

        ${badgesHtml ? `<div class="flex flex-wrap items-center gap-1.5">${badgesHtml}</div>` : ''}

        <div class="flex flex-wrap items-center gap-1.5">
          ${revJumpLinkHtml}
          ${dbBtnMobile}
          ${amznBtnMobile}
          ${dmsBtnMobile}
          ${clearingStatusBadge || ''}
          ${clearingChipHtml || ''}
        </div>

        <div class="pt-2 border-t border-zinc-800 flex items-center justify-end gap-2">
          ${!isReversed
            ? `<button type="button" id="btn-mobile-sheet-edit" class="w-full py-2.5 px-4 rounded-xl stash-brand-grad text-sm font-semibold text-center">Bearbeiten / Aufteilen →</button>`
            : `<button type="button" id="btn-mobile-sheet-rebook" class="w-full py-2.5 px-4 rounded-xl bg-violet-500/20 hover:bg-violet-500/30 border border-violet-500/40 text-sm font-semibold text-violet-200 text-center">Als neue Buchung übernehmen</button>`}
        </div>
      </div>
    `;

    body.querySelector('#btn-mobile-sheet-close')?.addEventListener('click', () => this.closeMobileDetailSheet());
    body.querySelector('.doc-copy-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const num = String(e.currentTarget.dataset.copyDoc || '').trim();
      if (num) this.copyDocNumber(num, e.currentTarget);
    });
    body.querySelector('.reversal-jump-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const targetId = String(e.currentTarget.dataset.partnerId || '').trim();
      const targetDoc = String(e.currentTarget.dataset.partnerDoc || '').trim();
      this.closeMobileDetailSheet();
      this.jumpToReversalPartner(targetId, targetDoc).catch(err => {
        this.onNotify('Sprung zum Partnerbeleg fehlgeschlagen: ' + (err.message || err));
      });
    });
    body.querySelector('.db-lookup-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.openDbLookup(e.currentTarget.dataset.order);
    });
    body.querySelector('.dms-open-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (doc?.dms_ref) openDmsPreviewModal(doc.dms_ref, { sb: this.sb, title: doc.fin_merchants?.name || doc.dms_ref.fileName });
    });
    body.querySelector('.clearing-jump-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const targetId = e.currentTarget.dataset.targetDocId;
      this.closeMobileDetailSheet();
      if (targetId) this.focusDocument(targetId);
    });
    body.querySelector('#btn-mobile-sheet-edit')?.addEventListener('click', () => {
      this.closeMobileDetailSheet();
      this.openModal(doc);
    });
    body.querySelector('#btn-mobile-sheet-rebook')?.addEventListener('click', () => {
      this.closeMobileDetailSheet();
      const merchantName = doc.fin_merchants?.name || '';
      openManualBookingModal({
        sb: this.sb,
        ledger: this.ledger,
        prefill: buildManualPrefillFromDoc(doc, { merchantName }),
        onNotify: this.onNotify,
        onSaved: async () => {
          await this.refresh();
          try {
            window.dispatchEvent(new CustomEvent('stash:documents-changed', { detail: { source: 'manual_booking' } }));
          } catch {}
        }
      });
    });

    sheet.classList.remove('hidden');
  }

  // --- Modal & Split-Editor Logik ---

  openModal(doc, paypalPayment = null, opts = {}) { return openModalImpl(this, doc, paypalPayment, opts); }
  openOpenItemsModal(opts) { return openOpenItemsModal(this, opts); }
  getNavigableDocs() { return getNavigableDocsImpl(this); }
  updateModalNav(doc) { return updateModalNavImpl(this, doc); }
  navigateModal(delta) { return navigateModalImpl(this, delta); }
  async ensureHistoryIndex() { return ensureHistoryIndexImpl(this); }
  async showModalSuggestion(doc, counterItems) { return showModalSuggestionImpl(this, doc, counterItems); }
  async loadReceiptLines(doc) { return loadReceiptLinesImpl(this, doc); }
  appendSplitRow(selectedAccountId, absAmount, note, costObjectId, accrualMonths) { return appendSplitRowImpl(this, selectedAccountId, absAmount, note, costObjectId, accrualMonths); }
  recalcSplitBalance() { return recalcSplitBalanceImpl(this); }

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

  setModalProgress(pct, label = '') { return setModalProgressImpl(pct, label); }
  triggerReturn() { return triggerReturnImpl(this); }
  bindModalEvents() { return bindModalEventsImpl(this); }
  async saveModalSplits(goNext = false) { return saveModalSplitsImpl(this, goNext); }
}
