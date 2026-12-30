// dashboard.js – Dashboard & Reporting für Stash (liest nur, bucht nichts). Rechenlogik: report.js (window.FinReport).
import { showDrilldown } from './drilldown.js?v=20261230-024';
import { openTimeLedgerModal } from './timeLedgerModal.js?v=20261230-024';
import { renderOvpCard, renderOvpEmptyState, bindOvpDragAndDrop, openManageCardsModal } from './dashboardOvp.js?v=20261230-024';
import { renderSubpageHeader, renderWealthDrilldown, renderDbDrilldown, renderMonthlyDrilldown, renderCostObjectDrilldown, renderInternalOrderDetailView } from './dashboardDrilldowns.js?v=20261230-024';
const R = window.FinReport;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const eur0 = n => Number(n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const pct = n => (n * 100).toLocaleString('de-DE', { maximumFractionDigits: 0 }) + ' %';
const pct1 = n => (n * 100).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' %';
const ACC_COLORS = ['#38bdf8', '#f59e0b', '#a78bfa', '#fb7185', '#22d3ee', '#fb923c', '#818cf8', '#94a3b8'];
const CARD = 'stash-card rounded-2xl p-4';
const TILE = 'bg-zinc-950 border border-zinc-800 rounded-xl p-3';
const SEG_ON = 'bg-[#2DD4BF] text-[#0B0F14] font-semibold shadow-sm', SEG_OFF = 'text-[var(--text-muted)] hover:text-[var(--text)]';
const KINDS = [['month', 'Monat'], ['quarter', 'Quartal'], ['year', 'Jahr'], ['last12', '12 Monate'], ['all', 'Gesamt']];
const PAYMENT_ID = /^(10|11|12|21)\d{2}$/;

const nowMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const monthBounds = ym => {
  const [y, m] = ym.split('-').map(Number);
  return { dateFrom: `${ym}-01`, dateTo: `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}` };
};
const tipJournalAttr = spec => `data-tip-journal="${esc(JSON.stringify(spec))}"`;

export class DashboardController {
  /** onNavigate(tab, filterMode) springt z. B. ins Journal mit Filter „Klärung 4990“. */
  constructor(supabase, toast, onNavigate) {
    this.sb = supabase;
    this.toast = toast;
    this.onNavigate = onNavigate || (() => {});
    this.kind = 'month';
    this.anchor = nowMonth();
    this.docs = null;
    this.costObjects = [];
    this.realAssets = [];
    this.carbonEntries = [];
    this.hasCarbon = true;
    this.equipmentTco = [];
    this.hasEquipmentTco = false;
    this.eqTcoFilter = 'all'; // 'all' | 'owned' | 'shared_rented'
    this.payslips = [];
    try { this.includeRealAssets = localStorage.getItem('stash_dash_include_real_assets_v1') === '1'; }
    catch { this.includeRealAssets = false; }
    try { this.collapsed = new Set(JSON.parse(localStorage.getItem('stash_dash_collapsed_v1') || '[]')); }
    catch { this.collapsed = new Set(); }
    try { this.openDbBlocks = new Set(JSON.parse(localStorage.getItem('stash_dash_open_db_v1') || '[]')); }
    catch { this.openDbBlocks = new Set(); }
    this.hasCo = true; // false, solange die CO-Migration fehlt
    this.timeEntries = [];
    this.hasTimeLedger = false;
    this.timeProfileFilter = 'ALL';
    this.coFilter = { q: '', type: 'all', status: 'all', budget: 'all', sort: 'code' };
    this.coFiltersExpanded = false;
    try {
      const savedCoCompact = localStorage.getItem('stash_dash_co_compact_v1');
      this.coCompact = savedCoCompact != null ? savedCoCompact === '1' : (window.innerWidth < 640);
      this._coCompactManual = savedCoCompact != null;
    } catch {
      this.coCompact = window.innerWidth < 640;
      this._coCompactManual = false;
    }
    try {
      const savedMobTab = localStorage.getItem('stash_dash_mobile_tab_v1');
      this.mobileTab = ['overview', 'analysis', 'wealth', 'export'].includes(savedMobTab) ? savedMobTab : 'overview';
    } catch {
      this.mobileTab = 'overview';
    }
    this.merchantsExpanded = false;
    this.selectedChartMonth = null;
    this.viewStack = [];
    this.ovpEditMode = false;
    this.activeView = 'launchpad'; // 'launchpad' | 'wealth' | 'db' | 'monthly' | 'cost_objects' | 'more'
    this.moreSection = null;
    this.selectedCoId = null;
    this.ioSort = 'amount_desc';
    this.ioYear = '';
    this.ioSearch = '';
    this.ioGroupBy = 'category';
    this.ioAccountFilter = null;
    this.ioMobileLevel = 'list';
    this.openNwGroups = new Set(['asset:1000', 'asset:1100', 'liab:2100']);
    try { this.lpCoMode = localStorage.getItem('stash_dash_lp_co_mode_v1') === 'cc' ? 'cc' : 'io'; }
    catch { this.lpCoMode = 'io'; }
    this._isMobileView = window.innerWidth < 1024;
    this._onResize = () => {
      const nowMob = window.innerWidth < 1024;
      const changed = nowMob !== this._isMobileView;
      this._isMobileView = nowMob;
      if (!this._coCompactManual) {
        const wantCompact = window.innerWidth < 640;
        if (wantCompact !== this.coCompact) {
          this.coCompact = wantCompact;
          if (this.el?.isConnected && this.docs) { this.render(); return; }
        }
      }
      if (changed && this.el?.isConnected && this.docs) this.render();
    };
    window.addEventListener('resize', this._onResize);
    this.accounts = [];
    this.loadedAt = null;
    this._nwClose = null;
    this._onPayslipsDeleted = (ev) => {
      this.payslips = [];
      if (Number(ev?.detail?.reversed_docs) > 0) this.docs = null;
      if (this.el && this.el.isConnected && this.docs) this.render();
    };
    window.addEventListener('stash:payslips-deleted', this._onPayslipsDeleted);
  }

  async init(el, accounts) {
    this.el = el;
    this.accounts = accounts || [];
    if (!this.docs) await this.load();
    this.render();
  }

  async loadDocs(withCo = true, withClr = true) {
    const out = [];
    const coCols = withCo ? ', cost_object_id, accrual_months' : '';
    const clrCol = withClr ? ', clearing_id' : '';
    for (let from = 0; ; from += 1000) {
      const { data, error } = await this.sb
        .from('fin_documents')
        .select(`id, posting_date, status, reversed_by_doc_id, total_amount, source, fin_merchants ( name ), fin_document_items ( account_id, amount${coCols}${clrCol} )`)
        .neq('status', 'reversed')
        .is('reversed_by_doc_id', null)
        .order('posting_date', { ascending: false })
        .order('id')
        .range(from, from + 999);
      if (error && withCo && /cost_object_id|accrual_months/.test(error.message || '')) {
        this.hasCo = false; // Spalten fehlen: ohne CO-Daten neu laden
        return this.loadDocs(false, withClr);
      }
      if (error && withClr && /clearing_id/.test(error.message || '')) {
        this.hasClearingId = false; // Migration fehlt: ohne clearing_id neu laden
        return this.loadDocs(withCo, false);
      }
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) return out;
    }
  }

  async load() {
    this.el.innerHTML = `<div class="${CARD} text-sm text-zinc-400">Lade Hauptbuch…</div>`;
    this.hasCo = true;
    const hideSal = !!window.FinPrivacy?.isSalaryHidden();
    const [coRes, assetRes, eqTcoRes, psRes, tlRes, co2Res, docs] = await Promise.all([
      this.sb.from('fin_cost_objects').select('*').order('code'),
      this.sb.from('fin_assets').select('*'),
      this.sb.from('v_equipment_tco').select('*').order('total_tco', { ascending: false }),
      hideSal
        ? Promise.resolve({ data: [], error: null })
        : this.sb.from('fin_payslips').select('*').order('period', { ascending: false }),
      this.sb.from('time_ledger').select('*').order('booking_date', { ascending: false }),
      this.sb.from('carbon_ledger').select('booking_date, sector, co2e_kg, is_offset_or_feedin').order('booking_date', { ascending: false }).limit(2000),
      this.loadDocs(true)
    ]);
    this.costObjects = coRes.error ? [] : (coRes.data || []);
    if (coRes.error) this.hasCo = false;
    this.realAssets = assetRes.error ? (window.FinAssets?.readAssetsFromStorage() || []) : (assetRes.data || []);
    this.hasEquipmentTco = !eqTcoRes.error;
    this.equipmentTco = eqTcoRes.error ? [] : (eqTcoRes.data || []);
    this.payslips = psRes.error ? [] : (psRes.data || []);
    this.hasTimeLedger = !tlRes.error;
    this.timeEntries = tlRes.error ? [] : (tlRes.data || []);
    this.hasCarbon = !co2Res.error;
    this.carbonEntries = co2Res.error ? [] : (co2Res.data || []);
    this._payslipsSkippedWhileHidden = hideSal;
    this.docs = docs;
    this.loadedAt = new Date();
  }

  async reload() {
    this.docs = null;
    await this.init(this.el, this.accounts);
  }

  setPeriod(kind) {
    this.kind = kind;
    const cur = nowMonth();
    if (kind === 'last12' || kind === 'all') this.anchor = cur;
    else if (this.anchor > cur) this.anchor = cur;
    this.render();
  }

  isOpen(key) {
    return !this.collapsed.has(key);
  }

  toggleSection(key, open) {
    if (open) this.collapsed.delete(key);
    else this.collapsed.add(key);
    try { localStorage.setItem('stash_dash_collapsed_v1', JSON.stringify([...this.collapsed])); } catch {}
  }

  collapsibleCard(key, titleHtml, bodyHtml, { rightHtml = '', cardClass = CARD } = {}) {
    return `<details data-sec-key="${esc(key)}" ${this.isOpen(key) ? 'open' : ''} class="group/sec scroll-mt-32 ${cardClass}">
      <summary class="list-none [&::-webkit-details-marker]:hidden cursor-pointer select-none flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          <span class="text-zinc-500 group-open/sec:rotate-90 transition-transform inline-block text-sm leading-none">›</span>
          ${titleHtml}
        </div>
        ${rightHtml}
      </summary>
      <div class="mt-3">${bodyHtml}</div>
    </details>`;
  }

  // ---------- Darstellung ----------
  render() {
    const isMobile = window.innerWidth < 1024;
    this._isMobileView = isMobile;
    const docs = window.FinPrivacy?.filterDocs ? window.FinPrivacy.filterDocs(this.docs || []) : (this.docs || []);
    const accounts = window.FinPrivacy?.filterAccounts ? window.FinPrivacy.filterAccounts(this.accounts || []) : (this.accounts || []);
    const map = R.accountMap(accounts);
    const minDate = docs.length ? docs.reduce((m, d) => (d.posting_date < m ? d.posting_date : m), docs[0].posting_date) : null;
    const range = R.periodRange(this.kind, this.anchor, minDate);
    const prev = R.previousRange(range);
    const cur = R.summarize(docs, map, range);
    const old = prev ? R.summarize(docs, map, prev) : null;
    const clearing = R.openClearing(docs);
    const nw = R.netWorth(docs, map, this.realAssets);
    const hasRealAssets = this.realAssets.length > 0 || Math.abs(nw.fixedAssets || 0) >= 0.005;
    const showTotalNw = hasRealAssets && this.includeRealAssets;
    const nwDisplay = showTotalNw ? nw.totalNet : nw.liquidNet;
    const effectiveReal = nw.realAssets > 0 ? nw.realAssets : (nw.fixedAssets || 0);
    const nwSub = showTotalNw
      ? `Konten ${eur0(nw.liquidAssets)} · Sachwerte ${eur0(effectiveReal)} · Schulden ${eur0(nw.liabilities)}`
      : `Konten ${eur0(nw.liquidAssets)} · Schulden ${eur0(nw.liabilities)}`;
    const bal = R.balances(docs);
    const seriesFrom = range.kind === 'all' ? R.addMonths(range.toMonth, -Math.min(35, Math.max(11, R.monthRange(range.fromMonth, range.toMonth).length - 1))) : range.kind === 'last12' ? range.fromMonth : R.addMonths(range.toMonth, -11);
    const series = R.monthlySeries(docs, map, seriesFrom, range.toMonth);
    if (!this.selectedChartMonth || !series.some(s => s.month === this.selectedChartMonth)) {
      this.selectedChartMonth = series.length ? series[series.length - 1].month : null;
    }
    this._chartSeries = series;
    const canNav = ['month', 'quarter', 'year'].includes(this.kind);
    const atEnd = canNav && R.periodRange(this.kind, R.shiftAnchor(this.kind, this.anchor, 1)).fromMonth > nowMonth();
    const coCardHtml = this.costObjectCard(docs, map, range, isMobile);
    const eqCardHtml = this.equipmentTcoCard(isMobile);
    this._curRange = range;
    const costElements = this.hasCo && this.costObjects.length ? R.costElementReport(docs, map, this.costObjects, range) : null;
    this._ceMap = new Map((costElements?.rows || []).map(r => [r.id, r]));
    this._curCur = cur;
    const hideSal = !!window.FinPrivacy?.isSalaryHidden();
    if (!hideSal && this._payslipsSkippedWhileHidden && !this._reloadingPayslips) {
      this._reloadingPayslips = true;
      this.sb.from('fin_payslips').select('*').order('period', { ascending: false })
        .then(res => {
          this.payslips = res?.error ? [] : (res?.data || []);
          this._payslipsSkippedWhileHidden = false;
          this._reloadingPayslips = false;
          if (this.el && this.el.isConnected && !window.FinPrivacy?.isSalaryHidden()) this.render();
        })
        .catch(() => { this._reloadingPayslips = false; });
    }
    const anchors = [
      ['sec:db', 'Deckungsbeitrag'],
      ['sec:chart', 'Monatschart'],
      ...(!hideSal ? [['sec:payslip', 'Brutto & Gehalt']] : []),
      ...(coCardHtml ? [['sec:co', 'Kontierung']] : []),
      ...(eqCardHtml ? [['sec:equipment', 'Equipment / TCO']] : []),
      ['sec:cat', 'Kostenarten'],
      ['sec:merchants', 'Top-Händler'],
      ['sec:income', 'Einnahmen'],
      ['sec:accounts', 'Kontostände'],
      ['sec:export', 'Reporting']
    ];

    const nwLabel = showTotalNw ? 'Gesamtvermögen' : 'Nettovermögen';
    this._nwCtx = { docs, map, hasRealAssets };
    const mobTab = this.mobileTab || 'overview';

    const clearingBannerHtml = clearing.count ? (isMobile
      ? `<button id="dash-clearing" class="w-full flex items-center justify-between gap-2 bg-amber-500/10 border border-amber-500/30 text-amber-300 rounded-full px-3.5 py-2 text-xs hover:bg-amber-500/15">
          <span class="truncate"><b>${clearing.count} Beleg${clearing.count === 1 ? '' : 'e'}</b> · 4990 (${eur(clearing.sum)})</span>
          <span class="shrink-0 font-semibold underline">Klären →</span>
        </button>`
      : `<button id="dash-clearing" class="w-full text-left bg-amber-500/10 border border-amber-500/30 text-amber-300 rounded-xl px-4 py-3 text-sm hover:bg-amber-500/15">
          <b>${clearing.count} Beleg${clearing.count === 1 ? '' : 'e'}</b> warten auf Zuordnung (Konto 4990, ${eur(clearing.sum)}) – ohne Zuordnung sind Kategorien unvollständig. <span class="underline">Jetzt klären →</span>
        </button>`) : '';

    const kpiGridHtml = `<div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
      ${this.tile('Einnahmen', eur(cur.income), 'text-emerald-400', this.delta(cur.income, old?.income, true))}
      ${this.tile('Ausgaben', eur(cur.expense), 'text-zinc-100', this.delta(cur.expense, old?.expense, false))}
      ${this.tile('Saldo', (cur.net > 0 ? '+' : '') + eur(cur.net), cur.net >= 0 ? 'text-emerald-400' : 'text-amber-400', cur.savingsRate == null ? 'keine Einnahmen' : `Sparquote ${pct(cur.savingsRate)}`)}
      ${this.netWorthTile(nwLabel, eur(nwDisplay), nwDisplay >= 0 ? 'text-zinc-100' : 'text-amber-400', nwSub, { showMicroToggle: isMobile && hasRealAssets })}
    </div>`;

    const chartCardHtml = this.collapsibleCard(
      'sec:chart',
      '<h3 class="font-medium text-zinc-100">Einnahmen &amp; Ausgaben je Monat</h3>',
      this.chart(series, range, isMobile),
      {
        rightHtml: `<div class="flex gap-3 text-xs text-zinc-400">
          <span class="flex items-center gap-1.5"><i class="inline-block w-2.5 h-2.5 rounded-sm stash-brand-grad"></i>Einnahmen</span>
          <span class="flex items-center gap-1.5"><i class="inline-block w-2.5 h-2.5 rounded-sm" style="background-color:var(--text-muted)"></i>Ausgaben</span>
        </div>`
      }
    );

    const dbCardHtml = this.collapsibleCard('sec:db', '<h3 class="font-medium text-zinc-100">Deckungsbeitragsrechnung</h3>', this.dbCascade(cur, old, isMobile));
    const catCardHtml = this.collapsibleCard('sec:cat', '<h3 class="font-medium text-zinc-100">Gesamtreport nach Kostenarten</h3>', this.categoryList(cur, old, costElements, isMobile));
    const merchantCardHtml = this.collapsibleCard('sec:merchants', '<h3 class="font-medium text-zinc-100">Top-Händler</h3>', this.merchantList(cur, isMobile));
    const incomeCardHtml = this.collapsibleCard('sec:income', '<h3 class="font-medium text-zinc-100">Einnahmequellen</h3>', this.simpleList(cur.incomeByCategory, 'Keine Einnahmen im Zeitraum.'));
    const accountsCardHtml = this.collapsibleCard('sec:accounts', '<h3 class="font-medium text-zinc-100">Kontostände (alle Belege bis heute)</h3>', this.accountList(map, bal, isMobile));
    const payslipCardHtml = hideSal ? '' : this.payslipCard(range, isMobile);
    const exportCardHtml = this.collapsibleCard(
      'sec:export',
      '<h3 class="font-medium text-zinc-100">Reporting</h3>',
      `<div class="flex flex-wrap items-center justify-between gap-3">
        <p class="text-xs text-zinc-400">Export für den gewählten Zeitraum (${esc(range.label)}) – CSV mit Semikolon, öffnet direkt in Excel. Stornierte Belege sind nie enthalten.</p>
        <div class="flex flex-wrap gap-2">
          <button id="dash-csv-matrix" class="px-3 py-2 text-sm rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700">Monatsbericht (Konto × Monat)</button>
          <button id="dash-csv-docs" class="px-3 py-2 text-sm rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700">Belegliste</button>
        </div>
      </div>
      <p class="text-xs text-zinc-500 mt-3">${docs.length} aktive Belege geladen${this.loadedAt ? ` · Stand ${this.loadedAt.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr` : ''} · <button id="dash-reload" class="underline hover:text-zinc-300">Neu laden</button></p>`
    );

    const emberClearing = R.openEmberClearing(docs);
    const prevMonthEnd = monthBounds(R.addMonths(range.toMonth, -1)).dateTo;
    const nwPrevObj = R.netWorthAtDate(docs, map, prevMonthEnd, this.realAssets);
    const nwPrev = showTotalNw ? nwPrevObj.totalNet : nwPrevObj.liquidNet;
    const coRep = this.hasCo && this.costObjects.length ? R.costObjectReport(docs, map, this.costObjects, range) : { rows: [], uncoded: 0 };

    const OVP = window.FinOvpConfig;
    const ovpProfile = OVP ? OVP.getProfile(isMobile) : (isMobile ? 'mobile' : 'desktop');
    const ovpConfig = OVP ? OVP.loadOvpConfig(ovpProfile) : { order: [], hidden: [] };
    const isOvpHome = this.activeView === 'launchpad';
    const editBtnHtml = isOvpHome ? (this.ovpEditMode
      ? `<div class="flex items-center gap-1.5">
          <button type="button" data-ovp-manage class="px-2.5 py-1.5 rounded-lg bg-[var(--card)] hover:bg-[var(--card-hover)] border border-[var(--border-strong)] text-xs text-[var(--text)] whitespace-nowrap">Karten</button>
          <button type="button" data-ovp-edit-toggle class="px-2.5 py-1.5 rounded-lg bg-[#2DD4BF] text-[#0B0F14] text-xs font-semibold whitespace-nowrap">Fertig</button>
        </div>`
      : `<button type="button" data-ovp-edit-toggle title="Dashboard anpassen" aria-label="Dashboard anpassen" class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--card)] hover:bg-[var(--card-hover)] border border-[var(--border)] text-xs text-[var(--text-muted)] hover:text-[var(--text)] whitespace-nowrap transition-colors"><svg class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0A1.65 1.65 0 0 0 9 3.09V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg><span>Anpassen</span></button>`) : '';

    const stickyHeaderHtml = isMobile ? `
      <div class="sticky top-14 z-20 -mx-1 px-1 pt-1 pb-2 bg-[var(--bg)]/95 backdrop-blur">
        <div class="min-h-[48px] flex items-center justify-between gap-1.5 bg-zinc-950/90 border border-zinc-800 rounded-xl px-2 py-1.5 shadow-lg">
          <div class="flex items-center gap-1 min-w-0 flex-1">
            ${canNav ? `<button type="button" data-nav="-1" class="w-9 h-9 flex items-center justify-center rounded-lg bg-zinc-900 border border-zinc-800 hover:bg-zinc-800 text-base shrink-0" aria-label="Zurück">‹</button>` : ''}
            <button type="button" id="dash-mob-period-btn" class="flex-1 min-w-0 h-9 px-2.5 rounded-lg bg-zinc-900/90 border border-zinc-800 hover:bg-zinc-800 flex items-center justify-center gap-1 text-xs sm:text-sm font-medium text-zinc-100">
              <span class="truncate">${esc(range.label)}</span>
              <span class="text-zinc-400 text-xs shrink-0">▾</span>
            </button>
            ${canNav ? `<button type="button" data-nav="1" ${atEnd ? 'disabled' : ''} class="w-9 h-9 flex items-center justify-center rounded-lg bg-zinc-900 border border-zinc-800 hover:bg-zinc-800 disabled:opacity-30 text-base shrink-0" aria-label="Weiter">›</button>` : ''}
          </div>
          ${editBtnHtml}
          <button type="button" id="dash-mob-reload" aria-label="Neu laden" title="Neu laden" class="w-9 h-9 flex items-center justify-center rounded-lg bg-zinc-900 border border-zinc-800 hover:bg-zinc-800 text-zinc-300 shrink-0">
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>
          </button>
        </div>
      </div>` : `
      <div class="sticky top-2 z-20 ovp-topbar px-3 py-2 flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-1.5">
          ${canNav ? `<button data-nav="-1" class="w-8 h-8 inline-flex items-center justify-center rounded-lg bg-[var(--card)] border border-[var(--border)] hover:bg-[var(--card-hover)] text-[var(--text-muted)] hover:text-[var(--text)] transition-colors" aria-label="Zurück">‹</button>` : ''}
          <div class="inline-flex items-center gap-2 h-8 px-3 rounded-lg bg-[var(--card)] border border-[var(--border)]">
            <svg class="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
            <h2 class="text-sm font-medium text-[var(--text)] min-w-[7.25rem] text-center whitespace-nowrap">${esc(range.label)}</h2>
          </div>
          ${canNav ? `<button data-nav="1" ${atEnd ? 'disabled' : ''} class="w-8 h-8 inline-flex items-center justify-center rounded-lg bg-[var(--card)] border border-[var(--border)] hover:bg-[var(--card-hover)] text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-30 transition-colors" aria-label="Weiter">›</button>` : ''}
        </div>
        <div class="flex items-center gap-2 flex-wrap">
          <div class="flex items-center bg-[var(--card)] p-0.5 rounded-lg border border-[var(--border)] text-xs overflow-x-auto max-w-full">
            ${KINDS.map(([k, l]) => `<button data-kind="${k}" class="px-2.5 py-1 rounded-md whitespace-nowrap transition-colors ${this.kind === k ? SEG_ON : SEG_OFF}">${l}</button>`).join('')}
          </div>
          ${editBtnHtml}
          <button type="button" id="dash-reload" title="Neu laden" aria-label="Neu laden" class="w-8 h-8 inline-flex items-center justify-center rounded-lg bg-[var(--card)] hover:bg-[var(--card-hover)] border border-[var(--border)] text-xs text-[var(--text-muted)] hover:text-[var(--text)] transition-colors">↻</button>
        </div>
      </div>`;

    const moreItems = [
      { id: 'cat', label: 'Kostenarten' },
      { id: 'merchants', label: 'Top-Händler' },
      { id: 'income', label: 'Einnahmen' },
      ...(!hideSal ? [{ id: 'payslip', label: 'Brutto & Gehalt' }] : []),
      ...(eqCardHtml ? [{ id: 'equipment', label: 'Equipment / TCO' }] : []),
      { id: 'accounts', label: 'Kontostände' },
      { id: 'export', label: 'CSV-Export' }
    ];

    let contentHtml = '';
    if (this.activeView === 'wealth') {
      const breakdown = R.netWorthBreakdown(docs, map, this.realAssets, { includeRealAssets: showTotalNw });
      contentHtml = renderWealthDrilldown({ breakdown, hasRealAssets, showTotalNw, openGroups: this.openNwGroups });
    } else if (this.activeView === 'db') {
      const avg6 = R.dbAverages(docs, map, range.toMonth, 6);
      contentHtml = renderDbDrilldown({ cur, old, avg6, dbCascadeHtml: this.dbCascade(cur, old, isMobile), rangeLabel: range.label });
    } else if (this.activeView === 'monthly') {
      const monthDocs = this.selectedChartMonth ? this.buildMonthDocs(docs, map, this.selectedChartMonth) : [];
      contentHtml = renderMonthlyDrilldown({
        series, selectedMonth: this.selectedChartMonth, monthDocs,
        monthLabel: R.monthLabel, monthShort: R.monthShort, isMobile
      });
    } else if (this.activeView === 'cost_objects') {
      if (this.lpCoMode !== 'cc') {
        const analysis = R.internalOrderAnalysis(docs, map, this.costObjects, {
          year: this.ioYear, search: this.ioSearch, sort: this.ioSort
        });
        const activeId = analysis.rows.some(r => r.id === this.selectedCoId) ? this.selectedCoId : (analysis.rows[0]?.id || null);
        this.selectedCoId = activeId;
        contentHtml = renderInternalOrderDetailView({
          analysis, selectedId: activeId,
          sort: this.ioSort, year: this.ioYear, search: this.ioSearch, groupBy: this.ioGroupBy,
          accountFilter: this.ioAccountFilter, isMobile, mobileLevel: this.ioMobileLevel,
          hasCo: this.hasCo && this.costObjects.length > 0
        });
      } else {
        const modeList = (coRep.rows || []).filter(r => r.type === 'COST_CENTER');
        const activeId = modeList.some(r => r.id === this.selectedCoId) ? this.selectedCoId : (modeList[0]?.id || null);
        this.selectedCoId = activeId;
        const breakdown = activeId ? R.costObjectBreakdown(docs, map, this.costObjects, activeId, range) : null;
        contentHtml = renderCostObjectDrilldown({
          rows: coRep.rows, mode: this.lpCoMode, selectedId: activeId, breakdown,
          monthShort: R.monthShort, hasCo: this.hasCo && this.costObjects.length > 0
        });
      }
    } else if (this.activeView === 'more') {
      const secMap = {
        cat: ['Kostenarten', catCardHtml],
        merchants: ['Top-Händler', merchantCardHtml],
        income: ['Einnahmequellen', incomeCardHtml],
        payslip: ['Brutto & Gehalt', payslipCardHtml],
        equipment: ['Equipment / TCO', eqCardHtml],
        accounts: ['Kontostände', accountsCardHtml],
        export: ['Reporting & CSV-Export', exportCardHtml]
      };
      const [secTitle, secHtml] = secMap[this.moreSection] || ['Weitere Auswertungen', catCardHtml];
      contentHtml = `<div class="space-y-4">
        ${renderSubpageHeader({ title: secTitle, subtitle: range.label })}
        ${secHtml || '<p class="text-sm text-zinc-500 p-4">Keine Daten für diese Ansicht vorhanden.</p>'}
      </div>`;
    } else {
      const hiddenSet = new Set(ovpConfig.hidden || []);
      const visibleIds = (ovpConfig.order || []).filter(id => !hiddenSet.has(id));
      const topClearingItems = this.buildTopClearingItems(docs);
      const avg6 = R.dbAverages(docs, map, range.toMonth, 6);
      const nwBuckets = this.buildNwBuckets(bal, effectiveReal, showTotalNw);
      const carbonSummary = this.buildCarbonSummary(range);
      const ovpCtx = {
        isMobile, editMode: this.ovpEditMode, range, cur, avg6, nwLabel, nwDisplay, nwPrev, nwBuckets,
        hasRealAssets, showTotalNw, series, monthShort: R.monthShort, clearing, emberClearing, topClearingItems,
        coRep, lpCoMode: this.lpCoMode, clusters: R.COST_CLUSTERS,
        hasCo: this.hasCo && this.costObjects.length > 0,
        buildClusters: row => R.costObjectClusters(row),
        carbonSummary, hasCarbon: this.hasCarbon,
        bal, map, equipmentTco: this.equipmentTco, hasEquipmentTco: this.hasEquipmentTco,
        hideSal, docsCount: docs.length
      };
      const editBanner = this.ovpEditMode
        ? `<div class="flex flex-wrap items-center justify-between gap-2 bg-emerald-500/10 border border-emerald-500/30 rounded-xl px-3 py-2 text-xs text-emerald-200">
            <span><b>Anpassungsmodus (${ovpProfile === 'mobile' ? 'Mobile' : 'Desktop'}):</b> Karten am Griff ⋮⋮ ziehen oder mit × ausblenden.</span>
            <div class="flex items-center gap-2">
              <button type="button" data-ovp-manage class="underline hover:text-white">Karten verwalten</button>
              <button type="button" data-ovp-reset class="text-amber-300 hover:text-amber-200 underline">Standard</button>
            </div>
          </div>`
        : '';
      const defaultDeskCols = [
        [{ id: 'net-worth', grow: true }, { id: 'contribution-margin', grow: false }],
        [{ id: 'monthly-flow', grow: true }, { id: 'clearing', grow: false }],
        [{ id: 'orders-costcenters', grow: true }, { id: 'cost-types', grow: true }],
        [{ id: 'carbon-ledger', grow: false }, { id: 'top-merchants', grow: true }, { id: 'income', grow: true }],
        [{ id: 'balances', grow: true }, { id: 'actions-export', grow: false }]
      ];
      const defaultOrder = OVP?.DEFAULT_CONFIGS?.desktop?.order || [];
      const curOrder = ovpConfig.order || [];
      const isDefaultDeskOrder = !isMobile
        && window.innerWidth >= 1280
        && curOrder.length === defaultOrder.length
        && curOrder.every((id, i) => id === defaultOrder[i]);

      if (visibleIds.length) {
        if (isMobile) {
          const cardsHtml = visibleIds.map(id => renderOvpCard(id, ovpCtx)).join('');
          contentHtml = `${editBanner}<div id="ovp-grid" class="flex flex-col gap-3">${cardsHtml}</div>`;
        } else if (isDefaultDeskOrder) {
          const placed = new Set(defaultDeskCols.flat().map(x => x.id));
          const extraIds = visibleIds.filter(id => !placed.has(id));
          const colsHtml = defaultDeskCols.map(col => {
            const inner = col
              .filter(item => !hiddenSet.has(item.id))
              .map(item => renderOvpCard(item.id, { ...ovpCtx, extraCls: item.grow ? 'ovp-grow' : '' }))
              .join('');
            return inner ? `<div class="ovp-col">${inner}</div>` : '';
          }).filter(Boolean).join('');
          const extrasHtml = extraIds.length
            ? `<div class="mt-3 ovp-grid-custom">${extraIds.map(id => renderOvpCard(id, ovpCtx)).join('')}</div>`
            : '';
          contentHtml = `${editBanner}<div id="ovp-grid" class="ovp-grid-5col">${colsHtml}</div>${extrasHtml}`;
        } else {
          const cardsHtml = visibleIds.map(id => renderOvpCard(id, ovpCtx)).join('');
          contentHtml = `${editBanner}<div id="ovp-grid" class="ovp-grid-custom">${cardsHtml}</div>`;
        }
      } else {
        contentHtml = renderOvpEmptyState();
      }
      if (!hasRealAssets && !this.ovpEditMode) {
        contentHtml += '<div class="flex justify-end mt-1"><button id="dash-add-asset" class="text-[11px] text-zinc-500 hover:text-emerald-400 transition-colors">+ Sachwert erfassen</button></div>';
      }
        }

    this.el.innerHTML = `
      <div class="w-full max-w-none space-y-4">
        ${stickyHeaderHtml}
        ${contentHtml}
      </div>
      <div id="dash-chart-tip" class="fixed z-50 hidden px-2.5 py-1.5 rounded-lg bg-zinc-950/95 border border-zinc-700 shadow-xl text-xs text-zinc-100 whitespace-nowrap"></div>`;

    this.el.querySelectorAll('[data-kind]').forEach(b => b.onclick = () => this.setPeriod(b.dataset.kind));
    this.el.querySelectorAll('[data-mob-tab]').forEach(b => b.onclick = () => {
      this.mobileTab = b.dataset.mobTab;
      try { localStorage.setItem('stash_dash_mobile_tab_v1', this.mobileTab); } catch {}
      this.render();
    });
    this.el.querySelector('#dash-mob-period-btn')?.addEventListener('click', () => this.openPeriodSheet());
    this.el.querySelector('#dash-mob-reload')?.addEventListener('click', () => this.reload().catch(e => this.toast('Laden fehlgeschlagen: ' + (e.message || e))));
    this.el.querySelectorAll('[data-nw-mode]').forEach(b => b.onclick = e => {
      e.preventDefault();
      e.stopPropagation();
      this.includeRealAssets = b.dataset.nwMode === 'total';
      try { localStorage.setItem('stash_dash_include_real_assets_v1', this.includeRealAssets ? '1' : '0'); } catch {}
      this.render();
    });
    this.el.querySelector('#dash-add-asset')?.addEventListener('click', () => this.onNavigate('assets'));
    this.el.querySelectorAll('[data-nav]').forEach(b => b.onclick = () => { this.anchor = R.shiftAnchor(this.kind, this.anchor, Number(b.dataset.nav)); this.render(); });
    this.el.querySelectorAll('[data-drill-co]').forEach(b => b.onclick = e => { e.preventDefault(); e.stopPropagation(); this.drillCo(b.dataset.drillCo, b.dataset.drillMode); });
    this.el.querySelectorAll('[data-tl-open]').forEach(b => b.onclick = e => { e.preventDefault(); e.stopPropagation(); this.openTimeLedgerFor(b.dataset.tlOpen); });
    this.el.querySelectorAll('[data-drill-acc]').forEach(b => b.onclick = e => {
      e.preventDefault();
      e.stopPropagation();
      const amt = b.dataset.drillAmt != null && b.dataset.drillAmt !== '' ? Number(b.dataset.drillAmt) : undefined;
      const cnt = b.dataset.drillCnt != null && b.dataset.drillCnt !== '' ? Number(b.dataset.drillCnt) : undefined;
      const creditNature = b.dataset.drillNature === 'credit' ? true : (b.dataset.drillNature === 'debit' ? false : undefined);
      this.drillAcc(b.dataset.drillAcc, null, { expectedAmount: amt, expectedCount: cnt, creditNature });
    });
    this.el.querySelectorAll('[data-cat-sheet]').forEach(b => b.onclick = e => {
      e.preventDefault();
      e.stopPropagation();
      this.openCategorySheet(b.dataset.catSheet);
    });
    this.el.querySelectorAll('[data-db-toggle]').forEach(el => el.onclick = () => {
      const k = el.dataset.dbToggle;
      if (this.openDbBlocks.has(k)) this.openDbBlocks.delete(k); else this.openDbBlocks.add(k);
      try { localStorage.setItem('stash_dash_open_db_v1', JSON.stringify([...this.openDbBlocks])); } catch {}
      this.render();
    });
    this.el.querySelectorAll('[data-drill-acc-co]').forEach(b => b.onclick = e => {
      e.preventDefault(); e.stopPropagation();
      const [accId, coId] = b.dataset.drillAccCo.split('|');
      this.drillAcc(accId, coId);
    });
    this.el.querySelectorAll('[data-eq-filter]').forEach(b => b.onclick = () => {
      this.eqTcoFilter = b.dataset.eqFilter || 'all';
      this.render();
    });
    this.el.querySelectorAll('[data-eq-drill]').forEach(row => row.onclick = () => {
      const id = row.dataset.eqDrill;
      if (id) this.drillEquipmentTco(id, map);
    });
    this.el.querySelector('#dash-merchants-toggle')?.addEventListener('click', () => {
      this.merchantsExpanded = !this.merchantsExpanded;
      this.render();
    });
    this.el.querySelector('#dash-clearing')?.addEventListener('click', () => this.onNavigate('tx', 'unassigned'));
    this.el.querySelector('#dash-nw-tile')?.addEventListener('click', e => {
      if (e.target.closest('[data-nw-mode]')) return;
      this.toggleNetWorthModal();
    });
    this.el.querySelector('#dash-goto-import-payslip')?.addEventListener('click', () => this.onNavigate('import'));
    this.el.querySelector('#dash-uncoded')?.addEventListener('click', () => this.drillUncoded(range));
    this.el.querySelector('#dash-reload')?.addEventListener('click', () => this.reload().catch(e => this.toast('Laden fehlgeschlagen: ' + (e.message || e))));
    this.el.querySelector('#dash-csv-matrix')?.addEventListener('click', () => {
      const expDocs = hideSal && window.FinPrivacy?.isSalaryDoc ? docs.filter(d => !window.FinPrivacy.isSalaryDoc(d)) : docs;
      const mx = R.monthMatrix(expDocs, map, range);
      if (!mx.rows.length) return this.toast('Keine Buchungen im Zeitraum.');
      this.download(`stash-monatsbericht-${range.from}_${range.to}.csv`, R.monthMatrixCsv(mx));
    });
    this.el.querySelectorAll('details[data-sec-key]').forEach(d => {
      d.addEventListener('toggle', () => this.toggleSection(d.dataset.secKey, d.open));
    });
    this.el.querySelectorAll('[data-anchor-sec]').forEach(b => b.onclick = () => {
      const key = b.dataset.anchorSec;
      const target = this.el.querySelector(`details[data-sec-key="${key}"]`);
      if (!target) return;
      if (!target.open) {
        target.open = true;
        this.toggleSection(key, true);
      }
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    this.el.querySelector('#dash-scroll-top')?.addEventListener('click', () => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    // Mobile chart: tap bar selects month & updates summary strip, scroll to current month
    const mobScroll = this.el.querySelector('#dash-chart-scroll');
    if (mobScroll) {
      requestAnimationFrame(() => { mobScroll.scrollLeft = mobScroll.scrollWidth; });
      mobScroll.querySelectorAll('[data-chart-month]').forEach(btn => {
        btn.addEventListener('click', () => {
          this.selectedChartMonth = btn.dataset.chartMonth;
          this.updateChartSummaryStrip();
          mobScroll.querySelectorAll('[data-chart-month]').forEach(el => {
            const on = el.dataset.chartMonth === this.selectedChartMonth;
            el.classList.toggle('bg-zinc-800/80', on);
            el.classList.toggle('ring-1', on);
            el.classList.toggle('ring-emerald-500/40', on);
          });
        });
      });
    }
    this.el.querySelector('#dash-chart-strip-go')?.addEventListener('click', () => {
      if (this.selectedChartMonth) this.openJournalWithFilters(monthBounds(this.selectedChartMonth));
    });
    // Launchpad & Drilldown Navigation
    this.el.querySelectorAll('[data-lp-open]').forEach(tile => {
      const go = () => this.pushView(tile.dataset.lpOpen);
      tile.addEventListener('click', e => { if (e.target.closest('[data-lp-stop]')) return; go(); });
      tile.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === tile) { e.preventDefault(); go(); } });
    });
    this.el.querySelectorAll('[data-lp-back]').forEach(b => b.addEventListener('click', () => this.goBack()));
    this.el.querySelectorAll('[data-lp-co-mode]').forEach(b => b.addEventListener('click', e => {
      e.preventDefault(); e.stopPropagation();
      this.lpCoMode = b.dataset.lpCoMode === 'cc' ? 'cc' : 'io';
      try { localStorage.setItem('stash_dash_lp_co_mode_v1', this.lpCoMode); } catch {}
      this.selectedCoId = null;
      this.render();
    }));
    this.el.querySelectorAll('[data-lp-co-id]').forEach(b => b.addEventListener('click', e => {
      e.preventDefault(); e.stopPropagation();
      this.pushView('cost_objects', { selectedCoId: b.dataset.lpCoId, ioMobileLevel: 'categories', ioAccountFilter: null });
    }));
    this.el.querySelectorAll('[data-lp-clearing]').forEach(b => b.addEventListener('click', () => this.onNavigate('tx', 'unassigned')));
    this.el.querySelectorAll('[data-lp-more]').forEach(b => b.addEventListener('click', () => {
      this.pushView('more', { moreSection: b.dataset.lpMore });
    }));
    this.el.querySelectorAll('[data-dd-nw-toggle]').forEach(b => b.addEventListener('click', () => {
      const k = b.dataset.ddNwToggle;
      if (this.openNwGroups.has(k)) this.openNwGroups.delete(k); else this.openNwGroups.add(k);
      this.render();
    }));
    this.el.querySelectorAll('[data-drill-nw-acc]').forEach(b => b.addEventListener('click', () => {
      this.drillAcc(b.dataset.drillNwAcc, null);
    }));
    this.el.querySelectorAll('[data-dd-month]').forEach(b => b.addEventListener('click', () => {
      this.selectedChartMonth = b.dataset.ddMonth;
      this.render();
    }));
    this.bindMonthlyChartTooltips();
    this.el.querySelectorAll('[data-dd-journal-month]').forEach(b => b.addEventListener('click', () => {
      this.openJournalWithFilters(monthBounds(b.dataset.ddJournalMonth));
    }));
    this.el.querySelectorAll('[data-dd-co-pick]').forEach(b => b.addEventListener('click', () => {
      this.selectedCoId = b.dataset.ddCoPick;
      this.render();
    }));
    this.el.querySelectorAll('[data-dd-open-doc]').forEach(b => b.addEventListener('click', () => {
      const docId = b.dataset.ddOpenDoc;
      if (docId) this.onNavigate('tx', { docId });
    }));
    // IA Detail View Events
    this.el.querySelector('[data-io-sort]')?.addEventListener('change', e => {
      this.ioSort = e.target.value || 'amount_desc';
      this.render();
    });
    this.el.querySelector('[data-io-year]')?.addEventListener('change', e => {
      this.ioYear = e.target.value || '';
      this.ioAccountFilter = null;
      this.render();
    });
    this.el.querySelector('[data-io-search]')?.addEventListener('input', e => {
      const val = e.target.value || '';
      const pos = e.target.selectionStart ?? val.length;
      this.ioSearch = val;
      this.ioAccountFilter = null;
      this.render();
      const inp = this.el.querySelector('[data-io-search]');
      if (inp) { inp.focus(); try { inp.setSelectionRange(pos, pos); } catch {} }
    });
    this.el.querySelectorAll('[data-io-groupby]').forEach(b => b.addEventListener('click', () => {
      this.ioGroupBy = b.dataset.ioGroupby === 'cost_center' ? 'cost_center' : 'category';
      this.render();
    }));
    this.el.querySelectorAll('[data-io-select]').forEach(b => b.addEventListener('click', () => {
      const nextId = b.dataset.ioSelect;
      if (nextId !== this.selectedCoId) this.ioAccountFilter = null;
      this.selectedCoId = nextId;
      if (this._isMobileView) this.ioMobileLevel = 'categories';
      this.render();
    }));
    this.el.querySelectorAll('[data-io-acc-filter]').forEach(b => b.addEventListener('click', () => {
      const [type, ...rest] = String(b.dataset.ioAccFilter || '').split(':');
      const id = rest.join(':');
      if (!type || !id) return;
      const same = this.ioAccountFilter && this.ioAccountFilter.type === type && this.ioAccountFilter.id === id;
      this.ioAccountFilter = same ? null : { type, id };
      if (!same && this._isMobileView) this.ioMobileLevel = 'items';
      this.render();
    }));
    this.el.querySelector('[data-io-acc-clear]')?.addEventListener('click', () => {
      this.ioAccountFilter = null;
      this.render();
    });
    this.el.querySelectorAll('[data-io-mob-back]').forEach(b => b.addEventListener('click', () => {
      this.ioMobileLevel = b.dataset.ioMobBack || 'list';
      this.render();
    }));
    this.el.querySelector('[data-io-mob-show-items]')?.addEventListener('click', () => {
      this.ioAccountFilter = null;
      this.ioMobileLevel = 'items';
      this.render();
    });
    // OVP Edit Mode, Drag & Drop, Karten verwalten & Card Navigation
    this.el.querySelectorAll('[data-ovp-edit-toggle]').forEach(b => b.addEventListener('click', () => {
      this.ovpEditMode = !this.ovpEditMode;
      this.render();
    }));
    this.el.querySelectorAll('[data-ovp-hide]').forEach(b => b.addEventListener('click', e => {
      e.preventDefault(); e.stopPropagation();
      if (!OVP) return;
      const next = OVP.toggleCardVisibility(ovpConfig, b.dataset.ovpHide, false, ovpProfile);
      OVP.saveOvpConfig(ovpProfile, next);
      this.render();
    }));
    this.el.querySelectorAll('[data-ovp-reset]').forEach(b => b.addEventListener('click', () => {
      if (!OVP) return;
      OVP.resetOvpConfig(ovpProfile);
      this.toast(`Standard-Layout (${ovpProfile === 'mobile' ? 'Mobile' : 'Desktop'}) wiederhergestellt`);
      this.render();
    }));
    this.el.querySelectorAll('[data-ovp-manage]').forEach(b => b.addEventListener('click', () => {
      if (!OVP) return;
      openManageCardsModal({
        profile: ovpProfile,
        cards: OVP.OVP_CARDS,
        config: OVP.loadOvpConfig(ovpProfile),
        onToggle: (id, visible) => {
          const curCfg = OVP.loadOvpConfig(ovpProfile);
          OVP.saveOvpConfig(ovpProfile, OVP.toggleCardVisibility(curCfg, id, visible, ovpProfile));
          this.render();
        },
        onReset: () => {
          OVP.resetOvpConfig(ovpProfile);
          this.toast(`Standard-Layout (${ovpProfile === 'mobile' ? 'Mobile' : 'Desktop'}) wiederhergestellt`);
          this.render();
        }
      });
    }));
    this.el.querySelectorAll('[data-ovp-open]').forEach(card => {
      const go = () => {
        if (this.ovpEditMode) return;
        const t = card.dataset.ovpOpen || '';
        if (t === 'clearing') return this.onNavigate('tx', 'unassigned');
        if (t.startsWith('tab:')) return this.onNavigate(t.slice(4));
        if (t.startsWith('more:')) this.pushView('more', { moreSection: t.slice(5) });
        else if (t === 'cost_objects') this.pushView('cost_objects', { ioMobileLevel: 'list', ioAccountFilter: null });
        else this.pushView(t);
      };
      card.addEventListener('click', e => { if (e.target.closest('[data-lp-stop]')) return; go(); });
      card.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === card) { e.preventDefault(); go(); } });
    });
    this.el.querySelectorAll('[data-ovp-action]').forEach(b => b.addEventListener('click', e => {
      e.preventDefault(); e.stopPropagation();
      const act = b.dataset.ovpAction;
      if (act === 'reload') return this.reload().catch(err => this.toast('Laden fehlgeschlagen: ' + (err.message || err)));
      const expDocs = hideSal && window.FinPrivacy?.isSalaryDoc ? docs.filter(d => !window.FinPrivacy.isSalaryDoc(d)) : docs;
      if (act === 'csv-matrix') {
        const mx = R.monthMatrix(expDocs, map, range);
        if (!mx.rows.length) return this.toast('Keine Buchungen im Zeitraum.');
        this.download(`stash-monatsbericht-${range.from}_${range.to}.csv`, R.monthMatrixCsv(mx));
      } else if (act === 'csv-docs') {
        this.download(`stash-belege-${range.from}_${range.to}.csv`, R.documentsCsv(expDocs, map, range));
      }
    }));
    const ovpGrid = this.el.querySelector('#ovp-grid');
    if (ovpGrid && OVP) {
      bindOvpDragAndDrop(ovpGrid, {
        onReorder: (srcId, targetId, insertAfter) => {
          const curCfg = OVP.loadOvpConfig(ovpProfile);
          OVP.saveOvpConfig(ovpProfile, OVP.moveCardOrder(curCfg, srcId, targetId, insertAfter, ovpProfile));
          this.render();
        }
      });
    }
    this.bindCoFilters();
    this.bindChartTooltips();
    this.el.querySelector('#dash-csv-docs')?.addEventListener('click', () => {
      const expDocs = hideSal && window.FinPrivacy?.isSalaryDoc ? docs.filter(d => !window.FinPrivacy.isSalaryDoc(d)) : docs;
      this.download(`stash-belege-${range.from}_${range.to}.csv`, R.documentsCsv(expDocs, map, range));
    });
  }

  /** Navigation-Stack-Helfer (Overview -> Drilldown -> Zurück mit State-Erhalt). */
  canGoBack() {
    return this.activeView !== 'launchpad' || this.viewStack.length > 0;
  }

  pushView(view, opts = {}) {
    this.viewStack.push({
      activeView: this.activeView,
      moreSection: this.moreSection,
      selectedCoId: this.selectedCoId,
      selectedChartMonth: this.selectedChartMonth,
      kind: this.kind,
      anchor: this.anchor
    });
    this.activeView = view;
    if (opts.moreSection !== undefined) this.moreSection = opts.moreSection;
    if (opts.selectedCoId !== undefined) this.selectedCoId = opts.selectedCoId;
    if (opts.ioMobileLevel !== undefined) this.ioMobileLevel = opts.ioMobileLevel;
    if (opts.ioAccountFilter !== undefined) this.ioAccountFilter = opts.ioAccountFilter;
    try {
      history.pushState({
        tab: 'dash',
        ovpView: this.activeView,
        moreSection: this.moreSection,
        selectedCoId: this.selectedCoId,
        kind: this.kind,
        anchor: this.anchor
      }, '', '#dash');
    } catch {}
    this.render();
    window.dispatchEvent(new CustomEvent('stash:dash-view-change'));
    window.scrollTo({ top: 0 });
  }

  goBack() {
    if (this.viewStack.length) {
      const prev = this.viewStack.pop();
      this.activeView = prev.activeView || 'launchpad';
      this.moreSection = prev.moreSection ?? null;
      this.selectedCoId = prev.selectedCoId ?? null;
      this.selectedChartMonth = prev.selectedChartMonth ?? this.selectedChartMonth;
      if (prev.kind) this.kind = prev.kind;
      if (prev.anchor) this.anchor = prev.anchor;
    } else {
      this.activeView = 'launchpad';
      this.moreSection = null;
    }
    try { history.replaceState({ tab: 'dash', ovpView: this.activeView, moreSection: this.moreSection, selectedCoId: this.selectedCoId, kind: this.kind, anchor: this.anchor }, '', '#dash'); } catch {}
    this.render();
    window.dispatchEvent(new CustomEvent('stash:dash-view-change'));
    window.scrollTo({ top: 0 });
  }

  resetHome() {
    this.viewStack = [];
    this.activeView = 'launchpad';
    this.moreSection = null;
    this.ovpEditMode = false;
    if (this.el && this.el.isConnected && this.docs) this.render();
    window.dispatchEvent(new CustomEvent('stash:dash-view-change'));
    window.scrollTo({ top: 0 });
  }

  applyHistoryState(state) {
    if (!state || state.tab !== 'dash') return;
    if (state.ovpView) {
      this.activeView = state.ovpView;
      this.moreSection = state.moreSection ?? null;
      this.selectedCoId = state.selectedCoId ?? null;
      if (state.kind) this.kind = state.kind;
      if (state.anchor) this.anchor = state.anchor;
    } else {
      this.activeView = 'launchpad';
      this.moreSection = null;
      this.viewStack = [];
    }
    if (this.el && this.el.isConnected && this.docs) this.render();
  }

  /** Struktur-Buckets für die Nettovermögens-Karte (1000 Liquide, 1100 Depot, 1500 Sachwerte vs. 2100 Schulden). */
  buildNwBuckets(bal, effectiveReal, showTotalNw) {
    let liquid1000 = 0, depot1100 = 0, assets1500 = 0, debt2100 = 0;
    for (const [idRaw, valRaw] of (bal ? bal.entries() : [])) {
      const id = String(idRaw);
      const v = Number(valRaw) || 0;
      if (id.startsWith('10') || id === '1200') liquid1000 += v;
      else if (id.startsWith('11')) depot1100 += v;
      else if (id.startsWith('15')) assets1500 += v;
      else if (id.startsWith('21')) debt2100 += Math.abs(Math.min(0, v));
    }
    const real = showTotalNw ? Math.max(assets1500, Number(effectiveReal) || 0) : 0;
    return {
      liquid1000: Math.max(0, Math.round(liquid1000 * 100) / 100),
      depot1100: Math.max(0, Math.round(depot1100 * 100) / 100),
      assets1500: Math.max(0, Math.round(real * 100) / 100),
      debt2100: Math.max(0, Math.round(debt2100 * 100) / 100)
    };
  }

  /** Aggregiert carbon_ledger-Einträge im aktuellen Zeitraum nach Sektor. */
  buildCarbonSummary(range) {
    const entries = this.carbonEntries || [];
    const bySector = { mobility: 0, housing: 0, nutrition: 0, consumption: 0 };
    let total = 0, count = 0;
    for (const e of entries) {
      const dt = String(e.booking_date || '');
      if (range?.from && dt < range.from) continue;
      if (range?.to && dt > range.to) continue;
      const kg = Number(e.co2e_kg) || 0;
      if (e.is_offset_or_feedin || kg < 0) { total += kg; count++; continue; }
      const sec = bySector[e.sector] != null ? e.sector : 'consumption';
      bySector[sec] += kg;
      total += kg;
      count++;
    }
    return {
      total: Math.round(total * 10) / 10,
      count,
      bySector: Object.fromEntries(Object.entries(bySector).map(([k, v]) => [k, Math.round(v * 10) / 10]))
    };
  }

  /** Größte offene Klärungsposten (4990 / 1900) für die kompakte Klärungsposten-Karte (konsistent ohne status=cleared & ohne clearing_id). */
  buildTopClearingItems(docs) {
    const out = [];
    for (const d of docs || []) {
      if (!d || d.status === 'reversed' || d.reversed_by_doc_id) continue;
      const isOpen4990 = d.status === 'open' || d.status === 'partially_cleared';
      const isOpen1900 = isOpen4990 || d.source === 'manual_clearing_diff';
      let amt = 0, hit = false;
      for (const it of d.fin_document_items || []) {
        const id = String(it.account_id);
        if (it.clearing_id) continue;
        if ((id === '4990' && isOpen4990) || (id === '1900' && isOpen1900)) {
          amt += Number(it.amount) || 0;
          hit = true;
        }
      }
      if (hit && Math.abs(amt) >= 0.005) {
        out.push({ docId: d.id, date: String(d.posting_date || '').slice(5), label: d.fin_merchants?.name || d.description || 'Offener Beleg', amount: Math.abs(amt) });
      }
    }
    return out.sort((a, b) => b.amount - a.amount).slice(0, 3);
  }

    /** Operative Ertrags-/Aufwandsbelege eines Monats für die Line-Item-Liste im Monats-Drilldown. */
  buildMonthDocs(docs, map, ym) {
    const out = [];
    for (const d of docs || []) {
      if (d.status === 'reversed') continue;
      if (String(d.posting_date || '').slice(0, 7) !== ym) continue;
      let flow = 0;
      const accNames = [];
      for (const it of d.fin_document_items || []) {
        const a = map.get(String(it.account_id));
        const cls = a ? R.classify(a) : null;
        if (cls === 'expense' || cls === 'income') {
          flow -= Number(it.amount) || 0;
          accNames.push(a.name || it.account_id);
        }
      }
      if (Math.abs(flow) < 0.005) continue;
      out.push({
        id: d.id,
        posting_date: d.posting_date,
        merchant: d.fin_merchants?.name || '',
        description: d.description || '',
        accountSummary: [...new Set(accNames)].slice(0, 2).join(', '),
        flowAmount: Math.round(flow * 100) / 100
      });
    }
    return out.sort((a, b) => String(b.posting_date || '').localeCompare(String(a.posting_date || '')));
  }

  openPeriodSheet() {
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-[60] bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Zeitraum wählen');
    const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
    overlay.innerHTML = `
      <div class="bg-zinc-900 border border-zinc-800 rounded-t-2xl sm:rounded-2xl w-full sm:max-w-sm overflow-hidden text-zinc-100 shadow-2xl max-h-[85vh] overflow-y-auto">
        <div class="flex items-center justify-between gap-2 px-4 py-3 border-b border-zinc-800">
          <h3 class="text-sm font-semibold text-white">Zeitraum wählen</h3>
          <button type="button" data-ps-close class="text-zinc-400 hover:text-white text-lg leading-none px-1" aria-label="Schließen">✕</button>
        </div>
        <div class="p-3 grid grid-cols-1 gap-1.5">
          ${KINDS.map(([k, l]) => `<button type="button" data-ps-kind="${k}" class="w-full text-left px-3.5 py-2.5 rounded-xl text-sm border transition ${this.kind === k ? 'stash-brand-grad font-semibold border-transparent' : 'bg-zinc-950 border-zinc-800 text-zinc-200 hover:bg-zinc-800'}">${esc(l)}</button>`).join('')}
        </div>
      </div>`;
    overlay.querySelector('[data-ps-close]')?.addEventListener('click', close);
    overlay.querySelectorAll('[data-ps-kind]').forEach(b => b.addEventListener('click', () => {
      close();
      this.setPeriod(b.dataset.psKind);
    }));
    document.body.appendChild(overlay);
  }

  openCategorySheet(accountId) {
    const c = (this._curCur?.byCategory || []).find(x => String(x.id) === String(accountId));
    const ce = this._ceMap?.get(String(accountId));
    if (!c) return;
    const ceRef = Math.max(1, ce?.total || c.amount);
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-[60] bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', `${c.name} Aufschlüsselung`);
    const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });

    const objRows = (ce?.objects || []).map(o => {
      const w = Math.min(100, Math.max(2, (Math.abs(o.ist) / ceRef) * 100));
      const tag = o.type === 'INTERNAL_ORDER' ? 'IA' : 'KSt';
      const tagCls = o.type === 'INTERNAL_ORDER' ? 'bg-sky-500/15 text-sky-300 border-sky-500/30' : 'bg-zinc-800 text-zinc-300 border-zinc-700';
      return `<button type="button" data-cs-drill-co="${esc(o.id)}" class="w-full text-left py-2.5 space-y-1 active:bg-zinc-800/50 rounded-lg px-2 -mx-2">
        <div class="flex items-center justify-between gap-2 text-sm">
          <span class="truncate text-zinc-100 flex items-center gap-1.5 min-w-0">
            <span class="text-[10px] px-1.5 py-0 rounded border ${tagCls} shrink-0">${tag}</span>
            <span class="font-mono text-xs text-zinc-500 shrink-0">${esc(o.code)}</span>
            <span class="truncate">${esc(o.name)}</span>
          </span>
          <span class="font-mono text-xs shrink-0 text-zinc-200 tabular-nums">${eur(o.ist)} <span class="text-zinc-500">${pct(o.ist / ceRef)}</span></span>
        </div>
        <div class="h-1.5 bg-zinc-950 rounded-full overflow-hidden"><div class="h-full bg-sky-500/80 rounded-full" style="width:${w.toFixed(1)}%"></div></div>
      </button>`;
    }).join('');

    overlay.innerHTML = `
      <div class="bg-zinc-900 border border-zinc-800 rounded-t-2xl sm:rounded-2xl w-full sm:max-w-lg overflow-hidden text-zinc-100 shadow-2xl max-h-[85vh] overflow-y-auto">
        <div class="flex items-start justify-between gap-3 p-4 border-b border-zinc-800">
          <div class="min-w-0">
            <h3 class="text-base font-semibold text-white truncate">${esc(c.name)}</h3>
            <p class="text-xs text-zinc-400 font-mono tabular-nums">${esc(c.id)} · ${eur(c.amount)} · ${c.count} Belege</p>
          </div>
          <button type="button" data-cs-close class="text-zinc-400 hover:text-white text-xl leading-none px-1" aria-label="Schließen">✕</button>
        </div>
        <div class="p-4 space-y-3">
          ${objRows ? `<div class="divide-y divide-zinc-800/70">${objRows}</div>` : '<p class="text-xs text-zinc-400">Keine Kontierungsobjekte zugeordnet.</p>'}
          ${ce?.uncoded >= 0.005 ? `<div class="flex items-center justify-between gap-2 text-xs text-zinc-400 pt-2 border-t border-zinc-800">
            <span>Ohne Kontierung</span>
            <span class="font-mono tabular-nums">${eur(ce.uncoded)} (${pct(ce.uncoded / ceRef)})</span>
          </div>` : ''}
          <button type="button" data-cs-all class="w-full py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-sm font-medium text-zinc-100">Alle Belege dieser Kostenart öffnen</button>
        </div>
      </div>`;
    overlay.querySelector('[data-cs-close]')?.addEventListener('click', close);
    overlay.querySelector('[data-cs-all]')?.addEventListener('click', () => {
      close();
      this.drillAcc(c.id, null, { expectedAmount: c.amount, expectedCount: c.count, creditNature: false });
    });
    overlay.querySelectorAll('[data-cs-drill-co]').forEach(b => b.addEventListener('click', () => {
      const coId = b.dataset.csDrillCo;
      close();
      this.drillAcc(c.id, coId);
    }));
    document.body.appendChild(overlay);
  }

  updateChartSummaryStrip() {
    const strip = this.el?.querySelector('#dash-chart-strip');
    if (!strip || !this._chartSeries?.length) return;
    const s = this._chartSeries.find(x => x.month === this.selectedChartMonth) || this._chartSeries[this._chartSeries.length - 1];
    if (!s) return;
    const netSign = s.net > 0 ? '+' : (s.net < 0 ? '−' : '');
    strip.innerHTML = `<div class="min-w-0 flex-1 text-xs leading-snug text-zinc-200 tabular-nums">
      <span class="font-semibold text-white">${esc(R.monthLabel(s.month))}:</span>
      <span class="text-emerald-400 font-mono">+${esc(eur0(s.income))}</span>
      <span class="text-zinc-600 mx-1">|</span>
      <span class="text-zinc-300 font-mono">−${esc(eur0(s.expense))}</span>
      <span class="text-zinc-600 mx-1">|</span>
      <span class="font-mono ${s.net >= 0 ? 'text-emerald-400' : 'text-amber-400'}">Saldo: ${netSign}${esc(eur0(Math.abs(s.net)))}</span>
    </div>
    <button type="button" id="dash-chart-strip-go" class="shrink-0 text-xs font-semibold text-emerald-400 hover:text-emerald-300 whitespace-nowrap">Journal →</button>`;
    strip.querySelector('#dash-chart-strip-go')?.addEventListener('click', () => {
      this.openJournalWithFilters(monthBounds(s.month));
    });
  }

  openJournalWithFilters(journalFilters) {
    if (!journalFilters) return;
    this.onNavigate('tx', { filter: 'active', journalFilters });
  }

  bindMonthlyChartTooltips() {
    const wrap = this.el.querySelector('[data-monthly-chart]');
    if (!wrap) return;
    const tip = wrap.querySelector('[data-monthly-tip]');
    const scroller = wrap.querySelector('.monthly-chart-scroll');
    if (!tip) return;
    const fmtEur = v => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(Number(v || 0));
    const hide = () => {
      tip.hidden = true;
      tip.setAttribute('aria-hidden', 'true');
    };
    const place = (clientX, clientY) => {
      const rect = wrap.getBoundingClientRect();
      const pad = 8;
      const tipW = tip.offsetWidth || 190;
      const tipH = tip.offsetHeight || 96;
      const relX = clientX - rect.left;
      const relY = clientY - rect.top;
      const clampedX = Math.max(pad, Math.min(Math.max(pad, rect.width - tipW - pad), relX - tipW / 2));
      let top = relY - tipH - 14;
      if (top < pad) top = Math.min(Math.max(pad, rect.height - tipH - pad), relY + 14);
      tip.style.left = `${clampedX}px`;
      tip.style.top = `${top}px`;
    };
    const show = (col, clientX, clientY) => {
      const label = col.dataset.tipMonthLabel || col.dataset.ddMonth || '';
      const income = Number(col.dataset.tipIncome || 0);
      const expense = Number(col.dataset.tipExpense || 0);
      const net = Number(col.dataset.tipNet || 0);
      tip.innerHTML = `<div class="monthly-chart-tip-title">${esc(label)}</div>
        <div class="monthly-chart-tip-row"><span class="monthly-chart-tip-label"><i class="monthly-chart-tip-dot" style="background:#10b981"></i>Einnahmen</span><span class="monthly-chart-tip-val">${esc(fmtEur(income))}</span></div>
        <div class="monthly-chart-tip-row"><span class="monthly-chart-tip-label"><i class="monthly-chart-tip-dot" style="background:#71717a"></i>Ausgaben</span><span class="monthly-chart-tip-val">${esc(fmtEur(expense))}</span></div>
        <div class="monthly-chart-tip-row"><span class="monthly-chart-tip-label"><i class="monthly-chart-tip-dot" style="background:#38bdf8"></i>Saldo</span><span class="monthly-chart-tip-val">${esc(fmtEur(net))}</span></div>`;
      tip.hidden = false;
      tip.setAttribute('aria-hidden', 'false');
      place(clientX, clientY);
    };
    wrap.querySelectorAll('.monthly-chart-col').forEach(col => {
      col.addEventListener('pointerenter', e => {
        if (e.pointerType !== 'mouse') return;
        show(col, e.clientX, e.clientY);
      });
      col.addEventListener('pointermove', e => {
        if (e.pointerType !== 'mouse' || tip.hidden) return;
        place(e.clientX, e.clientY);
      });
      col.addEventListener('pointerleave', hide);
    });
    wrap.addEventListener('mouseleave', hide);
    scroller?.addEventListener('scroll', hide, { passive: true });
  }

  bindChartTooltips() {
    const tip = this.el.querySelector('#dash-chart-tip');
    if (!tip) return;
    let hideTimer = null;
    const cancelHide = () => { if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; } };
    const scheduleHide = () => {
      cancelHide();
      hideTimer = setTimeout(() => tip.classList.add('hidden'), 200);
    };
    const place = (clientX, clientY) => {
      const pad = 8, rect = tip.getBoundingClientRect();
      const left = Math.min(window.innerWidth - rect.width - pad, Math.max(pad, clientX + pad));
      const top = clientY - rect.height - pad >= pad ? clientY - rect.height - pad : Math.min(window.innerHeight - rect.height - pad, clientY + pad);
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
    };
    const show = (g, clientX, clientY) => {
      cancelHide();
      const title = g.dataset.tipTitle || '';
      const lines = (g.dataset.tipLines || '').split('||').filter(Boolean);
      let jSpec = null;
      if (g.dataset.tipJournal) {
        try { jSpec = JSON.parse(g.dataset.tipJournal); } catch {}
      }
      const docId = g.dataset.tipDocId || '';
      const hasAction = Boolean(jSpec || docId);
      const actionLabel = g.dataset.tipDocLabel || (docId ? 'Beleg &amp; Positionen öffnen →' : 'Belege im Belegjournal →');
      tip.innerHTML = `<div class="font-medium text-zinc-200 mb-0.5">${esc(title)}</div>` +
        lines.map(l => `<div class="font-mono text-[11px] text-zinc-300">${esc(l)}</div>`).join('') +
        (hasAction ? `<button type="button" data-tip-go class="mt-1.5 pt-1 border-t border-zinc-800 w-full text-left text-[11px] text-emerald-400 hover:text-emerald-300 underline font-medium cursor-pointer">${esc(actionLabel)}</button>` : '');
      if (hasAction) {
        tip.querySelector('[data-tip-go]')?.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          tip.classList.add('hidden');
          if (docId) this.onNavigate('tx', { docId });
          else this.openJournalWithFilters(jSpec);
        });
      }
      tip.classList.remove('hidden');
      place(clientX, clientY);
    };
    tip.addEventListener('mouseenter', cancelHide);
    tip.addEventListener('mouseleave', scheduleHide);
    this.el.querySelectorAll('[data-tip-title]').forEach(g => {
      const hasAction = Boolean(g.dataset.tipJournal || g.dataset.tipDocId);
      g.addEventListener('mouseenter', e => show(g, e.clientX, e.clientY));
      g.addEventListener('mousemove', e => { if (!hasAction) place(e.clientX, e.clientY); });
      g.addEventListener('mouseleave', scheduleHide);
      if (g.dataset.tipDocId) {
        g.addEventListener('click', e => {
          if (e.target.closest('button, a, summary')) return;
          tip.classList.add('hidden');
          this.onNavigate('tx', { docId: g.dataset.tipDocId });
        });
      } else if (g.dataset.tipJournal) {
        g.addEventListener('click', e => {
          if (e.target.closest('button, a, summary')) return;
          try {
            const jSpec = JSON.parse(g.dataset.tipJournal);
            tip.classList.add('hidden');
            this.openJournalWithFilters(jSpec);
          } catch {}
        });
      }
    });
  }

  /** Belege hinter einer Kostenart (optional gefiltert auf eine Kostenstelle oder einen Innenauftrag). */
  drillAcc(accountId, costObjectId = null, extra = {}) {
    const accounts = window.FinPrivacy?.filterAccounts ? window.FinPrivacy.filterAccounts(this.accounts || []) : (this.accounts || []);
    const map = R.accountMap(accounts);
    const acc = map.get(String(accountId));
    const accTitle = acc ? `${acc.id} · ${acc.name}` : String(accountId);
    const range = this._curRange || null;
    const periodLabel = !range || range.kind === 'all'
      ? 'Gesamter Zeitraum'
      : (range.label || `${R.monthLabel(range.fromMonth)}${range.fromMonth === range.toMonth ? '' : ' – ' + R.monthLabel(range.toMonth)}`);
    if (costObjectId) {
      const co = this.costObjects.find(c => c.id === costObjectId);
      showDrilldown(this.sb, {
        title: `${accTitle}`,
        subtitle: `${co ? `${co.code} · ${co.name} · ` : ''}${periodLabel}`,
        costObjectIds: [costObjectId],
        accountIds: [String(accountId)],
        accounts: map,
        range,
        rangeLabel: periodLabel,
        onSelectDoc: (docId) => this.onNavigate('tx', { docId })
      });
      return;
    }
    const isIncome = extra.creditNature !== undefined
      ? extra.creditNature
      : (R.classify(acc || { id: accountId }) === 'income');
    const isAll = !range || range.kind === 'all';
    showDrilldown(this.sb, {
      title: accTitle,
      subtitle: isAll
        ? 'Alle gebuchten Belegpositionen dieser Kategorie'
        : `Gebuchte Belegpositionen · ${periodLabel}`,
      accountIds: [String(accountId)],
      accounts: map,
      creditNature: isIncome,
      range,
      rangeLabel: periodLabel,
      expectedAmount: Number.isFinite(extra.expectedAmount) ? extra.expectedAmount : undefined,
      expectedCount: Number.isFinite(extra.expectedCount) ? extra.expectedCount : undefined,
      onSelectDoc: (docId) => this.onNavigate('tx', { docId })
    });
  }

  /** Unkontierte Aufwandspositionen im Zeitraum (exakt wie rep.uncoded). */
  drillUncoded(range) {
    const sub = range.kind === 'all'
      ? 'Alle Zeiten'
      : `${R.monthLabel(range.fromMonth)}${range.fromMonth === range.toMonth ? '' : ' – ' + R.monthLabel(range.toMonth)}`;
    showDrilldown(this.sb, {
      title: 'Ohne Kontierung',
      subtitle: `Unkontierte Aufwandspositionen · ${sub}`,
      uncoded: true,
      accounts: R.accountMap(window.FinPrivacy?.filterAccounts ? window.FinPrivacy.filterAccounts(this.accounts || []) : (this.accounts || [])),
      range,
      onSelectDoc: (docId) => this.onNavigate('tx', { docId }),
      onOpenJournal: () => {
        const f = { accountClass: ['expense'], costCenter: ['none'] };
        if (range.kind !== 'all') { f.dateFrom = range.from; f.dateTo = range.to; }
        this.openJournalWithFilters(f);
      }
    });
  }

  /** Belege hinter dem Ist eines Kontierungsobjekts; Kostenstelle inkl. ihrer Innenaufträge, Zeitraum wie in der Auswertung. */
  drillCo(id, mode) {
    const co = this.costObjects.find(c => c.id === id);
    if (!co) return;
    const range = this.coRange;
    let ids = [id], period = range;
    if (mode === 'cc') {
      ids = [id, ...this.costObjects.filter(c => c.parent_cost_object_id === id).map(c => c.id)];
      if (co.annual_budget != null && co.annual_budget !== '') period = { fromMonth: range.toMonth.slice(0, 4) + '-01', toMonth: range.toMonth };
    } else if (mode === 'io') period = null; // Innenauftrag: Gesamt-Ist
    const sub = !period ? 'Gesamt, alle Zeiten' : `${R.monthLabel(period.fromMonth)}${period.fromMonth === period.toMonth ? '' : ' – ' + R.monthLabel(period.toMonth)}`;
    showDrilldown(this.sb, {
      title: `${co.code} · ${co.name}`,
      subtitle: `Aufwandsbelege · ${sub}${ids.length > 1 ? ' · inkl. Innenaufträge' : ''}`,
      costObjectIds: ids, accounts: R.accountMap(window.FinPrivacy?.filterAccounts ? window.FinPrivacy.filterAccounts(this.accounts || []) : (this.accounts || [])), range: period,
      onSelectDoc: (docId) => this.onNavigate('tx', { docId })
    });
  }

  tile(label, value, cls, sub) {
    return `<div class="${TILE}"><div class="text-[11px] uppercase tracking-wider text-zinc-500">${label}</div>
      <div class="text-lg font-mono font-semibold ${cls} mt-0.5 truncate">${value}</div>
      <div class="text-[11px] text-zinc-500 truncate">${sub || '&nbsp;'}</div></div>`;
  }

  netWorthTile(label, value, cls, sub, { showMicroToggle = false } = {}) {
    const isOpen = !!this._nwClose;
    const microHtml = showMicroToggle
      ? `<div class="inline-flex bg-zinc-900 p-0.5 rounded-md border border-zinc-800 text-[10px] normal-case tracking-normal shrink-0" role="group" aria-label="Vermögensmodus">
          <span role="button" tabindex="0" data-nw-mode="liquid" class="px-1.5 py-0.5 rounded ${!this.includeRealAssets ? SEG_ON : SEG_OFF}">Liquid</span>
          <span role="button" tabindex="0" data-nw-mode="total" class="px-1.5 py-0.5 rounded ${this.includeRealAssets ? SEG_ON : SEG_OFF}">Gesamt</span>
        </div>`
      : `<span class="text-emerald-400/80 group-hover:text-emerald-300 normal-case tracking-normal shrink-0 flex items-center gap-0.5">Details <span aria-hidden="true">›</span></span>`;
    return `<button type="button" id="dash-nw-tile" aria-expanded="${isOpen}" aria-haspopup="dialog" title="Aufschlüsselung & Überleitungsrechnung anzeigen"
      class="${TILE} text-left w-full hover:border-emerald-500/50 hover:bg-zinc-900/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 transition cursor-pointer group">
      <div class="flex items-center justify-between gap-1.5 text-[11px] uppercase tracking-wider text-zinc-500">
        <span class="truncate">${esc(label)}</span>
        ${microHtml}
      </div>
      <div class="text-lg font-mono font-semibold ${cls} mt-0.5 truncate tabular-nums">${value}</div>
      <div class="text-[11px] text-zinc-500 truncate">${sub || '&nbsp;'}</div>
    </button>`;
  }

  closeNetWorthModal() {
    if (this._nwClose) {
      const fn = this._nwClose;
      this._nwClose = null;
      fn();
    }
    const tile = this.el?.querySelector('#dash-nw-tile');
    if (tile) tile.setAttribute('aria-expanded', 'false');
  }

  toggleNetWorthModal() {
    if (this._nwClose) {
      this.closeNetWorthModal();
      return;
    }
    this.openNetWorthModal();
  }

  openNetWorthModal() {
    if (!this._nwCtx) return;
    const { docs, map, hasRealAssets } = this._nwCtx;
    const dateDe = d => d ? String(d).split('-').reverse().join('.') : '';
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-[60] bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Aufschlüsselung Vermögen');

    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      if (this._nwClose === cleanup) this._nwClose = null;
      const tile = this.el?.querySelector('#dash-nw-tile');
      if (tile) tile.setAttribute('aria-expanded', 'false');
    };
    const onKey = e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cleanup();
      }
    };
    this._nwClose = cleanup;
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('click', e => { if (e.target === overlay) cleanup(); });

    const renderGroup = (g, isLiab = false) => {
      const amtCls = isLiab
        ? (g.amount > 0 ? 'text-amber-400' : 'text-zinc-100')
        : (g.amount < 0 ? 'text-amber-400' : 'text-zinc-100');
      const shareTxt = g.share != null && Number.isFinite(g.share)
        ? `${isLiab && g.amount < 0 ? '−' : ''}${pct1(Math.abs(g.share))}`
        : '–';
      const kidsHtml = g.children.map(c => {
        const cAmtCls = isLiab
          ? (c.amount > 0 ? 'text-amber-400' : 'text-zinc-300')
          : (c.amount < 0 ? 'text-amber-400' : 'text-zinc-200');
        const cShare = c.share != null && Number.isFinite(c.share)
          ? `${isLiab && c.amount < 0 ? '−' : ''}${pct1(Math.abs(c.share))}`
          : '–';
        const warnBadges = (c.warnings || []).map(w =>
          `<span class="inline-flex items-center px-1.5 py-0 rounded text-[10px] bg-amber-500/15 text-amber-300 border border-amber-500/30">${esc(w)}</span>`
        ).join('');
        const lastTxt = c.lastDate
          ? `<span class="text-[10px] ${c.staleDays > 90 ? 'text-amber-300' : 'text-zinc-500'}">Stand ${esc(dateDe(c.lastDate))}</span>`
          : '';
        const actionBtn = c.isRealAssetSummary
          ? `<button type="button" data-nw-goto-assets class="px-1.5 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-400 hover:text-zinc-100 shrink-0">Inventar →</button>`
          : `<button type="button" data-nw-drill="${esc(c.id)}" data-nw-nature="${isLiab ? 'credit' : 'debit'}" class="px-1.5 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-400 hover:text-zinc-100 shrink-0">Belege</button>`;
        return `<div class="flex items-start justify-between gap-2 py-1.5 pl-4 pr-2 border-t border-zinc-800/50 text-xs hover:bg-zinc-800/30 transition-colors">
          <div class="min-w-0 space-y-0.5">
            <div class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <span class="text-zinc-600 select-none">↳</span>
              <span class="font-mono text-[11px] text-zinc-500 shrink-0">${esc(c.id)}</span>
              <span class="text-zinc-200 truncate">${esc(c.name)}</span>
              ${lastTxt}
            </div>
            ${warnBadges ? `<div class="flex flex-wrap gap-1 pl-4">${warnBadges}</div>` : ''}
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <div class="text-right">
              <div class="font-mono ${cAmtCls}">${eur(c.amount)}</div>
              <div class="text-[10px] text-zinc-500 font-mono">${cShare}</div>
            </div>
            ${actionBtn}
          </div>
        </div>`;
      }).join('');
      const metaBook = g.isSynthetic && Math.abs(g.fixedBookBalance || 0) >= 0.005
        ? `<div class="px-4 py-1.5 border-t border-zinc-800/50 text-[11px] text-zinc-400 flex flex-wrap justify-between gap-2 bg-zinc-950/40">
            <span>Abstimmkonto 15xx (Hauptbuch): <span class="font-mono text-zinc-300">${eur(g.fixedBookBalance)}</span></span>
            ${Math.abs(g.valuationDiff || 0) >= 0.01 ? `<span>Bewertungsdifferenz: <span class="font-mono text-sky-300">${g.valuationDiff >= 0 ? '+' : ''}${eur(g.valuationDiff)}</span></span>` : ''}
          </div>`
        : '';
      return `<div class="border border-zinc-800 rounded-xl overflow-hidden bg-zinc-950/60">
        <div class="flex items-center justify-between gap-2 px-3 py-2 bg-zinc-900/70">
          <div class="min-w-0 flex items-center gap-2">
            <span class="font-mono text-xs text-zinc-500 shrink-0">${esc(g.id)}</span>
            <span class="text-sm font-medium text-zinc-100 truncate">${esc(g.name)}</span>
          </div>
          <div class="text-right shrink-0">
            <span class="font-mono font-semibold text-sm ${amtCls}">${eur(g.amount)}</span>
            <span class="text-[11px] text-zinc-500 font-mono ml-2">${shareTxt}</span>
          </div>
        </div>
        ${kidsHtml}
        ${metaBook}
      </div>`;
    };

    const paint = () => {
      const showTotalNw = hasRealAssets && this.includeRealAssets;
      const bd = R.netWorthBreakdown(docs, map, this.realAssets, { includeRealAssets: showTotalNw });
      const rec = bd.reconciliation;
      const title = showTotalNw ? 'Gesamtvermögen' : 'Nettovermögen';
      const standTxt = bd.lastPostingDate ? `Letzte Buchung ${dateDe(bd.lastPostingDate)}` : 'Noch keine Buchungen';
      const loadTime = this.loadedAt ? ` · geladen ${this.loadedAt.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr` : '';
      const hasRoundDiff = Math.abs(rec.roundingDiffSubline) >= 0.01;
      const liabAbs = Math.abs(rec.liabilities);
      const liabLabel = rec.liabilities <= 0 ? `− ${eur(liabAbs)}` : `+ ${eur(rec.liabilities)}`;

      overlay.innerHTML = `
        <div class="bg-zinc-900 border border-zinc-800 rounded-t-2xl sm:rounded-2xl w-full sm:max-w-2xl lg:max-w-3xl overflow-hidden text-zinc-100 shadow-2xl flex flex-col max-h-[85vh] sm:max-h-[90vh]">
          <div class="flex justify-between items-start gap-3 p-4 border-b border-zinc-800 shrink-0">
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <h3 class="text-lg font-semibold text-white">${esc(title)} – Aufschlüsselung</h3>
                <span class="text-xs px-2 py-0.5 rounded-full bg-zinc-800 border border-zinc-700 text-zinc-300 font-mono">${eur(rec.net)}</span>
              </div>
              <p class="text-xs text-zinc-400 mt-0.5">Überleitungsrechnung aus dem Hauptbuch (Soll positiv, Haben negativ) · ${esc(standTxt)}${esc(loadTime)}</p>
              ${hasRealAssets ? `
              <div class="inline-flex bg-zinc-950 p-0.5 rounded-lg border border-zinc-800 text-[11px] mt-2">
                <button type="button" data-nw-modal-mode="liquid" class="px-2.5 py-1 rounded ${!this.includeRealAssets ? SEG_ON : SEG_OFF}">Nur liquide Mittel</button>
                <button type="button" data-nw-modal-mode="total" class="px-2.5 py-1 rounded ${this.includeRealAssets ? SEG_ON : SEG_OFF}">Gesamtvermögen (inkl. Sachwerte)</button>
              </div>` : ''}
            </div>
            <button type="button" data-nw-close class="text-zinc-400 hover:text-white text-xl leading-none px-1 shrink-0" aria-label="Schließen">✕</button>
          </div>

          <div class="overflow-auto p-4 space-y-4">
            <div class="bg-zinc-950 border border-zinc-800 rounded-xl p-3.5 space-y-1.5 text-sm">
              <div class="text-[11px] uppercase tracking-wider text-zinc-500 mb-1">Überleitungsrechnung</div>
              ${showTotalNw ? `
              <div class="flex justify-between gap-2 text-zinc-300">
                <span>Liquide Aktiva (Konten 1000–1400, 1900)</span>
                <span class="font-mono">${eur(rec.liquidAssets)}</span>
              </div>
              <div class="flex justify-between gap-2 text-zinc-300">
                <span>+ Sachwerte (${rec.realAssets > 0 ? 'Nebenbuch Zeitwert' : 'Konten 15xx'})</span>
                <span class="font-mono">${eur(rec.effectiveReal)}</span>
              </div>` : ''}
              <div class="flex justify-between gap-2 ${showTotalNw ? 'pt-1 border-t border-zinc-800/80 text-zinc-100 font-medium' : 'text-zinc-200'}">
                <span>Aktiva gesamt</span>
                <span class="font-mono">${eur(rec.assetsTotal)}</span>
              </div>
              <div class="flex justify-between gap-2 text-zinc-300">
                <span>Passiva / Schulden (Abzugsposten)</span>
                <span class="font-mono ${rec.liabilities > 0 ? 'text-amber-400' : 'text-zinc-300'}">${liabLabel}</span>
              </div>
              <div class="flex justify-between gap-2 pt-2 border-t border-zinc-700 font-semibold text-base">
                <span class="text-white">= ${esc(title)}</span>
                <span class="font-mono ${rec.net >= 0 ? 'text-emerald-400' : 'text-amber-400'}">${eur(rec.net)}</span>
              </div>
              ${Math.abs(rec.diff) >= 0.01 ? `<div class="text-xs text-amber-300 pt-1">Achtung: Prüfdifferenz zwischen Kachel und Gruppen-Summe: ${eur(rec.diff)}</div>` : ''}
              ${hasRoundDiff ? `<div class="text-[11px] text-zinc-500 pt-1">Rundungshinweis: Die Kachel-Subline rundet Teilwerte auf ganze Euro (${eur0(rec.assetsTotal)} / ${eur0(rec.liabilities)}), wodurch eine optische Differenz von ${rec.roundingDiffSubline >= 0 ? '+' : ''}${eur(rec.roundingDiffSubline)} zur exakten Summe entstehen kann.</div>` : ''}
            </div>

            ${bd.warnings.length ? `
            <div class="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 space-y-1.5">
              <div class="text-[11px] uppercase tracking-wider text-amber-300 font-semibold">Abstimm-Hinweise (${bd.warnings.length})</div>
              <ul class="space-y-1 text-xs text-amber-200/90">
                ${bd.warnings.map(w => `<li class="flex flex-wrap items-center justify-between gap-2">
                  <span>${w.severity === 'info' ? 'ℹ️' : '⚠️'} ${esc(w.text)}</span>
                  ${w.code === 'clearing_4990' ? `<button type="button" data-nw-goto-clearing class="underline text-amber-300 hover:text-amber-200 shrink-0">Jetzt klären →</button>` : ''}
                </li>`).join('')}
              </ul>
            </div>` : ''}

            <div class="space-y-2.5">
              <div class="flex items-baseline justify-between gap-2 border-b border-zinc-800 pb-1">
                <h4 class="text-xs uppercase tracking-wider text-zinc-400 font-medium">Aktiva (Vermögenswerte)</h4>
                <span class="font-mono text-xs text-zinc-300">${eur(rec.assetsTotal)}</span>
              </div>
              ${bd.assetGroups.length
                ? `<div class="space-y-2">${bd.assetGroups.map(g => renderGroup(g, false)).join('')}</div>`
                : '<p class="text-xs text-zinc-500">Keine aktiven Vermögenskonten mit Saldo ≠ 0,00 €.</p>'}
            </div>

            <div class="space-y-2.5">
              <div class="flex items-baseline justify-between gap-2 border-b border-zinc-800 pb-1">
                <h4 class="text-xs uppercase tracking-wider text-zinc-400 font-medium">Passiva / Schulden (Abzug)</h4>
                <span class="font-mono text-xs text-zinc-300">${eur(rec.liabilities)}</span>
              </div>
              ${bd.liabilityGroups.length
                ? `<div class="space-y-2">${bd.liabilityGroups.map(g => renderGroup(g, true)).join('')}</div>`
                : '<p class="text-xs text-zinc-500">Keine offenen Verbindlichkeiten (0,00 €).</p>'}
            </div>

            ${bd.equityRows.length ? `
            <p class="text-[11px] text-zinc-500">Hinweis: Eigenkapital / Eröffnungsbilanz (${bd.equityRows.map(e => `${esc(e.id)} ${eur(e.amount)}`).join(', ')}) dient als Gegenkonto der Anfangsbestände und fließt nicht als Schuld in das Vermögen ein.</p>` : ''}
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 p-3 border-t border-zinc-800 bg-zinc-950/60 shrink-0 text-xs">
            <div class="flex flex-wrap gap-2">
              <button type="button" data-nw-goto-accounts class="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200">Kontenrahmen</button>
              <button type="button" data-nw-goto-tx class="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200">Buchungen (Journal)</button>
              ${hasRealAssets ? `<button type="button" data-nw-goto-assets class="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200">Sachwerte</button>` : ''}
            </div>
            <button type="button" data-nw-close-btn class="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-300">Schließen</button>
          </div>
        </div>`;

      overlay.querySelector('[data-nw-close]')?.addEventListener('click', cleanup);
      overlay.querySelector('[data-nw-close-btn]')?.addEventListener('click', cleanup);
      overlay.querySelector('[data-nw-goto-accounts]')?.addEventListener('click', () => { cleanup(); this.onNavigate('accounts'); });
      overlay.querySelector('[data-nw-goto-tx]')?.addEventListener('click', () => { cleanup(); this.onNavigate('tx'); });
      overlay.querySelectorAll('[data-nw-goto-assets]').forEach(b => b.addEventListener('click', () => { cleanup(); this.onNavigate('assets'); }));
      overlay.querySelector('[data-nw-goto-clearing]')?.addEventListener('click', () => { cleanup(); this.onNavigate('tx', 'unassigned'); });
      overlay.querySelectorAll('[data-nw-modal-mode]').forEach(b => b.addEventListener('click', () => {
        this.includeRealAssets = b.dataset.nwModalMode === 'total';
        try { localStorage.setItem('stash_dash_include_real_assets_v1', this.includeRealAssets ? '1' : '0'); } catch {}
        this.render();
        paint();
      }));
      overlay.querySelectorAll('[data-nw-drill]').forEach(b => b.addEventListener('click', () => {
        const accId = b.dataset.nwDrill;
        const acc = map.get(String(accId));
        const creditNature = b.dataset.nwNature === 'credit';
        cleanup();
        showDrilldown(this.sb, {
          title: acc ? `${acc.id} · ${acc.name}` : String(accId),
          subtitle: 'Alle gebuchten Belegpositionen (alle Zeiten)',
          accountIds: [String(accId)],
          accounts: map,
          creditNature,
          range: { kind: 'all' },
          onSelectDoc: (docId) => this.onNavigate('tx', { docId }),
          onOpenJournal: () => this.openJournalWithFilters({ account: [String(accId)] })
        });
      }));
    };

    paint();
    document.body.appendChild(overlay);
    const tile = this.el?.querySelector('#dash-nw-tile');
    if (tile) tile.setAttribute('aria-expanded', 'true');
  }

  /** Veränderung zur Vorperiode; `upGood`: ob ein Anstieg positiv ist (Einnahmen) oder nicht (Ausgaben). */
  delta(now, before, upGood) {
    if (before == null) return 'kein Vergleich';
    const d = now - before;
    if (Math.abs(d) < 0.005) return 'wie Vorperiode';
    const good = (d > 0) === upGood;
    return `<span class="${good ? 'text-emerald-400' : 'text-amber-400'}">${d > 0 ? '▲' : '▼'} ${eur0(Math.abs(d))}</span> zur Vorperiode`;
  }

  chart(series, range, isMobile = false) {
    const total = series.reduce((a, s) => a + s.expense + s.income, 0);
    if (total === 0) return '<p class="text-sm text-zinc-500 py-6 text-center">Noch keine Buchungen im Zeitraum.</p>';
    const max = Math.max(1, ...series.map(s => Math.max(s.income, s.expense)));

    if (isMobile) {
      const mobileSeries = series.slice(-12);
      const selected = mobileSeries.find(s => s.month === this.selectedChartMonth) || mobileSeries[mobileSeries.length - 1];
      const netSign = selected.net > 0 ? '+' : (selected.net < 0 ? '−' : '');
      const barsHtml = mobileSeries.map((s, i) => {
        const isSelected = s.month === selected.month;
        const incH = Math.max(s.income > 0 ? 3 : 0, Math.round((Math.max(0, s.income) / max) * 100));
        const expH = Math.max(s.expense > 0 ? 3 : 0, Math.round((Math.max(0, s.expense) / max) * 100));
        const inR = s.month >= range.fromMonth && s.month <= range.toMonth;
        return `<button type="button" data-chart-month="${esc(s.month)}" class="snap-end shrink-0 min-w-[48px] flex-1 flex flex-col items-center gap-1 px-1 py-1.5 rounded-lg transition-colors ${isSelected ? 'bg-zinc-800/80 ring-1 ring-emerald-500/40' : 'hover:bg-zinc-900/60'} ${inR ? '' : 'opacity-45'}">
          <div class="h-32 w-full flex items-end justify-center gap-1">
            <div class="w-3 rounded-t stash-brand-grad" style="height:${incH}%"></div>
            <div class="w-3 rounded-t" style="height:${expH}%;background-color:var(--text-muted)"></div>
          </div>
          <span class="text-[10px] leading-none text-zinc-400 whitespace-nowrap">${esc(R.monthShort(s.month))}${s.month.endsWith('-01') || i === 0 ? ' ' + s.month.slice(2, 4) : ''}</span>
        </button>`;
      }).join('');

      return `<div class="space-y-2.5">
        <div id="dash-chart-scroll" class="flex items-stretch gap-1 overflow-x-auto snap-x snap-mandatory pb-1 [scrollbar-width:thin]">
          ${barsHtml}
        </div>
        <div id="dash-chart-strip" class="flex items-center justify-between gap-2 bg-zinc-950/80 border border-zinc-800 rounded-xl px-3 py-2">
          <div class="min-w-0 flex-1 text-xs leading-snug text-zinc-200 tabular-nums">
            <span class="font-semibold text-white">${esc(R.monthLabel(selected.month))}:</span>
            <span class="text-emerald-400 font-mono">+${esc(eur0(selected.income))}</span>
            <span class="text-zinc-600 mx-1">|</span>
            <span class="text-zinc-300 font-mono">−${esc(eur0(selected.expense))}</span>
            <span class="text-zinc-600 mx-1">|</span>
            <span class="font-mono ${selected.net >= 0 ? 'text-emerald-400' : 'text-amber-400'}">Saldo: ${netSign}${esc(eur0(Math.abs(selected.net)))}</span>
          </div>
          <button type="button" id="dash-chart-strip-go" class="shrink-0 text-xs font-semibold text-emerald-400 hover:text-emerald-300 whitespace-nowrap">Journal →</button>
        </div>
      </div>`;
    }

    const W = 640, H = 190, pl = 8, pr = 8, pt = 8, pb = 24;
    const bw = (W - pl - pr) / series.length;
    const y = v => pt + (H - pt - pb) * (1 - Math.max(0, v) / max);
    const inRange = m => m >= range.fromMonth && m <= range.toMonth;
    const bars = series.map((s, i) => {
      const x = pl + i * bw, w = Math.max(2, bw * 0.34), o = inRange(s.month) ? 1 : 0.35;
      const tipLines = `Einnahmen: ${eur(s.income)}||Ausgaben: ${eur(s.expense)}||Saldo: ${(s.net > 0 ? '+' : '') + eur(s.net)}`;
      const incBar = `<rect x="${(x + bw / 2 - w - 1).toFixed(1)}" y="${y(s.income).toFixed(1)}" width="${w.toFixed(1)}" height="${(H - pb - y(s.income)).toFixed(1)}" rx="2.5" fill="url(#stash-chart-inc)"/>`;
      const expX = x + bw / 2 + 1;
      return `<g opacity="${o}" class="group/bar cursor-pointer" data-tip-title="${esc(R.monthLabel(s.month))}" data-tip-lines="${esc(tipLines)}" ${tipJournalAttr(monthBounds(s.month))}>
        <rect x="${x.toFixed(1)}" y="${pt}" width="${bw.toFixed(1)}" height="${H - pt - pb}" rx="4" fill="var(--card-hover)" class="opacity-0 group-hover/bar:opacity-70 transition-opacity"/>
        ${incBar}
        <rect x="${expX.toFixed(1)}" y="${y(s.expense).toFixed(1)}" width="${w.toFixed(1)}" height="${(H - pb - y(s.expense)).toFixed(1)}" rx="2.5" fill="var(--text-muted)"/>
        <text x="${(x + bw / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="${series.length > 18 ? 8 : 10}" fill="var(--text-dim)">${R.monthShort(s.month)}${s.month.endsWith('-01') || i === 0 ? ' ' + s.month.slice(2, 4) : ''}</text></g>`;
    }).join('');
    const gridV = [0.5, 1].map(f => `<line x1="${pl}" x2="${W - pr}" y1="${y(max * f).toFixed(1)}" y2="${y(max * f).toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3"/>
      <text x="${W - pr}" y="${(y(max * f) - 3).toFixed(1)}" text-anchor="end" font-size="9" fill="var(--text-dim)">${eur0(max * f)}</text>`).join('');
    const defs = `<defs><linearGradient id="stash-chart-inc" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#34D399"/><stop offset="50%" stop-color="#2DD4BF"/><stop offset="100%" stop-color="#22D3EE"/></linearGradient></defs>`;
    return `<svg viewBox="0 0 ${W} ${H}" class="w-full h-auto" role="img" aria-label="Balkendiagramm Einnahmen und Ausgaben je Monat">${defs}${gridV}<line x1="${pl}" x2="${W - pr}" y1="${H - pb}" y2="${H - pb}" stroke="var(--border-strong)"/>${bars}</svg>`;
  }

  /** Kaskade Einnahmen → DB I → DB II → Rest; Beträge mit Anteil an den Einnahmen, Vorperiode und aufklappbaren Kostenarten. */
  dbCascade(cur, old, isMobile = false) {
    const N = R.DB_NAMES;
    const hideSal = !!window.FinPrivacy?.isSalaryHidden();
    const mask = window.FinPrivacy?.MASK || '•••• €';
    const share = v => (cur.income > 0 ? pct(v / cur.income) : '–');
    const prevOf = (v, masked = false) => (masked ? '–' : (old == null || v == null ? '' : eur0(v)));
    const tone = v => (v < 0 ? 'text-amber-400' : 'text-emerald-400');

    const oldExpById = new Map((old?.byCategory || []).map(c => [c.id, c.amount]));
    const oldIncById = new Map((old?.incomeByCategory || []).map(c => [c.id, c.amount]));
    const expByLevel = lvl => (cur.byCategory || []).filter(c => c.db === lvl);

    const previewText = (items, masked = false) => {
      if (!items.length) return '';
      const countLbl = `${items.length} ${items.length === 1 ? 'Kostenart' : 'Kostenarten'}`;
      const top = items.slice(0, 3).map(c => masked ? esc(c.name) : `${esc(c.name)} ${eur0(c.amount)}`).join(', ');
      const more = items.length > 3 ? `, +${items.length - 3} weitere` : '';
      return `${countLbl} · ${top}${more}`;
    };

    const row = (label, v, o, { sub = false, bold = false, tone = '', masked = false } = {}) => `<tr class="border-t ${bold ? 'border-zinc-700 font-semibold' : 'border-zinc-800/80'}">
      <td class="py-1.5 pr-2 ${sub ? 'text-zinc-400 pl-3' : 'text-zinc-100'}">${label}</td>
      <td class="py-1.5 px-2 text-right font-mono tabular-nums whitespace-nowrap ${tone}">${masked ? mask : eur(v)}</td>
      <td class="py-1.5 px-2 text-right text-xs text-zinc-500 tabular-nums whitespace-nowrap w-14">${share(v)}</td>
      ${isMobile ? '' : `<td class="py-1.5 pl-2 text-right text-xs text-zinc-500 font-mono tabular-nums hidden sm:table-cell">${prevOf(o, masked)}</td>`}</tr>`;

    const blockRows = (key, label, v, o, items, oldMap, { sub = true, bold = false, toneCls = '', masked = false } = {}) => {
      if (!items.length) return row(label, v, o, { sub, bold, tone: toneCls, masked });
      const open = this.openDbBlocks.has(key);
      const blockTotal = items.reduce((s, c) => s + c.amount, 0);
      const head = `<tr data-db-toggle="${esc(key)}" class="border-t border-zinc-800/80 cursor-pointer hover:bg-zinc-800/40 transition-colors ${bold ? 'font-semibold' : ''}">
        <td class="py-1.5 pr-2 ${sub ? 'text-zinc-300 pl-3' : 'text-zinc-100'}">
          <button type="button" aria-expanded="${open}" class="flex items-start gap-1.5 text-left w-full">
            <span class="text-zinc-500 text-xs mt-0.5 inline-block transition-transform ${open ? 'rotate-90' : ''}">›</span>
            <span class="min-w-0">
              <span class="block">${label}</span>
              <span class="block text-[11px] font-normal text-zinc-500 truncate max-w-[36rem]">${previewText(items, masked)}</span>
            </span>
          </button>
        </td>
        <td class="py-1.5 px-2 text-right font-mono tabular-nums whitespace-nowrap align-top ${toneCls}">${masked ? mask : eur(v)}</td>
        <td class="py-1.5 px-2 text-right text-xs text-zinc-500 tabular-nums whitespace-nowrap w-14 align-top">${share(v)}</td>
        ${isMobile ? '' : `<td class="py-1.5 pl-2 text-right text-xs text-zinc-500 font-mono tabular-nums hidden sm:table-cell align-top">${prevOf(o, masked)}</td>`}
      </tr>`;
      if (!open) return head;
      const details = items.map(c => {
        const itemMasked = masked || (hideSal && window.FinPrivacy?.isSalaryAccount(c.id, c.name));
        const blockShare = !itemMasked && Math.abs(blockTotal) >= 0.005 ? pct(c.amount / blockTotal) : '–';
        return `<tr class="border-t border-zinc-800/40 bg-zinc-950/50 text-xs">
          <td class="py-1 pr-2 pl-8 text-zinc-300">
            <span class="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <span class="font-mono text-[11px] text-zinc-500">${esc(c.id)}</span>
              <span>${esc(c.name)}</span>
              <span class="text-[11px] text-zinc-500">(${c.count}× · ${blockShare})</span>
              <button type="button" data-drill-acc="${esc(c.id)}" data-drill-amt="${c.amount}" data-drill-cnt="${c.count}" data-drill-nature="${key === 'inc' ? 'credit' : 'debit'}" class="px-1.5 py-0 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-400 hover:text-zinc-100">Belege</button>
            </span>
          </td>
          <td class="py-1 px-2 text-right font-mono tabular-nums whitespace-nowrap text-zinc-300">${itemMasked ? mask : eur(c.amount)}</td>
          <td class="py-1 px-2 text-right text-zinc-500 tabular-nums whitespace-nowrap">${share(c.amount)}</td>
          ${isMobile ? '' : `<td class="py-1 pl-2 text-right text-zinc-500 font-mono tabular-nums hidden sm:table-cell">${prevOf(oldMap.get(c.id), itemMasked)}</td>`}
        </tr>`;
      }).join('');
      return head + details;
    };

    const c = cur.cascade, oc = old?.cascade, od = old?.db;
    return `<div class="overflow-auto"><table class="w-full text-sm">
      <thead><tr class="text-left text-xs text-zinc-500"><th class="pb-1 font-normal"></th><th class="pb-1 px-2 font-normal text-right">Betrag</th><th class="pb-1 px-2 font-normal text-right">% Einn.</th>${isMobile ? '' : '<th class="pb-1 pl-2 font-normal text-right hidden sm:table-cell">Vorperiode</th>'}</tr></thead>
      <tbody>
      ${blockRows('inc', 'Einnahmen', cur.income, old?.income, cur.incomeByCategory || [], oldIncById, { sub: false, bold: true, toneCls: 'text-emerald-400' })}
      ${blockRows('1', '– ' + N[1], cur.db[1], od?.[1], expByLevel(1), oldExpById)}
      ${row('= DB I', c.db1, oc?.db1, { bold: true, tone: tone(c.db1) })}
      ${blockRows('2', '– ' + N[2], cur.db[2], od?.[2], expByLevel(2), oldExpById)}
      ${row('= DB II', c.db2, oc?.db2, { bold: true, tone: tone(c.db2) })}
      ${blockRows('3', '– ' + N[3], cur.db[3], od?.[3], expByLevel(3), oldExpById)}
      ${cur.db[0] ? blockRows('0', '– ' + N[0] + ' (z. B. ungeklärt 4990)', cur.db[0], od?.[0], expByLevel(0), oldExpById) : ''}
      ${row('= Rest (Saldo)', c.rest, oc?.rest, { bold: true, tone: tone(c.rest) })}
      </tbody></table></div>
      <p class="text-xs text-zinc-500 mt-2">Klick auf einen Block zeigt alle enthaltenen Kostenarten. Die Stufe einer Kostenart ist je Konto hinterlegt (je Konto in report.js; sonst DB II). Einnahmen nur aus Ertragskonten, Umbuchungen zählen nicht.</p>`;
  }

  /** Soll/Ist je Kostenstelle (Monatsbudget × Monate) und Innenauftrag (Gesamt-Ist vs. Gesamtbudget). */
  costObjectCard(docs, map, range, isMobile = false) {
    if (!this.hasCo || !this.costObjects.length) { this._coCtx = null; return ''; }
    this.coRange = range;
    const rep = R.costObjectReport(docs, map, this.costObjects, range);
    if (!rep.rows.length) { this._coCtx = null; return ''; }
    const byId = new Map(this.costObjects.map(c => [c.id, c]));
    // Monatsverlauf: immer die letzten 12 Monate bis zum Ende des gewählten Zeitraums
    const trendTo = range.toMonth, trendFrom = R.addMonths(trendTo, -11);
    const trend = new Map(R.costObjectReport(docs, map, this.costObjects, { fromMonth: trendFrom, toMonth: trendTo }).rows.map(r => [r.id, r]));
    const trendMonths = R.monthRange(trendFrom, trendTo);
    this._coCtx = { rep, byId, trend, trendMonths };

    const ccs = rep.rows.filter(r => r.type === 'COST_CENTER');
    const ios = rep.rows.filter(r => r.type === 'INTERNAL_ORDER');
    // Kontiert im Zeitraum ohne Doppelzählung (Kostenstellen inkl. zugeordneter IOs + eigenständige IOs)
    const codedPeriod = ccs.reduce((s, r) => s + r.istPeriod, 0) + ios.filter(r => !r.parentId).reduce((s, r) => s + r.istPeriod, 0);
    const totalExpense = codedPeriod + (rep.uncoded || 0);
    const codedShare = totalExpense > 0 ? codedPeriod / totalExpense : null;
    const budgetedCC = ccs.filter(r => r.budget != null);
    const ccIstSum = budgetedCC.reduce((s, r) => s + r.ist, 0);
    const ccBudSum = budgetedCC.reduce((s, r) => s + r.budget, 0);
    const overCount = rep.rows.filter(r => r.diff != null && r.diff < 0).length;
    const f = this.coFilter;
    const selCls = 'bg-zinc-950 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-200';

    const budgetBadge = overCount
      ? `<span class="text-[11px] px-2 py-0.5 rounded-full bg-red-950/60 border border-red-900/60 text-red-300">${overCount} über Budget</span>`
      : '<span class="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-300">Alle im Budget</span>';

    return this.collapsibleCard(
      'sec:co',
      '<h3 class="font-medium text-zinc-100">Soll/Ist je Kontierungsobjekt</h3>',
      `<div class="grid grid-cols-2 sm:grid-cols-3 gap-2.5 mb-4">
        ${this.tile('Kontiert (Zeitraum)', eur(codedPeriod), 'text-zinc-100', codedShare != null ? `${pct(codedShare)} der Ausgaben` : 'keine Ausgaben')}
        ${this.tile('Budget-Auslastung', budgetedCC.length ? `${pct(ccBudSum ? ccIstSum / ccBudSum : 0)}` : '–', budgetedCC.length && ccIstSum > ccBudSum ? 'text-red-400' : 'text-emerald-400', budgetedCC.length ? `${eur0(ccIstSum)} / ${eur0(ccBudSum)}` : 'kein Kostenstellen-Budget')}
        ${rep.uncoded > 0
          ? `<button type="button" id="dash-uncoded" title="Unkontierte Aufwandsbelege im Zeitraum anzeigen" class="${TILE} text-left w-full hover:border-amber-500/50 hover:bg-zinc-900/70 transition cursor-pointer group">
              <div class="flex items-center justify-between gap-2 text-[11px] uppercase tracking-wider text-zinc-500">
                <span>Ohne Kontierung</span>
                <span class="text-amber-400/80 group-hover:text-amber-300 normal-case tracking-normal">Belege ›</span>
              </div>
              <div class="text-lg font-mono font-semibold text-amber-400 mt-0.5 truncate">${eur(rep.uncoded)}</div>
              <div class="text-[11px] text-zinc-500 truncate">im Zeitraum offen</div>
            </button>`
          : this.tile('Ohne Kontierung', eur(rep.uncoded), 'text-emerald-400', 'alles kontiert')}
      </div>
      <div class="flex flex-wrap items-center gap-2 mb-4 p-2.5 rounded-xl bg-zinc-950/60 border border-zinc-800/80">
        <input id="co-filter-q" type="search" value="${esc(f.q)}" placeholder="Suchen (Code, Name)…" class="flex-1 min-w-[10rem] bg-zinc-950 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-200 placeholder-zinc-500">
        ${isMobile ? `<button type="button" id="co-filter-toggle" aria-expanded="${!!this.coFiltersExpanded}" class="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-200 shrink-0">Filter ${this.coFiltersExpanded ? '▴' : '▾'}</button>` : ''}
        <div id="co-filter-extra" class="${isMobile && !this.coFiltersExpanded ? 'hidden' : 'contents'}">
        <div class="${isMobile ? 'w-full flex flex-wrap items-center gap-2 pt-1' : 'contents'}">
        <select id="co-filter-type" aria-label="Typ filtern" class="${selCls}">
          <option value="all" ${f.type === 'all' ? 'selected' : ''}>Alle Typen</option>
          <option value="COST_CENTER" ${f.type === 'COST_CENTER' ? 'selected' : ''}>Kostenstellen</option>
          <option value="INTERNAL_ORDER" ${f.type === 'INTERNAL_ORDER' ? 'selected' : ''}>Innenaufträge</option>
        </select>
        <select id="co-filter-status" aria-label="Status filtern" class="${selCls}">
          <option value="all" ${f.status === 'all' ? 'selected' : ''}>Alle Status</option>
          <option value="ACTIVE" ${f.status === 'ACTIVE' ? 'selected' : ''}>Aktiv</option>
          <option value="PLANNED" ${f.status === 'PLANNED' ? 'selected' : ''}>Geplant</option>
          <option value="CLOSED" ${f.status === 'CLOSED' ? 'selected' : ''}>Abgeschlossen</option>
        </select>
        <select id="co-filter-budget" aria-label="Budget filtern" class="${selCls}">
          <option value="all" ${f.budget === 'all' ? 'selected' : ''}>Alle Budgets</option>
          <option value="over" ${f.budget === 'over' ? 'selected' : ''}>Über Budget</option>
          <option value="under" ${f.budget === 'under' ? 'selected' : ''}>Im Budget</option>
          <option value="with_budget" ${f.budget === 'with_budget' ? 'selected' : ''}>Mit Budget</option>
          <option value="no_budget" ${f.budget === 'no_budget' ? 'selected' : ''}>Ohne Budget</option>
          <option value="booked" ${f.budget === 'booked' ? 'selected' : ''}>Mit Ist &gt; 0</option>
        </select>
        <select id="co-filter-time-profile" aria-label="ILV-Tarifprofil" class="${selCls}" title="Filter für kalkulatorische Eigenleistung (time_ledger)">
          <option value="ALL" ${this.timeProfileFilter === 'ALL' ? 'selected' : ''}>ILV: Alle Tarife</option>
          <option value="OPPORTUNITY" ${this.timeProfileFilter === 'OPPORTUNITY' ? 'selected' : ''}>ILV: Opportunität</option>
          <option value="MARKET_HELPER" ${this.timeProfileFilter === 'MARKET_HELPER' ? 'selected' : ''}>ILV: Helfer-Tarif</option>
        </select>
        <select id="co-filter-sort" aria-label="Sortierung" class="${selCls}">
          <option value="code" ${f.sort === 'code' ? 'selected' : ''}>Sortierung: Code</option>
          <option value="ist_desc" ${f.sort === 'ist_desc' ? 'selected' : ''}>Betrag ↓ (höchster)</option>
          <option value="ist_asc" ${f.sort === 'ist_asc' ? 'selected' : ''}>Betrag ↑ (niedrigster)</option>
        </select>
        <div class="flex bg-zinc-950 p-0.5 rounded-lg border border-zinc-800 text-xs shrink-0" role="group" aria-label="Ansicht">
          <button type="button" data-co-view="detail" class="px-2.5 py-1 rounded ${!this.coCompact ? SEG_ON : SEG_OFF}">Detail</button>
          <button type="button" data-co-view="compact" class="px-2.5 py-1 rounded ${this.coCompact ? SEG_ON : SEG_OFF}">Kompakt</button>
        </div>
        </div>
        </div>
        <div id="co-filter-meta" class="flex items-center gap-2 text-xs text-zinc-400 ml-auto">${this.renderCoMeta()}</div>
      </div>
      <div id="co-filter-results">${this.renderCoResults()}</div>
      <p class="text-[11px] text-zinc-500 mt-3">Aufwandspositionen periodengerecht ab Buchungsmonat verteilt („auf n Monate“). Zugeordnete Innenaufträge fließen automatisch in ihre Kostenstelle ein; stornierte Belege zählen nie.</p>`,
      { rightHtml: budgetBadge }
    );
  }

  hasActiveCoFilter() {
    const f = this.coFilter;
    return !!(f.q.trim() || f.type !== 'all' || f.status !== 'all' || f.budget !== 'all');
  }

  filteredCoRows() {
    if (!this._coCtx) return [];
    const { rep, byId } = this._coCtx;
    const f = this.coFilter;
    const q = f.q.trim().toLowerCase();
    const rows = rep.rows.filter(r => {
      if (f.type !== 'all' && r.type !== f.type) return false;
      if (f.status !== 'all' && r.status !== f.status) return false;
      if (f.budget === 'over' && !(r.diff != null && r.diff < 0)) return false;
      if (f.budget === 'under' && !(r.diff != null && r.diff >= 0)) return false;
      if (f.budget === 'with_budget' && r.budget == null) return false;
      if (f.budget === 'no_budget' && r.budget != null) return false;
      if (f.budget === 'booked' && !(Math.abs(r.ist) >= 0.005 || Math.abs(r.istPeriod) >= 0.005)) return false;
      if (q) {
        const parent = r.parentId ? byId.get(r.parentId) : null;
        const hit = (r.code || '').toLowerCase().includes(q)
          || (r.name || '').toLowerCase().includes(q)
          || (parent && ((parent.code || '').toLowerCase().includes(q) || (parent.name || '').toLowerCase().includes(q)))
          || (r.children || []).some(k => (k.code || '').toLowerCase().includes(q) || (k.name || '').toLowerCase().includes(q));
        if (!hit) return false;
      }
      return true;
    });
    if (f.sort === 'ist_desc') rows.sort((a, b) => (b.ist - a.ist) || a.code.localeCompare(b.code));
    else if (f.sort === 'ist_asc') rows.sort((a, b) => (a.ist - b.ist) || a.code.localeCompare(b.code));
    return rows;
  }

  renderCoMeta() {
    if (!this._coCtx) return '';
    const total = this._coCtx.rep.rows.length;
    const shown = this.filteredCoRows().length;
    const active = this.hasActiveCoFilter();
    return `<span>${active ? `${shown} von ${total}` : `${total} Objekte`}</span>` +
      (active ? '<button type="button" data-co-reset class="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 transition-colors">Zurücksetzen</button>' : '');
  }

  renderCoResults() {
    if (!this._coCtx) return '';
    const { byId, trend, trendMonths } = this._coCtx;
    const rows = this.filteredCoRows();
    if (!rows.length) {
      return `<div class="text-sm text-zinc-400 py-6 text-center bg-zinc-950/40 border border-zinc-800/80 rounded-xl">
        Keine Kontierungsobjekte passend zum Filter.
        <button type="button" data-co-reset class="ml-2 text-emerald-400 hover:underline">Filter zurücksetzen</button>
      </div>`;
    }
    const ccs = rows.filter(r => r.type === 'COST_CENTER');
    const ios = rows.filter(r => r.type === 'INTERNAL_ORDER');

    const statusBadge = s => s === 'PLANNED'
      ? '<span class="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300 border border-zinc-700 shrink-0">Geplant</span>'
      : s === 'CLOSED'
        ? '<span class="text-[10px] px-1.5 py-0.5 rounded bg-red-950/50 text-red-300 border border-red-900/50 shrink-0">Abgeschlossen</span>'
        : '';

    const accountTip = (a, ref, budget = null, co = null) => {
      const share = ref ? a.ist / ref : 0;
      const lines = [`Betrag: ${eur(a.ist)}`, `Anteil: ${pct1(share)}`];
      if (budget != null && budget > 0) lines.push(`Budget-Anteil: ${pct1(a.ist / budget)}`);
      const jSpec = co
        ? { category: [String(a.id)], ...(co.type === 'INTERNAL_ORDER' ? { internalOrder: co.id } : { costCenter: co.id }) }
        : { category: [String(a.id)] };
      return `data-tip-title="${esc(`${a.id} · ${a.name}`)}" data-tip-lines="${esc(lines.join('||'))}" ${tipJournalAttr(jSpec)}`;
    };

    const accountBars = (accounts, totalRef, budget = null, co = null) => {
      if (!accounts?.length) return '';
      const maxAcc = Math.max(1, ...accounts.map(a => Math.abs(a.ist)));
      const ref = Math.max(1, totalRef || maxAcc);
      return accounts.map((a, idx) => {
        const w = Math.min(100, Math.max(2, (Math.abs(a.ist) / maxAcc) * 100));
        const col = a.ist < 0 ? '#10b981' : ACC_COLORS[idx % ACC_COLORS.length];
        return `<div class="space-y-0.5 cursor-pointer rounded px-1 -mx-1 py-0.5 hover:bg-zinc-900/60 transition-colors" ${accountTip(a, ref, budget, co)}>
          <div class="flex justify-between gap-2 text-xs">
            <span class="truncate text-zinc-300 flex items-center gap-1.5"><span class="w-2 h-2 rounded-full shrink-0" style="background-color:${col}"></span><span class="font-mono text-zinc-500">${esc(a.id)}</span> <span class="truncate">${esc(a.name)}</span></span>
            <span class="font-mono shrink-0 text-zinc-200">${eur(a.ist)} <span class="text-[10px] text-zinc-500">${pct(a.ist / ref)}</span></span>
          </div>
          <div class="h-1 bg-zinc-900 rounded-full overflow-hidden"><div class="h-full rounded-full" style="width:${w.toFixed(1)}%;background-color:${col}"></div></div>
        </div>`;
      }).join('');
    };

    const ioAccountChart = r => {
      const accounts = r.accounts || [];
      if (!accounts.length) return '';
      const pos = accounts.filter(a => a.ist > 0);
      const posSum = pos.reduce((s, a) => s + a.ist, 0);
      const ref = posSum > 0 ? posSum : Math.max(0.01, Math.abs(r.ist));
      const barHtml = pos.length && posSum > 0
        ? `<div class="h-2.5 bg-zinc-900 rounded-full overflow-hidden flex gap-px" role="img" aria-label="Kostenarten ${esc(r.code)}">${pos.map((a, idx) => {
          const w = (a.ist / posSum) * 100;
          const col = ACC_COLORS[idx % ACC_COLORS.length];
          return `<div class="h-full transition-opacity hover:opacity-80 cursor-pointer" style="width:${w.toFixed(2)}%;min-width:4px;background-color:${col}" ${accountTip(a, ref, r.budget, r)}></div>`;
        }).join('')}</div>`
        : '';
      let posIdx = 0;
      const renderRow = a => {
        const isCredit = a.ist < 0;
        const col = isCredit ? '#10b981' : ACC_COLORS[(posIdx++) % ACC_COLORS.length];
        return `<div class="flex items-center justify-between gap-2 text-xs cursor-pointer rounded px-1 -mx-1 py-0.5 hover:bg-zinc-900/60 transition-colors" ${accountTip(a, ref, r.budget, r)}>
          <span class="truncate text-zinc-300 flex items-center gap-1.5 min-w-0">
            <span class="w-2 h-2 rounded-full shrink-0" style="background-color:${col}"></span>
            <span class="truncate">${esc(a.name)}</span>
          </span>
          <span class="font-mono shrink-0 ${isCredit ? 'text-emerald-400' : 'text-zinc-200'}">${eur(a.ist)} <span class="text-[10px] text-zinc-500">${isCredit ? 'Gutschrift' : pct(a.ist / ref)}</span></span>
        </div>`;
      };
      const head = accounts.slice(0, 4);
      const tail = accounts.slice(4);
      return `<div class="space-y-2">
        <div class="flex items-center justify-between text-[11px] text-zinc-400">
          <span>Kostenarten (${accounts.length})</span>
          <span class="text-zinc-500">Details per Mouseover</span>
        </div>
        ${barHtml}
        <div class="space-y-0.5">${head.map(renderRow).join('')}</div>
        ${tail.length ? `<details class="group/more">
          <summary class="list-none [&::-webkit-details-marker]:hidden text-[11px] text-zinc-400 cursor-pointer hover:text-zinc-200 flex items-center gap-1 select-none">
            <span class="text-zinc-500 group-open/more:rotate-90 transition-transform inline-block">›</span>
            <span>Weitere ${tail.length} ${tail.length === 1 ? 'Kostenart' : 'Kostenarten'}</span>
          </summary>
          <div class="space-y-0.5 mt-1">${tail.map(renderRow).join('')}</div>
        </details>` : ''}
      </div>`;
    };

    const breakdown = r => {
      const hasKids = !!r.children?.length;
      const hasAcc = !!r.accounts?.length;
      if (!hasKids && !hasAcc) return '';
      const sumLabel = hasKids
        ? `Aufteilung · ${r.children.length} ${r.children.length === 1 ? 'Innenauftrag' : 'Innenaufträge'} (${eur(r.childPeriod)})`
        : `Kostenarten (${r.accounts.length})`;
      const refTotal = Math.max(1, r.istPeriod || r.ist || 1);
      const kidsHtml = hasKids ? `
        <div class="flex justify-between gap-2 text-xs text-zinc-400">
          <span>direkt auf Kostenstelle</span>
          <span class="font-mono text-zinc-200">${eur(r.ownPeriod)}</span>
        </div>
        ${r.children.map(k => {
          const shareW = Math.min(100, Math.max(2, (Math.max(0, k.istPeriod) / refTotal) * 100));
          return `<details class="group">
            <summary class="cursor-pointer hover:text-zinc-200 list-none flex items-center justify-between gap-2 text-xs text-zinc-300 py-0.5">
              <span class="truncate flex items-center gap-1.5">
                <span class="text-zinc-500 group-open:rotate-90 transition-transform inline-block">›</span>
                <span class="font-mono text-[11px] text-zinc-500">${esc(k.code)}</span>
                <span class="truncate">${esc(k.name)}</span>
                <button type="button" data-drill-co="${esc(k.id)}" data-drill-mode="child" class="px-1.5 py-0.2 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-400 hover:text-zinc-100">Belege</button>
              </span>
              <span class="font-mono shrink-0">${eur(k.istPeriod)}</span>
            </summary>
            <div class="h-1 bg-zinc-900 rounded-full overflow-hidden mt-0.5 mb-1"><div class="h-full bg-emerald-500/70 rounded-full" style="width:${shareW.toFixed(1)}%"></div></div>
            <div class="pl-3 border-l border-zinc-800 space-y-1 my-1.5">
              <div class="flex justify-between gap-2 text-[11px] text-zinc-400"><span>Gesamt (alle Zeiten)</span><span class="font-mono text-zinc-200">${eur(k.ist)}</span></div>
              ${accountBars(k.accounts, k.ist, null, { id: k.id, type: 'INTERNAL_ORDER' })}
            </div>
          </details>`;
        }).join('')}` : '';
      const accHtml = hasAcc ? `
        ${hasKids ? '<div class="text-[11px] uppercase tracking-wider text-zinc-500 pt-1">Direkte Kostenarten</div>' : ''}
        ${accountBars(r.accounts, r.ownPeriod || r.ist, null, r)}` : '';
      return `<details class="group/det">
        <summary class="list-none [&::-webkit-details-marker]:hidden text-[11px] text-zinc-400 cursor-pointer hover:text-zinc-200 flex items-center gap-1.5 select-none">
          <span class="text-zinc-500 group-open/det:rotate-90 transition-transform inline-block">›</span>
          <span>${sumLabel}</span>
        </summary>
        <div class="mt-2 pt-2 border-t border-zinc-800/80 space-y-2">${kidsHtml}${accHtml}</div>
      </details>`;
    };

    const trendChart = r => {
      const co = byId.get(r.id), t = trend.get(r.id);
      if (!co || !t) return '';
      const monthBudget = m => co.annual_budget != null ? Number(co.annual_budget) / 12 : (co.monthly_budget == null || (co.valid_from && m < co.valid_from.slice(0, 7)) || (co.valid_to && m > co.valid_to.slice(0, 7)) ? null : Number(co.monthly_budget));
      const vals = trendMonths.map(m => ({ m, v: t.byMonth[m] || 0, b: monthBudget(m) }));
      if (!vals.some(x => x.v)) return '';
      const max = Math.max(1, ...vals.map(x => Math.max(x.v, x.b || 0)));
      const W = 480, H = 110, pl = 4, pr = 4, pt = 6, pb = 18, bw = (W - pl - pr) / vals.length;
      const y = v => pt + (H - pt - pb) * (1 - Math.max(0, v) / max);
      const bars = vals.map((x, i) => {
        const xCol = pl + i * bw, w = Math.max(3, bw * 0.55), cx = xCol + bw / 2, over = x.b != null && x.v > x.b;
        const tipLines = `Ist: ${eur(x.v)}${x.b != null ? `||Budget: ${eur(x.b)}${over ? ` (+${eur(x.v - x.b)})` : ''}` : ''}`;
        return `<g class="group/bar cursor-pointer" data-tip-title="${esc(R.monthLabel(x.m))}" data-tip-lines="${esc(tipLines)}" ${tipJournalAttr({ ...monthBounds(x.m), costCenter: r.id })}>
          <rect x="${xCol.toFixed(1)}" y="${pt}" width="${bw.toFixed(1)}" height="${H - pt - pb}" rx="3" fill="#27272a" class="opacity-0 group-hover/bar:opacity-50 transition-opacity"/>
          <rect x="${(cx - w / 2).toFixed(1)}" y="${y(x.v).toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(0, H - pb - y(x.v)).toFixed(1)}" rx="2" fill="${over ? '#f59e0b' : '#10b981'}" class="group-hover/bar:brightness-110 transition-[filter]"/>
          <text x="${cx.toFixed(1)}" y="${H - 5}" text-anchor="middle" font-size="9" fill="#71717a">${R.monthShort(x.m)}</text></g>`;
      }).join('');
      const budgetPts = vals.map((x, i) => x.b == null ? null : [pl + i * bw, pl + (i + 1) * bw, y(x.b)]).filter(Boolean);
      const budgetLine = budgetPts.map(([x1, x2, yy]) => `<line x1="${x1.toFixed(1)}" x2="${x2.toFixed(1)}" y1="${yy.toFixed(1)}" y2="${yy.toFixed(1)}" stroke="#e4e4e7" stroke-width="1.5" stroke-dasharray="4 3"/>`).join('');
      const sum = vals.reduce((a, x) => a + x.v, 0);
      return `<details class="group/tr">
        <summary class="list-none [&::-webkit-details-marker]:hidden text-[11px] text-zinc-400 cursor-pointer hover:text-zinc-200 flex items-center gap-1.5 select-none">
          <span class="text-zinc-500 group-open/tr:rotate-90 transition-transform inline-block">›</span>
          <span>Monatsverlauf (12 Mon. · Ø ${eur0(sum / vals.length)}/M)</span>
        </summary>
        <div class="mt-2 pt-2 border-t border-zinc-800/80">
          <svg viewBox="0 0 ${W} ${H}" class="w-full h-auto" role="img" aria-label="Monatsverlauf ${esc(r.code)}"><line x1="${pl}" x2="${W - pr}" y1="${H - pb}" y2="${H - pb}" stroke="#3f3f46"/>${bars}${budgetLine}
            <text x="${W - pr}" y="${pt + 8}" text-anchor="end" font-size="9" fill="#52525b">${eur0(max)}</text></svg>
          ${budgetPts.length ? '<div class="text-[10px] text-zinc-500 mt-1">gestrichelt = Monatsbudget (bzw. Jahresbudget ÷ 12) · gelb = über Budget</div>' : ''}
        </div>
      </details>`;
    };

    const objectTile = r => {
      const over = r.diff != null && r.diff < 0;
      const warn = !over && r.ratio != null && r.ratio > 0.85;
      const isIO = r.type === 'INTERNAL_ORDER';
      const parent = isIO && r.parentId ? byId.get(r.parentId) : null;
      const barCol = over ? 'bg-red-500' : warn ? 'bg-amber-500' : 'bg-emerald-500';
      const w = r.budget != null ? Math.min(100, Math.max(0, (r.ratio || 0) * 100)) : 0;
      const diffTxt = r.diff == null
        ? '<span class="text-zinc-500">Kein Budget</span>'
        : `<span class="${over ? 'text-red-400 font-medium' : 'text-emerald-400'}">${over ? 'Überschreitung ' + eur(-r.diff) : 'Rest ' + eur(r.diff)}</span>`;
      const TL = window.FinTimeLedger;
      const ilvSummary = isIO && TL ? TL.summarizeByOrder(this.timeEntries, r.code, { rateProfile: this.timeProfileFilter }) : null;
      const ilvBlock = isIO && ilvSummary ? (() => {
        const totalCost = r.ist + ilvSummary.totalImputed;
        const profNote = this.timeProfileFilter === 'OPPORTUNITY' ? 'Opportunität'
          : this.timeProfileFilter === 'MARKET_HELPER' ? 'Helfer-Tarif' : 'Alle Tarife';
        const actRows = ilvSummary.byActivity.length
          ? `<div class="mt-1.5 pt-1.5 border-t border-indigo-500/20 space-y-1">${ilvSummary.byActivity.map(a =>
              `<div class="flex items-center justify-between gap-2 text-[11px]"><span class="text-zinc-400 truncate">${esc(a.activity_type)} · ${a.hours.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} h</span><span class="font-mono text-indigo-300 shrink-0">${eur(a.total)}</span></div>`
            ).join('')}</div>`
          : '';
        return `<div class="p-2.5 rounded-lg bg-indigo-950/20 border border-indigo-500/25 space-y-1.5">
          <div class="flex items-center justify-between gap-2 text-[10px] uppercase tracking-wider text-indigo-300/90">
            <span>Total Cost (FI + ILV/CO · ${esc(profNote)})</span>
            <span class="font-mono text-zinc-400 normal-case tracking-normal">${ilvSummary.hours.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} h</span>
          </div>
          <div class="grid grid-cols-3 gap-1.5 text-[11px]">
            <div>
              <div class="text-zinc-500">Primär (FI)</div>
              <div class="font-mono text-zinc-200">${eur(r.ist)}</div>
            </div>
            <div>
              <div class="text-indigo-300/80">Eigenl. (CO)</div>
              <div class="font-mono text-indigo-200">${eur(ilvSummary.totalImputed)}</div>
            </div>
            <div class="text-right">
              <div class="text-zinc-400">Gesamt</div>
              <div class="font-mono font-semibold text-white">${eur(totalCost)}</div>
            </div>
          </div>
          ${actRows}
        </div>`;
      })() : '';
      const det1 = isIO ? ioAccountChart(r) : breakdown(r);
      const det2 = isIO ? '' : trendChart(r);
      return `<div class="bg-zinc-950/80 border ${over ? 'border-red-900/60' : 'border-zinc-800'} hover:border-zinc-700 transition-colors rounded-xl p-3.5 flex flex-col gap-2.5">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0 space-y-1">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="font-mono text-[11px] px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-400 shrink-0">${esc(r.code)}</span>
              <span class="font-medium text-sm text-zinc-100 truncate">${esc(r.name)}</span>
              ${statusBadge(r.status)}
            </div>
            <div class="flex items-center gap-1.5 flex-wrap text-[11px] text-zinc-500">
              ${r.annual ? `<span>Jahr ${esc(r.year)} bis heute</span>` : ''}
              ${parent ? `<span>↳ ${esc(parent.code)} · ${esc(parent.name)}</span>` : ''}
              ${isIO && r.istPeriod !== r.ist ? `<span>im Zeitraum ${eur(r.istPeriod)}</span>` : ''}
            </div>
          </div>
          <div class="text-right shrink-0">
            <div class="font-mono font-semibold text-sm ${over ? 'text-red-400' : 'text-zinc-100'}">${eur(r.ist)}</div>
            ${r.budget != null ? `<div class="font-mono text-[11px] text-zinc-500">von ${eur(r.budget)}</div>` : ''}
          </div>
        </div>
        ${r.budget != null ? `<div class="h-2 bg-zinc-900 rounded-full overflow-hidden"><div class="h-full ${barCol} rounded-full transition-all" style="width:${w.toFixed(1)}%"></div></div>` : ''}
        <div class="flex items-center justify-between gap-2 text-[11px]">
          <span class="truncate">${diffTxt}${r.ratio != null ? ` <span class="text-zinc-500">· ${pct(r.ratio)}</span>` : ''}</span>
          <div class="flex items-center gap-1.5 shrink-0">
            ${isIO ? `<button type="button" data-tl-open="${esc(r.id)}" class="px-2 py-0.5 rounded bg-indigo-950/60 hover:bg-indigo-900/60 border border-indigo-500/40 text-indigo-200 transition-colors">Eigenleistung</button>` : ''}
            <button type="button" data-drill-co="${esc(r.id)}" data-drill-mode="${isIO ? 'io' : 'cc'}" class="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 transition-colors">Belege</button>
          </div>
        </div>
        ${ilvBlock}
        ${(det1 || det2) ? `<div class="space-y-1.5 pt-1 border-t border-zinc-800/70">${det1}${det2}</div>` : ''}
      </div>`;
    };

    const compactRow = r => {
      const over = r.diff != null && r.diff < 0;
      const warn = !over && r.ratio != null && r.ratio > 0.85;
      const isIO = r.type === 'INTERNAL_ORDER';
      const parent = isIO && r.parentId ? byId.get(r.parentId) : null;
      const barCol = over ? 'bg-red-500' : warn ? 'bg-amber-500' : 'bg-emerald-500';
      const w = r.budget != null ? Math.min(100, Math.max(0, (r.ratio || 0) * 100)) : 0;
      return `<div class="flex items-center gap-3 px-3 py-2 text-xs hover:bg-zinc-900/50 transition-colors">
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5 min-w-0">
            <span class="font-mono text-[11px] px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-400 shrink-0">${esc(r.code)}</span>
            <span class="font-medium text-zinc-100 truncate">${esc(r.name)}</span>
            ${statusBadge(r.status)}
            ${parent ? `<span class="text-[11px] text-zinc-500 truncate hidden sm:inline">↳ ${esc(parent.name)}</span>` : ''}
          </div>
        </div>
        ${r.budget != null ? `<div class="hidden sm:flex items-center gap-2 w-28 shrink-0">
          <div class="flex-1 h-1.5 bg-zinc-900 rounded-full overflow-hidden"><div class="h-full ${barCol} rounded-full" style="width:${w.toFixed(1)}%"></div></div>
          <span class="font-mono text-[11px] text-zinc-400 w-9 text-right">${pct(r.ratio)}</span>
        </div>` : ''}
        <div class="text-right shrink-0 min-w-[5.5rem]">
          <span class="font-mono font-semibold ${over ? 'text-red-400' : 'text-zinc-100'}">${eur(r.ist)}</span>
          ${r.budget != null ? `<span class="font-mono text-[11px] text-zinc-500 hidden md:inline"> / ${eur0(r.budget)}</span>` : ''}
        </div>
        <button type="button" data-drill-co="${esc(r.id)}" data-drill-mode="${isIO ? 'io' : 'cc'}" class="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 transition-colors shrink-0">Belege</button>
      </div>`;
    };

    const group = (rows, title, hint, key) => {
      if (!rows.length) return '';
      const sum = rows.reduce((s, r) => s + r.ist, 0);
      const bodyHtml = this.coCompact
        ? `<div class="divide-y divide-zinc-800/80 border border-zinc-800 rounded-xl bg-zinc-950/60 overflow-hidden">${rows.map(compactRow).join('')}</div>`
        : `<div class="grid md:grid-cols-2 gap-3">${rows.map(objectTile).join('')}</div>`;
      return `<details data-sec-key="${esc(key)}" ${this.isOpen(key) ? 'open' : ''} class="group/grp mb-5 last:mb-0">
        <summary class="list-none [&::-webkit-details-marker]:hidden cursor-pointer select-none flex flex-wrap items-baseline justify-between gap-2 border-b border-zinc-800 hover:border-zinc-700 pb-1.5 mb-3">
          <div class="flex items-baseline flex-wrap gap-x-1.5">
            <span class="text-zinc-500 group-open/grp:rotate-90 transition-transform inline-block text-xs leading-none">›</span>
            <span class="text-xs uppercase tracking-wider text-zinc-300 font-medium">${title}</span>
            <span class="text-xs text-zinc-500">(${rows.length})</span>
            ${hint ? `<span class="text-[11px] text-zinc-500 ml-1 hidden sm:inline">${hint}</span>` : ''}
          </div>
          <span class="font-mono text-xs text-zinc-400">Summe ${eur(sum)}</span>
        </summary>
        ${bodyHtml}
      </details>`;
    };

    return `${group(ccs, 'Kostenstellen', 'Zeitraum vs. Monatsbudget (bzw. Kalenderjahr)', 'co:cc')}
      ${group(ios, 'Innenaufträge', 'Gesamt-Ist vs. Gesamtbudget', 'co:io')}`;
  }

  openTimeLedgerFor(coId) {
    const co = this.costObjects.find(c => c.id === coId);
    if (!co) return;
    const parent = co.parent_cost_object_id ? this.costObjects.find(c => c.id === co.parent_cost_object_id) : null;
    const row = this._coCtx?.rep?.rows?.find(r => r.id === coId);
    openTimeLedgerModal({
      supabase: this.sb,
      internalOrder: co.code,
      orderName: co.name,
      defaultCostCenter: parent ? parent.code : '1000',
      primaryCost: row ? row.ist : 0,
      onChanged: async () => {
        const { data, error } = await this.sb.from('time_ledger').select('*').order('booking_date', { ascending: false });
        if (!error) { this.hasTimeLedger = true; this.timeEntries = data || []; }
        if (this.el?.isConnected && this.docs) this.render();
      }
    });
  }

  bindCoFilters() {
    const qEl = this.el.querySelector('#co-filter-q');
    const typeEl = this.el.querySelector('#co-filter-type');
    const statusEl = this.el.querySelector('#co-filter-status');
    const budgetEl = this.el.querySelector('#co-filter-budget');
    const sortEl = this.el.querySelector('#co-filter-sort');
    const viewBtns = this.el.querySelectorAll('[data-co-view]');
    const resultsEl = this.el.querySelector('#co-filter-results');
    const metaEl = this.el.querySelector('#co-filter-meta');
    if (!resultsEl || !metaEl) return;

    const refresh = () => {
      resultsEl.innerHTML = this.renderCoResults();
      metaEl.innerHTML = this.renderCoMeta();
      resultsEl.querySelectorAll('[data-drill-co]').forEach(b => b.onclick = e => { e.preventDefault(); e.stopPropagation(); this.drillCo(b.dataset.drillCo, b.dataset.drillMode); });
      resultsEl.querySelectorAll('[data-tl-open]').forEach(b => b.onclick = e => { e.preventDefault(); e.stopPropagation(); this.openTimeLedgerFor(b.dataset.tlOpen); });
      resultsEl.querySelectorAll('details[data-sec-key]').forEach(d => {
        d.addEventListener('toggle', () => this.toggleSection(d.dataset.secKey, d.open));
      });
      this.el.querySelectorAll('[data-co-reset]').forEach(b => b.onclick = reset);
      this.bindChartTooltips();
    };

    const reset = () => {
      this.coFilter = { q: '', type: 'all', status: 'all', budget: 'all', sort: 'code' };
      if (qEl) qEl.value = '';
      if (typeEl) typeEl.value = 'all';
      if (statusEl) statusEl.value = 'all';
      if (budgetEl) budgetEl.value = 'all';
      if (sortEl) sortEl.value = 'code';
      refresh();
    };

    qEl?.addEventListener('input', () => { this.coFilter.q = qEl.value; refresh(); });
    this.el.querySelector('#co-filter-toggle')?.addEventListener('click', (e) => {
      this.coFiltersExpanded = !this.coFiltersExpanded;
      const extra = this.el.querySelector('#co-filter-extra');
      if (extra) extra.className = this.coFiltersExpanded ? 'contents' : 'hidden';
      const btn = e.currentTarget;
      btn.setAttribute('aria-expanded', String(this.coFiltersExpanded));
      btn.textContent = `Filter ${this.coFiltersExpanded ? '▴' : '▾'}`;
    });
    typeEl?.addEventListener('change', () => { this.coFilter.type = typeEl.value; refresh(); });
    statusEl?.addEventListener('change', () => { this.coFilter.status = statusEl.value; refresh(); });
    budgetEl?.addEventListener('change', () => { this.coFilter.budget = budgetEl.value; refresh(); });
    sortEl?.addEventListener('change', () => { this.coFilter.sort = sortEl.value; refresh(); });
    this.el.querySelector('#co-filter-time-profile')?.addEventListener('change', (ev) => { this.timeProfileFilter = ev.target.value; refresh(); });
    viewBtns.forEach(btn => btn.addEventListener('click', () => {
      this.coCompact = btn.dataset.coView === 'compact';
      this._coCompactManual = true;
      try { localStorage.setItem('stash_dash_co_compact_v1', this.coCompact ? '1' : '0'); } catch {}
      viewBtns.forEach(b => {
        const on = (b.dataset.coView === 'compact') === this.coCompact;
        b.className = `px-2.5 py-1 rounded ${on ? SEG_ON : SEG_OFF}`;
      });
      refresh();
    }));
    this.el.querySelectorAll('[data-co-reset]').forEach(b => b.onclick = reset);
  }

  categoryList(cur, old, costElements = null, isMobile = false) {
    const rows = cur.byCategory.filter(c => c.amount > 0);
    if (!rows.length) return '<p class="text-sm text-zinc-500">Keine Ausgaben im Zeitraum.</p>';
    const oldMap = new Map((old?.byCategory || []).map(c => [c.id, c.amount]));
    const ceMap = new Map((costElements?.rows || []).map(r => [r.id, r]));
    const total = rows.reduce((s, c) => s + c.amount, 0), max = rows[0].amount;
    const item = c => {
      const unclear = c.id === R.CLEARING_ACCOUNT, before = oldMap.get(c.id);
      const d = old && before != null && before > 0 ? (c.amount - before) / before : null;
      const ce = ceMap.get(c.id);
      const hasBreakdown = ce && (ce.objects.length > 0 || (ce.uncoded > 0 && ce.coded > 0));
      const ceRef = Math.max(1, ce?.total || c.amount);
      const ceHtml = hasBreakdown && !isMobile ? `<details class="mt-1.5 group/ce">
        <summary class="list-none [&::-webkit-details-marker]:hidden text-[11px] text-zinc-400 cursor-pointer hover:text-zinc-200 flex items-center gap-1.5 select-none">
          <span class="text-zinc-500 group-open/ce:rotate-90 transition-transform inline-block">›</span>
          <span>Drilldown · ${ce.objects.length} ${ce.objects.length === 1 ? 'Kontierungsobjekt' : 'Kontierungsobjekte'}${ce.uncoded >= 0.005 ? ` + ohne Kontierung` : ''}</span>
        </summary>
        <div class="mt-1.5 pl-3 border-l border-zinc-800 space-y-1.5">
          ${ce.objects.map(o => {
            const w = Math.min(100, Math.max(2, (Math.abs(o.ist) / ceRef) * 100));
            const tag = o.type === 'INTERNAL_ORDER' ? 'IA' : 'KSt';
            const tagCls = o.type === 'INTERNAL_ORDER' ? 'bg-sky-500/15 text-sky-300 border-sky-500/30' : 'bg-zinc-800 text-zinc-300 border-zinc-700';
            return `<div class="space-y-0.5">
              <div class="flex items-center justify-between gap-2 text-xs">
                <span class="truncate text-zinc-300 flex items-center gap-1.5 min-w-0">
                  <span class="text-[10px] px-1 py-0 rounded border ${tagCls} shrink-0">${tag}</span>
                  <span class="font-mono text-zinc-500 shrink-0">${esc(o.code)}</span>
                  <span class="truncate">${esc(o.name)}</span>
                </span>
                <span class="flex items-center gap-1.5 shrink-0">
                  <span class="font-mono text-zinc-200">${eur(o.ist)} <span class="text-[10px] text-zinc-500">${pct(o.ist / ceRef)}</span></span>
                  <button type="button" data-drill-acc-co="${esc(c.id)}|${esc(o.id)}" class="px-1.5 py-0.2 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-400 hover:text-zinc-100">Belege</button>
                </span>
              </div>
              <div class="h-1 bg-zinc-950 rounded-full overflow-hidden"><div class="h-full bg-sky-500/75 rounded-full" style="width:${w.toFixed(1)}%"></div></div>
            </div>`;
          }).join('')}
          ${ce.uncoded >= 0.005 ? `<div class="flex items-center justify-between gap-2 text-[11px] text-zinc-500 pt-0.5">
            <span>Ohne Kontierung</span>
            <span class="font-mono">${eur(ce.uncoded)} (${pct(ce.uncoded / ceRef)})</span>
          </div>` : ''}
        </div>
      </details>` : '';
      const tapAttr = isMobile
        ? (hasBreakdown ? `data-cat-sheet="${esc(c.id)}"` : `data-drill-acc="${esc(c.id)}" data-drill-amt="${c.amount}" data-drill-cnt="${c.count}" data-drill-nature="debit"`)
        : '';
      return `<div ${tapAttr} class="${isMobile ? 'cursor-pointer active:bg-zinc-800/40 rounded-lg px-1.5 py-1 -mx-1.5 transition-colors' : ''}">
        <div class="flex justify-between gap-2 text-sm items-center">
          <span class="truncate ${unclear ? 'text-amber-300' : 'text-zinc-200'}">${unclear ? 'Ungeklärt (4990)' : esc(c.name)}</span>
          <span class="flex items-center gap-1.5 shrink-0">
            <span class="font-mono tabular-nums">${eur(c.amount)} <span class="text-xs text-zinc-500">${pct(c.amount / total)}</span></span>
            ${isMobile
              ? `<span class="text-zinc-500 text-xs">${hasBreakdown ? '›' : ''}</span>`
              : `<button type="button" data-drill-acc="${esc(c.id)}" data-drill-amt="${c.amount}" data-drill-cnt="${c.count}" data-drill-nature="debit" class="px-1.5 py-0.5 rounded bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-400 hover:text-zinc-100">Belege</button>`}
          </span>
        </div>
        <div class="h-1.5 mt-1 bg-zinc-950 rounded-full overflow-hidden"><div class="h-full ${unclear ? 'bg-amber-500' : 'bg-emerald-500'}" style="width:${Math.max(2, (c.amount / max) * 100).toFixed(1)}%"></div></div>
        ${d != null && Math.abs(d) >= 0.1 ? `<div class="text-[11px] mt-0.5 ${d > 0 ? 'text-amber-400' : 'text-emerald-400'}">${d > 0 ? '▲' : '▼'} ${pct(Math.abs(d))} zur Vorperiode</div>` : ''}
        ${isMobile && hasBreakdown ? `<div class="text-[10px] text-zinc-500 mt-0.5">${ce.objects.length} ${ce.objects.length === 1 ? 'Objekt' : 'Objekte'} · Tippen für Details</div>` : ''}
        ${ceHtml}
      </div>`;
    };
    return [1, 2, 3, 0].map(l => {
      const g = rows.filter(c => c.db === l);
      if (!g.length) return '';
      return `<div class="mb-4 last:mb-0">
        <div class="flex justify-between gap-2 text-xs uppercase tracking-wider ${l ? 'text-zinc-400' : 'text-amber-400'} border-b border-zinc-800 pb-1 mb-2.5"><span>${esc(R.DB_NAMES[l])}</span><span class="font-mono normal-case tabular-nums">${eur(cur.db[l])}</span></div>
        <div class="space-y-2.5">${g.map(item).join('')}</div></div>`;
    }).join('');
  }

  merchantList(cur, isMobile = false) {
    const allRows = cur.byMerchant.filter(m => m.amount > 0).slice(0, 8);
    if (!allRows.length) return '<p class="text-sm text-zinc-500">Keine Ausgaben im Zeitraum.</p>';
    const limit = isMobile && !this.merchantsExpanded ? 5 : 8;
    const rows = allRows.slice(0, limit);
    const hasMore = isMobile && allRows.length > 5;
    return `<div class="divide-y divide-zinc-800/80">${rows.map(m => `<div class="flex justify-between gap-2 py-1.5 text-sm"><span class="truncate text-zinc-200">${esc(m.name)} <span class="text-xs text-zinc-500">${m.count}×</span></span><span class="font-mono shrink-0 tabular-nums">${eur(m.amount)}</span></div>`).join('')}</div>` +
      (hasMore ? `<button type="button" id="dash-merchants-toggle" class="mt-2 w-full py-1.5 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-300">${this.merchantsExpanded ? 'Weniger anzeigen' : `Alle ${allRows.length} zeigen`}</button>` : '');
  }

  simpleList(rows, empty) {
    if (!rows.length) return `<p class="text-sm text-zinc-500">${empty}</p>`;
    const hideSal = !!window.FinPrivacy?.isSalaryHidden();
    const mask = window.FinPrivacy?.MASK || '•••• €';
    return `<div class="divide-y divide-zinc-800/80">${rows.map(c => {
      const masked = hideSal && window.FinPrivacy?.isSalaryAccount(c.id, c.name);
      return `<div class="flex justify-between gap-2 py-1.5 text-sm"><span class="truncate text-zinc-200"><span class="font-mono text-xs text-zinc-500">${esc(c.id)}</span> ${esc(c.name)}</span><span class="font-mono shrink-0 text-emerald-400">${masked ? mask : eur(c.amount)}</span></div>`;
    }).join('')}</div>`;
  }

  accountList(map, bal, isMobile = false) {
    const rows = [...bal.entries()].filter(([id]) => PAYMENT_ID.test(id) || id === R.EMBER_ACCOUNT || /^13\d{2}$/.test(id))
      .map(([id, v]) => ({ id, v, name: map.get(id)?.name || id })).filter(r => Math.abs(r.v) >= 0.005).sort((a, b) => a.id.localeCompare(b.id));
    if (!rows.length) return '<p class="text-sm text-zinc-500">Keine Kontostände vorhanden.</p>';
    if (isMobile) {
      const groups = [
        ['Liquide Mittel (10xx / 11xx)', rows.filter(r => /^(10|11)\d{2}$/.test(r.id))],
        ['Forderungen & Bons (13xx / 1900)', rows.filter(r => /^13\d{2}$/.test(r.id) || r.id === R.EMBER_ACCOUNT || /^12\d{2}$/.test(r.id))],
        ['Verbindlichkeiten (21xx)', rows.filter(r => /^21\d{2}$/.test(r.id))]
      ].filter(([, list]) => list.length > 0);
      return `<div class="space-y-3">${groups.map(([title, list]) => {
        const gSum = list.reduce((s, r) => s + r.v, 0);
        return `<div>
          <div class="flex items-baseline justify-between gap-2 text-[11px] uppercase tracking-wider text-zinc-400 border-b border-zinc-800 pb-1 mb-1">
            <span>${esc(title)}</span>
            <span class="font-mono normal-case tabular-nums ${gSum < 0 ? 'text-amber-400' : 'text-zinc-200'}">${eur(gSum)}</span>
          </div>
          <div class="divide-y divide-zinc-800/70">${list.map(r => `<div class="flex justify-between gap-2 py-1.5 text-sm"><span class="truncate text-zinc-200"><span class="font-mono text-xs text-zinc-500">${esc(r.id)}</span> ${esc(r.name)}${r.id === R.EMBER_ACCOUNT ? ' <span class="text-xs text-zinc-500">(offene Bons)</span>' : ''}</span><span class="font-mono shrink-0 tabular-nums ${r.v < 0 ? 'text-amber-400' : 'text-zinc-100'}">${eur(r.v)}</span></div>`).join('')}</div>
        </div>`;
      }).join('')}</div>
      <p class="text-xs text-zinc-500 mt-2">Salden entstehen nur aus importierten Belegen – Anfangsbestände vor dem ersten Import fehlen, falls nicht gebucht.</p>`;
    }
    const payRows = rows.filter(r => PAYMENT_ID.test(r.id) || r.id === R.EMBER_ACCOUNT);
    return `<div class="grid sm:grid-cols-2 gap-x-6 divide-y sm:divide-y-0 divide-zinc-800/80">${payRows.map(r => `<div class="flex justify-between gap-2 py-1.5 text-sm"><span class="truncate text-zinc-200"><span class="font-mono text-xs text-zinc-500">${esc(r.id)}</span> ${esc(r.name)}${r.id === R.EMBER_ACCOUNT ? ' <span class="text-xs text-zinc-500">(offene Bons)</span>' : ''}</span><span class="font-mono shrink-0 tabular-nums ${r.v < 0 ? 'text-amber-400' : 'text-zinc-100'}">${eur(r.v)}</span></div>`).join('')}</div>
      <p class="text-xs text-zinc-500 mt-2">Salden entstehen nur aus importierten Belegen – Anfangsbestände vor dem ersten Import fehlen, falls nicht gebucht.</p>`;
  }

  payslipCard(range, isMobile = false) {
    const PS = window.FinPayslip;
    if (!PS || !this.payslips.length) {
      return this.collapsibleCard(
        'sec:payslip',
        '<h3 class="font-medium text-zinc-100">Gehalt &amp; Brutto-Netto</h3>',
        `<div class="flex flex-wrap items-center justify-between gap-3 text-xs text-zinc-400">
          <span>Noch keine SAP-Gehaltsabrechnungen erfasst. Im Import-Tab kannst du PDFs lokal einlesen und mit Konto 3000 abgleichen.</span>
          <button type="button" id="dash-goto-import-payslip" class="px-3 py-1.5 rounded-xl stash-brand-grad font-semibold transition hover:opacity-90 shrink-0">SAP-PDF importieren →</button>
        </div>`
      );
    }

    const sum = PS.summarizePayslips(this.payslips, range);
    const allSum = PS.summarizePayslips(this.payslips, null);
    const activeDocIds = new Set((this.docs || []).map(d => String(d.id)));
    let inflows = null;
    const resolvePayslipDocs = (p) => {
      if (!p) return { payslipDocId: null, payoutDocId: null };
      const payslipDocId = p.matched_document_id && activeDocIds.has(String(p.matched_document_id))
        ? String(p.matched_document_id)
        : null;
      let payoutDocId = null;
      if (PS.matchPayslipToDocuments && this.docs?.length) {
        if (!inflows) {
          inflows = [];
          for (const d of this.docs) {
            const items = d.fin_document_items || [];
            const bankItem = items.find(it => PAYMENT_ID.test(String(it.account_id || '')) && Number(it.amount) > 0);
            if (!bankItem) continue;
            const catItem = items.find(it => String(it.account_id || '') === '3000') || items.find(it => it !== bankItem);
            inflows.push({
              id: d.id,
              posting_date: d.posting_date,
              amount: Number(bankItem.amount),
              text: d.fin_merchants?.name || '',
              account_id: bankItem.account_id,
              category_account_id: catItem ? catItem.account_id : ''
            });
          }
        }
        const match = PS.matchPayslipToDocuments(p, inflows);
        if (match?.matched && Math.abs(match.amtDiff || 0) <= 0.01) {
          payoutDocId = String(match.matched.id);
        }
      }
      return { payslipDocId, payoutDocId };
    };
    const payslipById = new Map(this.payslips.filter(p => p?.id).map(p => [String(p.id), p]));
    const trendMonths = allSum.byMonth.slice(-12).map(m => {
      const p = (m.payslipId && payslipById.get(String(m.payslipId)))
        || this.payslips.find(x => x.period === m.period)
        || null;
      const { payslipDocId, payoutDocId } = resolvePayslipDocs(p);
      return { ...m, payslipDocId, payoutDocId, docId: payslipDocId || payoutDocId };
    });
    const inRangePayslips = this.payslips.filter((p) => {
      if (!p || !p.period) return false;
      if (range?.fromMonth && p.period < range.fromMonth) return false;
      if (range?.toMonth && p.period > range.toMonth) return false;
      return true;
    });
    const postNetMap = new Map();
    for (const p of inRangePayslips) {
      for (const it of (Array.isArray(p.line_items) ? p.line_items : [])) {
        if (it.category !== 'other_deductions' && it.category !== 'other_additions') continue;
        const cleanLabel = String(it.label || '').replace(/\s+-?(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}(?:\s*-)?\s*$/, '').trim() || it.label || 'Position';
        postNetMap.set(cleanLabel, (postNetMap.get(cleanLabel) || 0) + (Number(it.amount) || 0));
      }
    }
    const postNetItems = [...postNetMap.entries()];

    const body = !sum.count
      ? `<div class="space-y-3">
          <p class="text-xs text-zinc-400">Keine Gehaltsabrechnung im Zeitraum <b class="text-zinc-200">${esc(range.label)}</b> (${this.payslips.length} Abrechnung${this.payslips.length === 1 ? '' : 'en'} insgesamt vorhanden).</p>
          ${this.payslipChart(trendMonths)}
        </div>`
      : `<div class="space-y-4">
          <div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
            ${this.tile('Gesamt-Brutto', eur(sum.grossTotal), 'text-zinc-100', sum.grossBonus > 0 ? `inkl. ${eur0(sum.grossBonus)} Bonus` : `${sum.count} Abrechnung${sum.count === 1 ? '' : 'en'}`)}
            ${this.tile('Steuern', eur(sum.totalTaxes), 'text-amber-400', `${sum.effectiveTaxRate.toFixed(1).replace('.', ',')} % vom Brutto`)}
            ${this.tile('Sozialabgaben', eur(sum.totalSv), 'text-sky-400', `${sum.effectiveSvRate.toFixed(1).replace('.', ',')} % vom Brutto`)}
            ${this.tile('Auszahlung (Netto)', eur(sum.netPayout), 'text-emerald-400', sum.netStatutory > 0 && Math.abs(sum.netToPayoutDiff) >= 0.01 ? `Ges. Netto ${eur0(sum.netStatutory)} (${sum.netToPayoutDiff >= 0 ? '+' : ''}${eur0(sum.netToPayoutDiff)})` : `${sum.netRate.toFixed(1).replace('.', ',')} % Netto-Quote`)}
          </div>

          ${sum.grossTotal > 0 ? (() => {
            const statNet = sum.netStatutory > 0 ? sum.netStatutory : sum.netPayout;
            const barTotal = Math.max(sum.grossTotal, statNet + sum.totalSv + sum.totalTaxes, 1);
            const netLbl = sum.netStatutory > 0 ? 'Ges. Netto' : 'Netto';
            const detailsHtml = `<div class="grid sm:grid-cols-2 gap-x-6 gap-y-1 text-xs pt-1">
              <div class="flex justify-between py-1 border-b border-zinc-800/70"><span class="text-zinc-400">Grundgehalt</span><span class="font-mono text-zinc-200 tabular-nums">${eur(sum.grossBase)}</span></div>
              <div class="flex justify-between py-1 border-b border-zinc-800/70"><span class="text-zinc-400">Lohnsteuer / Soli / KiSt</span><span class="font-mono text-amber-300 tabular-nums">−${eur(sum.totalTaxes)}</span></div>
              ${sum.grossBonus > 0 ? `<div class="flex justify-between py-1 border-b border-zinc-800/70"><span class="text-zinc-400">Bonus / Sonderzahlung</span><span class="font-mono text-zinc-200 tabular-nums">${eur(sum.grossBonus)}</span></div>` : ''}
              <div class="flex justify-between py-1 border-b border-zinc-800/70"><span class="text-zinc-400">KV / RV / AV / PV</span><span class="font-mono text-sky-300 tabular-nums">−${eur(sum.totalSv)}</span></div>
              ${sum.grossBenefit > 0 ? `<div class="flex justify-between py-1 border-b border-zinc-800/70"><span class="text-zinc-400">Geldwerter Vorteil</span><span class="font-mono text-zinc-200 tabular-nums">${eur(sum.grossBenefit)}</span></div>` : ''}
              ${sum.netStatutory > 0 ? `<div class="flex justify-between py-1 border-b border-zinc-800/70"><span class="text-zinc-400">Gesetzliches Netto</span><span class="font-mono text-zinc-200 tabular-nums">${eur(sum.netStatutory)}</span></div>` : ''}
              ${sum.otherDeductions > 0 || sum.otherAdditions > 0 ? `<div class="flex justify-between py-1 border-b border-zinc-800/70"><span class="text-zinc-400">Sonstige Abzüge / Zuschüsse</span><span class="font-mono text-zinc-300 tabular-nums">${eur(sum.otherAdditions - sum.otherDeductions)}</span></div>` : ''}
              ${sum.netStatutory > 0 ? `<div class="flex justify-between py-1 border-b border-zinc-800/70"><span class="text-zinc-400">Diff. Netto → Auszahlung</span><span class="font-mono text-zinc-300 tabular-nums">${sum.netToPayoutDiff >= 0 ? '+' : ''}${eur(sum.netToPayoutDiff)}</span></div>` : ''}
            </div>
            ${sum.netStatutory > 0 && (postNetItems.length || Math.abs(sum.netToPayoutDiff) >= 0.01) ? `
            <div class="bg-zinc-950/60 border border-zinc-800/80 rounded-lg p-2.5 space-y-1 text-xs mt-2">
              <div class="flex justify-between text-zinc-400 font-medium pb-1 border-b border-zinc-800/70">
                <span>Weg vom Netto zur Auszahlung</span>
                <span class="font-mono text-zinc-200 tabular-nums">${eur(sum.netStatutory)} → <b class="text-emerald-400">${eur(sum.netPayout)}</b></span>
              </div>
              ${postNetItems.length
                ? postNetItems.map(([lbl, amt]) => `<div class="flex justify-between gap-2 text-zinc-400"><span class="truncate">${esc(lbl)}</span><span class="font-mono shrink-0 tabular-nums ${amt < 0 ? 'text-zinc-300' : 'text-emerald-300'}">${amt >= 0 ? '+' : ''}${eur(amt)}</span></div>`).join('')
                : [
                    sum.otherDeductions > 0 ? `<div class="flex justify-between text-zinc-400"><span>Sonstige Abzüge</span><span class="font-mono text-zinc-300 tabular-nums">−${eur(sum.otherDeductions)}</span></div>` : '',
                    sum.otherAdditions > 0 ? `<div class="flex justify-between text-zinc-400"><span>Zuschüsse / Erstattungen</span><span class="font-mono text-emerald-300 tabular-nums">+${eur(sum.otherAdditions)}</span></div>` : ''
                  ].join('')}
            </div>` : ''}`;
            return `
          <div class="space-y-2">
            <div class="h-3 w-full rounded-full overflow-hidden bg-zinc-950 border border-zinc-800 flex">
              <div class="stash-brand-grad h-full" style="width:${Math.max(0, (statNet / barTotal) * 100).toFixed(1)}%" title="${netLbl} ${eur(statNet)} / Brutto ${eur(sum.grossTotal)}"></div>
              <div class="bg-sky-400 h-full" style="width:${Math.max(0, (sum.totalSv / barTotal) * 100).toFixed(1)}%" title="SV ${eur(sum.totalSv)} / Brutto ${eur(sum.grossTotal)}"></div>
              <div class="bg-amber-400 h-full" style="width:${Math.max(0, (sum.totalTaxes / barTotal) * 100).toFixed(1)}%" title="Steuern ${eur(sum.totalTaxes)} / Brutto ${eur(sum.grossTotal)}"></div>
            </div>
            ${isMobile ? `<details class="group/psd">
              <summary class="list-none [&::-webkit-details-marker]:hidden cursor-pointer select-none flex items-center gap-1.5 text-xs text-zinc-400 hover:text-zinc-200 pt-1">
                <span class="text-zinc-500 group-open/psd:rotate-90 transition-transform inline-block">›</span>
                <span>Details (KV/RV/AV/PV &amp; Positionen)</span>
              </summary>
              <div class="mt-2">${detailsHtml}</div>
            </details>` : detailsHtml}
          </div>`; })() : ''}

          ${trendMonths.length > 1 ? `<div><div class="text-xs text-zinc-400 mb-2">Brutto-Netto-Verlauf (${trendMonths.length} Monate)</div>${this.payslipChart(trendMonths)}</div>` : ''}
        </div>`;

    return this.collapsibleCard(
      'sec:payslip',
      '<h3 class="font-medium text-zinc-100">Gehalt &amp; Brutto-Netto</h3>',
      body,
      {
        rightHtml: `<div class="flex flex-wrap items-center gap-3 text-xs text-zinc-400">
          <span class="flex items-center gap-1.5"><i class="inline-block w-2.5 h-2.5 rounded-sm stash-brand-grad"></i>Ges. Netto</span>
          <span class="flex items-center gap-1.5"><i class="inline-block w-2.5 h-2.5 rounded-sm bg-violet-400"></i>Auszahlung</span>
          <span class="flex items-center gap-1.5"><i class="inline-block w-2.5 h-2.5 rounded-sm bg-sky-400"></i>SV</span>
          <span class="flex items-center gap-1.5"><i class="inline-block w-2.5 h-2.5 rounded-sm bg-amber-400"></i>Steuern</span>
          <button type="button" id="dash-goto-import-payslip" class="text-emerald-400 hover:underline ml-1">+ PDF</button>
        </div>`
      }
    );
  }

  payslipChart(byMonth) {
    if (!byMonth || !byMonth.length) return '';
    const max = Math.max(1, ...byMonth.map(m => {
      const statNet = m.netStatutory > 0 ? m.netStatutory : m.netPayout;
      const stacked = Math.max(0, statNet) + Math.max(0, m.totalSv) + Math.max(0, m.totalTaxes);
      return Math.max(m.grossTotal, m.netPayout, stacked);
    }));
    const W = 680, H = 140, padL = 46, padB = 22, padT = 8;
    const plotW = W - padL - 8, plotH = H - padB - padT;
    const step = plotW / byMonth.length;
    const gap = Math.min(4, step * 0.08);
    const barW = Math.min(20, Math.max(6, (step * 0.68 - gap) / 2));

    const bars = byMonth.map((m, i) => {
      const groupW = barW * 2 + gap;
      const x1 = padL + i * step + (step - groupW) / 2;
      const x2 = x1 + barW + gap;
      const statNet = m.netStatutory > 0 ? m.netStatutory : m.netPayout;
      const hNet = (Math.max(0, statNet) / max) * plotH;
      const hSv = (Math.max(0, m.totalSv) / max) * plotH;
      const hTax = (Math.max(0, m.totalTaxes) / max) * plotH;
      const hPayout = (Math.max(0, m.netPayout) / max) * plotH;
      const yNet = padT + plotH - hNet;
      const ySv = yNet - hSv;
      const yTax = ySv - hTax;
      const yPayout = padT + plotH - hPayout;
      const payslipId = m.payslipDocId || m.payoutDocId || m.docId || '';
      const payoutId = m.payoutDocId || m.payslipDocId || m.docId || '';
      const grossLine = m.grossTotal > 0 ? `Gesamt-Brutto: ${eur(m.grossTotal)}` : '';
      const segAttrs = (titleLabel, amount, targetId, actionLabel) => {
        const cls = targetId ? 'cursor-pointer hover:opacity-80 transition-opacity' : 'cursor-default';
        const docAttr = targetId ? ` data-tip-doc-id="${esc(targetId)}" data-tip-doc-label="${esc(actionLabel)}"` : '';
        const lines = [eur(amount), grossLine].filter(Boolean).join('||');
        return `class="${cls}" data-tip-title="${esc(`${m.period} · ${titleLabel}`)}" data-tip-lines="${esc(lines)}"${docAttr}`;
      };
      return `<g>
        <rect x="${x1.toFixed(1)}" y="${yNet.toFixed(1)}" width="${barW.toFixed(1)}" height="${hNet.toFixed(1)}" rx="2" fill="url(#stash-ps-net)" ${segAttrs(m.netStatutory > 0 ? 'Ges. Netto' : 'Netto', statNet, payslipId, 'Gehaltsabrechnungsbeleg →')}/>
        <rect x="${x1.toFixed(1)}" y="${ySv.toFixed(1)}" width="${barW.toFixed(1)}" height="${hSv.toFixed(1)}" fill="#38bdf8" ${segAttrs('Sozialabgaben', m.totalSv, payslipId, 'Gehaltsabrechnungsbeleg →')}/>
        <rect x="${x1.toFixed(1)}" y="${yTax.toFixed(1)}" width="${barW.toFixed(1)}" height="${hTax.toFixed(1)}" rx="2" fill="#fbbf24" ${segAttrs('Steuern', m.totalTaxes, payslipId, 'Gehaltsabrechnungsbeleg →')}/>
        <rect x="${x2.toFixed(1)}" y="${yPayout.toFixed(1)}" width="${barW.toFixed(1)}" height="${hPayout.toFixed(1)}" rx="2" fill="#a78bfa" ${segAttrs('Auszahlung', m.netPayout, payoutId, 'Auszahlungsbeleg →')}/>
        <text x="${(x1 + groupW / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" fill="var(--text-dim)" font-size="9" class="pointer-events-none">${esc(m.period.slice(2))}</text>
      </g>`;
    }).join('');

    const defs = `<defs><linearGradient id="stash-ps-net" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#34D399"/><stop offset="50%" stop-color="#2DD4BF"/><stop offset="100%" stop-color="#22D3EE"/></linearGradient></defs>`;
    return `<svg viewBox="0 0 ${W} ${H}" class="w-full h-36 overflow-visible">
      ${defs}
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="var(--border)"/>
      <line x1="${padL}" y1="${padT + plotH}" x2="${W - 8}" y2="${padT + plotH}" stroke="var(--border-strong)"/>
      <text x="${padL - 5}" y="${padT + 8}" text-anchor="end" fill="var(--text-dim)" font-size="9">${esc(eur0(max))}</text>
      <text x="${padL - 5}" y="${padT + plotH}" text-anchor="end" fill="var(--text-dim)" font-size="9">0 €</text>
      ${bars}
    </svg>`;
  }

  equipmentTcoCard(isMobile = false) {
    if (!this.hasEquipmentTco || !Array.isArray(this.equipmentTco) || !this.equipmentTco.length) return '';
    const filter = this.eqTcoFilter || 'all';
    const rows = this.equipmentTco
      .filter(r => {
        if (filter === 'owned') return r.ownership_type === 'owned';
        if (filter === 'shared_rented') return ['shared', 'leased', 'rental'].includes(r.ownership_type);
        return true;
      })
      .sort((a, b) => Number(b.total_tco || 0) - Number(a.total_tco || 0));

    const typeLabel = t => {
      if (t === 'owned') return 'Eigentum';
      if (t === 'shared') return 'Geteilt';
      if (t === 'leased') return 'Leasing';
      if (t === 'rental') return 'Miete';
      return t || '—';
    };

    const segBtn = (val, label) => `<button type="button" data-eq-filter="${val}" class="px-2.5 py-1 rounded text-xs whitespace-nowrap transition ${filter === val ? SEG_ON : SEG_OFF}">${label}</button>`;
    const totalRunning = rows.reduce((s, r) => s + Number(r.running_auto_cost || 0), 0);
    const totalDepr = rows.reduce((s, r) => s + Number(r.depreciation_cost || 0), 0);
    const totalOther = rows.reduce((s, r) => s + Number(r.other_expense_cost || 0), 0);
    const totalAll = rows.reduce((s, r) => s + Number(r.total_tco || 0), 0);

    const mobileCardsHtml = rows.length ? `
      <div class="space-y-2.5">
        ${rows.map(r => {
          const run = Math.max(0, Number(r.running_auto_cost || 0));
          const dep = Math.max(0, Number(r.depreciation_cost || 0));
          const oth = Math.max(0, Number(r.other_expense_cost || 0));
          const denom = Math.max(0.01, run + dep + oth);
          return `<div data-eq-drill="${esc(r.equipment_id)}" role="button" tabindex="0" class="bg-zinc-950/80 border border-zinc-800 hover:border-zinc-700 active:bg-zinc-800/40 rounded-xl p-3 space-y-2 cursor-pointer transition-colors">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0 flex flex-wrap items-center gap-1.5">
                <span class="font-medium text-sm text-zinc-100 truncate">${esc(r.name)}</span>
                <span class="text-[10px] px-1.5 py-0.5 rounded-full bg-zinc-800 border border-zinc-700 text-zinc-300 shrink-0">${esc(typeLabel(r.ownership_type))}</span>
                ${r.is_active === false ? '<span class="text-[10px] text-zinc-500">(inaktiv)</span>' : ''}
              </div>
              <span class="font-mono text-sm font-semibold text-emerald-300 tabular-nums shrink-0">${eur(r.total_tco)}</span>
            </div>
            <div class="h-2 w-full rounded-full overflow-hidden bg-zinc-900 flex gap-px">
              ${run > 0 ? `<div class="h-full bg-sky-400" style="width:${((run / denom) * 100).toFixed(1)}%"></div>` : ''}
              ${dep > 0 ? `<div class="h-full bg-amber-400" style="width:${((dep / denom) * 100).toFixed(1)}%"></div>` : ''}
              ${oth > 0 ? `<div class="h-full bg-violet-400" style="width:${((oth / denom) * 100).toFixed(1)}%"></div>` : ''}
            </div>
            <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-400 font-mono tabular-nums">
              <span class="inline-flex items-center gap-1"><i class="w-2 h-2 rounded-full bg-sky-400 inline-block"></i>4410 ${eur0(r.running_auto_cost)}</span>
              <span class="inline-flex items-center gap-1"><i class="w-2 h-2 rounded-full bg-amber-400 inline-block"></i>4800 ${eur0(r.depreciation_cost)}</span>
              <span class="inline-flex items-center gap-1"><i class="w-2 h-2 rounded-full bg-violet-400 inline-block"></i>Sonst. ${eur0(r.other_expense_cost)}</span>
            </div>
          </div>`;
        }).join('')}
        <div class="flex items-center justify-between gap-2 pt-2 border-t border-zinc-800 text-xs font-semibold text-zinc-200 px-1">
          <span>Summe (${rows.length})</span>
          <span class="font-mono text-emerald-300 tabular-nums">${eur(totalAll)}</span>
        </div>
      </div>` : `<p class="text-sm text-zinc-500">Keine Equipments für den gewählten Filter vorhanden.</p>`;

    const desktopTableHtml = rows.length ? `
      <div class="overflow-x-auto">
        <table class="w-full text-sm border-collapse">
          <thead>
            <tr class="text-left text-xs text-zinc-500 border-b border-zinc-800">
              <th class="py-2 pr-3 font-medium">Equipment</th>
              <th class="py-2 pr-3 font-medium">Typ</th>
              <th class="py-2 px-2 text-right font-medium whitespace-nowrap">4410 Laufend</th>
              <th class="py-2 px-2 text-right font-medium whitespace-nowrap">4800 AfA</th>
              <th class="py-2 px-2 text-right font-medium whitespace-nowrap">Sonstige 4xxx</th>
              <th class="py-2 pl-2 text-right font-medium whitespace-nowrap">TCO Gesamt</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-zinc-800/70">
            ${rows.map(r => `
              <tr data-eq-drill="${esc(r.equipment_id)}" class="cursor-pointer hover:bg-zinc-800/50 transition-colors" title="Klicken für Einzelbuchungen">
                <td class="py-2 pr-3 text-zinc-100 font-medium">${esc(r.name)}${r.is_active === false ? ' <span class="text-[10px] text-zinc-500 font-normal">(inaktiv)</span>' : ''}</td>
                <td class="py-2 pr-3 text-xs text-zinc-400 whitespace-nowrap">${esc(typeLabel(r.ownership_type))}</td>
                <td class="py-2 px-2 text-right font-mono text-xs text-zinc-300 tabular-nums">${eur(r.running_auto_cost)}</td>
                <td class="py-2 px-2 text-right font-mono text-xs text-zinc-300 tabular-nums">${eur(r.depreciation_cost)}</td>
                <td class="py-2 px-2 text-right font-mono text-xs text-zinc-300 tabular-nums">${eur(r.other_expense_cost)}</td>
                <td class="py-2 pl-2 text-right font-mono text-xs font-semibold text-emerald-300 tabular-nums">${eur(r.total_tco)}</td>
              </tr>`).join('')}
          </tbody>
          <tfoot>
            <tr class="border-t border-zinc-700 text-xs font-semibold text-zinc-200">
              <td class="pt-2 pr-3" colspan="2">Summe (${rows.length})</td>
              <td class="pt-2 px-2 text-right font-mono tabular-nums">${eur(totalRunning)}</td>
              <td class="pt-2 px-2 text-right font-mono tabular-nums">${eur(totalDepr)}</td>
              <td class="pt-2 px-2 text-right font-mono tabular-nums">${eur(totalOther)}</td>
              <td class="pt-2 pl-2 text-right font-mono text-emerald-300 tabular-nums">${eur(totalAll)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p class="text-[11px] text-zinc-500 mt-2">Tipp: Auf eine Zeile klicken, um die zugehörigen Einzelbuchungen (Datum, Text, Konto, KSt, Innenauftrag) anzuzeigen.</p>` : `<p class="text-sm text-zinc-500">Keine Equipments für den gewählten Filter vorhanden.</p>`;

    const body = `
      <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
        <p class="text-xs text-zinc-400">Gesamtkosten (TCO) je Equipment aus allen gebuchten Aufwandskonten (4xxx). Bilanzkonten (z. B. 1010, 1410) sind ausgeschlossen.</p>
        <div class="flex bg-zinc-950 p-0.5 rounded-lg border border-zinc-800">
          ${segBtn('all', 'Alle')}
          ${segBtn('owned', 'Eigentum')}
          ${segBtn('shared_rented', 'Geteilt / Gemietet')}
        </div>
      </div>
      ${isMobile ? mobileCardsHtml : desktopTableHtml}`;

    return this.collapsibleCard(
      'sec:equipment',
      '<h3 class="font-medium text-zinc-100">Equipment / TCO</h3>',
      body,
      { rightHtml: `<span class="text-xs font-mono text-emerald-300 tabular-nums">${eur(totalAll)}</span>` }
    );
  }

  async drillEquipmentTco(equipmentId, map) {
    const eq = this.equipmentTco.find(r => String(r.equipment_id) === String(equipmentId));
    const title = `Equipment / TCO: ${eq?.name || equipmentId}`;
    const byCoId = new Map((this.costObjects || []).map(c => [c.id, c]));
    try {
      const { data, error } = await this.sb
        .from('fin_document_items')
        .select('id, document_id, account_id, amount, description, cost_object_id, fin_documents!inner(id, posting_date, status, reversed_by_doc_id, fin_merchants(name))')
        .eq('equipment_id', equipmentId)
        .like('account_id', '4%')
        .neq('fin_documents.status', 'reversed')
        .is('fin_documents.reversed_by_doc_id', null)
        .order('id', { ascending: false })
        .limit(500);
      if (error) throw error;
      const items = [...(data || [])].sort((a, b) =>
        String(b.fin_documents?.posting_date || '').localeCompare(String(a.fin_documents?.posting_date || ''))
      );
      const rows = items.map(it => {
        const co = it.cost_object_id ? byCoId.get(it.cost_object_id) : null;
        const parent = co?.type === 'INTERNAL_ORDER' && co.parent_cost_object_id ? byCoId.get(co.parent_cost_object_id) : null;
        const kstLabel = co?.type === 'COST_CENTER' ? `${co.code}` : (parent ? `${parent.code}` : '—');
        const ioLabel = co?.type === 'INTERNAL_ORDER' ? `${co.code} · ${co.name}` : '—';
        const accName = map.get(it.account_id)?.name || it.account_id;
        return {
          docId: it.fin_documents?.id || it.document_id,
          date: it.fin_documents?.posting_date || '',
          text: `${it.fin_documents?.fin_merchants?.name ? it.fin_documents.fin_merchants.name + ' – ' : ''}${it.description || ''}`.trim() || '—',
          account: `${it.account_id} ${accName}`,
          sub: `KSt: ${kstLabel} · IO: ${ioLabel}`,
          amount: Number(it.amount || 0)
        };
      });
      showDrilldown(this.sb, {
        title,
        subtitle: `${rows.length} Aufwandsbuchung${rows.length === 1 ? '' : 'en'} · Gesamt ${eur(rows.reduce((s, r) => s + r.amount, 0))}`,
        rows: rows.map(r => ({
          docId: r.docId,
          date: r.date,
          merchant: r.text,
          desc: `${r.account} · ${r.sub}`,
          amount: r.amount
        })),
        onSelectDoc: docId => this.onNavigate('tx', { docId })
      });
    } catch (e) {
      this.toast('Drill-Down fehlgeschlagen: ' + (e.message || e));
    }
  }

  download(name, csv) {
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
}
